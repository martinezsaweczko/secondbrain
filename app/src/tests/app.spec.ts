/**
 * The wiring: the real hook, callback route, sign-out routes and admin page against a real MySQL
 * and the fake provider. Only the settings are replaced, and Kit's `resolve`.
 */
import { isRedirect, type RequestEvent } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { startFakeOidc, type FakeOidc } from '../lib/server/auth/fake-oidc.ts';
import { sessionCache } from '../lib/server/auth/index.ts';
import { hashToken, newSessionToken } from '../lib/server/auth/session.ts';
import { closeDb } from '../lib/server/db/app.ts';
import { sessions, users } from '../lib/server/db/schema.ts';
import { createTestDb, type TestDb } from '../lib/server/db/test-db.ts';
import type { Settings } from '../lib/server/settings.ts';

const ORIGIN = 'http://localhost:3000';
const SECRET = 'test-secret-that-is-long-enough-123456';
const SESSION_COOKIE = '__Host-sb_session';
const state = vi.hoisted(() => ({ settings: {} as Settings }));
vi.mock('#lib/server/config.ts', () => ({ config: () => state.settings }));

const { handle, handleError } = await import('../hooks.server.ts');
const start = await import('../routes/auth/google/+server.ts');
const callback = await import('../routes/auth/google/callback/+server.ts');
const logout = await import('../routes/logout/+server.ts');
const logoutAll = await import('../routes/logout/all/+server.ts');
const readyz = await import('../routes/readyz/+server.ts');
const login = await import('../routes/login/+page.server.ts');
const people = await import('../routes/admin/people/+page.server.ts');
const adminLayout = await import('../routes/admin/+layout.server.ts');

let t: TestDb;
let provider: FakeOidc;

beforeAll(async () => {
	t = await createTestDb();
	provider = await startFakeOidc({ clientId: 'client', clientSecret: 'secret' });
	state.settings = {
		databaseUrl: t.url,
		publicOrigin: ORIGIN,
		sessionSecret: SECRET,
		cookieSecure: true,
		adminEmails: new Set(['boss@example.com']),
		google: {
			issuer: provider.issuer,
			clientId: 'client',
			clientSecret: 'secret',
			redirectUri: `${ORIGIN}/auth/google/callback`
		}
	};
}, 60_000);

afterAll(async () => {
	await closeDb();
	await t.drop();
	await provider.close();
});

beforeEach(async () => {
	await t.db.delete(users);
	sessionCache.invalidate();
});

type Options = Record<string, unknown> | undefined;

/** A browser's cookies, remembering the attributes each was last written with. */
function jar(initial: Record<string, string> = {}) {
	const values = new Map(Object.entries(initial));
	const written: { name: string; value: string | null; options: Options }[] = [];
	return {
		values,
		written,
		get: (name: string) => values.get(name),
		set(name: string, value: string, options: Options) {
			values.set(name, value);
			written.push({ name, value, options });
		},
		delete(name: string, options: Options) {
			values.delete(name);
			written.push({ name, value: null, options });
		}
	};
}
type Jar = ReturnType<typeof jar>;

interface Call {
	cookies?: Jar;
	method?: string;
	origin?: string | null;
	body?: BodyInit;
	type?: string;
	/** A remote function request: Kit takes the route and URL from a header of the caller's. */
	remote?: boolean;
}

/** An event as Kit hands it to the hook; the route id is the path unless given. */
function event(url: string, call: Call = {}, routeId?: string | null) {
	const { cookies = jar(), method = 'GET', body, type } = call;
	const full = new URL(url, ORIGIN);
	const origin = call.origin === undefined && method !== 'GET' ? ORIGIN : call.origin;
	const headers: Record<string, string> = {};
	if (origin) headers.origin = origin;
	if (type) headers['content-type'] = type;
	return {
		url: full,
		request: new Request(full, { method, headers, body }),
		route: { id: routeId === undefined ? full.pathname : routeId },
		cookies,
		isRemoteRequest: !!call.remote,
		locals: { user: null }
	} as unknown as RequestEvent;
}

