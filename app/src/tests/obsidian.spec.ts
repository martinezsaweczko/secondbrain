/**
 * The page that connects Obsidian, against the real server of the sync container. Only the
 * program that talks to Obsidian is a stand-in, with an invented account.
 */
import { isHttpError, isRedirect } from '@sveltejs/kit';
import { spawn, type ChildProcess } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Settings } from '../lib/server/settings.ts';
import { strings } from '../lib/strings.ts';

const state = vi.hoisted(() => ({ settings: {} as Settings }));
vi.mock('#lib/server/config.ts', () => ({ config: () => state.settings }));
const page = await import('../routes/admin/obsidian/+page.server.ts');

const SYNC = path.resolve(import.meta.dirname, '../../../sync');
const KEY = 'an-invented-key-that-is-long-enough-1234';
const LOGIN = {
	email: 'ana@example.com',
	password: ' pass wörd ',
	code: '123 456',
	vaultPassword: 'v'
};
const t = strings.obsidian;

let root: string;
let server: ChildProcess;
let url: string;

beforeAll(async () => {
	root = mkdtempSync(path.join(tmpdir(), 'sb-obsidian-'));
	mkdirSync(path.join(root, 'state/program'), { recursive: true });
	cpSync(path.join(SYNC, 'pnpm-lock.yaml'), path.join(root, 'state/program/installed.yaml'));
	writeFileSync(path.join(root, 'config.json'), '{}');
	server = spawn('sh', [path.join(SYNC, 'entrypoint.sh'), 'serve'], {
		env: {
			PATH: `${path.join(SYNC, 'test/fake')}:${process.env.PATH}`,
			VAULT_DIR: path.join(root, 'vault'),
			STATE_DIR: path.join(root, 'state'),
			OB_PROGRAM: path.join(SYNC, 'test/fake/ob'),
			SYNC_VAULT: 'Invented Vault',
			SYNC_KEY: KEY,
			PORT: '0',
			FAKE_CONFIG: path.join(root, 'config.json'),
			FAKE_CALLS: path.join(root, 'calls'),
			FAKE_STAY: '1',
			FAKE_ACCOUNT: JSON.stringify({
				email: LOGIN.email,
				password: LOGIN.password,
				code: '123456',
				id: 'aaa',
				vault: 'Invented Vault',
				vaultPassword: 'v'
			})
		}
	});
	const port = await new Promise<string>((done, fail) => {
		server.once('exit', () => fail(new Error('the sync server ended')));
		server.stdout!.on('data', (chunk) => {
			const found = /listening on (\d+)/.exec(String(chunk));
			if (found) done(found[1]);
		});
	});
	url = `http://127.0.0.1:${port}/`;
});

afterAll(async () => {
	const gone = new Promise((done) => server.once('exit', done));
	server.kill('SIGTERM');
	await gone;
	rmSync(root, { recursive: true, force: true });
});

const logged: string[] = [];
beforeEach(() => {
	state.settings = { sync: { url, key: KEY }, vaultName: 'Invented Vault' } as Settings;
	logged.length = 0;
	for (const name of ['log', 'warn', 'error'] as const) {
		vi.spyOn(console, name).mockImplementation((...args) => void logged.push(args.join(' ')));
	}
});
afterEach(() => vi.restoreAllMocks());

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);
const admin = { id: 1, email: 'boss@example.com', name: 'B', role: 'admin', status: 'approved' };

function event(form: Record<string, string> = {}, locals: object = {}, search = '') {
	const address = new URL(`http://localhost:3000/admin/obsidian${search}`);
	return {
		url: address,
		request: new Request(address, { method: 'POST', body: new URLSearchParams(form) }),
		locals: { user: admin, signedInAt: minutesAgo(1), ...locals }
	} as never;
}
type Loaded = Exclude<Awaited<ReturnType<typeof page.load>>, void>;
const load = async (locals = {}, search = '') =>
	(await page.load(event({}, locals, search))) as Loaded;

/** Where it sends the browser, or the message and status it answers with. */
async function act(name: 'connect' | 'disconnect', form = {}, locals = {}) {
	try {
		const result = (await page.actions[name](event(form, locals))) as {
			status: number;
			data: Record<string, unknown>;
		};
		return result;
	} catch (err) {
		if (isRedirect(err)) return err.location;
		if (isHttpError(err)) return err.status;
		throw err;
	}
}
const refused = (status: number, message: string) =>
	expect.objectContaining({ status, data: { message } });

describe('the Obsidian page', () => {
	it('connects, shows it, and disconnects', async () => {
		await vi.waitFor(async () => expect((await load()).status?.installed).toBe(true));
		expect((await load()).status?.state).toBe('off');
		expect(await act('connect', LOGIN)).toBe('/admin/obsidian?done=connected');
		await vi.waitFor(async () => expect((await load()).status?.state).toBe('on'), 5000);
		expect(Date.parse((await load()).status!.syncedAt!)).toBeGreaterThan(Date.now() - 10_000);
		expect(await act('disconnect')).toBe('/admin/obsidian?done=disconnected');
		expect((await load()).status?.state).toBe('off');
	});

	it('explains a mistake without sending back or logging what was typed', async () => {
		const wrong = { ...LOGIN, password: 'typo-secret' };
		expect(await act('connect', wrong)).toEqual(refused(409, t.errors.login));
		expect(await act('connect', { ...LOGIN, code: '' })).toEqual(
			refused(409, t.errors['code-needed'])
		);
		expect(await act('connect', { email: LOGIN.email })).toEqual(refused(400, t.errors.invalid));
		expect(await act('connect', { ...LOGIN, password: 'x'.repeat(1025) })).toEqual(
			refused(400, t.errors.invalid)
		);
		expect(logged.join('\n')).not.toMatch(/typo-secret|ana@example/);
	});

	it('changes nothing without a sign-in in the last 10 minutes', async () => {
		for (const signedInAt of [minutesAgo(11), null]) {
			for (const name of ['connect', 'disconnect'] as const) {
				expect(await act(name, LOGIN, { signedInAt })).toEqual(refused(403, t.errors.again));
			}
			const shown = await load({ signedInAt }, '?confirm=disconnect');
			expect(shown).toMatchObject({ recent: false, confirm: false });
		}
		expect(existsSync(path.join(root, 'state/ready'))).toBe(false);
	});

	it('is for admins only, whatever the hook did', async () => {
		for (const user of [null, { ...admin, role: 'user' }, { ...admin, status: 'blocked' }]) {
			expect(await act('connect', LOGIN, { user })).toBe(403);
			expect(await act('disconnect', {}, { user })).toBe(403);
			await expect(load({ user })).rejects.toMatchObject({ status: 403 });
		}
	});

	it('does not exist when the server has no sync container', async () => {
		state.settings = { ...state.settings, sync: null };
		await expect(load()).rejects.toMatchObject({ status: 404 });
		expect(await act('connect', LOGIN)).toBe(404);
	});

	it('says so when the sync container has another key or is away', async () => {
		state.settings = { ...state.settings, sync: { url, key: `${KEY}x` } };
		expect((await load()).status).toBeNull();
		state.settings = { ...state.settings, sync: { url: 'http://127.0.0.1:1/', key: KEY } };
		expect((await load()).status).toBeNull();
		expect(await act('connect', LOGIN)).toEqual(refused(409, t.errors.unreachable));
		expect(logged.join('\n')).not.toMatch(/pass wörd|ana@example/);
	});
});
