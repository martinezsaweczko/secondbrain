import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { users } from '../db/schema.ts';
import { createTestDb, type TestDb } from '../db/test-db.ts';
import { findUserByEmail, findUserById, parseAdminEmails, signInGoogleUser } from './accounts.ts';
import { startFakeOidc, type FakeOidc } from './fake-oidc.ts';
import {
	beginSignIn,
	finishSignIn,
	FLOW_TTL_SECONDS,
	identityFromClaims,
	type VerifiedIdentity
} from './google.ts';
import {
	acceptedIssuers,
	createOidcClient,
	MAX_EXCHANGES,
	OidcError,
	pkceChallenge,
	type OidcClient
} from './oidc.ts';

const SECRET = 'test-secret-that-is-long-enough-123456';
const CLIENT_ID = 'secondbrain-test.apps.example';
const CLIENT_SECRET = 'fake-client-secret';
const REDIRECT = 'http://app.test/auth/google/callback';

let provider: FakeOidc;
let client: OidcClient;

beforeAll(async () => {
	provider = await startFakeOidc({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
	client = createOidcClient({
		issuer: provider.issuer,
		clientId: CLIENT_ID,
		clientSecret: CLIENT_SECRET,
		redirectUri: REDIRECT
	});
});
afterAll(() => provider.close());
beforeEach(() => {
	provider.setOverrides({});
	provider.setIdentity({ sub: 'sub-ana', email: 'Ana@Example.com', name: 'Ana Pérez' });
});

/** Browser stand-in: start, follow the provider's consent redirect, return to the callback. */
async function roundTrip(
	next: string | null = '/settings',
	tamper: (params: URLSearchParams) => void = () => {}
) {
	const { url, cookie } = await beginSignIn(client, SECRET, next);
	const res = await fetch(url, { redirect: 'manual' });
	expect(res.status).toBe(302);
	const back = new URL(res.headers.get('location')!);
	expect(back.origin + back.pathname).toBe(REDIRECT);
	tamper(back.searchParams);
	return { params: back.searchParams, cookie };
}

const reasonOf = async (promise: Promise<unknown>) => {
	try {
		await promise;
		return 'ok';
	} catch (err) {
		return err instanceof OidcError ? err.reason : `unexpected: ${(err as Error).message}`;
	}
};

describe('Google OIDC flow against a fake provider', () => {
	it('sends PKCE S256, state and nonce to the provider', async () => {
		const { url } = await beginSignIn(client, SECRET, '/');
		const q = new URL(url).searchParams;
		expect(q.get('client_id')).toBe(CLIENT_ID);
		expect(q.get('redirect_uri')).toBe(REDIRECT);
		expect(q.get('code_challenge_method')).toBe('S256');
		expect(q.get('code_challenge')).toMatch(/^[\w-]{43}$/);
		expect(q.get('state')).toMatch(/^[\w-]{43}$/);
		expect(q.get('nonce')).toMatch(/^[\w-]{43}$/);
		expect(q.get('scope')).toBe('openid email profile');
		expect(pkceChallenge('abc')).toBe('ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0');
	});

	it('completes: verified identity (lowercased email) and the sanitised next', async () => {
		const { params, cookie } = await roundTrip('/settings?a=1');
		const { identity, next } = await finishSignIn(client, SECRET, params, cookie);
		expect(identity).toEqual({
			sub: 'sub-ana',
			email: 'ana@example.com',
			name: 'Ana Pérez',
			picture: null
		});
		expect(next).toBe('/settings?a=1');
	});

	it('never carries an off-site next through the round trip', async () => {
		const { params, cookie } = await roundTrip('//evil.example/x');
		expect((await finishSignIn(client, SECRET, params, cookie)).next).toBe('/');
	});

	it('rejects a tampered state, a missing or forged cookie and an expired flow', async () => {
		// always a different character: a fixed one matches the random state now and then
		const tampered = await roundTrip('/', (p) =>
			p.set(
				'state',
				p.get('state')!.replace(/^./, (c) => (c === 'A' ? 'B' : 'A'))
			)
		);
		expect(await reasonOf(finishSignIn(client, SECRET, tampered.params, tampered.cookie))).toBe(
			'state'
		);
		const noCookie = await roundTrip();
		expect(await reasonOf(finishSignIn(client, SECRET, noCookie.params, undefined))).toBe('state');
		const forged = await roundTrip();
		expect(
			await reasonOf(
				finishSignIn(client, 'another-secret-xxxxxxxxxxxxxxxxxxxx', forged.params, forged.cookie)
			)
		).toBe('state');
		const late = await roundTrip();
		const later = Date.now() + (FLOW_TTL_SECONDS + 1) * 1000;
		expect(await reasonOf(finishSignIn(client, SECRET, late.params, late.cookie, later))).toBe(
			'state'
		);
	});

	it('reports a provider error (user cancelled) after checking state', async () => {
		const { params, cookie } = await roundTrip('/', (p) => {
			p.delete('code');
			p.set('error', 'access_denied');
		});
		expect(await reasonOf(finishSignIn(client, SECRET, params, cookie))).toBe('denied');
	});

	it('rejects a reused code and a code paired with another flow (PKCE)', async () => {
		const first = await roundTrip();
		await finishSignIn(client, SECRET, first.params, first.cookie);
		expect(await reasonOf(finishSignIn(client, SECRET, first.params, first.cookie))).toBe('token');
		const a = await roundTrip();
		const b = await roundTrip();
		b.params.set('code', a.params.get('code')!);
		expect(await reasonOf(finishSignIn(client, SECRET, b.params, b.cookie))).toBe('token');
	});

	it.each([
		[{ nonce: 'not-the-nonce' }, 'nonce'],
		[{ aud: 'someone-else' }, 'id_token'],
		[{ iss: 'https://evil.example' }, 'id_token'],
		[{ foreignKey: true }, 'id_token'],
		[{ expiresIn: -3600 }, 'id_token'],
		[{ email_verified: false }, 'unverified']
	])('rejects an ID token with %o', async (overrides, reason) => {
		provider.setOverrides(overrides);
		const { params, cookie } = await roundTrip();
		expect(await reasonOf(finishSignIn(client, SECRET, params, cookie))).toBe(reason);
	});

	it('accepts both of Google’s iss spellings and only exact ones elsewhere', () => {
		expect(acceptedIssuers('https://accounts.google.com')).toEqual([
			'https://accounts.google.com',
			'accounts.google.com'
		]);
		expect(acceptedIssuers('http://127.0.0.1:1')).toEqual(['http://127.0.0.1:1']);
	});

	it.each([
		['another authorized party', { azp: 'someone-else' }, 'id_token'],
		['several audiences and no azp', { aud: [CLIENT_ID, 'other'] }, 'id_token'],
		[
			'several audiences and a foreign azp',
			{ aud: [CLIENT_ID, 'other'], azp: 'other' },
			'id_token'
		],
		['several audiences with our azp', { aud: [CLIENT_ID, 'other'], azp: CLIENT_ID }, 'ok'],
		['our azp', { azp: CLIENT_ID }, 'ok']
	])('checks azp: %s', async (_, overrides, reason) => {
		provider.setOverrides(overrides);
		const { params, cookie } = await roundTrip();
		expect(await reasonOf(finishSignIn(client, SECRET, params, cookie))).toBe(reason);
	});

	it.each([
		' boss@example.com',
		'boss@example.com ',
		'boss@example.com\n',
		'bo\u00dfs@example.com',
		// KELVIN SIGN, which lowercases to an ASCII k
		'mar\u212a@example.com'
	])('refuses the address %j instead of cleaning it up', async (email) => {
		provider.setIdentity({ sub: 's', email });
		const { params, cookie } = await roundTrip();
		expect(await reasonOf(finishSignIn(client, SECRET, params, cookie))).toBe('unverified');
		expect(() => identityFromClaims({ sub: 's', email })).toThrow();
	});

	it('keeps only https pictures and falls back to the email for a missing name', () => {
		const id = identityFromClaims({
			sub: 's',
			email: 'Bo@X.org',
			picture: 'javascript:alert(1)'
		});
		expect(id).toEqual({ sub: 's', email: 'bo@x.org', name: 'bo@x.org', picture: null });
	});

	it('runs only so many code exchanges at once and refuses the rest at once', async () => {
		await client.authorizationUrl({ state: 's', nonce: 'n', verifier: 'v' }); // discovery done
		const answers: ((res: Response) => void)[] = [];
		const fetching = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(() => new Promise((answer) => answers.push(answer)));
		try {
			const running = Array.from({ length: MAX_EXCHANGES }, () =>
				client.exchangeCode('junk', 'v').catch((err: OidcError) => err.reason)
			);
			await expect.poll(() => answers.length).toBe(MAX_EXCHANGES);
			await expect(client.exchangeCode('junk', 'v')).rejects.toMatchObject({ reason: 'busy' });
			expect(answers).toHaveLength(MAX_EXCHANGES);

			for (const answer of answers) answer(new Response('{}', { status: 400 }));
			expect(await Promise.all(running)).toEqual(Array(MAX_EXCHANGES).fill('token'));
			const next = client.exchangeCode('junk', 'v').catch((err: OidcError) => err.reason);
			await expect.poll(() => answers.length).toBe(MAX_EXCHANGES + 1);
			answers.at(-1)!(Response.json({ id_token: 'x' }));
			expect(await next).toBe('x');
		} finally {
			fetching.mockRestore();
		}
	});

	it('fails with a config error when the issuer is unreachable', async () => {
		const offline = createOidcClient({
			issuer: 'http://127.0.0.1:9',
			clientId: CLIENT_ID,
			clientSecret: CLIENT_SECRET,
			redirectUri: REDIRECT,
			timeoutMs: 2000
		});
		expect(await reasonOf(beginSignIn(offline, SECRET, '/'))).toBe('config');
	});
});

describe('accounts and ADMIN_EMAILS', () => {
	let t: TestDb;
	beforeAll(async () => {
		t = await createTestDb();
	}, 60_000);
	afterAll(async () => {
		await t.drop();
	});

	const admins = parseAdminEmails(' Boss@Example.com, repair@example.com;;nope ');
	const at = new Date('2026-11-19T10:00:00Z');
	const who = (sub: string, email: string): VerifiedIdentity => ({
		sub,
		email,
		name: sub,
		picture: null
	});

	it('parses a comma-separated, case-insensitive list', () => {
		expect([...admins]).toEqual(['boss@example.com', 'repair@example.com']);
		expect(parseAdminEmails(undefined).size).toBe(0);
	});

	it('matches the list exactly, never a part of an address', async () => {
		for (const email of [
			'oss@example.com',
			'xboss@example.com',
			'boss@example.co',
			'boss@example.com.evil.example',
			'boss+1@example.com'
		]) {
			const row = await signInGoogleUser(t.db, who(email, email), admins, at);
			expect(row, email).toMatchObject({ status: 'pending', role: 'user' });
		}
		// a non-ASCII entry is dropped rather than lowercased into somebody else's address
		expect(parseAdminEmails('mar\u212a@example.com').size).toBe(0);
	});

	it('compares email and Google id by their bytes, not by accent or case', async () => {
		await t.db.delete(users);
		const a = await signInGoogleUser(t.db, who('Sub-A', 'ana@example.com'), admins, at);
		const b = await signInGoogleUser(t.db, who('sub-a', 'an\u00e1@example.com'), admins, at);
		expect(b.id).not.toBe(a.id);
		expect((await findUserByEmail(t.db, 'ANA@example.com'))?.id).toBeUndefined();
		await t.db.delete(users);
	});

	it('creates a new account as a pending user, then refreshes it', async () => {
		const row = await signInGoogleUser(t.db, who('ana', 'ana@example.com'), admins, at);
		expect(row).toMatchObject({ status: 'pending', role: 'user' });
		expect(row.approvedAt).toBeNull();
		const later = new Date('2026-11-20T08:30:00Z');
		const again = await signInGoogleUser(t.db, who('ana', 'ana@example.com'), admins, later);
		expect(again.id).toBe(row.id);
		expect(again.lastLoginAt?.toISOString()).toBe(later.toISOString());
		expect(again.createdAt.toISOString()).toBe(at.toISOString());
	});

	it('makes a listed email an approved admin when the account is created', async () => {
		const row = await signInGoogleUser(t.db, who('boss', 'boss@example.com'), admins, at);
		expect(row).toMatchObject({ status: 'approved', role: 'admin', approvedBy: null });
		expect(row.approvedAt?.toISOString()).toBe(at.toISOString());
	});

	it.each(['pending', 'blocked'] as const)(
		'repairs a listed account that was %s at its next sign-in',
		async (status) => {
			await t.db.delete(users);
			const identity = who('repair', 'repair@example.com');
			const before = await signInGoogleUser(t.db, identity, new Set(), at);
			await t.db.update(users).set({ status, blockedAt: status === 'blocked' ? at : null });
			const after = await signInGoogleUser(t.db, identity, admins, at);
			expect(after).toMatchObject({
				id: before.id,
				status: 'approved',
				role: 'admin',
				blockedAt: null
			});
		}
	);

	it('never demotes or unblocks an email that is not listed', async () => {
		await t.db.delete(users);
		const identity = who('carl', 'carl@example.com');
		await signInGoogleUser(t.db, identity, admins, at);
		await t.db.update(users).set({ status: 'approved', role: 'admin' });
		expect(await signInGoogleUser(t.db, identity, admins, at)).toMatchObject({ role: 'admin' });
		await t.db.update(users).set({ status: 'blocked' });
		expect(await signInGoogleUser(t.db, identity, admins, at)).toMatchObject({
			status: 'blocked'
		});
	});

	it('refuses an email owned by another Google account, listed or not', async () => {
		await t.db.delete(users);
		const first = await signInGoogleUser(t.db, who('one', 'boss@example.com'), new Set(), at);
		const err = await signInGoogleUser(t.db, who('impostor', 'boss@example.com'), admins, at).catch(
			(e: unknown) => e
		);
		expect((err as OidcError).reason).toBe('conflict');
		expect(await findUserById(t.db, first.id)).toMatchObject({ googleSub: 'one', role: 'user' });
	});

	it('copes with two first sign-ins racing', async () => {
		await t.db.delete(users);
		const identity = who('twice', 'twice@example.com');
		const [a, b] = await Promise.all([
			signInGoogleUser(t.db, identity, admins, at),
			signInGoogleUser(t.db, identity, admins, at)
		]);
		expect(a.id).toBe(b.id);
	});
});