/** Through the hook, with a stand-in for the route that records whether it was reached. */
async function visit(url: string, call: Call = {}, routeId?: string | null) {
	const e = event(url, call, routeId);
	const resolve = vi.fn(async () => new Response('page'));
	const response = await handle({ event: e, resolve } as never);
	return { response, reached: resolve.mock.calls.length > 0, event: e };
}

/** The redirect a route throws. */
async function redirected(run: () => unknown) {
	try {
		await run();
	} catch (err) {
		if (isRedirect(err)) return err.location;
		throw err;
	}
	throw new Error('expected a redirect');
}

async function signIn(email: string, sub = email) {
	provider.setIdentity({ sub, email, name: sub });
	const cookies = jar();
	const to = await redirected(() => start.GET(event('/auth/google', { cookies }) as never));
	const back = new URL((await fetch(to, { redirect: 'manual' })).headers.get('location')!);
	const location = await redirected(() =>
		callback.GET(event(back.pathname + back.search, { cookies }) as never)
	);
	return { cookies, location };
}

const account = async (email: string) =>
	(await t.db.select().from(users).where(eq(users.email, email)))[0];

/** The People page's form, sent the way Kit does: through the hook, then the action. */
async function decide(cookies: Jar, decision: string, id: number) {
	const call = () => ({
		cookies,
		method: 'POST',
		type: 'application/x-www-form-urlencoded',
		body: new URLSearchParams({ decision, id: String(id) })
	});
	const hooked = await visit('/admin/people', call());
	if (!hooked.reached) return hooked.response.status;
	const e = event('/admin/people', call());
	e.locals.user = hooked.event.locals.user;
	try {
		return await people.actions.default(e as never);
	} catch (err) {
		if (isRedirect(err)) return err.location;
		throw err;
	}
}

describe('default deny', () => {
	const routes = (readdirSync(path.resolve('src/routes'), { recursive: true }) as string[])
		.filter((file) => /(^|\/)\+(page\.svelte|server\.ts)$/.test(file))
		.map((file) => `/${path.dirname(file)}`.replace('/.', '/'));
	const open = [
		'/login',
		'/auth/google',
		'/auth/google/callback',
		'/logout',
		'/healthz',
		'/readyz'
	];

	it('protects every route that exists, except the public ones', async () => {
		expect(routes).toEqual(expect.arrayContaining([...open, '/', '/settings', '/admin/people']));
		for (const route of routes) {
			expect((await visit(route)).reached, `GET ${route}`).toBe(open.includes(route));
			const posted = await visit(route, { method: 'POST' });
			expect(posted.reached, `POST ${route}`).toBe(open.includes(route));
		}
	});

	it('protects a path no route matches', async () => {
		const { response, reached } = await visit('/nothing/here', {}, null);
		expect(reached).toBe(false);
		expect(response.headers.get('location')).toBe('/login?next=%2Fnothing%2Fhere');
	});
});

