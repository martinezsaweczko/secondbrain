import { describe, expect, it } from 'vitest';
import type { CurrentUser } from '../../types.ts';
import type { UserRow } from '../db/schema.ts';
import { decideAccess, fromRow, resolveSession } from './current.ts';
import {
	hashToken,
	needsRenewal,
	newSessionToken,
	sessionCookieName,
	SESSION_TTL_SECONDS
} from './session.ts';
import { readToken, signToken } from './signed.ts';

const secret = 'test-secret-that-is-long-enough-123456';
const now = Date.UTC(2026, 10, 19, 9, 0, 0);

const row = (over: Partial<UserRow> = {}): UserRow => ({
	id: 7,
	email: 'ana@example.com',
	googleSub: 'sub-ana',
	name: 'Ana',
	pictureUrl: null,
	status: 'approved',
	role: 'user',
	createdAt: new Date(now),
	approvedAt: new Date(now),
	approvedBy: null,
	blockedAt: null,
	lastLoginAt: null,
	historyMonths: 6,
	speechModel: 'whisper',
	editableFolders: null,
	...over
});

describe('signed tokens', () => {
	it('rejects tampering, a wrong secret, another purpose and garbage', () => {
		const token = signToken({ a: 1 }, secret, 'flow');
		const [payload, sig] = token.split('.');
		expect(readToken(token, secret, 'flow')).toEqual({ a: 1 });
		const forged = Buffer.from(JSON.stringify({ a: 2 })).toString('base64url');
		// always a different character: a fixed ending could be the signature's own
		const cut = sig.replace(/^./, (c) => (c === 'A' ? 'B' : 'A'));
		for (const bad of [`${forged}.${sig}`, `${payload}.${cut}`, `${token}.x`, '']) {
			expect(readToken(bad, secret, 'flow'), bad).toBeNull();
		}
		expect(readToken(token, secret, 'other')).toBeNull();
		expect(readToken(token, 'other-secret-that-is-long-enough-000', 'flow')).toBeNull();
		expect(readToken(undefined, secret, 'flow')).toBeNull();
	});
});

describe('session tokens', () => {
	it('are 256 random bits, stored as a SHA-256 hash, in a __Host- cookie when Secure', () => {
		const token = newSessionToken();
		expect(Buffer.from(token, 'base64url')).toHaveLength(32);
		expect(newSessionToken()).not.toBe(token);
		expect(hashToken(token)).toMatch(/^[0-9a-f]{64}$/);
		expect(sessionCookieName(true)).toBe('__Host-sb_session');
		expect(sessionCookieName(false)).toBe('sb_session');
		expect(SESSION_TTL_SECONDS).toBe(30 * 86400);
	});

	it('are renewed only once older than a day', () => {
		const at = new Date(now);
		expect(needsRenewal(at, now + 86_400_000)).toBe(false);
		expect(needsRenewal(at, now + 86_401_000)).toBe(true);
	});
});

describe('resolveSession', () => {
	const token = newSessionToken();
	const session = {
		user: row(),
		createdAt: new Date(now),
		lastRenewedAt: new Date(now),
		expiresAt: new Date(now + 1000)
	};
	const load = async (hash: string) => (hash === hashToken(token) ? session : null);

	it('finds the person by the hash of the token, until the session expires', async () => {
		expect((await resolveSession(token, load, now))?.user).toEqual(fromRow(row()));
		expect(await resolveSession(token, load, now + 1000)).toBeNull();
		expect(await resolveSession(newSessionToken(), load, now)).toBeNull();
		expect(await resolveSession(undefined, load, now)).toBeNull();
	});

	it('does not look up a value that is not a token', async () => {
		let asked = 0;
		for (const bad of ['', 'a', `${token}x`, `${token.slice(1)}!`]) {
			await resolveSession(bad, async () => (asked++, null), now);
		}
		expect(asked).toBe(0);
	});
});

describe('decideAccess', () => {
	const user = (over: Partial<CurrentUser> = {}): CurrentUser => ({
		...fromRow(row()),
		...over
	});
	const go = (u: CurrentUser | null, route: string | null, method = 'GET', path = route ?? '/x') =>
		decideAccess(u, method, route, path);

	it('lets anyone reach sign-in, its callback, sign out and the health check', () => {
		for (const route of [
			'/login',
			'/auth/google',
			'/auth/google/callback',
			'/logout',
			'/healthz',
			'/readyz'
		]) {
			expect(go(null, route)).toEqual({ kind: 'pass' });
		}
	});

	it('denies the signed-out by default, unknown paths included', () => {
		expect(go(null, '/')).toEqual({ kind: 'redirect', location: '/login' });
		expect(decideAccess(null, 'GET', '/settings', '/settings', '?a=1')).toEqual({
			kind: 'redirect',
			location: '/login?next=%2Fsettings%3Fa%3D1'
		});
		for (const route of ['/a-new-page', '/logout/all', '/loginx', null]) {
			expect(go(null, route), String(route)).toMatchObject({ kind: 'redirect' });
			for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
				expect(go(null, route, method)).toMatchObject({ kind: 'deny', status: 401 });
			}
		}
	});

	it('keeps pending and blocked accounts on their own notice', () => {
		for (const [status, home, other] of [
			['pending', '/pending', '/blocked'],
			['blocked', '/blocked', '/pending']
		] as const) {
			const u = user({ status, role: 'admin' });
			for (const route of ['/', '/settings', '/admin/people', other, null]) {
				expect(go(u, route)).toEqual({ kind: 'redirect', location: home });
			}
			expect(go(u, home)).toEqual({ kind: 'pass' });
			expect(go(u, home, 'POST')).toMatchObject({ kind: 'deny', status: 403 });
			expect(go(u, '/logout/all', 'POST')).toMatchObject({ kind: 'deny', status: 403 });
			expect(go(u, '/logout', 'POST')).toEqual({ kind: 'pass' });
		}
	});

	it('opens /admin to approved admins only, for every method', () => {
		const reader = user();
		for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'OPTIONS']) {
			for (const route of ['/admin', '/admin/people', '/(app)/admin/new']) {
				expect(go(reader, route, method), `${method} ${route}`).toMatchObject({
					kind: 'deny',
					status: 403
				});
			}
		}
		// an unmatched or oddly spelled path under /admin is refused too
		expect(decideAccess(reader, 'GET', null, '/%61dmin/x')).toMatchObject({ status: 403 });
		expect(go(reader, '/administrators')).toEqual({ kind: 'pass' });
		expect(go(user({ role: 'admin' }), '/admin/people', 'POST')).toEqual({ kind: 'pass' });
		expect(go(reader, '/pending')).toEqual({ kind: 'redirect', location: '/' });
	});

	it('keeps the return address short after normalising it', () => {
		const long = `/${'é'.repeat(200)}`; // 201 characters, 1201 once percent-encoded
		expect(decideAccess(null, 'GET', null, long)).toEqual({
			kind: 'redirect',
			location: '/login'
		});
	});
});
