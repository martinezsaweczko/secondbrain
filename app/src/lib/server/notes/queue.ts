/**
 * The notes queue, with the same leases as the transcription queue: one UPDATE claims a job with
 * a token, and every later write is guarded by it. The worker is the only one that touches the
 * vault, so undoing goes through here as well.
 *
 * No duplicates: the notes are stored (`plan`) before the first file is written. From then on an
 * attempt only publishes what was planned; it never asks Claude again.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/index.ts';
import { noteJobs, noteRuns, notes, recordings, type NoteRow } from '../db/schema.ts';
import { affected, fromNow, now } from '../db/sql.ts';

export const MAX_ATTEMPTS = 3;
export const LEASE_SECONDS = 90;
export const retryDelaySeconds = (attempts: number) => (attempts <= 1 ? 30 : 120);

export interface NoteJob {
	id: string;
	token: string;
	kind: 'write' | 'undo';
	attempts: number;
	transcript: string;
	recordedAt: Date;
	timezone: string | null;
}

export interface Draft {
	file: string;
	title: string;
	content: string;
	sha256: string;
}

/** Only the holder of a live lease may write. */
const held = (job: NoteJob) => sql`j.recording_id = ${job.id} AND j.token = ${job.token}
	AND j.state IN ('writing', 'undoing') AND j.lease_until > UTC_TIMESTAMP(3)`;

/**
 * Takes the next job of the vault's owner, and of nobody else. Undo goes first: someone is
 * looking at the screen.
 */
export async function claim(
	db: Db,
	owner: string | null,
	leaseSeconds = LEASE_SECONDS
): Promise<NoteJob | null> {
	if (!owner) return null;
	const token = randomUUID();
	const eligible = sql`j.state IN ('queued', 'writing', 'undoing') AND j.attempts < ${MAX_ATTEMPTS}
		AND (j.lease_until IS NULL OR j.lease_until <= UTC_TIMESTAMP(3))
		AND r.state = 'approved' AND u.status = 'approved' AND u.email = ${owner}`;
	const from = sql`note_jobs j JOIN recordings r ON r.id = j.recording_id
		JOIN users u ON u.id = r.user_id`;
	for (;;) {
		const [found] = (await db.execute(sql`
			SELECT j.recording_id AS id FROM ${from} WHERE ${eligible}
			ORDER BY j.state = 'undoing' DESC, j.requested_at LIMIT 1`)) as unknown as [{ id: string }[]];
		if (!found[0]) return null;
		const result = await db.execute(sql`
			UPDATE ${from}
			SET j.state = IF(j.state = 'undoing', 'undoing', 'writing'), j.token = ${token},
			    j.attempts = j.attempts + 1, j.lease_until = ${fromNow(leaseSeconds)},
			    j.error_code = NULL, j.started_at = ${now}, j.updated_at = ${now}
			WHERE j.recording_id = ${found[0].id} AND ${eligible}`);
		// else another worker took it in between: look again
		if (affected(result) > 0) break;
	}
	const [row] = await db
		.select({
			id: noteJobs.recordingId,
			state: noteJobs.state,
			attempts: noteJobs.attempts,
			timezone: noteJobs.timezone,
			transcript: recordings.transcript,
			recordedAt: recordings.recordedAt
		})
		.from(noteJobs)
		.innerJoin(recordings, eq(recordings.id, noteJobs.recordingId))
		.where(eq(noteJobs.token, token));
	if (!row) return null;
	const { state, transcript, ...rest } = row;
	return {
		...rest,
		token,
		kind: state === 'undoing' ? 'undo' : 'write',
		transcript: transcript ?? ''
	};
}

/** False when the job is no longer this worker's. */
export async function renew(db: Db, job: NoteJob, leaseSeconds = LEASE_SECONDS): Promise<boolean> {
	const result = await db.execute(
		sql`UPDATE note_jobs j SET j.lease_until = ${fromNow(leaseSeconds)} WHERE ${held(job)}`
	);
	return affected(result) > 0;
}

export const notesOf = (db: Db, id: string): Promise<NoteRow[]> =>
	db.select().from(notes).where(eq(notes.recordingId, id)).orderBy(asc(notes.position));

/** Stores what will be published, all or nothing. False when the job is no longer ours. */
export async function plan(
	db: Db,
	job: NoteJob,
	drafts: Draft[],
	suggestions: string[]
): Promise<boolean> {
	return db.transaction(async (tx) => {
		const [mine] = (await tx.execute(
			sql`SELECT 1 FROM note_jobs j WHERE ${held(job)} FOR UPDATE`
		)) as unknown as [unknown[]];
		if (!mine.length) return false;
		await tx.insert(notes).values(
			drafts.map((draft, position) => ({
				...draft,
				id: randomUUID(),
				recordingId: job.id,
				position,
				createdAt: new Date()
			}))
		);
		await tx
			.update(noteJobs)
			.set({ suggestions: JSON.stringify(suggestions) })
			.where(eq(noteJobs.recordingId, job.id));
		return true;
	});
}

