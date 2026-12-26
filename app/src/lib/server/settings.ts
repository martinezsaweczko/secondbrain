/**
 * Environment values turned into settings, failing on anything unsafe or missing. Pure, so the
 * rules can be tested.
 */
import { maxMinutes } from '../recording.ts';
import { parseAdminEmails } from './auth/accounts.ts';
import { GOOGLE_ISSUER } from './auth/oidc.ts';
import { parseVaultOwner } from './notes/owner.ts';

export interface Env {
	DATABASE_URL?: string;
	PUBLIC_ORIGIN?: string;
	SESSION_SECRET?: string;
	COOKIE_SECURE?: string;
	ADMIN_EMAILS?: string;
	GOOGLE_CLIENT_ID?: string;
	GOOGLE_CLIENT_SECRET?: string;
	GOOGLE_ISSUER?: string;
	RECORDINGS_DIR?: string;
	MAX_AUDIO_MINUTES?: string;
	VAULT_OWNER_EMAIL?: string;
	VAULT_NAME?: string;
	SYNC_URL?: string;
	SYNC_KEY?: string;
	METRICS_PORT?: string;
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

function parseUrl(raw: string, name: string): URL {
	try {
		return new URL(raw);
	} catch {
		throw new Error(`${name} is not a valid URL.`);
	}
}

/** Where the sync container is, and the key both have. Null: Obsidian is not connected from here. */
function syncTarget({ SYNC_URL: url, SYNC_KEY: key }: Env) {
	if (!url && !key) return null;
	if (!url || !key) throw new Error('SYNC_URL and SYNC_KEY go together.');
	if (key.length < 32) throw new Error('SYNC_KEY must be at least 32 characters.');
	return { url: parseUrl(url, 'SYNC_URL').href, key };
}

/** Null: no metrics. */
function metricsPort(raw: string | undefined) {
	if (!raw) return null;
	const port = Number(raw);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new Error('METRICS_PORT must be a port number.');
	}
	return port;
}

/** Secure unless switched off explicitly AND running the development server. */
export const cookieSecure = (value: string | undefined, dev: boolean) =>
	!(dev && value === 'false');

export function readSettings(env: Env, dev: boolean) {
	if (!env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
	if (!env.PUBLIC_ORIGIN) throw new Error('PUBLIC_ORIGIN is required.');
	const origin = parseUrl(env.PUBLIC_ORIGIN, 'PUBLIC_ORIGIN');
	const local = LOOPBACK.has(origin.hostname);
	if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && local)) {
		throw new Error('PUBLIC_ORIGIN must be https (http is allowed for localhost only).');
	}
	const secret = env.SESSION_SECRET ?? '';
	if (secret.length < 32) throw new Error('SESSION_SECRET must be at least 32 characters.');

	// Another issuer could sign anyone in, so it is accepted only when both ends are this machine.
	const issuer = env.GOOGLE_ISSUER || GOOGLE_ISSUER;
	if (issuer !== GOOGLE_ISSUER) {
		if (!local || !LOOPBACK.has(parseUrl(issuer, 'GOOGLE_ISSUER').hostname)) {
			throw new Error('GOOGLE_ISSUER may only be changed for local testing on this machine.');
		}
	}

	const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret } = env;
	return {
		databaseUrl: env.DATABASE_URL,
		/** Shared with the transcriber. The default is for `pnpm dev`; the image sets its own. */
		recordingsDir: env.RECORDINGS_DIR || '.recordings',
		maxMinutes: maxMinutes(env.MAX_AUDIO_MINUTES),
		publicOrigin: origin.origin,
		sessionSecret: secret,
		cookieSecure: cookieSecure(env.COOKIE_SECURE, dev),
		/** The one person whose texts become notes; null: nobody's. */
		vaultOwner: parseVaultOwner(env.VAULT_OWNER_EMAIL),
		/** As Obsidian calls it, for links that open a note. Null: no such links. */
		vaultName: env.VAULT_NAME?.trim() || null,
		sync: syncTarget(env),
		metricsPort: metricsPort(env.METRICS_PORT),
		adminEmails: parseAdminEmails(env.ADMIN_EMAILS),
		google:
			clientId && clientSecret
				? {
						issuer,
						clientId,
						clientSecret,
						redirectUri: `${origin.origin}/auth/google/callback`
					}
				: null
	};
}

export type Settings = ReturnType<typeof readSettings>;
