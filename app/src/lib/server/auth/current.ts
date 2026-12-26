/** Who is asking, and may they go there. Pure: the hook passes the cookie and a row loader. */
import type { CurrentUser } from '../../types.ts';
import type { UserRow } from '../db/schema.ts';
import { sanitizeNext } from './next.ts';
import { hashToken, isSessionToken } from './session.ts';
import type { SessionRow } from './sessions.ts';

export function fromRow(row: UserRow): CurrentUser {
	return {
		id: row.id,
		email: row.email,
		name: row.name || row.email,
		role: row.role,
		status: row.status
	};
}

/** The person behind a session cookie, or null when there is no live session for it. */
export async function resolveSession(
	token: string | undefined,
	load: (hash: string) => Promise<SessionRow | null>,
	now = Date.now()
): Promise<{ user: CurrentUser; hash: string; createdAt: Date; lastRenewedAt: Date } | null> {
	if (!isSessionToken(token)) return null;
	const hash = hashToken(token);
	const row = await load(hash);
	if (!row || row.expiresAt.getTime() <= now) return null;
	const { createdAt, lastRenewedAt } = row;
	return { user: fromRow(row.user), hash, createdAt, lastRenewedAt };
}

export type Access =
	| { kind: 'pass' }
	| { kind: 'redirect'; location: string }
	| { kind: 'deny'; status: 401 | 403; reason: 'signIn' | 'notApproved' | 'adminOnly' };

export const PENDING_PATH = '/pending';
export const BLOCKED_PATH = '/blocked';

/** The only routes reachable without an approved account. Everything else is denied by default. */
export const PUBLIC_ROUTES: ReadonlySet<string> = new Set([
	'/login',
	'/auth/google',
	'/auth/google/callback',
	// only clears this device's cookie, so it must also work once the session is revoked
	'/logout',
	'/healthz',
	'/readyz'
]);

/** A route id without its `(group)` segments: `/(app)/admin` is `/admin`. */
const bare = (routeId: string) => routeId.replace(/\/\([^/]*\)(?=\/|$)/g, '') || '/';

const isAdminPath = (path: string) => path === '/admin' || path.startsWith('/admin/');

const decode = (pathname: string) => {
	try {
		return decodeURI(pathname);
	} catch {
		return pathname;
	}
};

/**
 * The guard. It decides on the matched route id (what will actually run), not on the spelling of
 * the URL; an unmatched path is protected like any other.
 */
export function decideAccess(
	user: CurrentUser | null,
	method: string,
	routeId: string | null,
	pathname: string,
	search = ''
): Access {
	const route = routeId === null ? null : bare(routeId);
	if (route !== null && PUBLIC_ROUTES.has(route)) return { kind: 'pass' };
	const navigating = method === 'GET' || method === 'HEAD';

	if (!user) {
		if (!navigating) return { kind: 'deny', status: 401, reason: 'signIn' };
		const next = sanitizeNext(pathname + search);
		const query = next === '/' ? '' : `?next=${encodeURIComponent(next)}`;
		return { kind: 'redirect', location: `/login${query}` };
	}

	if (user.status !== 'approved') {
		const home = user.status === 'blocked' ? BLOCKED_PATH : PENDING_PATH;
		if (navigating && route === home) return { kind: 'pass' };
		if (!navigating) return { kind: 'deny', status: 403, reason: 'notApproved' };
		return { kind: 'redirect', location: home };
	}

	if (route === PENDING_PATH || route === BLOCKED_PATH) return { kind: 'redirect', location: '/' };
	const admin = (route !== null && isAdminPath(route)) || isAdminPath(decode(pathname));
	if (admin && user.role !== 'admin') return { kind: 'deny', status: 403, reason: 'adminOnly' };
	return { kind: 'pass' };
}
