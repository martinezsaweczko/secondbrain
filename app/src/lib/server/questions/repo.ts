/**
 * What a signed-in person can do with their questions. As in recordings/repo.ts, every query
 * filters by the person's id, admins included. Callers check first that this person owns the vault.
 */
import { randomUUID } from 'node:crypto';
import { and, count, eq, inArray } from 'drizzle-orm';
import { UUID } from '../../recording.ts';
import type { Db } from '../db/index.ts';
import { questions, recordings, users, type QuestionRow, type RecordingRow } from '../db/schema.ts';
import { noText } from '../db/sql.ts';
import { MAX_QUESTION } from '../recordings/queue.ts';
import type { Outcome } from '../recordings/repo.ts';

/** Questions of one person that have no answer yet. */
export const MAX_OPEN = 10;

/** The text as it is stored, or null when there is none. */
export function questionText(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	return [...value.toWellFormed().trim()].slice(0, MAX_QUESTION).join('') || null;
}

/** 'too-many' when the person has too many open ones. */
export async function ask(
	db: Db,
	userId: number,
	text: string,
	timezone: string | null
): Promise<{ id: string } | 'too-many'> {
	return db.transaction(async (tx) => {
		// the person's row, locked: their questions take turns, so that the count holds
		await tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).for('update');
		const [{ open }] = await tx
			.select({ open: count() })
			.from(questions)
			.where(and(eq(questions.userId, userId), inArray(questions.state, ['queued', 'answering'])));
		if (open >= MAX_OPEN) return 'too-many';
		const id = randomUUID();
		const at = new Date();
		await tx.insert(questions).values({ id, userId, text, timezone, askedAt: at, updatedAt: at });
		return { id };
	});
}

/** A recording that waits for review was meant as a question: "Ask this instead". */
export async function askInstead(
	db: Db,
	userId: number,
	id: string,
	text: string,
	timezone: string | null
): Promise<Outcome> {
	if (!UUID.test(id)) return 'missing';
	return db.transaction(async (tx) => {
		const [row] = await tx
			.select({ state: recordings.state })
			.from(recordings)
			.where(and(eq(recordings.userId, userId), eq(recordings.id, id)))
			.for('update');
		if (!row) return 'missing';
		if (row.state !== 'review') {
			// pressed twice
			const [asked] = await tx
				.select({ id: questions.id })
				.from(questions)
				.where(and(eq(questions.userId, userId), eq(questions.id, id)));
			return asked ? 'ok' : 'state';
		}
		const at = new Date();
		// the transcriber's clean-up removes the audio of what is discarded
		await tx
			.update(recordings)
			.set({ state: 'discarded', ...noText, updatedAt: at })
			.where(eq(recordings.id, id));
		await tx.insert(questions).values({ id, userId, text, timezone, askedAt: at, updatedAt: at });
		return 'ok';
	});
}

/** The question, or its recording while that is not text yet. */
export async function get(
	db: Db,
	userId: number,
	id: string
): Promise<{ question: QuestionRow } | { recording: RecordingRow } | null> {
	if (!UUID.test(id)) return null;
	const mine = async () =>
		(
			await db
				.select()
				.from(questions)
				.where(and(eq(questions.userId, userId), eq(questions.id, id)))
		)[0];
	const question = await mine();
	if (question) return { question };
	const [recording] = await db
		.select()
		.from(recordings)
		.where(
			and(eq(recordings.userId, userId), eq(recordings.id, id), eq(recordings.purpose, 'question'))
		);
	if (recording && recording.state !== 'discarded') return { recording };
	// it became text between the two looks
	const late = recording && (await mine());
	return late ? { question: late } : null;
}

/** Tries a failed one again. */
export async function askAgain(db: Db, userId: number, id: string): Promise<Outcome> {
	if (!UUID.test(id)) return 'missing';
	const where = and(eq(questions.userId, userId), eq(questions.id, id));
	const [result] = await db
		.update(questions)
		.set({
			state: 'queued',
			attempts: 0,
			errorCode: null,
			leaseUntil: null,
			token: null,
			updatedAt: new Date()
		})
		.where(and(where, eq(questions.state, 'failed')));
	if (result.affectedRows) return 'ok';
	const [row] = await db.select({ state: questions.state }).from(questions).where(where);
	if (!row) return 'missing';
	return row.state === 'done' ? 'state' : 'ok';
}

/** Deletes it whatever its state: a worker that is answering finds its writes ignored. */
export async function remove(db: Db, userId: number, id: string): Promise<Outcome> {
	if (!UUID.test(id)) return 'missing';
	const [result] = await db
		.delete(questions)
		.where(and(eq(questions.userId, userId), eq(questions.id, id)));
	return result.affectedRows ? 'ok' : 'missing';
}
