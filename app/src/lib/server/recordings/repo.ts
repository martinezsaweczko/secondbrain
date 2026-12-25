/**
 * What a signed-in person can do with their recordings. Every query here takes the person's id
 * and filters by it, admins included: someone else's recording does not exist.
 */
import { randomUUID } from 'node:crypto';
import { and, desc, eq, gt, inArray, isNotNull, ne, or, sql } from 'drizzle-orm';
import { MAX_AUDIO_BYTES, UUID } from '../../recording.ts';
import type { Db } from '../db/index.ts';
import { recordings, type RecordingRow } from '../db/schema.ts';
import { receive, removeAudio } from './files.ts';

/** How far back "Saved today" and the phone's clean-up look. The phone knows what today is. */
const RECENT_MS = 48 * 3600_000;
const KNOWN_MS = 30 * 24 * 3600_000;
const TITLE_CHARS = 160;

const mine = (userId: number, id: string) =>
	and(eq(recordings.userId, userId), eq(recordings.id, id));

const changed = (result: unknown) => (result as [{ affectedRows: number }])[0].affectedRows > 0;

export interface Upload {
	clientId: string;
	seconds: number;
	levels: string;
	recordedAt: Date;
	body: ReadableStream<Uint8Array>;
}

async function byClientId(db: Db, userId: number, clientId: string) {
	const [row] = await db
		.select({ id: recordings.id, audioFile: recordings.audioFile })
		.from(recordings)
		.where(and(eq(recordings.userId, userId), eq(recordings.clientId, clientId)));
	return row;
}

/** Stores an upload once: sent again, it answers with the recording it already made. */
export async function store(db: Db, dir: string, userId: number, upload: Upload): Promise<string> {
	const known = await byClientId(db, userId, upload.clientId);
	if (known) return known.id;

	// named after the client's random id, so a retry after a crash writes over the same file
	const pending = await receive(dir, userId, upload.clientId, upload.body, MAX_AUDIO_BYTES);
	const id = randomUUID();
	try {
		await pending.keep();
		const now = new Date();
		await db.insert(recordings).values({
			id,
			userId,
			clientId: upload.clientId,
			audioFile: pending.file,
			levels: upload.levels,
			seconds: upload.seconds,
			recordedAt: upload.recordedAt,
			createdAt: now,
			updatedAt: now
		});
		return id;
	} catch (err) {
		await pending.drop();
		// the same upload arrived twice at once, and the other one got there first
		const first = await byClientId(db, userId, upload.clientId);
		if (!first) throw err;
		// it is already approved or discarded: the file just written again must not stay
		if (first.audioFile !== pending.file) await removeAudio(dir, pending.file);
		return first.id;
	}
}

export async function list(db: Db, userId: number) {
	const rows = await db
		.select({
			id: recordings.id,
			state: recordings.state,
			seconds: recordings.seconds,
			recordedAt: recordings.recordedAt,
			approvedAt: recordings.approvedAt,
			errorCode: recordings.errorCode,
			title: sql<string | null>`left(${recordings.transcript}, ${TITLE_CHARS})`,
			language: recordings.language
		})
		.from(recordings)
		.where(
			and(
				eq(recordings.userId, userId),
				or(
					inArray(recordings.state, ['uploaded', 'transcribing', 'review', 'failed']),
					and(
						eq(recordings.state, 'approved'),
						gt(recordings.approvedAt, new Date(Date.now() - RECENT_MS))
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
 * touched, and a file left behind is found by its state.
 */
export async function approve(
	db: Db,
	dir: string,
	userId: number,
	id: string,
	text: string,
	remove = removeAudio
): Promise<Outcome> {
	if (!UUID.test(id)) return 'missing';
	const now = new Date();
	const result = await db
		.update(recordings)
		.set({ state: 'approved', transcript: text, approvedAt: now, updatedAt: now, errorCode: null })
		.where(and(mine(userId, id), eq(recordings.state, 'review')));
	if (!changed(result)) return refused(db, userId, id, 'approved');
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
