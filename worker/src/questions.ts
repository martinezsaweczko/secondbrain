/** The questions loop. It runs beside the notes and shares nothing with them that could wait. */
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import * as queue from '../../app/src/lib/server/questions/queue.ts';
import { answer } from './ask.ts';
import { ClaudeError } from './claude.ts';
import * as vault from './vault.ts';
import { discard, ended, log, newRun, reason, type WorkerOptions } from './worker.ts';

export type QuestionOptions = Omit<WorkerOptions, 'ask'>;

const MAX_WAIT_MS = 10_000;
const CLOSE_MS = 5000;
/** Also how soon a question that was deleted stops Claude. */
const RENEW_MS = 2000;

/** The question was deleted, or is somebody else's now. */
class Lost extends Error {}

async function reply(
	job: queue.QuestionJob,
	{ db, settings }: QuestionOptions,
	signal: AbortSignal,
	lose: () => void
) {
	const { ask } = settings;
	const dir = await mkdtemp(path.join(settings.workDir, 'ask-'));
	const started = Date.now();
	const run = newRun(ask.model);
	let runId: number | null = null;
	let first: number | null = null;
	let writing = false;
	const progress = (text: string) => {
		first ??= Date.now();
		// a slow database gets fewer of them, and never two at once
		if (writing) return;
		writing = true;
		queue
			.progress(db, job, text)
			.then((still) => still || lose())
			// the whole answer comes at the end anyway
			.catch(() => {})
			.finally(() => (writing = false));
	};
	try {
		await vault.snapshot(settings.vaultDir, path.join(dir, 'vault'), settings.blocked, {
			readOnly: true
		});
		const copied = Date.now();
		// a run counts for the daily limits even if it never gets to Claude
		signal.throwIfAborted();
		const begun = await queue.startRun(db, job, ask.model, {
			runs: ask.maxDailyRuns,
			costUsd: ask.maxDailyCostUsd,
			runCostUsd: ask.maxCostUsd
		});
		if (begun === 'limit') throw new ClaudeError('daily', true);
		if (begun === 'lost') throw new Lost();
		runId = begun;
		const { refused, ...result } = await answer(
			settings,
			{
				dir,
				question: job.text,
				askedAt: job.askedAt,
				timezone: job.timezone ?? settings.timezone,
				signal,
				progress
			},
			run
		);
		if (refused.length) log(job.id, `refused tools: ${refused.join(', ')}`);
		if (result.found && !result.sources.length) {
			log(job.id, 'an answer without a source');
			throw new ClaudeError('claude');
		}
		if (!(await queue.complete(db, job, result))) throw new Lost();
		log(
			job.id,
			`${result.found ? `answered from ${result.sources.length} note(s)` : 'nothing found'}, ` +
				`copy ${copied - started} ms, first text ${first ? first - started : '-'} ms`
		);
	} catch (err) {
		run.outcome = signal.aborted
			? 'stopped'
			: err instanceof ClaudeError
				? err.kind
				: err instanceof Lost
					? 'lost'
					: 'error';
		throw err;
	} finally {
		if (runId !== null) {
			run.durationMs = Date.now() - started;
			await ended(db, job.id, runId, run);
		}
		await discard(dir);
	}
}

export async function run(job: queue.QuestionJob, options: QuestionOptions): Promise<void> {
	const { db, settings, signal, leaseSeconds = queue.LEASE_SECONDS } = options;
	const lost = new AbortController();
	// past this it is stuck: let the lease run out, and /healthz notice
	const until = Date.now() + (settings.ask.maxSeconds + 60) * 1000;
	let renewing = false;
	let trouble = false;
	const renewal = setInterval(
		() => {
			if (renewing || Date.now() > until) return;
			options.beat?.();
			renewing = true;
			queue
				.renew(db, job, leaseSeconds)
				.then(
					(still) => {
						trouble = false;
						if (!still) lost.abort();
					},
					(err) => {
						if (!trouble) console.warn(`[worker] lease not renewed (${reason(err)})`);
						trouble = true;
					}
				)
				.finally(() => (renewing = false));
		},
		Math.min(RENEW_MS, (leaseSeconds * 1000) / 4)
	);
	try {
		await reply(job, options, AbortSignal.any([signal, lost.signal]), () => lost.abort());
	} catch (err) {
		if (err instanceof Lost || lost.signal.aborted) return log(job.id, 'no longer ours');
		if (signal.aborted) return void (await queue.release(db, job));
		const [code, permanent] =
			err instanceof ClaudeError
				? [err.kind, err.permanent]
				: [err instanceof vault.VaultError ? 'vault' : 'error', false];
		log(job.id, `${code === 'error' ? reason(err) : code} (attempt ${job.attempts})`);
		await queue.fail(db, job, code, permanent);
	} finally {
		clearInterval(renewal);
	}
}

/** Runs until the signal aborts. */
export async function answerQuestions(options: QuestionOptions): Promise<void> {
	const { db, settings, signal, idleMs = 500 } = options;
	await vault.clearCopies(settings.workDir, 'ask-');
	let closed = 0;
	let trouble = '';
	let wait = idleMs;
	while (!signal.aborted) {
		options.beat?.();
		try {
			if (settings.owner && Date.now() - closed > CLOSE_MS) {
				await queue.closeExhausted(db);
				closed = Date.now();
			}
			const job = await queue.claim(db, settings.owner, options.leaseSeconds);
			trouble = '';
			wait = idleMs;
			if (job) {
				await run(job, options);
				continue;
			}
		} catch (err) {
			// once per kind of trouble, and less often each time: the database may be down
			if (reason(err) !== trouble)
				console.warn(`[worker] questions: ${reason(err)}, will try again`);
			trouble = reason(err);
			wait = Math.min(wait * 2, MAX_WAIT_MS);
		}
		await sleep(wait, undefined, { signal }).catch(() => {});
	}
}
