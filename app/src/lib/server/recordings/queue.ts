/**
 * The transcription queue, after mentorium-AI's generation queue: one UPDATE claims a job with a
 * unique token and a lease, and every later write is guarded by both. A worker that died leaves a
 * lease that runs out; a worker that comes back late finds its write ignored.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNotNull, sql, type SQL } from 'drizzle-orm';
import { fitTranscript } from '../../recording.ts';
import { knownModel, type SpeechModel } from '../../speech.ts';
import type { Db } from '../db/index.ts';
import { questions, recordings, users, type Purpose } from '../db/schema.ts';
import { affected, fromNow, noText, now } from '../db/sql.ts';
import { removeAudio, sweepOrphans, sweepParts } from './files.ts';

export const MAX_ATTEMPTS = 3;
export const LEASE_SECONDS = 90;
/**
 * A file waits only seconds for its row. A whole day leaves time to notice a wrong or restored
 * database before audio it does not know is moved to the trash.
 */
export const ORPHAN_AGE_MS = 24 * 3600_000;
export const retryDelaySeconds = (attempts: number) => (attempts <= 1 ? 30 : 120);

export interface Job {
	id: string;
	token: string;
	audioFile: string;
	seconds: number;
	attempts: number;
	purpose: Purpose;
	/** What to transcribe it with. */
	model: SpeechModel;
}

/** Only the holder of a live lease may write. */
const held = (job: Job) =>
	and(
		eq(recordings.id, job.id),
		eq(recordings.token, job.token),
		eq(recordings.state, 'transcribing'),
		sql`${recordings.leaseUntil} > UTC_TIMESTAMP(3)`
	);

/**
 * Takes the next job, people taking turns: whoever was served longest ago goes first, and each
 * person's recordings go oldest first. So one long backlog holds nobody else up. Questions go
 * before all of them: someone is looking at the screen.
 */
