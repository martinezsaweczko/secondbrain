/** The transcriber: one job at a time, from the queue to Whisper and back. */
import { stat } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { DEFAULT_MAX_MINUTES } from '../../recording.ts';
import type { Db } from '../db/index.ts';
import { audioPath } from './files.ts';
import { expire } from '../history/repo.ts';
import * as queue from './queue.ts';
import { healthy, transcribe, WhisperError } from './whisper.ts';

export interface WorkerOptions {
	db: Db;
	recordingsDir: string;
	whisperUrl: string;
	signal: AbortSignal;
	leaseSeconds?: number;
	/** The longest recording Whisper accepts, which bounds how long it is waited for. */
	maxMinutes?: number;
	/** Pause when there is nothing to do, or nothing to do it with. */
	idleMs?: number;
	/** Called whenever the worker shows it is alive. */
	beat?: () => void;
}

/** The code of an error, never its message: that could quote SQL, and SQL holds transcripts. */
export const reason = (err: unknown) => {
	const e = err as { code?: string; cause?: { code?: string }; name?: string };
	return e?.cause?.code ?? e?.code ?? e?.name ?? 'unknown';
};

export async function run(job: queue.Job, options: WorkerOptions): Promise<'unavailable' | void> {
	const { db, signal, leaseSeconds = queue.LEASE_SECONDS } = options;
	const lost = new AbortController();
	const renewal = setInterval(
		() => {
			options.beat?.();
			queue.renew(db, job, leaseSeconds).then(
				(still) => still || lost.abort(),
				(err) => console.warn(`[transcriber] lease not renewed (${reason(err)})`)
			);
		},
		(leaseSeconds * 1000) / 4
	);

	try {
		let file: string;
		try {
			file = audioPath(options.recordingsDir, job.audioFile);
			await stat(file);
		} catch {
			console.warn(`[transcriber] ${job.id}: audio file not found`);
			return await queue.fail(db, job, 'missing');
		}
		const started = Date.now();
		const heard = await transcribe(
			options.whisperUrl,
			file,
			job.model,
			job.seconds,
			AbortSignal.any([signal, lost.signal]),
			(options.maxMinutes ?? DEFAULT_MAX_MINUTES) * 60
		);
		const tookMs = Date.now() - started;
		const kept = await queue.complete(db, job, heard, tookMs);
		const took = Math.round(tookMs / 1000);
		console.log(`[transcriber] ${job.id}: ${kept ? 'done' : 'result ignored'} after ${took} s`);
	} catch (err) {
		if (signal.aborted) return await queue.release(db, job);
		if (lost.signal.aborted) return console.log(`[transcriber] ${job.id}: no longer ours`);
		if (!(err instanceof WhisperError)) throw err;
		console.warn(`[transcriber] ${job.id}: ${err.kind} (attempt ${job.attempts})`);
		if (err.kind === 'unavailable') {
			await queue.release(db, job, 15, 'waiting');
			return 'unavailable';
		}
		await queue.fail(db, job, err.kind, err.kind === 'rejected' || err.kind === 'too-long');
	} finally {
		clearInterval(renewal);
	}
}

/** Runs until the signal aborts. */
export async function work(options: WorkerOptions): Promise<void> {
	const { db, signal, idleMs = 2000 } = options;
	const pause = () => sleep(idleMs, undefined, { signal }).catch(() => {});
	let cleaned = 0;
	let expired = 0;
	let down = false;
	while (!signal.aborted) {
		options.beat?.();
		try {
			await queue.closeExhausted(db);
			if (Date.now() - cleaned > 60_000) {
				cleaned = Date.now();
				await queue.cleanUp(db, options.recordingsDir);
			}
			if (Date.now() - expired > 3600_000) {
				expired = Date.now();
				const gone = await expire(db);
				if (gone) console.log(`[transcriber] ${gone} old history entries deleted`);
			}
			const up = await healthy(options.whisperUrl);
			if (up === down) console.log(`[transcriber] Whisper is ${up ? 'back' : 'not answering'}`);
			down = !up;
			if (down) await queue.markWaiting(db);
			const job = up && !signal.aborted ? await queue.claim(db, options.leaseSeconds) : null;
			// a busy Whisper would refuse the next job too: wait before trying one
			if (!job || (await run(job, options)) === 'unavailable') await pause();
		} catch (err) {
			console.warn(`[transcriber] ${reason(err)}, will try again`);
			await pause();
		}
	}
}
