/** The real server and entrypoint, with an invented account and a stand-in for the program. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { sealer } from '../seal.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SYNC = path.dirname(HERE);
const KEY = 'an-invented-key-that-is-long-enough-1234';
const ACCOUNT = {
	email: 'ana@example.com',
	password: '-dash "quote" $HOME=1 ñ',
	code: '123456',
	id: 'aaa',
	vault: 'Invented Vault',
	vaultPassword: 'vault secret =1'
};
const LOGIN = { action: 'connect', ...ACCOUNT };
const { seal } = sealer(KEY);

let root, state, output, server, url;
const calls = () => {
	const file = path.join(root, 'calls');
	return existsSync(file) ? readFileSync(file, 'utf8').split('\n').slice(0, -1) : [];
};
const ready = () => existsSync(path.join(state, 'ready'));
const token = () => existsSync(path.join(state, 'obsidian-headless', 'auth_token'));
/** Processes of this test, found by its folder in their environment. */
const running = () =>
	readdirSync('/proc').filter((pid) => {
		if (!/^\d+$/.test(pid) || Number(pid) === server.pid) return false;
		try {
			return readFileSync(`/proc/${pid}/environ`, 'utf8').includes(`STATE_DIR=${state}\0`);
		} catch {
			return false;
		}
	});

async function until(check, what) {
	for (let i = 0; i < 200 && (server?.exitCode ?? null) === null; i++) {
		const value = await check();
		if (value) return value;
		await new Promise((done) => setTimeout(done, 50));
	}
	assert.fail(`${what} did not happen:\n${output}`);
}

async function serve({ account = ACCOUNT, ...env } = {}) {
	output = '';
	server = spawn('sh', [path.join(SYNC, 'entrypoint.sh'), 'serve'], {
		env: {
			PATH: `${path.join(HERE, 'fake')}:${process.env.PATH}`,
			VAULT_DIR: path.join(root, 'vault'),
			STATE_DIR: state,
			OB_PROGRAM: path.join(HERE, 'fake', 'ob'),
			SYNC_VAULT: 'Invented Vault',
			SYNC_KEY: KEY,
			SYNC_RETRY_MS: '200',
			PORT: '0',
			FAKE_CONFIG: path.join(root, 'config.json'),
			FAKE_CALLS: path.join(root, 'calls'),
			FAKE_ACCOUNT: JSON.stringify(account),
			FAKE_STAY: '1',
			...env
		}
	});
	server.stdout.on('data', (chunk) => (output += chunk));
	server.stderr.on('data', (chunk) => (output += chunk));
	const [, port] = await until(() => /listening on (\d+)/.exec(output), 'listening');
	url = `http://127.0.0.1:${port}/`;
	await until(async () => (await send({ action: 'status' })).installed, 'installing');
}

const post = (body) => fetch(url, { method: 'POST', body });
const send = async (message) => (await post(seal(message))).json();
const inState = (wanted) =>
	until(async () => {
		const status = await send({ action: 'status' });
		return status.state === wanted && status;
	}, `state ${wanted}`);

async function end() {
	if (!server || server.exitCode !== null) return;
	const gone = new Promise((done) => server.once('exit', done));
	server.kill('SIGTERM');
	await gone;
}

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), 'sync-server-'));
	state = path.join(root, 'state');
	mkdirSync(path.join(root, 'vault'));
	mkdirSync(path.join(state, 'program'), { recursive: true });
	cpSync(path.join(SYNC, 'pnpm-lock.yaml'), path.join(state, 'program', 'installed.yaml'));
	writeFileSync(path.join(root, 'config.json'), '{}');
});
afterEach(async () => {
	await end();
	rmSync(root, { recursive: true, force: true });
});

test('connects, syncs, disconnects, and leaves no password anywhere', async () => {
	await serve();
	assert.equal((await send({ action: 'status' })).state, 'off');
	assert.deepEqual(await send(LOGIN), { error: null });
	const status = await inState('on');
	assert.ok(Date.now() - Date.parse(status.syncedAt) < 10_000);
	assert.ok(ready());
	// node, private-args.mjs, the program, and the end: no arguments that others could read
	const steps = ['login argv=4', 'sync-list-remote argv=4', 'sync-setup argv=4'];
	assert.deepEqual(calls().slice(0, 3), steps);

	assert.deepEqual(await send({ action: 'disconnect' }), { error: null });
	assert.equal((await send({ action: 'status' })).state, 'off');
	assert.ok(!ready());
	assert.equal(calls().at(-1), 'logout argv=4');

	const kept = readdirSync(root, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => readFileSync(path.join(entry.parentPath, entry.name), 'utf8'))
		.join('\n');
	for (const secret of [ACCOUNT.password, ACCOUNT.vaultPassword, ACCOUNT.code, KEY]) {
		assert.ok(!output.includes(secret), 'in the log');
		assert.ok(!kept.includes(secret), 'in a file');
	}
	assert.ok(!output.includes(ACCOUNT.email), 'the email is in the log');
});

test('says what was wrong, and stays disconnected', async () => {
	await serve();
	const wrong = async (change) => (await send({ ...LOGIN, ...change })).error;
	assert.equal(await wrong({ password: 'nope' }), 'login');
	assert.equal(await wrong({ code: '' }), 'code-needed');
	assert.equal(await wrong({ code: '000000' }), 'code');
	assert.equal(await wrong({ vaultPassword: 'nope' }), 'vault-password');
	assert.equal(calls().at(-1), 'logout argv=4', 'the half-made login was not ended');
	assert.equal(await wrong({ vaultPassword: '' }), 'vault-password-needed');
	assert.equal(await wrong({ email: '' }), 'invalid');
	assert.equal(await wrong({ password: ['a'] }), 'invalid');
	assert.ok(!ready());
	assert.equal((await send({ action: 'status' })).state, 'off');
	assert.ok(!output.includes('nope'), 'a wrong password is in the log');
});

