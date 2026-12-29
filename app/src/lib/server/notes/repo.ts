/**
 * What a signed-in person can do with the notes of their recordings. As in recordings/repo.ts,
 * every query filters by the person's id, admins included. The web app never touches the vault:
 * it only leaves jobs for the worker. Callers check first that this person owns the vault.
 */
import { and, eq } from 'drizzle-orm';
import { UUID } from '../../recording.ts';
import type { Db } from '../db/index.ts';
import { noteJobs, recordings, users, type NoteRow } from '../db/schema.ts';
import { noText } from '../db/sql.ts';
import type { Outcome } from '../recordings/repo.ts';
import { notesOf } from './queue.ts';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** One approved recording of this person and its job, both locked while `decide` runs. */
async function locked(
	db: Db,
	userId: number,
	id: string,
	decide: (tx: Tx, job: typeof noteJobs.$inferSelect | null) => Promise<Outcome>
): Promise<Outcome> {
	if (!UUID.test(id)) return 'missing';
	return db.transaction(async (tx) => {
		const [recording] = await tx
			.select({ state: recordings.state })
			.from(recordings)
			.where(and(eq(recordings.userId, userId), eq(recordings.id, id)))
			.for('update');
		if (!recording || recording.state === 'discarded') return 'missing';
		if (recording.state !== 'approved') return 'state';
		const [job] = await tx
			.select()
			.from(noteJobs)
			.where(eq(noteJobs.recordingId, id))
			.for('update');
		return decide(tx, job ?? null);
	});
}

export const newJob = (recordingId: string, timezone: string | null) => {
	const at = new Date();
	return { recordingId, timezone, requestedAt: at, updatedAt: at };
};

const again = () => ({
	attempts: 0,
	token: null,
	leaseUntil: null,
	errorCode: null,
	startedAt: null,
	requestedAt: new Date(),
	updatedAt: new Date()
});

/**
 * Asks for notes from a text that has none, or again after a failure. Notes already planned stay:
 * the worker goes on with them instead of writing new ones.
 */
export const createNotes = (db: Db, userId: number, id: string, timezone: string | null) =>
	locked(db, userId, id, async (tx, job) => {
		if (!job) {
			await tx.insert(noteJobs).values(newJob(id, timezone));
			return 'ok';
		}
		if (job.state === 'queued' || job.state === 'writing') return 'ok';
		if (job.state !== 'failed') return 'state';
		await tx
			.update(noteJobs)
			.set({ ...again(), state: 'queued' })
			.where(eq(noteJobs.recordingId, id));
		return 'ok';
	});

export const undoNotes = (db: Db, userId: number, id: string) =>
	locked(db, userId, id, async (tx, job) => {
		if (job?.state === 'undoing' || job?.state === 'undone') return 'ok';
		if (job?.state !== 'done') return 'state';
		await tx
			.update(noteJobs)
			.set({ ...again(), state: 'undoing' })
			.where(eq(noteJobs.recordingId, id));
		return 'ok';
	});

/** Nothing of this job is in the vault, or could be. */
const nothingLeft = async (tx: Tx, job: typeof noteJobs.$inferSelect) =>
	job.state === 'undone' ||
	(job.state === 'failed' && !(await notesOf(tx as unknown as Db, job.recordingId)).length);

/** Puts the text back up for review. The audio is gone; the text is all there is. */
export const editText = (db: Db, userId: number, id: string) =>
	locked(db, userId, id, async (tx, job) => {
		if (!job || !(await nothingLeft(tx, job))) return 'state';
		await tx.delete(noteJobs).where(eq(noteJobs.recordingId, id));
		await tx
			.update(recordings)
			.set({ state: 'review', approvedAt: null, errorCode: null, updatedAt: new Date() })
			.where(eq(recordings.id, id));
		return 'ok';
	});

/** Deletes an approved text whose notes were undone. */
export const discardText = (db: Db, userId: number, id: string) =>
	locked(db, userId, id, async (tx, job) => {
		if (!job || !(await nothingLeft(tx, job))) return 'state';
		await tx.delete(noteJobs).where(eq(noteJobs.recordingId, id));
		await tx
			.update(recordings)
			.set({ state: 'discarded', ...noText, updatedAt: new Date() })
			.where(eq(recordings.id, id));
		return 'ok';
	});

/** A list from `parseEditable`; an empty one is stored as none. */
export async function setEditableFolders(db: Db, userId: number, folders: string[]) {
	await db
		.update(users)
		.set({ editableFolders: folders.length ? JSON.stringify(folders) : null })
		.where(eq(users.id, userId));
}

export interface Notes {
	job: typeof noteJobs.$inferSelect;
	notes: NoteRow[];
}

export async function getNotes(db: Db, userId: number, id: string): Promise<Notes | null> {
	if (!UUID.test(id)) return null;
	const [row] = await db
		.select({ job: noteJobs })
		.from(noteJobs)
		.innerJoin(recordings, eq(recordings.id, noteJobs.recordingId))
		.where(and(eq(recordings.userId, userId), eq(recordings.id, id)));
	return row ? { job: row.job, notes: await notesOf(db, id) } : null;
}
