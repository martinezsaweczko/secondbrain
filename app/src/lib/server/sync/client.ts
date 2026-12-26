/**
 * The sync container's side door (sync/server.mjs). Logins pass through here on their way to it:
 * they are never stored or logged, and no error carries them.
 */
import type { Settings } from '../settings.ts';
import { seal } from './seal.ts';

type Target = NonNullable<Settings['sync']>;

export const STATES = ['off', 'starting', 'on', 'waiting'] as const;
export const PROBLEMS = ['login', 'no-vault', 'offline', 'refused', 'unknown'] as const;
const ERRORS = [
	'invalid',
	'installing',
	'busy',
	'network',
	'login',
	'code',
	'code-needed',
	'vault-password',
	'vault-password-needed',
	'no-vault',
	'many-vaults',
	'other-vault',
	'unknown'
] as const;

export type SyncError = (typeof ERRORS)[number] | 'unreachable';
export interface SyncStatus {
	state: (typeof STATES)[number];
	problem: (typeof PROBLEMS)[number] | null;
	syncedAt: string | null;
	/** False while the container still installs Obsidian's program. */
	installed: boolean;
}
export interface ObsidianLogin {
	email: string;
	password: string;
	/** From the authenticator app; empty without two-factor sign-in. */
	code: string;
	/** Empty when Obsidian manages the vault's encryption. */
	vaultPassword: string;
}

const oneOf = <T extends string>(list: readonly T[], value: unknown): T | null =>
	list.includes(value as T) ? (value as T) : null;

/** Null when there is no usable answer. */
async function send(target: Target, message: object, timeoutMs: number) {
	try {
		const res = await fetch(target.url, {
			method: 'POST',
			body: seal(message, target.key),
			redirect: 'error',
			signal: AbortSignal.timeout(timeoutMs)
		});
		if (res.ok) return (await res.json()) as Record<string, unknown>;
		console.warn(`[sync] the sync container answered ${res.status}`);
	} catch (err) {
		console.warn(`[sync] no answer from the sync container (${(err as Error).name})`);
	}
	return null;
}

export async function syncStatus(target: Target): Promise<SyncStatus | null> {
	const answer = await send(target, { action: 'status' }, 4000);
	const state = oneOf(STATES, answer?.state);
	if (!answer || !state) return null;
	return {
		state,
		problem: oneOf(PROBLEMS, answer.problem),
		syncedAt: typeof answer.syncedAt === 'string' ? answer.syncedAt : null,
		installed: answer.installed === true
	};
}

/** Null when it worked. */
async function change(target: Target, message: object): Promise<SyncError | null> {
	const answer = await send(target, message, 100_000);
	if (!answer) return 'unreachable';
	return answer.error === null ? null : (oneOf(ERRORS, answer.error) ?? 'unknown');
}

export const connectObsidian = (target: Target, login: ObsidianLogin) =>
	change(target, { action: 'connect', ...login });

export const disconnectObsidian = (target: Target) => change(target, { action: 'disconnect' });
