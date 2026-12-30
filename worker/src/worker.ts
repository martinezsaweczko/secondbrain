/** The notes worker: one job at a time, from the queue to Claude to the vault. */
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Db } from '../../app/src/lib/server/db/index.ts';
import * as queue from '../../app/src/lib/server/notes/queue.ts';
import { ClaudeError } from './claude.ts';
import { write, type Request, type Result } from './notes.ts';
import type { Settings } from './settings.ts';
import * as vault from './vault.ts';

export interface WorkerOptions {
	db: Db;
	settings: Settings;
	signal: AbortSignal;
	leaseSeconds?: number;
	idleMs?: number;
	/** Called whenever the worker shows it is alive. */
	beat?: () => void;
	/** Replaced in tests. */
	ask?: (settings: Settings, request: Request, run: queue.Run) => Promise<Result>;
}

/** The code of an error, never its message: that could quote a note, a title or SQL. */
export const reason = (err: unknown) => {
	const e = err as { code?: string; cause?: { code?: string }; name?: string };
	return e?.cause?.code ?? e?.code ?? e?.name ?? 'unknown';
};

export const log = (id: string, text: string) => console.log(`[worker] ${id}: ${text}`);

/** A run before it starts. */
export const newRun = (model: string): queue.Run => ({
	model,
	outcome: 'ok',
	durationMs: 0,
	costUsd: null,
	turns: null,
	inputTokens: null,
	outputTokens: null,
	cacheReadTokens: null,
	cacheWriteTokens: null
});

/** Records what a run took, however it ended. */
export async function ended(db: Db, id: string, runId: number, run: queue.Run) {
	await queue
		.endRun(db, runId, run)
		.catch((err) => console.warn(`[worker] run not recorded (${reason(err)})`));
	log(
		id,
		`Claude ${run.outcome}, ${Math.round(run.durationMs / 1000)} s, ` +
			`$${run.costUsd?.toFixed(4) ?? '?'}, ${run.turns ?? '?'} turns`
	);
}

export const discard = (dir: string) =>
	vault
		.removeCopy(dir)
		.catch((err) => console.warn(`[worker] private copy not removed (${reason(err)})`));

/** The daily limit is reached. The job waits, and is looked at again after this many seconds. */
class LimitReached extends Error {}
const LIMIT_WAIT_SECONDS = 10 * 60;

/** Told to stop after Claude had started: that was an attempt, and it cost money. */
class Interrupted extends Error {}

/** The job is somebody else's now. Nothing more may be done for it. */
class Lost extends Error {}

const ours = async (still: Promise<boolean>) => {
	if (!(await still)) throw new Lost();
};

/** The folders in which notes that exist may be changed: the owner's setting, as it is now. */
const editableOf = async (db: Db, settings: Settings) =>
	settings.owner ? queue.editableFolders(db, settings.owner) : [];

/** Has Claude write the notes and stores them. Nothing reaches the vault here. */
async function prepare(job: queue.NoteJob, options: WorkerOptions, signal: AbortSignal) {
	const { db, settings } = options;
	const dir = await mkdtemp(path.join(settings.workDir, 'run-'));
	const started = Date.now();
	const run = newRun(settings.model);
	let runId: number | null = null;
	try {
		const editable = await editableOf(db, settings);
		const copy = await vault.snapshot(
			settings.vaultDir,
			path.join(dir, 'vault'),
			settings.blocked,
			{
				editable
			}
		);
		if (copy.unknownBlocked) {
			console.warn(`[worker] ${copy.unknownBlocked} blocked folder(s) are not in the vault`);
		}
		const begun = await queue.startRun(db, job, settings.model, {
			runs: settings.maxDailyRuns,
			costUsd: settings.maxDailyCostUsd,
			runCostUsd: settings.maxCostUsd
		});
		if (begun === 'limit') throw new LimitReached();
		if (begun === 'lost') throw new Lost();
		runId = begun;
		const { drafts, suggestions, refused } = await (options.ask ?? write)(
			settings,
			{
				dir,
				transcript: job.transcript,
				recordedAt: job.recordedAt,
				timezone: job.timezone ?? settings.timezone,
				signal,
				editable
			},
			run
		);
		if (refused.length) log(job.id, `refused tools: ${refused.join(', ')}`);
		await ours(queue.plan(db, job, drafts, suggestions));
	} catch (err) {
		run.outcome = signal.aborted
			? 'stopped'
			: err instanceof ClaudeError
				? err.kind
				: err instanceof Lost
					? 'lost'
					: 'error';
		throw runId !== null && run.outcome === 'stopped' ? new Interrupted() : err;
	} finally {
		if (runId !== null) {
			run.durationMs = Date.now() - started;
			await ended(db, job.id, runId, run);
		}
		await discard(dir);
	}
}

