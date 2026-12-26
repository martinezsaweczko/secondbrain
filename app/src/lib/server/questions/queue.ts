/**
 * The questions queue, with the same leases as the others: one UPDATE claims a question with a
 * token, and every later write is guarded by it. The worker answers from its copy of the vault and
 * writes the answer here as it grows; the page reads it from here.
 */
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/index.ts';
import { questions, type Source } from '../db/schema.ts';
import { affected, fromNow, now, retried } from '../db/sql.ts';
import type { DailyLimit } from '../notes/queue.ts';

/** Someone is waiting: try once more, soon, and then say so. */
export const MAX_ATTEMPTS = 2;
export const LEASE_SECONDS = 45;
const RETRY_SECONDS = 2;

export interface QuestionJob {
	id: string;
	token: string;
	attempts: number;
	text: string;
	askedAt: Date;
	timezone: string | null;
}

export interface Answer {
	/** Markdown. `[1]` points at the first source. */
	answer: string;
	/** False: the vault has no answer, and `answer` says what was looked for. */
	found: boolean;
	sources: Source[];
}

const held = (job: QuestionJob) => sql`q.id = ${job.id} AND q.token = ${job.token}
	AND q.state = 'answering' AND q.lease_until > UTC_TIMESTAMP(3)`;

/** Takes the oldest question of the vault's owner, and of nobody else. */
export async function claim(
	db: Db,
	owner: string | null,
	leaseSeconds = LEASE_SECONDS
): Promise<QuestionJob | null> {
	if (!owner) return null;
	const token = randomUUID();
	const eligible = sql`q.state IN ('queued', 'answering') AND q.attempts < ${MAX_ATTEMPTS}
		AND (q.lease_until IS NULL OR q.lease_until <= UTC_TIMESTAMP(3))
		AND u.status = 'approved' AND u.email = ${owner}`;
	const from = sql`questions q JOIN users u ON u.id = q.user_id`;
	for (;;) {
		const [found] = (await db.execute(
			sql`SELECT q.id FROM ${from} WHERE ${eligible} ORDER BY q.asked_at LIMIT 1`
		)) as unknown as [{ id: string }[]];
		if (!found[0]) return null;
		const result = await db.execute(sql`
			UPDATE ${from}
			SET q.state = 'answering', q.token = ${token}, q.attempts = q.attempts + 1,
			    q.lease_until = ${fromNow(leaseSeconds)}, q.error_code = NULL, q.answer = NULL,
			    q.started_at = ${now}, q.updated_at = ${now}
			WHERE q.id = ${found[0].id} AND ${eligible}`);
		// else another worker took it in between: look again
		if (affected(result) > 0) break;
	}
	const [row] = await db
		.select({
			id: questions.id,
			attempts: questions.attempts,
			text: questions.text,
			askedAt: questions.askedAt,
			timezone: questions.timezone
		})
		.from(questions)
		.where(eq(questions.token, token));
	return row ? { ...row, token } : null;
}

const write = async (db: Db, job: QuestionJob, set: ReturnType<typeof sql>) =>
	affected(await db.execute(sql`UPDATE questions q SET ${set} WHERE ${held(job)}`)) > 0;

/** False when the question is no longer this worker's: taken over, or deleted. */
export const renew = (db: Db, job: QuestionJob, leaseSeconds = LEASE_SECONDS) =>
	write(db, job, sql`q.lease_until = ${fromNow(leaseSeconds)}`);

/** What there is of the answer so far. False when the question is no longer ours. */
export const progress = (db: Db, job: QuestionJob, answer: string) =>
	write(db, job, sql`q.answer = ${answer}, q.updated_at = ${now}`);

export const complete = (db: Db, job: QuestionJob, { answer, found, sources }: Answer) =>
	write(
		db,
		job,
		sql`q.state = 'done', q.answer = ${answer}, q.found = ${found},
			q.sources = ${JSON.stringify(sources)}, q.error_code = NULL, q.token = NULL,
			q.lease_until = NULL, q.answered_at = ${now}, q.updated_at = ${now}`
	);

/** The attempt failed. `permanent`: trying again by itself cannot help. */
export function fail(db: Db, job: QuestionJob, error: string, permanent = false) {
	const over = permanent || job.attempts >= MAX_ATTEMPTS;
	return write(
		db,
		job,
		sql`q.state = ${over ? 'failed' : 'queued'}, q.error_code = ${error}, q.answer = NULL,
			q.token = NULL, q.lease_until = ${over ? null : fromNow(RETRY_SECONDS)}, q.updated_at = ${now}`
	);
}

/** Gives it back without counting the attempt: the worker is stopping. */
export const release = (db: Db, job: QuestionJob) =>
	write(
		db,
		job,
		sql`q.state = 'queued', q.attempts = greatest(q.attempts - 1, 0), q.answer = NULL,
			q.token = NULL, q.lease_until = NULL, q.updated_at = ${now}`
	);

/** Questions whose attempts are spent and whose lease ran out (the worker died every time). */
export async function closeExhausted(db: Db) {
	await db.execute(sql`
		UPDATE questions
		SET state = 'failed', error_code = COALESCE(error_code, 'stopped'), answer = NULL,
		    token = NULL, lease_until = NULL, updated_at = ${now}
		WHERE state IN ('queued', 'answering') AND attempts >= ${MAX_ATTEMPTS}
		  AND (lease_until IS NULL OR lease_until <= UTC_TIMESTAMP(3))`);
}

/**
 * Records a run before it starts, as for the notes, under limits of its own: many questions must
 * not keep notes from being written. End it with `endRun` of notes/queue.ts.
 */
export async function startRun(
	db: Db,
	job: QuestionJob,
	model: string,
	limit: DailyLimit
): Promise<number | 'limit' | 'lost'> {
	const recent = sql`FROM (SELECT cost_usd FROM note_runs
		WHERE kind = 'ask' AND created_at > TIMESTAMPADD(HOUR, -24, UTC_TIMESTAMP(3))) recent`;
	// the notes and the questions start runs at the same time
	const result = (await retried(() =>
		db.execute(sql`
		INSERT INTO note_runs (kind, question_id, model, outcome, duration_ms, created_at)
		SELECT 'ask', q.id, ${model}, 'started', 0, ${now} FROM questions q
		WHERE ${held(job)}
		  AND (SELECT COUNT(*) ${recent}) < ${limit.runs}
		  AND (SELECT COALESCE(SUM(COALESCE(cost_usd, ${limit.runCostUsd})), 0) ${recent})
		      + ${limit.runCostUsd} <= ${limit.costUsd}`)
	)) as unknown as [{ affectedRows: number; insertId: number }];
	if (affected(result) > 0) return result[0].insertId;
	return (await renew(db, job)) ? 'limit' : 'lost';
}