export async function claim(db: Db, leaseSeconds = LEASE_SECONDS): Promise<Job | null> {
	const token = randomUUID();
	// `review` and later are never claimed; 'transcribing' only once its lease has run out
	const eligible = sql`state IN ('uploaded', 'transcribing') AND attempts < ${MAX_ATTEMPTS}
		AND (lease_until IS NULL OR lease_until <= UTC_TIMESTAMP(3))`;
	for (;;) {
		const [found] = (await db.execute(sql`
			SELECT r.id FROM (SELECT id, user_id, created_at, purpose FROM recordings WHERE ${eligible}) r
			LEFT JOIN (SELECT user_id, MAX(started_at) AS served FROM recordings GROUP BY user_id) s
				ON s.user_id = r.user_id
			ORDER BY r.purpose = 'question' DESC, s.served, r.created_at
			LIMIT 1`)) as unknown as [{ id: string }[]];
		if (!found[0]) return null;
		const result = await db.execute(sql`
			UPDATE recordings
			SET state = 'transcribing', token = ${token}, attempts = attempts + 1,
			    lease_until = TIMESTAMPADD(SECOND, ${leaseSeconds}, UTC_TIMESTAMP(3)),
			    error_code = NULL, started_at = UTC_TIMESTAMP(3), updated_at = UTC_TIMESTAMP(3)
			WHERE id = ${found[0].id} AND ${eligible}`);
		// else another worker took it in between: look again
		if (affected(result) > 0) break;
	}
	const [row] = await db
		.select({
			id: recordings.id,
			audioFile: recordings.audioFile,
			seconds: recordings.seconds,
			attempts: recordings.attempts,
			purpose: recordings.purpose,
			wanted: recordings.wantedModel,
			usual: users.speechModel
		})
		.from(recordings)
		.innerJoin(users, eq(users.id, recordings.userId))
		.where(eq(recordings.token, token));
	if (!row) return null;
	const { wanted, usual, audioFile, ...rest } = row;
	return { ...rest, token, audioFile: audioFile ?? '', model: knownModel(wanted ?? usual) };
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

/**
 * "Transcribe again" came to nothing: back to the review with the text from before. In SQL as
 * text, because the order counts here: MySQL sets one column after the other.
 */
export async function backToEarlier(
	db: Db,
	where: SQL | undefined,
	errorCode: SQL | string | null
): Promise<boolean> {
	const result = await db.execute(sql`
		UPDATE recordings
		SET error_code = ${errorCode}, state = 'review',
		    transcript = previous_transcript, heard_by = previous_by,
		    previous_transcript = NULL, previous_by = NULL, wanted_model = NULL, token = NULL, lease_until = NULL,
		    updated_at = UTC_TIMESTAMP(3)
		WHERE previous_transcript IS NOT NULL AND ${where}`);
	return affected(result) > 0;
}

/** Why a text is empty, when nobody emptied it. */
const orNoSpeech = (code: string | null) => sql`IF(previous_transcript = '', 'no-speech', ${code})`;

/** The person wants their earlier text back before the new one is there. */
export const keepEarlier = (db: Db, mine: SQL | undefined) =>
	backToEarlier(
		db,
		and(mine, inArray(recordings.state, ['uploaded', 'transcribing'])),
		orNoSpeech(null)
	);

/** In characters. What is longer was meant as a note. */
export const MAX_QUESTION = 4000;

/** The spoken question is text now: it leaves the recordings and waits for the worker. */
async function completeQuestion(
	db: Db,
	job: Job,
	text: string,
	took: { seconds: number; transcribeMs: number | null; heardBy: SpeechModel | null }
): Promise<boolean> {
	return db.transaction(async (tx) => {
		const [mine] = await tx.select().from(recordings).where(held(job)).for('update');
		if (!mine) return false;
		// the audio goes with the next clean-up, which looks for what is discarded
		await tx
			.update(recordings)
			.set({
				...took,
				state: 'discarded',
				errorCode: null,
				token: null,
				leaseUntil: null,
				updatedAt: now
			})
			.where(eq(recordings.id, job.id));
		await tx.insert(questions).values({
			id: mine.id,
			userId: mine.userId,
			text,
			timezone: mine.timezone,
			askedAt: mine.recordedAt,
			updatedAt: new Date()
		});
		return true;
	});
}

export async function complete(
	db: Db,
	job: Job,
	heard: { text: string; language: string | null; seconds: number; model?: SpeechModel | null },
	tookMs: number | null = null
): Promise<boolean> {
	const { text, cut } = fitTranscript(heard.text);
	const heardBy = heard.model ?? null;
	if (job.purpose === 'question') {
		const question = text.trim();
		if (!question) {
			await fail(db, job, 'no-speech', true);
			return false;
		}
		if ([...question].length <= MAX_QUESTION) {
			const seconds = heard.seconds || job.seconds;
			return completeQuestion(db, job, question, { seconds, transcribeMs: tookMs, heardBy });
		}
		// too much to throw any of it away: the person decides at the review
	}
	if (!text && (await backToEarlier(db, held(job), orNoSpeech('again-silent')))) return true;
	const result = await db
		.update(recordings)
		.set({
			state: 'review',
			purpose: 'note',
			transcript: text,
			// not every model tells; it is the same recording, so what is known stays true
			language: heard.language ?? sql`${recordings.language}`,
			heardBy,
			wantedModel: null,
			seconds: heard.seconds || job.seconds,
			transcribeMs: tookMs,
			errorCode: cut ? 'cut' : text ? null : 'no-speech',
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
	if (over && (await backToEarlier(db, held(job), errorCode))) return;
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
	// also one that a transcriber older than "Transcribe again" gave up, during an update
	await backToEarlier(
		db,
		sql`state IN ('uploaded', 'transcribing', 'failed') AND (state = 'failed' OR (
			attempts >= ${MAX_ATTEMPTS} AND (lease_until IS NULL OR lease_until <= UTC_TIMESTAMP(3))))`,
		sql`COALESCE(error_code, 'stopped')`
	);
	await db.execute(sql`
		UPDATE recordings
		SET state = 'failed', error_code = COALESCE(error_code, 'stopped'), token = NULL,
		    lease_until = NULL, updated_at = UTC_TIMESTAMP(3)
		WHERE state IN ('uploaded', 'transcribing') AND attempts >= ${MAX_ATTEMPTS}
		  AND (lease_until IS NULL OR lease_until <= UTC_TIMESTAMP(3))`);
}

/**
 * A transcriber older than the questions leaves them for review, where nobody sees them. During an
 * update it can run beside a web app that already takes questions.
 */
async function adoptQuestions(db: Db) {
	const lost = and(eq(recordings.purpose, 'question'), eq(recordings.state, 'review'));
	for (const { id } of await db.select({ id: recordings.id }).from(recordings).where(lost)) {
		await db.transaction(async (tx) => {
			const [row] = await tx
				.select()
				.from(recordings)
				.where(and(eq(recordings.id, id), lost))
				.for('update');
			if (!row) return;
			const text = row.transcript?.trim() ?? '';
			const asked = text && [...text].length <= MAX_QUESTION;
			await tx
				.update(recordings)
				.set(asked ? { state: 'discarded', ...noText } : { purpose: 'note' })
				.where(eq(recordings.id, id));
			if (!asked) return;
			await tx.insert(questions).values({
				id,
				userId: row.userId,
				text,
				timezone: row.timezone,
				askedAt: row.recordedAt,
				updatedAt: new Date()
			});
		});
	}
}

/**
 * Removes what a crash left behind: audio of recordings already saved or discarded, and half
 * uploads. Recordings waiting for review, or in any other state, are never touched.
 */
export async function cleanUp(db: Db, dir: string) {
	await adoptQuestions(db);
	// left by a web app older than "Transcribe again" that approved or discarded, during an update
	const over = inArray(recordings.state, ['approved', 'discarded']);
	const left = await db
		.select({ id: recordings.id })
		.from(recordings)
		.where(and(over, isNotNull(recordings.previousTranscript)));
	for (const { id } of left) {
		await db
			.update(recordings)
			.set({ previousTranscript: null, previousBy: null })
			.where(and(over, eq(recordings.id, id)));
	}
	const rows = await db
		.select({ id: recordings.id, file: recordings.audioFile })
		.from(recordings)
		.where(and(over, isNotNull(recordings.audioFile)))
		.limit(100);
	for (const row of rows) {
		await removeAudio(dir, row.file!);
		await db
			.update(recordings)
			.set({ audioFile: null, levels: null })
			.where(eq(recordings.id, row.id));
	}
	await sweepParts(dir, 3600_000);
	await sweepOrphans(dir, ORPHAN_AGE_MS, async (files) => {
		const used = await db
			.select({ file: recordings.audioFile })
			.from(recordings)
			.where(inArray(recordings.audioFile, files));
		return used.map((row) => row.file!);
	});
}