describe('hook', () => {
	it('puts the security headers on redirects, refusals and pages', async () => {
		for (const response of [
			(await visit('/')).response,
			(await visit('/', { method: 'POST' })).response,
			(await visit('/login')).response
		]) {
			expect(response.headers.get('x-content-type-options')).toBe('nosniff');
			expect(response.headers.get('x-frame-options')).toBe('DENY');
			expect(response.headers.get('cache-control')).toBe('no-store');
			expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
			expect(response.headers.get('strict-transport-security')).toBeNull();
		}
		state.settings.publicOrigin = 'https://brain.example.com';
		const { response } = await visit('/');
		state.settings.publicOrigin = ORIGIN;
		expect(response.headers.get('strict-transport-security')).toContain('max-age=');
	});

	it('refuses JSON and other posts from elsewhere before anything else', async () => {
		const { cookies } = await signIn('boss@example.com');
		for (const origin of [null, 'https://evil.example', 'null']) {
			const { response, reached } = await visit('/settings', {
				cookies,
				method: 'POST',
				origin,
				type: 'application/json',
				body: '{}'
			});
			expect(response.status).toBe(403);
			expect(reached).toBe(false);
		}
	});

	it('keeps readers out of /admin for every method, in the hook and in the route', async () => {
		const boss = await signIn('boss@example.com');
		const reader = await signIn('reader@example.com');
		const { id } = await account('reader@example.com');
		expect(await decide(boss.cookies, 'allow', id)).toContain('done=allowed');
		for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'DELETE']) {
			const { response, reached } = await visit('/admin/people', {
				cookies: reader.cookies,
				method
			});
			expect(response.status, method).toBe(403);
			expect(reached).toBe(false);
		}
		const e = event('/admin/people', { method: 'POST', body: 'decision=block&id=1' });
		for (const user of [null, { id, role: 'user', status: 'approved' }] as const) {
			e.locals.user = user && { ...user, email: '', name: '' };
			expect(() => adminLayout.load(e as never)).toThrow();
			await expect(async () => people.load(e as never)).rejects.toMatchObject({ status: 403 });
			await expect(async () => people.actions.default(e as never)).rejects.toMatchObject({
				status: 403
			});
		}
	});

	it('believes neither the route nor the path of a remote request', async () => {
		const spoofed = ['/healthz', '/readyz', '/login', '/logout'];
		for (const path of spoofed) {
			const { response, reached } = await visit(path, { method: 'POST', remote: true });
			expect(reached, path).toBe(false);
			expect(response.status).toBe(401);
			expect((await visit(path, { remote: true })).reached, path).toBe(false);
		}
		await signIn('boss@example.com');
		const reader = await signIn('reader@example.com');
		for (const path of spoofed) {
			const { reached } = await visit(path, { cookies: reader.cookies, remote: true });
			expect(reached, `pending ${path}`).toBe(false);
		}
		const cross = await visit('/healthz', { method: 'POST', remote: true, origin: null });
		expect(cross.response.status).toBe(403);
		// approved: the call goes through whatever path it claims, so admin functions guard themselves
		await t.db.update(users).set({ status: 'approved' });
		sessionCache.invalidate();
		const claimed = await visit('/admin/people', { cookies: reader.cookies, remote: true });
		expect(claimed.reached).toBe(true);
		expect(claimed.event.locals.user?.role).toBe('user');
	});

	it('answers the probes without a session or the database being read', async () => {
		const spy = vi.spyOn(sessionCache, 'get').mockRejectedValue(new Error('down'));
		const cookies = jar({ [SESSION_COOKIE]: newSessionToken() });
		expect((await visit('/healthz', { cookies })).reached).toBe(true);
		expect((await visit('/readyz', { cookies })).reached).toBe(true);
		expect(spy).not.toHaveBeenCalled();
		spy.mockRestore();
	});

	it('says ready only while the database answers, and nothing more', async () => {
		const ok = await readyz.GET(event('/readyz') as never);
		expect([ok.status, await ok.text()]).toEqual([200, 'ok']);
		const url = state.settings.databaseUrl;
		await closeDb();
		state.settings.databaseUrl = 'mysql://nobody:wrong@127.0.0.1:9/none';
		const down = await readyz.GET(event('/readyz') as never);
		await closeDb();
		state.settings.databaseUrl = url;
		expect([down.status, await down.text()]).toEqual([503, 'unavailable']);
	});

	it('shows an error page, and lets nobody in, when the database cannot be read', async () => {
		const spy = vi.spyOn(sessionCache, 'get').mockRejectedValue(new Error('down'));
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const cookies = jar({ [SESSION_COOKIE]: newSessionToken() });
		const { response, reached } = await visit('/', { cookies });
		expect(response.status).toBe(503);
		expect(reached).toBe(false);
		expect(await response.text()).toContain('can’t reach its database');
		spy.mockRestore();
		log.mockRestore();
	});

	it('logs no email, token, SQL or value when a query fails', async () => {
		const { cookies } = await signIn('secret.person@example.com');
		const logged: unknown[] = [];
		const spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((level) =>
			vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args))
		);
		sessionCache.invalidate();
		await t.pool.query('RENAME TABLE sessions TO sessions_gone');
		try {
			expect((await visit('/', { cookies })).response.status).toBe(503);
			await signIn('secret.person@example.com'); // the sign-in callback fails the same way
			// and what Kit passes on when a page's load or action fails
			const failed = await t.db
				.select()
				.from(sessions)
				.where(eq(sessions.tokenHash, hashToken(cookies.get(SESSION_COOKIE)!)))
				.catch((error: unknown) => error);
			expect(String(failed)).toContain('select'); // the raw error does carry the statement
			handleError({ kind: 'unknown', error: failed, event: event('/') } as never);
		} finally {
			await t.pool.query('RENAME TABLE sessions_gone TO sessions');
			spies.forEach((spy) => spy.mockRestore());
		}
		const text = JSON.stringify(logged);
		expect(text).toContain('ER_NO_SUCH_TABLE');
		expect(text).not.toMatch(/secret\.person|select|insert|delete from|token_hash/i);
		expect(text).not.toContain(cookies.get(SESSION_COOKIE));
		expect(text).not.toContain(hashToken(cookies.get(SESSION_COOKIE)!));
	});
});

