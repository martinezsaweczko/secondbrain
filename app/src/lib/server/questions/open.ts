/**
 * The questions of one person that are not over: on their way to an answer, or recorded and never
 * turned into text. What has its answer, or failed to get one, is in the history.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db } from '../db/index.ts';
import { questions, recordings } from '../db/schema.ts';

const TITLE_CHARS = 160;

/** Newest first. There are never many: both queues limit what one person has in them. */
export async function listOpen(db: Db, userId: number) {
	const [asked, spoken] = await Promise.all([
		db
			.select({
				id: questions.id,
				state: questions.state,
				at: questions.askedAt,
				text: sql<string>`left(${questions.text}, ${TITLE_CHARS})`,
				errorCode: questions.errorCode
			})
			.from(questions)
			.where(and(eq(questions.userId, userId), inArray(questions.state, ['queued', 'answering']))),
		db
			.select({
				id: recordings.id,
				state: recordings.state,
				at: recordings.recordedAt,
				seconds: recordings.seconds,
				errorCode: recordings.errorCode
			})
			.from(recordings)
			.where(
				and(
					eq(recordings.userId, userId),
					eq(recordings.purpose, 'question'),
					inArray(recordings.state, ['uploaded', 'transcribing', 'failed'])
				)
			)
	]);
	// one that became text between the two looks is in the first or in the second, or in both
	const texts = new Set(asked.map((q) => q.id));
	return [
		...asked.map((q) => ({ ...q, seconds: 0 })),
		...spoken.filter((r) => !texts.has(r.id)).map((r) => ({ ...r, text: null }))
	]
		.sort((a, b) => +b.at - +a.at)
		.map((q) => ({
			...q,
			state: q.state as 'queued' | 'answering' | 'uploaded' | 'transcribing' | 'failed',
			at: q.at.toISOString()
		}));
}
export type OpenQuestion = Awaited<ReturnType<typeof listOpen>>[number];