async function publish(job: queue.NoteJob, { db, settings, leaseSeconds }: WorkerOptions) {
	// as it is now: a folder that was closed for changes since Claude wrote is left alone
	const editable = await editableOf(db, settings);
	for (const note of await queue.notesOf(db, job.id)) {
		if (note.status !== 'planned') continue;
		if (note.action === 'edit') {
			await ours(queue.renew(db, job, leaseSeconds));
			const status = await vault.change(settings.vaultDir, note, editable, settings.blocked);
			await ours(queue.setNote(db, job, note.id, { status }));
			await vault.forget(settings.vaultDir, note.id);
			continue;
		}
		for (let tries = 0; ; tries++) {
			// right before touching the vault, and only for as long as the job is ours
			await ours(queue.renew(db, job, leaseSeconds));
			// a name that any note ever had is not used again (see `note_names`)
			// a day has one note, which many recordings may add to
			const result =
				(vault.isDailyNote(note.folder, note.file) ||
					(await queue.takeName(db, note.id, note.file))) &&
				(await vault.publish(settings.vaultDir, note, settings.blocked, editable));
			if (result === 'published') break;
			if (result === 'gone') {
				// renamed or deleted on another device since Claude chose it
				if (note.folder === vault.INBOX) throw new vault.VaultError('no inbox');
				const day = vault.isDailyNote(note.folder, note.file) && vault.dayOf(note.file);
				if (day) {
					// a name that can be counted on: 2026-12-27-2.md would look like a date
					note.file = `${day}-daily-note.md`;
					await ours(queue.setNote(db, job, note.id, { file: note.file }));
				}
				note.folder = vault.INBOX;
				await ours(queue.setNote(db, job, note.id, { folder: note.folder }));
				continue;
			}
			if (tries === 50) throw new vault.VaultError('no free name');
			note.file = vault.nextName(note.file, tries < 20 ? undefined : note.id);
			await ours(queue.setNote(db, job, note.id, { file: note.file }));
		}
		await ours(queue.setNote(db, job, note.id, { status: 'published' }));
		await vault.forget(settings.vaultDir, note.id);
	}
	await ours(queue.complete(db, job));
}

async function undo(job: queue.NoteJob, { db, settings, leaseSeconds }: WorkerOptions) {
	for (const note of await queue.notesOf(db, job.id)) {
		if (note.status !== 'published') continue;
		await ours(queue.renew(db, job, leaseSeconds));
		const status =
			note.action === 'edit'
				? await vault.restore(settings.vaultDir, note)
				: await vault.remove(settings.vaultDir, note);
		await ours(queue.setNote(db, job, note.id, { status }));
	}
	await ours(queue.completeUndo(db, job));
}

export async function run(job: queue.NoteJob, options: WorkerOptions): Promise<void> {
	const { db, signal, leaseSeconds = queue.LEASE_SECONDS } = options;
	const lost = new AbortController();
	const renewal = setInterval(
		() => {
			options.beat?.();
			queue.renew(db, job, leaseSeconds).then(
				(still) => still || lost.abort(),
				(err) => console.warn(`[worker] lease not renewed (${reason(err)})`)
			);
		},
		(leaseSeconds * 1000) / 4
	);
	try {
		if (job.kind === 'undo') await undo(job, options);
		else {
			if (!(await queue.notesOf(db, job.id)).length) {
				await prepare(job, options, AbortSignal.any([signal, lost.signal]));
			}
			await publish(job, options);
		}
		log(job.id, job.kind === 'undo' ? 'undone' : 'notes created');
	} catch (err) {
		if (err instanceof Lost || lost.signal.aborted) return log(job.id, 'no longer ours');
		if (signal.aborted) {
			return void (await queue.release(db, job, { counted: err instanceof Interrupted }));
		}
		if (err instanceof LimitReached) {
			log(job.id, 'waits: the limit of runs or dollars in 24 hours is reached');
			return void (await queue.release(db, job, { delay: LIMIT_WAIT_SECONDS, error: 'daily' }));
		}
		if (err instanceof ClaudeError) {
			log(job.id, `${err.kind} (attempt ${job.attempts})`);
			return void (await queue.fail(db, job, err.kind, err.permanent));
		}
		if (err instanceof vault.VaultError) {
			log(job.id, 'the vault is not available');
			return void (await queue.release(db, job, { delay: 60, error: 'vault' }));
		}
		log(job.id, `${reason(err)} (attempt ${job.attempts})`);
		await queue.fail(db, job, 'error');
	} finally {
		clearInterval(renewal);
	}
}

/** Runs until the signal aborts. */
export async function work(options: WorkerOptions): Promise<void> {
	const { db, settings, signal, idleMs = 2000 } = options;
	const pause = () => sleep(idleMs, undefined, { signal }).catch(() => {});
	if (!settings.owner) console.warn('[worker] VAULT_OWNER_EMAIL is not set: nothing will be done');
	await vault.clearCopies(settings.workDir, 'run-');
	let swept = 0;
	let trouble = '';
	while (!signal.aborted) {
		options.beat?.();
		try {
			if (settings.owner) {
				await queue.closeExhausted(db);
				if (Date.now() - swept > 60_000) {
					swept = Date.now();
					await vault.sweepMarkers(settings.vaultDir, (ids) => queue.unfinished(db, ids));
				}
			}
			const job = await queue.claim(db, settings.owner, options.leaseSeconds);
			trouble = '';
			if (job) await run(job, options);
			else await pause();
		} catch (err) {
			// once per kind of trouble, not once per try
			if (reason(err) !== trouble) console.warn(`[worker] ${reason(err)}, will try again`);
			trouble = reason(err);
			await pause();
		}
	}
}