describe('the sign-in page', () => {
	const load = (query: string, user: App.Locals['user'] = null) => {
		const e = event(`/login${query}`);
		e.locals.user = user;
		return login.load(e as never);
	};
	const someone = { id: 1, email: '', name: '', role: 'user', status: 'approved' } as const;
	const evil = [
		'https://evil.example',
		'//evil.example',
		'/\\evil.example',
		'/..//evil.example',
		`/${'a'.repeat(600)}`
	];

	it('never sends anyone, or the Google button, to another site', async () => {
		for (const next of evil) {
			const query = `?next=${encodeURIComponent(next)}`;
			expect(await load(query), next).toMatchObject({ next: '/' });
			expect(await redirected(() => load(query, someone)), next).toBe('/');
		}
		expect(await redirected(() => load('?next=%2Fsettings', someone))).toBe('/settings');
	});
});

describe('callback and cookies', () => {
	it('sets httpOnly, Secure, SameSite=Lax cookies and spends the flow cookie', async () => {
		const { cookies } = await signIn('ana@example.com');
		const flow = cookies.written.filter((c) => c.name === 'sb_oidc');
		expect(flow[0].options).toMatchObject({
			httpOnly: true,
			secure: true,
			sameSite: 'lax',
			path: '/auth/google',
			maxAge: 600
		});
		expect(flow[1].value).toBeNull();
		const session = cookies.written.find((c) => c.name === SESSION_COOKIE)!;
		expect(session.options).toEqual({
			httpOnly: true,
			secure: true,
			sameSite: 'lax',
			path: '/',
			maxAge: 30 * 86400
		});
		const [row] = await t.db.select().from(sessions);
		expect(row.tokenHash).toBe(hashToken(session.value!));
		expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(30 * 86_400_000);
	});

	it('replaces this device’s session at a new sign-in and sweeps expired ones', async () => {
		const first = await signIn('boss@example.com');
		await signIn('boss@example.com'); // another device
		await t.db.insert(sessions).values({
			tokenHash: 'f'.repeat(64),
			userId: (await account('boss@example.com')).id,
			createdAt: new Date(0),
			lastRenewedAt: new Date(0),
			expiresAt: new Date(1000)
		});
		const old = first.cookies.values.get(SESSION_COOKIE)!;
		const to = await redirected(() => start.GET(event('/auth/google', first) as never));
		const back = new URL((await fetch(to, { redirect: 'manual' })).headers.get('location')!);
		await redirected(() => callback.GET(event(back.pathname + back.search, first) as never));
		const hashes = (await t.db.select().from(sessions)).map((r) => r.tokenHash);
		expect(hashes).toHaveLength(2);
		expect(hashes).toContain(hashToken(first.cookies.values.get(SESSION_COOKIE)!));
		expect(hashes).not.toContain(hashToken(old));
	});

	it('sets no session when the state does not match', async () => {
		const cookies = jar();
		const location = await redirected(() =>
			callback.GET(event('/auth/google/callback?state=x&code=y', { cookies }) as never)
		);
		expect(location).toBe('/login?error=google');
		expect(cookies.values.has(SESSION_COOKIE)).toBe(false);
	});

	it('restores a blocked owner listed in ADMIN_EMAILS at the next sign-in', async () => {
		await signIn('boss@example.com');
		await t.db.update(users).set({ status: 'blocked', role: 'user' });
		const { cookies } = await signIn('boss@example.com');
		expect((await visit('/admin/people', { cookies })).reached).toBe(true);
	});
});

