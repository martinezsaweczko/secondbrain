/**
 * The transcription queue, after mentorium-AI's generation queue: one UPDATE claims a job with a
 * unique token and a lease, and every later write is guarded by both. A worker that died leaves a
 * lease that runs out; a worker that comes back late finds its write ignored.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { Db } from '../db/index.ts';
import { recordings } from '../db/schema.ts';
import { removeAudio, sweepParts } from './files.ts';

export const MAX_ATTEMPTS = 3;
export const LEASE_SECONDS = 90;
export const retryDelaySeconds = (attempts: number) => (attempts <= 1 ? 30 : 120);

export interface Job {
	id: string;
	token: string;
	audioFile: string;
	seconds: number;
	attempts: number;
}

const now = sql`UTC_TIMESTAMP(3)`;
const fromNow = (seconds: number) => sql`TIMESTAMPADD(SECOND, ${seconds}, UTC_TIMESTAMP(3))`;
const affected = (result: unknown) => (result as [{ affectedRows: number }])[0].affectedRows;

/** Only the holder of a live lease may write. */
const held = (job: Job) =>
	and(
		eq(recordings.id, job.id),
		eq(recordings.token, job.token),
		eq(recordings.state, 'transcribing'),
		sql`${recordings.leaseUntil} > UTC_TIMESTAMP(3)`
	);

export async function claim(db: Db, leaseSeconds = LEASE_SECONDS): Promise<Job | null> {
	const token = randomUUID();
	// `review` and later are never claimed; 'transcribing' only once its lease has run out
	const result = await db.execute(sql`
		UPDATE recordings
		SET state = 'transcribing', token = ${token}, attempts = attempts + 1,
		    lease_until = TIMESTAMPADD(SECOND, ${leaseSeconds}, UTC_TIMESTAMP(3)),
		    error_code = NULL, started_at = UTC_TIMESTAMP(3), updated_at = UTC_TIMESTAMP(3)
		WHERE state IN ('uploaded', 'transcribing') AND attempts < ${MAX_ATTEMPTS}
		  AND (lease_until IS NULL OR lease_until <= UTC_TIMESTAMP(3))
		ORDER BY created_at
		LIMIT 1`);
	if (affected(result) === 0) return null;
	const [row] = await db
		.select({
			id: recordings.id,
			audioFile: recordings.audioFile,
			seconds: recordings.seconds,
			attempts: recordings.attempts
		})
		.from(recordings)
		.where(eq(recordings.token, token));
	return row ? { ...row, token, audioFile: row.audioFile ?? '' } : null;
}

/** Whisper is not answering: what is queued says so instead of "waiting its turn". */
export async function markWaiting(db: Db) {
	await db.update(recordings).set({ errorCode: 'waiting' }).where(eq(recordings.state, 'uploaded'));
}

/** False when the job is no longer this worker's: taken over, discarded or expired. */
export async function renew(db: Db, job: Job, leaseSeconds = LEASE_SECONDS): Promise<boolean> {
	const result = await db
		.update(recordings)
		.set({ leaseUntil: fromNow(leaseSeconds) })
		.where(held(job));
	return affected(result) > 0;
}

export async function complete(
	db: Db,
	job: Job,
	heard: { text: string; language: string | null; seconds: number }
): Promise<boolean> {
	const result = await db
		.update(recordings)
		.set({
			state: 'review',
			transcript: heard.text,
			language: heard.language,
			seconds: heard.seconds || job.seconds,
			errorCode: heard.text ? null : 'no-speech',
			token: null,
			leaseUntil: null,
			updatedAt: now
		})
		.where(held(job));
	return affected(result) > 0;
}

/** The attempt failed. `permanent`: trying the same audio again cannot help. */
export async function fail(db: Db, job: Job, errorCode: string, permanent = false) {
	const over = permanent || job.attempts >= MAX_ATTEMPTS;
	await db
		.update(recordings)
		.set({
			state: over ? 'failed' : 'uploaded',
			errorCode,
			token: null,
			leaseUntil: over ? null : fromNow(retryDelaySeconds(job.attempts)),
			updatedAt: now
		})
		.where(held(job));
}

/** Gives the job back without counting the attempt: it was not the recording's fault. */
export async function release(db: Db, job: Job, delaySeconds = 0, errorCode: string | null = null) {
	await db
		.update(recordings)
		.set({
			state: 'uploaded',
			attempts: sql`greatest(attempts - 1, 0)`,
			errorCode,
			token: null,
			leaseUntil: delaySeconds ? fromNow(delaySeconds) : null,
			updatedAt: now
		})
		.where(held(job));
}

/** Jobs whose attempts are spent and whose lease ran out (the worker died every time). */
export async function closeExhausted(db: Db) {
	await db.execute(sql`
		UPDATE recordings
		SET state = 'failed', error_code = COALESCE(error_code, 'stopped'), token = NULL,
		    lease_until = NULL, updated_at = UTC_TIMESTAMP(3)
		WHERE state IN ('uploaded', 'transcribing') AND attempts >= ${MAX_ATTEMPTS}
		  AND (lease_until IS NULL OR lease_until <= UTC_TIMESTAMP(3))`);
}

/**
 * Removes what a crash left behind: audio of recordings already saved or discarded, and half
 * uploads. Recordings waiting for review, or in any other state, are never touched.
 */
export async function cleanUp(db: Db, dir: string) {
	const rows = await db
		.select({ id: recordings.id, file: recordings.audioFile })
		.from(recordings)
		.where(
			and(inArray(recordings.state, ['approved', 'discarded']), isNotNull(recordings.audioFile))
		)
		.limit(100);
	for (const row of rows) {
		await removeAudio(dir, row.file!);
		await db
			.update(recordings)
			.set({ audioFile: null, levels: null })
			.where(eq(recordings.id, row.id));
	}
	await sweepParts(dir, 3600_000);
}