/** Changes one note of a job that is still ours. */
export async function setNote(
	db: Db,
	job: NoteJob,
	id: string,
	set: { file: string } | { status: NoteRow['status'] }
): Promise<boolean> {
	const change = 'file' in set ? sql`n.file = ${set.file}` : sql`n.status = ${set.status}`;
	const result = await db.execute(sql`
		UPDATE notes n JOIN note_jobs j ON j.recording_id = n.recording_id
		SET ${change}, j.updated_at = ${now} WHERE n.id = ${id} AND ${held(job)}`);
	return affected(result) > 0;
}

async function end(
	db: Db,
	job: NoteJob,
	set: { state: string; error?: string | null; delay?: number; giveBack?: boolean }
): Promise<boolean> {
	const result = await db.execute(sql`
		UPDATE note_jobs j
		SET j.state = ${set.state}, j.error_code = ${set.error ?? null}, j.token = NULL,
		    j.lease_until = ${set.delay ? fromNow(set.delay) : null}, j.updated_at = ${now},
		    j.attempts = ${set.giveBack ? sql`greatest(j.attempts - 1, 0)` : sql`j.attempts`}
		WHERE ${held(job)}`);
	return affected(result) > 0;
}

/** Every planned note is in the vault. */
export const complete = (db: Db, job: NoteJob) => end(db, job, { state: 'done' });

/** Every note was removed, or could not be: a note changed since then stays, and the job `done`. */
export async function completeUndo(db: Db, job: NoteJob) {
	const kept = (await notesOf(db, job.id)).some((note) => note.status === 'changed');
	return end(db, job, { state: kept ? 'done' : 'undone' });
}

/** The attempt failed. `permanent`: trying again by itself cannot help. */
export function fail(db: Db, job: NoteJob, error: string, permanent = false) {
	const over = permanent || job.attempts >= MAX_ATTEMPTS;
	if (job.kind === 'undo') {
		return over
			? end(db, job, { state: 'done', error: 'undo' })
			: end(db, job, { state: 'undoing', error, delay: retryDelaySeconds(job.attempts) });
	}
	return over
		? end(db, job, { state: 'failed', error })
		: end(db, job, { state: 'queued', error, delay: retryDelaySeconds(job.attempts) });
}

/** Gives the job back without counting the attempt: it was not the text's fault. */
export const release = (db: Db, job: NoteJob, delay = 0, error: string | null = null) =>
	end(db, job, {
		state: job.kind === 'undo' ? 'undoing' : 'queued',
		giveBack: true,
		delay,
		error
	});

/** Jobs whose attempts are spent and whose lease ran out (the worker died every time). */
export async function closeExhausted(db: Db) {
	await db.execute(sql`
		UPDATE note_jobs
		SET error_code = IF(state = 'undoing', 'undo', COALESCE(error_code, 'stopped')),
		    state = IF(state = 'undoing', 'done', 'failed'), token = NULL, lease_until = NULL,
		    updated_at = ${now}
		WHERE state IN ('queued', 'writing', 'undoing') AND attempts >= ${MAX_ATTEMPTS}
		  AND (lease_until IS NULL OR lease_until <= UTC_TIMESTAMP(3))`);
}

export interface Run {
	model: string;
	outcome: string;
	durationMs: number;
	costUsd: number | null;
	turns: number | null;
	inputTokens: number | null;
	outputTokens: number | null;
	cacheReadTokens: number | null;
	cacheWriteTokens: number | null;
}

/** What a run took is recorded whether or not its result was used. */
export async function recordRun(db: Db, job: NoteJob, run: Run) {
	await db.insert(noteRuns).values({
		...run,
		recordingId: job.id,
		costUsd: run.costUsd === null ? null : run.costUsd.toFixed(6),
		createdAt: new Date()
	});
}

/** Which of these notes may still need their marker in the vault (see the worker's vault.ts). */
export async function unfinished(db: Db, ids: string[]): Promise<Set<string>> {
	if (!ids.length) return new Set();
	const rows = await db
		.select({ id: notes.id })
		.from(notes)
		.innerJoin(noteJobs, eq(noteJobs.recordingId, notes.recordingId))
		.where(
			and(
				sql`${notes.id} IN ${ids}`,
				sql`(${notes.status} = 'planned' OR ${noteJobs.state} = 'undoing')`
			)
		);
	return new Set(rows.map((row) => row.id));
}
