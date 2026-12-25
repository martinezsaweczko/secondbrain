/** Process-wide auth state for the server routes. */
import { config } from '../config.ts';
import { db } from '../db/app.ts';
import { createOidcClient, type OidcClient } from './oidc.ts';
import { findSession, type SessionRow } from './sessions.ts';
import { createTtlCache } from './ttl-cache.ts';

/** Sessions by token hash, 5 s; whatever ends or changes one invalidates it. */
export const sessionCache = createTtlCache<string, SessionRow>({
	load: (hash) => findSession(db(), hash),
	ttlMs: 5000
});

let google: OidcClient | null | undefined;
/** The Google OIDC client, or null when Google sign-in is not configured. */
export function googleClient(): OidcClient | null {
	if (google === undefined) {
		const settings = config().google;
		google = settings ? createOidcClient(settings) : null;
	}
	return google;
}
