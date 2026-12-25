/** Environment values turned into settings. Anything unsafe or missing stops the worker. */
import os from 'node:os';
import path from 'node:path';
import { parseVaultOwner, validTimezone } from '../../app/src/lib/server/notes/owner.ts';

export type Env = Record<string, string | undefined>;

function positive(env: Env, name: string, fallback: number): number {
	const value = env[name] ? Number(env[name]) : fallback;
	if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number.`);
	return value;
}

const within = (parent: string, child: string) =>
	child === parent || child.startsWith(parent.replace(/\/*$/, '/'));

/** One spelling for a folder name, however it was typed or stored. */
export const fold = (text: string) => text.normalize('NFC').toLowerCase();

/** Folders of the vault, separated by commas: `finances, projects/secret`. */
export function parseBlocked(value: string | undefined): string[] {
	return (value ?? '')
		.split(',')
		.map((entry) => entry.trim().replace(/\/+$/, ''))
		.filter(Boolean)
		.map((entry) => {
			// a folder that cannot be matched would silently not be blocked
			if (entry.split('/').some((part) => ['', '.', '..'].includes(part.trim()))) {
				throw new Error('BLOCKED_FOLDERS must hold paths from the top of the vault.');
			}
			return fold(entry);
		});
}

export function readSettings(env: Env) {
	if (!env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
	const owner = parseVaultOwner(env.VAULT_OWNER_EMAIL);
	if (owner && !env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is required.');
	if (env.NOTES_TIMEZONE && !validTimezone(env.NOTES_TIMEZONE)) {
		throw new Error('NOTES_TIMEZONE is not a known time zone.');
	}
	const maxCostUsd = positive(env, 'NOTES_MAX_COST_USD', 0.5);
	const maxDailyCostUsd = positive(env, 'NOTES_MAX_DAILY_COST_USD', 5);
	if (maxCostUsd > maxDailyCostUsd) {
		throw new Error('NOTES_MAX_DAILY_COST_USD must allow at least one run of NOTES_MAX_COST_USD.');
	}
	const vaultDir = path.resolve(env.VAULT_DIR || '/vault');
	const programDir = env.PROGRAM_DIR ? path.resolve(env.PROGRAM_DIR) : null;
	if (programDir && (within(vaultDir, programDir) || within(programDir, vaultDir))) {
		throw new Error('PROGRAM_DIR and VAULT_DIR must be separate folders.');
	}
	return {
		databaseUrl: env.DATABASE_URL,
		owner,
		apiKey: env.ANTHROPIC_API_KEY ?? '',
		/** Local testing: a stand-in for the Claude API. */
		apiUrl: env.ANTHROPIC_BASE_URL || null,
		vaultDir,
		/** Where Claude Code gets installed. Unset (development): it comes from node_modules. */
		programDir,
		/** The installed version, once there is one. */
		program: null as string | null,
		/** Private copies for Claude to work in. Emptied at start, so give each worker its own. */
		workDir: path.resolve(env.WORK_DIR || path.join(os.tmpdir(), 'secondbrain-worker')),
		pluginDir: path.resolve(import.meta.dirname, '..'),
		blocked: parseBlocked(env.BLOCKED_FOLDERS),
		timezone: env.NOTES_TIMEZONE || 'UTC',
		model: env.NOTES_MODEL || 'claude-sonnet-5-6',
		maxTurns: Math.ceil(positive(env, 'NOTES_MAX_TURNS', 30)),
		maxCostUsd,
		/** For all runs of the last 24 hours together. At the limit, texts wait. */
		maxDailyRuns: Math.floor(positive(env, 'NOTES_MAX_DAILY_RUNS', 40)),
		maxDailyCostUsd,
		maxSeconds: positive(env, 'NOTES_MAX_SECONDS', 300),
		port: env.PORT ? Number(env.PORT) : null
	};
}

export type Settings = ReturnType<typeof readSettings>;
