/**
 * What is over and done with: questions that have their answer, or failed, and recordings whose
 * text was approved and whose notes are settled. What still waits for the person (a review, notes
 * that failed) or for a worker is not history, and nothing here ever deletes it. Obsidian is never
 * touched. As in recordings/repo.ts, every query filters by the person's id, admins included.
 */
import { and, eq, inArray, lt, sql, type SQL } from 'drizzle-orm';
import { cutoff, type Period } from '../../history.ts';
import { UUID } from '../../recording.ts';
import type { Db } from '../db/index.ts';
import { noText, retried } from '../db/sql.ts';
import { noteJobs, recordings, users } from '../db/schema.ts';
import type { Outcome } from '../recordings/repo.ts';

export const PAGE = 30;
const TITLE_CHARS = 160;
const MAX_WORDS = 5;
/** Deleted in one transaction. The locks must be short: the workers use the same rows. */
const BATCH = 200;

export interface Entry {
	id: string;
	kind: 'question' | 'recording';
	/** When it was asked or recorded. */
	at: Date;
	title: string;
	/** Notes used by the answer, or created from the recording and not undone. */
	notes: number;
	/** Of a question: 'answered', 'nothing' or 'failed'. Of a recording: 'saved' or 'undone'. */
	result: 'answered' | 'nothing' | 'failed' | 'saved' | 'undone';
}

export interface Page {
	entries: Entry[];
	/** For the next page, or null at the end. */
	next: string | null;
}

/** Of `recordings r LEFT JOIN note_jobs j`. */
const settledRecording = sql`r.state = 'approved' AND r.purpose = 'note'
	AND (j.state IS NULL OR j.state IN ('done', 'undone'))`;
/** Not while a note may still be aside, waiting for a second try of an Undo that failed. */
const removableRecording = sql`${settledRecording} AND j.error_code IS NULL`;
const settledQuestion = sql`q.state IN ('done', 'failed')`;

/** The words to look for. Each must be somewhere in the entry. */
export const wordsOf = (find: string) => [
	...new Set(find.toWellFormed().normalize('NFC').split(/\s+/).filter(Boolean).slice(0, MAX_WORDS))
];

/** This collation sees no difference between é and e, nor between A and a. */
const has = (column: SQL, word: string) =>
	sql`${column} COLLATE utf8mb4_0900_ai_ci LIKE ${`%${word.replace(/[\\%_]/g, '\\$&')}%`}`;

const inSources = (word: string) => sql`EXISTS (
	SELECT 1 FROM JSON_TABLE(q.sources, '$[*]' COLUMNS (
		title TEXT CHARACTER SET utf8mb4 PATH '$.title',
		excerpt TEXT CHARACTER SET utf8mb4 PATH '$.excerpt')) s
	WHERE ${has(sql`s.title`, word)} OR ${has(sql`s.excerpt`, word)})`;
const inTitles = (word: string) => sql`EXISTS (
	SELECT 1 FROM notes n WHERE n.recording_id = r.id AND ${has(sql`n.title`, word)})`;

/** Each word somewhere: in one of the columns, or where `more` looks. */
const every = (words: string[], columns: SQL[], more: (word: string) => SQL) =>
	sql.join(
		words.map((word) => {
			const places = [...columns.map((column) => has(column, word)), more(word)];
			return sql`AND (${sql.join(places, sql` OR `)})`;
		}),
		sql` `
	);

const CURSOR = /^(\d{1,13})_([0-9a-f-]{36})$/;

/** Newest first. `after` is the `next` of the page before. */
export async function list(
	db: Db,
	userId: number,
	{ find = '', after = '', size = PAGE }: { find?: string; after?: string; size?: number } = {}
): Promise<Page> {
	const words = wordsOf(find);
	const from = CURSOR.exec(after);
	const at = from && new Date(Number(from[1]));
	const since = (column: SQL, id: SQL) =>
		at ? sql`AND (${column} < ${at} OR (${column} = ${at} AND ${id} < ${from[2]}))` : sql``;
	const [rows] = (await db.execute(sql`
		(SELECT q.id, 'question' kind, q.asked_at at, LEFT(q.text, ${TITLE_CHARS}) title,
			COALESCE(JSON_LENGTH(q.sources), 0) notes,
			IF(q.state = 'failed', 'failed', IF(q.found, 'answered', 'nothing')) result
		FROM questions q
		WHERE q.user_id = ${userId} AND ${settledQuestion}
			${since(sql`q.asked_at`, sql`q.id`)}
			${every(words, [sql`q.text`, sql`q.answer`], inSources)}
		ORDER BY q.asked_at DESC, q.id DESC LIMIT ${size + 1})
		UNION ALL
		(SELECT r.id, 'recording', r.recorded_at,
			COALESCE((SELECT n.title FROM notes n WHERE n.recording_id = r.id
				ORDER BY n.position LIMIT 1), LEFT(r.transcript, ${TITLE_CHARS})),
			(SELECT COUNT(*) FROM notes n WHERE n.recording_id = r.id
				AND n.status IN ('published', 'changed')),
			IF(j.state = 'undone', 'undone', 'saved')
		FROM recordings r LEFT JOIN note_jobs j ON j.recording_id = r.id
		WHERE r.user_id = ${userId} AND ${settledRecording}
			${since(sql`r.recorded_at`, sql`r.id`)}
			${every(words, [sql`r.transcript`], inTitles)}
		ORDER BY r.recorded_at DESC, r.id DESC LIMIT ${size + 1})
		ORDER BY at DESC, id DESC LIMIT ${size + 1}`)) as unknown as [
		(Omit<Entry, 'at'> & { at: string })[]
	];
	const entries = rows.slice(0, size).map((row) => ({
		...row,
		// times come as text from a query like this one, in UTC
		at: new Date(`${row.at.replace(' ', 'T')}Z`),
		notes: Number(row.notes)
	}));
	const last = entries.at(-1);
	return { entries, next: rows.length > size && last ? `${+last.at}_${last.id}` : null };
}

