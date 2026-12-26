import { describe, expect, it } from 'vitest';
import { isCrossSite } from './auth/origin.ts';
import { cookieSecure, readSettings, type Env } from './settings.ts';

const env: Env = {
	DATABASE_URL: 'mysql://u:p@db/x',
	PUBLIC_ORIGIN: 'https://brain.example.com/',
	SESSION_SECRET: 'x'.repeat(32),
	GOOGLE_CLIENT_ID: 'id',
	GOOGLE_CLIENT_SECRET: 'secret'
};
const local = { ...env, PUBLIC_ORIGIN: 'http://localhost:3000' };

describe('settings', () => {
	it('makes cookies Secure unless switched off under the dev server', () => {
		expect(cookieSecure(undefined, false)).toBe(true);
		expect(cookieSecure(undefined, true)).toBe(true);
		expect(cookieSecure('false', false)).toBe(true);
		expect(cookieSecure('0', true)).toBe(true);
		expect(cookieSecure('false', true)).toBe(false);
	});

	it('builds the redirect address from the public origin', () => {
		const settings = readSettings(env, false);
		expect(settings.publicOrigin).toBe('https://brain.example.com');
		expect(settings.google?.redirectUri).toBe('https://brain.example.com/auth/google/callback');
		expect(readSettings({ ...env, GOOGLE_CLIENT_SECRET: '' }, false).google).toBeNull();
	});

	it.each([
		{ DATABASE_URL: '' },
		{ PUBLIC_ORIGIN: '' },
		{ PUBLIC_ORIGIN: 'brain.example.com' },
		{ PUBLIC_ORIGIN: 'http://brain.example.com' },
		{ SESSION_SECRET: 'short' }
	])('refuses %o', (bad) => {
		expect(() => readSettings({ ...env, ...bad }, false)).toThrow();
	});

	it('allows another issuer only when both ends are this machine', () => {
		const fake = 'http://127.0.0.1:4000';
		expect(readSettings({ ...local, GOOGLE_ISSUER: fake }, false).google?.issuer).toBe(fake);
		expect(() => readSettings({ ...env, GOOGLE_ISSUER: fake }, false)).toThrow();
		expect(() =>
			readSettings({ ...local, GOOGLE_ISSUER: 'https://evil.example' }, false)
		).toThrow();
	});
});

describe('the metrics port', () => {
	it('is off unless set, and refuses what is not a port', () => {
		expect(readSettings(env, false).metricsPort).toBeNull();
		expect(readSettings({ ...env, METRICS_PORT: '9464' }, false).metricsPort).toBe(9464);
		for (const METRICS_PORT of ['0', 'x', '70000', '1.5', '-1']) {
			expect(() => readSettings({ ...env, METRICS_PORT }, false)).toThrow('METRICS_PORT');
		}
	});
});

describe('the sync container', () => {
	const SYNC_URL = 'http://sync:3001';
	const SYNC_KEY = 'k'.repeat(32);

	it('needs an address and a long key, or neither', () => {
		expect(readSettings(env, false).sync).toBeNull();
		expect(readSettings({ ...env, SYNC_URL, SYNC_KEY }, false).sync).toEqual({
			url: 'http://sync:3001/',
			key: SYNC_KEY
		});
		for (const bad of [{ SYNC_URL }, { SYNC_KEY }, { SYNC_URL, SYNC_KEY: 'short' }]) {
			expect(() => readSettings({ ...env, ...bad }, false)).toThrow('SYNC_KEY');
		}
		expect(() => readSettings({ ...env, SYNC_URL: 'x', SYNC_KEY }, false)).toThrow('SYNC_URL');
	});
});

describe('isCrossSite', () => {
	const request = (method: string, origin?: string, type = 'application/json') =>
		new Request('https://brain.example.com/x', {
			method,
			headers: { 'content-type': type, ...(origin ? { origin } : {}) }
		});
	const ours = 'https://brain.example.com';

	it('refuses state-changing requests without our Origin, whatever the content type', () => {
		for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
			for (const type of ['application/json', 'text/plain', 'application/octet-stream']) {
				expect(isCrossSite(request(method, undefined, type), ours)).toBe(true);
				expect(isCrossSite(request(method, 'https://evil.example', type), ours)).toBe(true);
				expect(isCrossSite(request(method, 'null', type), ours)).toBe(true);
				expect(isCrossSite(request(method, ours, type), ours)).toBe(false);
			}
		}
		expect(isCrossSite(request('GET'), ours)).toBe(false);
		expect(isCrossSite(request('HEAD'), ours)).toBe(false);
	});
});
