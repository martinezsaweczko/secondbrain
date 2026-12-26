/**
 * What a signed-in person can do with their recordings. Every query here takes the person's id
 * and filters by it, admins included: someone else's recording does not exist.
 */
import { randomUUID } from 'node:crypto';
import { and, count, desc, eq, gt, inArray, isNotNull, isNull, ne, or, sql } from 'drizzle-orm';
import { MAX_AUDIO_BYTES, MAX_PENDING, UUID } from '../../recording.ts';
import type { Db } from '../db/index.ts';
import {
	noteJobs,
	notes,
	recordings,
	users,
	type NoteJobState,
	type Purpose,
	type RecordingRow
} from '../db/schema.ts';
import { newJob } from '../notes/repo.ts';
import { receive, removeAudio } from './files.ts';

/** How far back "Saved today" and the phone's clean-up look. The phone knows what today is. */
const RECENT_MS = 48 * 3600_000;
const KNOWN_MS = 30 * 24 * 3600_000;
const TITLE_CHARS = 160;
/** Shown until they are done with, not only on the day. */
const UNSETTLED: NoteJobState[] = ['queued', 'writing', 'failed', 'undoing', 'undone'];

const mine = (userId: number, id: string) =>
	and(eq(recordings.userId, userId), eq(recordings.id, id));

const changed = (result: unknown) => (result as [{ affectedRows: number }])[0].affectedRows > 0;

export interface Upload {
	clientId: string;
	seconds: number;
	levels: string;
	recordedAt: Date;
	purpose?: Purpose;
	timezone?: string | null;
	body: ReadableStream<Uint8Array>;
}

async function byClientId(db: Db, userId: number, clientId: string) {
	const [row] = await db
		.select({ id: recordings.id, audioFile: recordings.audioFile })
		.from(recordings)
		.where(and(eq(recordings.userId, userId), eq(recordings.clientId, clientId)));
	return row;
}

export class Refused extends Error {
	readonly reason: 'not-approved' | 'too-many';
	constructor(reason: 'not-approved' | 'too-many') {
		super(reason);
		this.reason = reason;
	}
}

/** Did the database answer with a refusal, so that the statement certainly did not happen? */
const saidNo = (err: unknown) => {
	const e = (err as { cause?: unknown }).cause ?? err;
	const { sqlState, fatal } = e as { sqlState?: string; fatal?: boolean };
	return !!sqlState && !fatal;
};

/** Stores an upload once: sent again, it answers with the recording it already made. */
export async function store(db: Db, dir: string, userId: number, upload: Upload): Promise<string> {
	const known = await byClientId(db, userId, upload.clientId);
	if (known) return known.id;

	const pending = await receive(dir, userId, upload.body, MAX_AUDIO_BYTES);
	const discardCopy = async () => {
		await pending.drop();
		await removeAudio(dir, pending.file);
	};
	const id = randomUUID();
	let committing = false;
	try {
		const first = await db.transaction(async (tx) => {
			// the person's row, locked: they cannot be blocked, and their uploads take turns
			const [user] = await tx
				.select({ status: users.status })
				.from(users)
				.where(eq(users.id, userId))
				.for('update');
			if (user?.status !== 'approved') throw new Refused('not-approved');
			// the same upload sent twice, and the other one got here first
			const [twin] = await tx
				.select({ id: recordings.id })
				.from(recordings)
				.where(and(eq(recordings.userId, userId), eq(recordings.clientId, upload.clientId)));
			// no lock here: the one on the user row queues the copies, and locking a missing row
			// locks the gap, which deadlocks different people uploading at once
			if (twin) return twin.id;
			const [{ waiting }] = await tx
				.select({ waiting: count() })
				.from(recordings)
				.where(
					and(
						eq(recordings.userId, userId),
						// questions that failed must not keep notes out
						eq(recordings.purpose, upload.purpose ?? 'note'),
						inArray(recordings.state, ['uploaded', 'transcribing', 'failed'])
					)
				);
			if (waiting >= MAX_PENDING) throw new Refused('too-many');

			await pending.keep();
			const now = new Date();
			await tx.insert(recordings).values({
				id,
				userId,
				clientId: upload.clientId,
				audioFile: pending.file,
				levels: upload.levels,
				seconds: upload.seconds,
				purpose: upload.purpose,
				timezone: upload.timezone,
				recordedAt: upload.recordedAt,
				createdAt: now,
				updatedAt: now
			});
			committing = true;
			return null;
		});
		if (first === null) return id;
		// it may be approved or discarded by now: the file just received must not stay
		await discardCopy();
		return first;
	} catch (err) {
		if (err instanceof Refused) {
			await discardCopy();
			throw err;
		}
		let row: Awaited<ReturnType<typeof byClientId>>;
		try {
			row = await byClientId(db, userId, upload.clientId);
		} catch {
			// no telling whether the row is there: the sweep decides later
			await pending.drop();
			throw err;
		}
		if (row) {
			if (row.audioFile !== pending.file) await discardCopy();
			return row.id;
		}
		// a commit whose answer was lost may still land; anything else did not happen
		if (!committing || saidNo(err)) await discardCopy();
		throw err;
	}
}

