/**
 * What Prometheus sees: counts, durations, states and cost. Never a text, title, file name, folder,
 * email or id. Read from the database, so the numbers survive a restart. Sums cover the last 24
 * hours and are gauges, because rows can be deleted.
 */
import { sql } from 'drizzle-orm';
import type { Db } from '../db/index.ts';
import { NOTE_JOB_STATES, NOTE_STATUSES, QUESTION_STATES, RECORDING_STATES } from '../db/schema.ts';
import { PROBLEMS, STATES, type SyncStatus } from '../sync/client.ts';

type Labels = Record<string, string>;
type Sample = [value: number | string | null, labels?: Labels];

/** One metric in the Prometheus text format. Without a value there is no line. */
function metric(name: string, help: string, samples: Sample[]): string {
	const lines = samples
		.filter(([value]) => value !== null && Number.isFinite(Number(value)))
		.map(([value, labels = {}]) => {
			const inner = Object.entries(labels)
				.map(([key, text]) => `${key}="${text.replace(/[^\w.:-]/g, '_')}"`)
				.join(',');
			return `secondbrain_${name}${inner && `{${inner}}`} ${Number(value)}`;
		});
	if (!lines.length) return '';
	return `# HELP secondbrain_${name} ${help}\n# TYPE secondbrain_${name} gauge\n${lines.join('\n')}\n`;
}

type Row = Record<string, string | number | null>;

/** Every known value, also those nobody has now: a line that vanishes is hard to tell from 0. */
const byKey = (rows: Row[], label: string, known: readonly string[]): Sample[] => {
	const found = new Map(rows.map((row) => [String(row.k), row.n]));
	return [...new Set([...known, ...found.keys()])].map((key) => [
		found.get(key) ?? 0,
		{ [label]: key }
	]);
};

const LAST_DAY = sql`TIMESTAMPADD(HOUR, -24, UTC_TIMESTAMP(3))`;