test('tells a missing vault and a missing network apart', async () => {
	await serve({ account: { ...ACCOUNT, vault: 'Another' } });
	assert.equal((await send(LOGIN)).error, 'no-vault');
	await end();
	await serve({ account: { ...ACCOUNT, offline: true } });
	assert.equal((await send(LOGIN)).error, 'network');
});

test('never connects the folder to another vault, whichever id comes first', async () => {
	for (const id of ['000', 'zzz']) {
		await serve();
		assert.equal((await send(LOGIN)).error, null);
		await end();
		await serve({ account: { ...ACCOUNT, id } });
		assert.equal((await send(LOGIN)).error, 'other-vault');
		assert.deepEqual(readdirSync(path.join(state, 'obsidian-headless/sync')), ['aaa']);
		assert.ok(!ready() && !token());
		await end();
	}
	await serve({ account: { ...ACCOUNT, twice: true } });
	assert.equal((await send(LOGIN)).error, 'many-vaults');
});

test('shows a lost login, vault or connection while the program keeps trying', async () => {
	writeFileSync(path.join(state, 'ready'), '');
	for (const [line, problem] of [
		['Error: Failed to authenticate: Invalid token', 'login'],
		['Error: Failed to authenticate: Vault not found', 'no-vault'],
		['Disconnected from server', 'offline']
	]) {
		// the program goes on, or ends
		for (const FAKE_STAY of ['1', '']) {
			await serve({ FAKE_SAY: line, FAKE_STAY });
			await until(() => output.includes(line), 'the message');
			if (!FAKE_STAY) await until(() => output.includes('stopped ('), 'the end');
			assert.equal((await inState('waiting')).problem, problem);
			await end();
		}
	}
});

test('disconnecting forgets the login even if Obsidian does not answer', async () => {
	await serve({ account: { ...ACCOUNT, hangs: true }, SYNC_STEP_MS: '1000' });
	assert.equal((await send(LOGIN)).error, null);
	assert.ok(token());
	assert.equal((await send({ action: 'disconnect' })).error, null);
	assert.ok(!token() && !ready());
});

test('leaves nothing running when it is stopped in the middle of a change', async () => {
	await serve({ account: { ...ACCOUNT, hangs: true } });
	assert.equal((await send(LOGIN)).error, null);
	await inState('on');
	const answer = send({ action: 'disconnect' }).catch(() => null);
	await until(() => calls().includes('logout argv=4'), 'logging out');
	await end();
	await answer;
	assert.deepEqual(running(), []);
});

test('disconnecting ends the running sync', async () => {
	writeFileSync(path.join(state, 'ready'), '');
	await serve();
	await inState('on');
	assert.ok(running().length > 0);
	assert.equal((await send({ action: 'disconnect' })).error, null);
	assert.deepEqual(running(), []);
});

test('two changes at once: the second is told to wait', async () => {
	await serve();
	const errors = (await Promise.all([send(LOGIN), send(LOGIN)])).map((answer) => answer.error);
	assert.deepEqual(errors.sort(), ['busy', null].sort());
});

test('answers only to the key, once, and not after a minute', async () => {
	await serve();
	const refused = async (body) => assert.equal((await post(body)).status, 403);
	const status = { action: 'status' };
	await refused('');
	await refused('{"action":"status"}');
	await refused(sealer(`${KEY}x`).seal(status));
	await refused(seal(status, Date.now() - 61_000));
	await refused(seal(status, Date.now() + 61_000));
	await refused(`${seal(status)}${'A'.repeat(20_000)}`);
	const once = seal(status);
	assert.equal((await post(once)).status, 200);
	await refused(once);
	const early = seal(status, Date.now() - 5000);
	await end();
	await serve();
	await refused(early);
	const changed = Buffer.from(seal(status), 'base64');
	changed[40] ^= 1;
	await refused(changed.toString('base64'));
	assert.equal((await fetch(url)).status, 404);
	assert.equal((await fetch(`${url}healthz`)).status, 200);
	for (const action of ['constructor', '__proto__', undefined])
		assert.equal((await send({ action })).error, 'invalid');
});

test('starts by itself after a restart, also after a login by hand', async () => {
	writeFileSync(path.join(state, 'ready'), '');
	await serve();
	await inState('on');
});

test('tries again when sync stops, and says why', async () => {
	writeFileSync(path.join(state, 'ready'), '');
	const attempts = () => calls().filter((call) => call.startsWith('pull-only')).length;
	await serve({ FAKE_STAY: '', FAKE_SAY: 'No account logged in. Run "ob login" first.' });
	assert.equal((await inState('waiting')).problem, 'login');
	await until(() => attempts() > 2, 'trying again');
	await end();
	await serve({ FAKE_STAY: '', FAKE_SAY: 'Sync refused. Nothing was sent.' });
	assert.equal((await inState('waiting')).problem, 'refused');
});

test('does not start without a good key', async () => {
	await assert.rejects(serve({ SYNC_KEY: 'short' }));
	assert.match(output, /SYNC_KEY must be at least 32 characters/);
});