/** `owner`: this person has the vault, so texts without notes are offered, however old. */
export async function list(db: Db, userId: number, owner = false) {
	const inVault = sql`(select count(*) from ${notes} where ${notes.recordingId} = ${recordings.id}
		and ${notes.status} in ('published', 'changed'))`;
	const rows = await db
		.select({
			id: recordings.id,
			state: recordings.state,
			seconds: recordings.seconds,
			recordedAt: recordings.recordedAt,
			approvedAt: recordings.approvedAt,
			errorCode: recordings.errorCode,
			title: sql<string | null>`left(${recordings.transcript}, ${TITLE_CHARS})`,
			language: recordings.language,
			notesState: noteJobs.state,
			notesError: noteJobs.errorCode,
			noteCount: sql<number>`${inVault}`.mapWith(Number),
			noteTitle: sql<string | null>`(select ${notes.title} from ${notes}
				where ${notes.recordingId} = ${recordings.id} order by ${notes.position} limit 1)`
		})
		.from(recordings)
		.leftJoin(noteJobs, eq(noteJobs.recordingId, recordings.id))
		.where(
			and(
				eq(recordings.userId, userId),
				// questions have a page of their own
				eq(recordings.purpose, 'note'),
				or(
					inArray(recordings.state, ['uploaded', 'transcribing', 'review', 'failed']),
					and(
						eq(recordings.state, 'approved'),
						or(
							gt(recordings.approvedAt, new Date(Date.now() - RECENT_MS)),
							owner ? or(isNull(noteJobs.state), inArray(noteJobs.state, UNSETTLED)) : undefined
						)
					)
				)
			)
		)
		.orderBy(desc(recordings.recordedAt))
		.limit(200);
	return rows as (Omit<(typeof rows)[number], 'state'> & {
		state: Exclude<RecordingRow['state'], 'discarded'>;
	})[];
}

/** The uploads the server already has, so the phone can drop its copies. */
export async function knownClientIds(db: Db, userId: number): Promise<string[]> {
	const rows = await db
		.select({ clientId: recordings.clientId })
		.from(recordings)
		.where(
			and(eq(recordings.userId, userId), gt(recordings.createdAt, new Date(Date.now() - KNOWN_MS)))
		);
	return rows.map((r) => r.clientId);
}

export async function get(db: Db, userId: number, id: string): Promise<RecordingRow | null> {
	if (!UUID.test(id)) return null;
	const [row] = await db
		.select()
		.from(recordings)
		.where(and(mine(userId, id), ne(recordings.state, 'discarded')));
	return row ?? null;
}

async function dropAudio(
	db: Db,
	dir: string,
	userId: number,
	id: string,
	remove: typeof removeAudio
) {
	try {
		const [row] = await db
			.select({ file: recordings.audioFile })
			.from(recordings)
			.where(and(mine(userId, id), isNotNull(recordings.audioFile)));
		if (!row?.file) return;
		await remove(dir, row.file);
		await db.update(recordings).set({ audioFile: null, levels: null }).where(mine(userId, id));
	} catch (err) {
		// the decision is stored; the transcriber's clean-up removes the file later
		console.warn(`[recordings] audio not removed yet (${(err as { code?: string }).code ?? '?'})`);
	}
}

export type Outcome = 'ok' | 'missing' | 'state';

async function refused(db: Db, userId: number, id: string, done: string): Promise<Outcome> {
	const [row] = await db
		.select({ state: recordings.state })
		.from(recordings)
		.where(mine(userId, id));
	if (!row) return 'missing';
	// pressed twice, or decided in another tab the same way
	return row.state === done ? 'ok' : 'state';
}

/**
 * Keeps the text and lets the audio go, in that order: the text is committed before the file is
 * touched, and a file left behind is found by its state. With `notes`, the job for the worker is
 * committed together with the text.
 */
export async function approve(
	db: Db,
	dir: string,
	userId: number,
	id: string,
	text: string,
	remove = removeAudio,
	notes: { timezone: string | null } | null = null
): Promise<Outcome> {
	if (!UUID.test(id)) return 'missing';
	const now = new Date();
	const approved = await db.transaction(async (tx) => {
		const result = await tx
			.update(recordings)
			.set({
				state: 'approved',
				transcript: text,
				approvedAt: now,
				updatedAt: now,
				errorCode: null
			})
			.where(and(mine(userId, id), eq(recordings.state, 'review')));
		if (!changed(result)) return false;
		if (notes) await tx.insert(noteJobs).values(newJob(id, notes.timezone));
		return true;
	});
	if (!approved) return refused(db, userId, id, 'approved');
	await dropAudio(db, dir, userId, id, remove);
	return 'ok';
}

/** Deletes the text and the audio. What is saved already cannot be discarded here. */
export async function discard(
	db: Db,
	dir: string,
	userId: number,
	id: string,
	remove = removeAudio
): Promise<Outcome> {
	if (!UUID.test(id)) return 'missing';
	const result = await db
		.update(recordings)
		.set({ state: 'discarded', transcript: null, token: null, updatedAt: new Date() })
		.where(
			and(
				mine(userId, id),
				inArray(recordings.state, ['uploaded', 'transcribing', 'review', 'failed'])
			)
		);
	if (!changed(result)) return refused(db, userId, id, 'discarded');
	await dropAudio(db, dir, userId, id, remove);
	return 'ok';
}

/** Puts a failed recording back in the queue. */
export async function retry(db: Db, userId: number, id: string): Promise<Outcome> {
	if (!UUID.test(id)) return 'missing';
	const result = await db
		.update(recordings)
		.set({
			state: 'uploaded',
			attempts: 0,
			errorCode: null,
			leaseUntil: null,
			token: null,
			updatedAt: new Date()
		})
		.where(and(mine(userId, id), eq(recordings.state, 'failed'), isNotNull(recordings.audioFile)));
	if (!changed(result)) return refused(db, userId, id, 'uploaded');
	return 'ok';
}