export async function databaseMetrics(db: Db): Promise<string> {
	const rows = async (query: ReturnType<typeof sql>) =>
		((await db.execute(query)) as unknown as [Row[]])[0];
	// one after another: a scrape must not take the pool's connections from people
	const recordings = await rows(sql`SELECT state k, COUNT(*) n FROM recordings GROUP BY state`);
	const jobs = await rows(sql`SELECT state k, COUNT(*) n FROM note_jobs GROUP BY state`);
	const questions = await rows(sql`SELECT state k, COUNT(*) n FROM questions GROUP BY state`);
	const notes = await rows(sql`SELECT status k, COUNT(*) n FROM notes GROUP BY status`);
	// "Transcribe again" can come days after the upload: it waits since its last change
	const [waiting] = await rows(sql`SELECT
		(SELECT COALESCE(TIMESTAMPDIFF(SECOND,
				MIN(IF(previous_transcript IS NULL, created_at, updated_at)), UTC_TIMESTAMP(3)), 0)
			FROM recordings WHERE state IN ('uploaded', 'transcribing')) transcribe,
		(SELECT COALESCE(TIMESTAMPDIFF(SECOND, MIN(requested_at), UTC_TIMESTAMP(3)), 0)
			FROM note_jobs WHERE state IN ('queued', 'writing')) notes,
		(SELECT COALESCE(TIMESTAMPDIFF(SECOND, MIN(asked_at), UTC_TIMESTAMP(3)), 0)
			FROM questions WHERE state IN ('queued', 'answering')) ask`);
	const failed = await rows(sql`
		SELECT 'transcribe' step, COALESCE(error_code, 'unknown') reason, COUNT(*) n
			FROM recordings WHERE state = 'failed' GROUP BY reason
		UNION ALL
		SELECT 'notes', COALESCE(error_code, 'unknown') reason, COUNT(*)
			FROM note_jobs WHERE state = 'failed' GROUP BY reason
		UNION ALL
		SELECT 'ask', COALESCE(error_code, 'unknown') reason, COUNT(*)
			FROM questions WHERE state = 'failed' AND updated_at > ${LAST_DAY} GROUP BY reason`);
	const [heard] = await rows(sql`
		SELECT COUNT(*) n, COALESCE(SUM(seconds), 0) audio, COALESCE(SUM(transcribe_ms), 0) / 1000 took
		FROM recordings WHERE transcribe_ms IS NOT NULL AND started_at > ${LAST_DAY}`);
	const [last] = await rows(sql`
		SELECT seconds audio, transcribe_ms / 1000 took FROM recordings
		WHERE transcribe_ms IS NOT NULL ORDER BY started_at DESC LIMIT 1`);
	const runs = await rows(sql`
		SELECT outcome k, COUNT(*) n FROM note_runs
		WHERE kind = 'notes' AND created_at > ${LAST_DAY} GROUP BY outcome`);
	const [claude] = await rows(sql`
		SELECT COALESCE(SUM(cost_usd), 0) cost, COALESCE(SUM(input_tokens), 0) input,
			COALESCE(SUM(output_tokens), 0) output, COALESCE(SUM(cache_read_tokens), 0) cache_read,
			COALESCE(SUM(cache_write_tokens), 0) cache_write
		FROM note_runs WHERE kind = 'notes' AND created_at > ${LAST_DAY}`);
	const [asked] = await rows(sql`
		SELECT COUNT(*) n, COALESCE(SUM(cost_usd), 0) cost
		FROM note_runs WHERE kind = 'ask' AND created_at > ${LAST_DAY}`);
	const [answered] = await rows(sql`
		SELECT TIMESTAMPDIFF(MICROSECOND, asked_at, answered_at) / 1000000 took
		FROM questions WHERE state = 'done' ORDER BY answered_at DESC LIMIT 1`);
	const [lastRun] = await rows(sql`
		SELECT duration_ms / 1000 took FROM note_runs WHERE kind = 'notes' AND outcome = 'ok' ORDER BY id DESC LIMIT 1`);

	return [
		metric('recordings', 'Recordings by state.', byKey(recordings, 'state', RECORDING_STATES)),
		metric('note_jobs', 'Texts on their way to notes, by state.', [
			...byKey(jobs, 'state', NOTE_JOB_STATES)
		]),
		metric('questions', 'Questions by state.', byKey(questions, 'state', QUESTION_STATES)),
		metric('notes', 'Notes by what became of them.', byKey(notes, 'status', NOTE_STATUSES)),
		metric('oldest_waiting_seconds', 'Age of the oldest one that waits or is being worked on.', [
			[waiting.transcribe, { step: 'transcribe' }],
			[waiting.notes, { step: 'notes' }],
			[waiting.ask, { step: 'ask' }]
		]),
		metric(
			'failed',
			'What failed and still is, by reason.',
			failed.map((row) => [row.n, { step: String(row.step), reason: String(row.reason) }])
		),
		metric('transcriptions_24h', 'Transcriptions of the last 24 hours.', [[heard.n]]),
		metric('transcribed_audio_seconds_24h', 'Length of their audio.', [[heard.audio]]),
		metric('transcribe_seconds_24h', 'How long Whisper took for them.', [[heard.took]]),
		metric('last_transcription_audio_seconds', 'Audio length of the latest transcription.', [
			[last?.audio ?? null]
		]),
		metric('last_transcription_seconds', 'How long Whisper took for the latest one.', [
			[last?.took ?? null]
		]),
		metric('claude_runs_24h', 'Claude runs for notes, last 24 hours, by outcome.', [
			...byKey(runs, 'outcome', ['ok'])
		]),
		metric('claude_cost_usd_24h', 'Their cost, as far as it is known.', [[claude.cost]]),
		metric(
			'claude_tokens_24h',
			'Their tokens, by kind.',
			(['input', 'output', 'cache_read', 'cache_write'] as const).map((kind) => [
				claude[kind],
				{ kind }
			])
		),
		metric('last_claude_run_seconds', 'How long the latest successful run took.', [
			[lastRun?.took ?? null]
		]),
		metric('ask_runs_24h', 'Claude runs for questions, last 24 hours.', [[asked.n]]),
		metric('ask_cost_usd_24h', 'Their cost, as far as it is known.', [[asked.cost]]),
		metric('last_answer_seconds', 'From the latest question to its answer.', [
			[answered?.took ?? null]
		])
	].join('');
}

/** `status` is null when the sync container does not answer. */
export function syncMetrics(status: SyncStatus | null): string {
	const synced = status?.syncedAt ? Date.parse(status.syncedAt) / 1000 : null;
	return [
		metric('sync_reachable', 'Does the sync container answer?', [[status ? 1 : 0]]),
		metric(
			'sync_state',
			'1 for the state Obsidian Sync is in.',
			STATES.map((state) => [status?.state === state ? 1 : 0, { state }])
		),
		metric(
			'sync_problem',
			'1 for the problem that keeps it from working.',
			PROBLEMS.map((problem) => [status?.problem === problem ? 1 : 0, { problem }])
		),
		metric('sync_last_success_timestamp_seconds', 'When it last said that all is in sync.', [
			[synced]
		])
	].join('');
}

export const databaseUp = (up: boolean) =>
	metric('database_up', 'Did the database answer?', [[up ? 1 : 0]]);