describe('block cuts an existing session', () => {
	it('sign in, wait, be allowed, be blocked, be cut off', async () => {
		const boss = await signIn('boss@example.com');
		const reader = await signIn('reader@example.com');
		const at = async () => (await visit('/', { cookies: reader.cookies })).response;
		expect((await at()).headers.get('location')).toBe('/pending');

		const { id } = await account('reader@example.com');
		expect(await decide(boss.cookies, 'allow', id)).toBe(`/admin/people?done=allowed&person=${id}`);
		expect((await visit('/', { cookies: reader.cookies })).reached).toBe(true);

		expect(await decide(boss.cookies, 'block', id)).toBe(`/admin/people?done=blocked&person=${id}`);
		expect((await at()).headers.get('location')).toBe('/login');

		const again = await signIn('reader@example.com');
		const home = await visit('/', { cookies: again.cookies });
		expect(home.response.headers.get('location')).toBe('/blocked');

		expect(await decide(boss.cookies, 'allow', id)).toContain('done=allowed');
		expect((await account('reader@example.com')).status).toBe('approved');
		// allowing again does not bring the old cookie back
		expect((await at()).headers.get('location')).toBe('/login');
	});

	it('refuses the admin blocking themselves and unknown forms', async () => {
		const boss = await signIn('boss@example.com');
		const { id } = await account('boss@example.com');
		expect(await decide(boss.cookies, 'block', id)).toMatchObject({ status: 409 });
		expect(await decide(boss.cookies, 'delete', id)).toMatchObject({ status: 400 });
		expect(await decide(boss.cookies, 'allow', 999_999)).toMatchObject({ status: 409 });
		expect((await account('boss@example.com')).status).toBe('approved');
	});
});

/** Another device's copy of the same cookies. */
const copy = (from: Jar) => jar(Object.fromEntries(from.values));

/** As if the session had last been renewed two days ago. */
async function age() {
	await t.db.update(sessions).set({ lastRenewedAt: new Date(Date.now() - 2 * 86_400_000) });
	sessionCache.invalidate();
}

const rows = () => t.db.select().from(sessions);
const signOut = (cookies: Jar) =>
	redirected(() => logout.POST(event('/logout', { cookies, method: 'POST' }) as never));
const status = async (cookies: Jar) =>
	(await visit('/', { cookies })).response.headers.get('location') ?? 'in';

describe('session renewal', () => {
	it('extends the same session and sends the same token again', async () => {
		const { cookies } = await signIn('boss@example.com');
		const token = cookies.values.get(SESSION_COOKIE);
		await age();
		await t.db.update(sessions).set({ expiresAt: new Date(Date.now() + 1000 * 3600) });
		cookies.written.length = 0;
		expect((await visit('/', { cookies })).reached).toBe(true);
		expect(cookies.written).toEqual([
			{
				name: SESSION_COOKIE,
				value: token,
				options: expect.objectContaining({ secure: true, httpOnly: true, maxAge: 30 * 86400 })
			}
		]);
		const [row, ...more] = await rows();
		expect(more).toEqual([]);
		expect(row.expiresAt.getTime() - Date.now()).toBeGreaterThan(29 * 86_400_000);
		expect(Date.now() - row.lastRenewedAt.getTime()).toBeLessThan(10_000);
	});

	it('leaves a fresh session alone', async () => {
		const { cookies } = await signIn('boss@example.com');
		cookies.written.length = 0;
		await visit('/', { cookies });
		expect(cookies.written).toEqual([]);
	});

	it('refuses an expired session, even a cached one', async () => {
		const { cookies } = await signIn('boss@example.com');
		await t.db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) });
		sessionCache.invalidate();
		expect(await status(cookies)).toBe('/login');
		expect(cookies.written.filter((c) => c.name === SESSION_COOKIE)).toHaveLength(1);
	});

	it('does not renew on the way out', async () => {
		const { cookies } = await signIn('boss@example.com');
		await age();
		cookies.written.length = 0;
		for (const route of ['/logout', '/logout/all']) {
			await visit(route, { cookies, method: 'POST' });
		}
		expect(cookies.written).toEqual([]);
	});
});

