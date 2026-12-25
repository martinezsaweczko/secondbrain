/**
 * Claude Code and its Agent SDK are not open source, so the public image does not contain them.
 * The worker installs the locked version from npm on first start and keeps it in `programDir`,
 * one folder per lock file. A folder gets its name only once it is complete and has run.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	copyFile,
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	readlink,
	realpath,
	rename,
	rm,
	stat,
	writeFile
} from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

type Sdk = typeof import('@anthropic-ai/claude-agent-sdk');

const exec = promisify(execFile);
const SDK = 'node_modules/@anthropic-ai/claude-agent-sdk';
const LOCK = 'pnpm-lock.yaml';
const FILES = ['package.json', LOCK, 'pnpm-workspace.yaml'];
const STAGING = '.new-';
const INSTALL_MS = 15 * 60_000;
const CHECK_MS = 60_000;

/** Nothing of the worker's own environment: no API key and no database address. */
const cleanEnv = (home: string) => ({
	PATH: process.env.PATH,
	COREPACK_HOME: process.env.COREPACK_HOME,
	HOME: home,
	TMPDIR: home,
	CI: 'true'
});

/** Exactly what the lock file says, checked against its hashes. No package may run a script. */
async function install(dir: string, signal: AbortSignal) {
	const home = path.join(dir, '.home');
	const store = path.join(dir, '.store');
	await mkdir(home);
	await exec(
		'pnpm',
		[
			...['install', '--prod', '--frozen-lockfile', '--ignore-scripts', '--store-dir', store],
			// Claude Code is some 250 MB: more than the default minute on a slow line. Without a
			// network, give up soon: the caller tries again
			...['--fetch-timeout', '600000', '--config.fetch-retries=1']
		],
		{ cwd: dir, env: cleanEnv(home), signal, timeout: INSTALL_MS, maxBuffer: 64 * 1024 * 1024 }
	);
	await rm(store, { recursive: true, force: true });
	await rm(home, { recursive: true, force: true });
}

/** pnpm leaves out an optional package it cannot download, and Claude Code itself is one. */
async function check(dir: string, signal: AbortSignal) {
	const env = cleanEnv('/nonexistent');
	const limits = { env, signal, timeout: CHECK_MS };
	const packages = path.dirname(await realpath(path.join(dir, SDK)));
	const found = (await readdir(packages)).find((name) => name.startsWith('claude-agent-sdk-'));
	if (!found) throw Object.assign(new Error('incomplete'), { code: 'INCOMPLETE' });
	await exec(path.join(packages, found, 'claude'), ['--version'], limits);
	await exec(process.execPath, ['--input-type=module', '-e', `await import(${url(dir)})`], limits);
}

const url = (dir: string) => JSON.stringify(pathToFileURL(path.join(dir, SDK, 'sdk.mjs')).href);

/** Hashes of all files as they were installed. */
const RECORD = 'installed.sha256';

/** One hash over every name, link, permission to run, and content. About a second for 400 MB. */
async function digest(dir: string): Promise<string> {
	const total = createHash('sha256');
	const entries = await readdir(dir, { recursive: true, withFileTypes: true });
	const names = entries
		.map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
		.filter((name) => name !== RECORD)
		.sort();
	for (const name of names) {
		const file = path.join(dir, name);
		const info = await lstat(file);
		const content = info.isSymbolicLink()
			? `link ${await readlink(file)}`
			: info.isFile()
				? createHash('sha256')
						.update(await readFile(file))
						.digest('hex')
				: 'folder';
		total.update(JSON.stringify([name, info.mode & 0o111, content]));
	}
	return total.digest('hex');
}

const untouched = async (dir: string) =>
	(await readFile(path.join(dir, RECORD), 'utf8').catch(() => '')) === (await digest(dir));

export interface ProgramOptions {
	/** Where installed versions are kept. */
	programDir: string;
	/** The folder with package.json and the lock file. */
	source: string;
	signal: AbortSignal;
	/** Replaced in tests. */
	install?: typeof install;
	check?: typeof check;
	retryMs?: number;
}

async function folderFor(programDir: string, source: string) {
	const lock = await readFile(path.join(source, LOCK));
	return path.join(programDir, createHash('sha256').update(lock).digest('hex').slice(0, 16));
}

const exists = (dir: string) =>
	stat(dir).then(
		() => true,
		() => false
	);

/** A short cause, never output: enough to tell a network problem from a wrong lock file. */
function cause(err: unknown): string {
	const e = err as { stdout?: string; stderr?: string; code?: unknown };
	const text = `${e?.stdout ?? ''}${e?.stderr ?? ''}`;
	return (
		/\b(?:ERR_PNPM_\w+|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|ENOSPC)\b/.exec(text)?.[0] ??
		String(e?.code ?? 'unknown')
	);
}

/** Resolves with the folder of the installed version, however long that takes. Null: stopped. */
export async function ensureProgram(options: ProgramOptions): Promise<string | null> {
	const { programDir, source, signal } = options;
	const put = options.install ?? install;
	const works = options.check ?? check;
	const target = await folderFor(programDir, source);
	let wait = options.retryMs ?? 10_000;
	while (!signal.aborted) {
		let staging = '';
		try {
			await mkdir(programDir, { recursive: true, mode: 0o700 });
			if (await exists(target)) {
				// compared before any of it runs
				const usable =
					(await untouched(target)) &&
					(await works(target, signal).then(
						() => true,
						() => false
					));
				if (signal.aborted) return null;
				if (usable) {
					await clear(programDir, path.basename(target));
					return target;
				}
				console.warn(
					'[worker] the installed Claude Code was changed or does not run: installing it again'
				);
				await rm(target, { recursive: true, force: true });
			}
			await clear(programDir, null);
			console.log('[worker] installing Claude Code; this happens once per version');
			staging = await mkdtemp(path.join(programDir, STAGING));
			for (const file of FILES) await copyFile(path.join(source, file), path.join(staging, file));
			await put(staging, signal);
			await works(staging, signal);
			await writeFile(path.join(staging, RECORD), await digest(staging));
			// on disk before it gets its name, so that a power cut cannot leave half of it
			await exec('sync', ['-f', staging]);
			await rename(staging, target);
			await clear(programDir, path.basename(target));
			console.log('[worker] Claude Code is installed');
			return target;
		} catch (err) {
			if (staging) await rm(staging, { recursive: true, force: true }).catch(() => {});
			if (signal.aborted) return null;
			console.warn(
				`[worker] could not install Claude Code (${cause(err)}). Is the network available? ` +
					`Trying again in ${Math.round(wait / 1000)} s`
			);
			await sleep(wait, undefined, { signal }).catch(() => {});
			wait = Math.min(wait * 2, 5 * 60_000);
		}
	}
	return null;
}

/** Removes unfinished installs and, once `keep` is there, other versions. */
async function clear(programDir: string, keep: string | null) {
	for (const name of await readdir(programDir)) {
		const old = keep !== null && /^[0-9a-f]{16}$/.test(name) && name !== keep;
		if (old || name.startsWith(STAGING)) {
			await rm(path.join(programDir, name), { recursive: true, force: true });
		}
	}
}

/** From the installed folder, or from this project's own packages during development. */
export const loadSdk = (dir: string | null): Promise<Sdk> =>
	dir
		? import(pathToFileURL(path.join(dir, SDK, 'sdk.mjs')).href)
		: import('@anthropic-ai/claude-agent-sdk');