/**
 * An entry's age counts from when it was finished: a late review, late notes or an Undo start it
 * anew. A text that never became notes is the only copy there is. It goes when the person deletes
 * it or everything, and never because of its age.
 */
const older = (column: SQL, before: Date | null) =>
	before ? sql`AND ${column} < ${before}` : sql``;
const answered = sql`COALESCE(q.answered_at, q.updated_at)`;
const olderRecording = (before: Date | null) =>
	before
		? sql`AND j.state IS NOT NULL ${older(sql`GREATEST(r.approved_at, j.updated_at)`, before)}`
		: sql``;

/** How many entries `removeAll` with the same `before` would delete. */
export async function count(db: Db, userId: number, before: Date | null = null): Promise<number> {
	const [[row]] = (await db.execute(sql`
		SELECT (SELECT COUNT(*) FROM questions q
				WHERE q.user_id = ${userId} AND ${settledQuestion} ${older(answered, before)})
			+ (SELECT COUNT(*) FROM recordings r LEFT JOIN note_jobs j ON j.recording_id = r.id
				WHERE r.user_id = ${userId} AND ${removableRecording} ${olderRecording(before)})
			n`)) as unknown as [{ n: number }[]];
	return Number(row.n);
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * Leaves of recordings only what `discarded` keeps: ids, so that a repeated upload cannot bring
 * them back. Their notes stay in Obsidian, and can no longer be undone from here.
 */
async function forget(tx: Tx, ids: string[]) {
	await tx.delete(noteJobs).where(inArray(noteJobs.recordingId, ids));
	await tx
		.update(recordings)
		.set({ state: 'discarded', ...noText, updatedAt: new Date() })
		.where(inArray(recordings.id, ids));
}

const lockSettled = async (tx: Tx, userId: number, more: SQL) => {
	const [rows] = (await tx.execute(sql`
		SELECT r.id FROM recordings r LEFT JOIN note_jobs j ON j.recording_id = r.id
		WHERE r.user_id = ${userId} AND ${removableRecording} ${more}
		LIMIT ${BATCH} FOR UPDATE`)) as unknown as [{ id: string }[]];
	return rows.map((row) => row.id);
};

/** Deletes one recording of the history. One that is not settled stays: 'state'. */
export async function removeRecording(db: Db, userId: number, id: string): Promise<Outcome> {
	if (!UUID.test(id)) return 'missing';
	return retried(() =>
		db.transaction(async (tx) => {
			const ids = await lockSettled(tx, userId, sql`AND r.id = ${id}`);
			if (ids.length) {
				await forget(tx, ids);
				return 'ok';
			}
			const [row] = await tx
				.select({ state: recordings.state })
				.from(recordings)
				.where(and(eq(recordings.userId, userId), eq(recordings.id, id)));
			if (!row) return 'missing';
			// pressed twice
			return row.state === 'discarded' ? 'ok' : 'state';
		})
	);
}

/** Deletes the history, or what of it is older than `before`. Returns how many entries went. */
export async function removeAll(
	db: Db,
	userId: number,
	before: Date | null = null
): Promise<number> {
	let removed = 0;
	for (let more = true; more;) {
		const [result] = (await retried(() =>
			db.execute(sql`
			DELETE q FROM questions q JOIN (
				SELECT q.id FROM questions q
				WHERE q.user_id = ${userId} AND ${settledQuestion} ${older(answered, before)}
				LIMIT ${BATCH}) some ON some.id = q.id
			WHERE ${settledQuestion}`)
		)) as unknown as [{ affectedRows: number }];
		removed += result.affectedRows;
		more = result.affectedRows > 0;
	}
	for (let more = true; more;) {
		const gone = await retried(() =>
			db.transaction(async (tx) => {
				const ids = await lockSettled(tx, userId, olderRecording(before));
				if (ids.length) await forget(tx, ids);
				return ids.length;
			})
		);
		removed += gone;
		more = gone > 0;
	}
	return removed;
}

/**
 * Sets how long history is kept, and deletes at once what is older. `before` is the moment the
 * person was shown the number of entries for: what grew too old since then waits for `expire`.
 */
export async function keepFor(db: Db, userId: number, months: Period, before?: Date) {
	const limit = cutoff(months);
	// a period that got longer saves what is not deleted yet, so this comes first
	await db.update(users).set({ historyMonths: months }).where(eq(users.id, userId));
	if (!limit) return 0;
	return removeAll(db, userId, before && before < limit ? before : limit);
}

/**
 * Deletes what is too old, of everybody. Also spoken questions that never became text: they are in
 * no history, and hold audio.
 */
export async function expire(db: Db, now = new Date()): Promise<number> {
	let removed = 0;
	const people = await db.select({ id: users.id, months: users.historyMonths }).from(users);
	for (const { id, months } of people) {
		const before = cutoff(months as Period, now);
		if (!before) continue;
		removed += await removeAll(db, id, before);
		await db
			.update(recordings)
			.set({ state: 'discarded', updatedAt: new Date() })
			.where(
				and(
					eq(recordings.userId, id),
					eq(recordings.purpose, 'question'),
					eq(recordings.state, 'failed'),
					lt(recordings.updatedAt, before)
				)
			);
	}
	return removed;
}