describe('the sign-out race', () => {
	it('a cookie renewed by a request in flight is dead after sign out', async () => {
		const { cookies } = await signIn('boss@example.com');
		await age();
		const inFlight = copy(cookies);
		expect((await visit('/', { cookies: inFlight })).reached).toBe(true);
		await signOut(cookies);
		// the late response puts the renewed cookie back into the browser
		cookies.values.set(SESSION_COOKIE, inFlight.values.get(SESSION_COOKIE)!);
		expect(await status(cookies)).toBe('/login');
		expect(await rows()).toEqual([]);
	});

	it('a renewal that runs after the sign out sends no cookie and recreates nothing', async () => {
		const { cookies } = await signIn('boss@example.com');
		await age();
		const inFlight = copy(cookies);
		const get = sessionCache.get.bind(sessionCache);
		// the request has read its session; the sign out happens before it gets to renew
		const spy = vi.spyOn(sessionCache, 'get').mockImplementationOnce(async (hash) => {
			const found = await get(hash);
			await signOut(cookies);
			return found;
		});
		const { response, reached } = await visit('/', { cookies: inFlight });
		spy.mockRestore();
		expect(reached).toBe(false);
		expect(response.headers.get('location')).toBe('/login');
		expect(inFlight.written).toEqual([]);
		expect(await rows()).toEqual([]);
	});

	it('two requests renewing at once both go through', async () => {
		const { cookies } = await signIn('boss@example.com');
		await age();
		const results = await Promise.all([
			visit('/', { cookies: copy(cookies) }),
			visit('/', { cookies: copy(cookies) })
		]);
		expect(results.map((r) => r.reached)).toEqual([true, true]);
	});
});

describe('changes made by another process', () => {
	it('take effect within 5 seconds', async () => {
		const { cookies } = await signIn('boss@example.com');
		let now = Date.now();
		const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
		try {
			expect(await status(cookies)).toBe('in');
			await t.db.delete(sessions); // not through this process's cache
			now += 4999;
			expect(await status(cookies)).toBe('in');
			now += 2;
			expect(await status(cookies)).toBe('/login');
		} finally {
			clock.mockRestore();
		}
	});
});

describe('signing out', () => {
	it('this device: its session ends, a copy of its cookie too, other devices stay', async () => {
		const phone = await signIn('boss@example.com');
		const laptop = await signIn('boss@example.com');
		const stolen = copy(phone.cookies);
		expect(await status(stolen)).toBe('in');
		expect(await signOut(phone.cookies)).toBe('/login');
		expect(phone.cookies.values.has(SESSION_COOKIE)).toBe(false);
		expect(await status(stolen)).toBe('/login'); // at once in this process
		expect(await status(laptop.cookies)).toBe('in');
		expect(await rows()).toHaveLength(1);
	});

	it('everywhere: every session of the account ends, and only of that account', async () => {
		const phone = await signIn('boss@example.com');
		const laptop = await signIn('boss@example.com');
		const other = await signIn('reader@example.com');
		const hooked = await visit('/logout/all', { cookies: phone.cookies, method: 'POST' });
		expect(hooked.reached).toBe(true);
		expect(await status(laptop.cookies)).toBe('in');
		const e = event('/logout/all', { cookies: phone.cookies, method: 'POST' });
		e.locals.user = hooked.event.locals.user;
		expect(await redirected(() => logoutAll.POST(e as never))).toBe('/login');
		expect(await status(laptop.cookies)).toBe('/login');
		expect(await status(other.cookies)).toBe('/pending');
		expect(await rows()).toHaveLength(1);
	});

	it('is POST only, and there is no other way in', () => {
		expect(Object.keys(logout)).toEqual(['POST']);
		expect(Object.keys(logoutAll)).toEqual(['POST']);
	});
});
