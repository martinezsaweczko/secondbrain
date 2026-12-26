/**
 * Runs in the cluster in place of `entrypoint.sh run`. Keeps the sync running once there is a
 * login, and lets the web app's admin page connect and disconnect Obsidian.
 *
 *   GET  /healthz   the process is alive
 *   POST /          a sealed message (seal.mjs): { action: 'status' | 'connect' | 'disconnect' }
 *
 * Passwords are handed to Obsidian Headless through stdin and forgotten. They, and everything the
 * program says while it logs in, are never logged: only the kind of failure is.
 */
import { spawn } from 'node:child_process';
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	rmSync
} from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { sealer } from './seal.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATE = process.env.STATE_DIR || '/state';
const VAULT_DIR = process.env.VAULT_DIR || '/vault';
const PROGRAM =
	process.env.OB_PROGRAM || path.join(STATE, 'program/node_modules/obsidian-headless/cli.js');
const VAULT = process.env.SYNC_VAULT;
if (!VAULT) throw new Error('Set SYNC_VAULT to the name of the remote vault.');
const { open } = sealer(process.env.SYNC_KEY);

/** There is a login and a vault: also written by hand after `entrypoint.sh setup`. */
const READY = path.join(STATE, 'ready');
/** Obsidian Headless keeps its login and its settings here. */
const PROGRAM_STATE = path.join(STATE, 'obsidian-headless');
const MAX_BODY = 16_384;
const STARTED = Date.now();
// all steps of a change together stay below the 100 s that the web app waits
const STEP_MS = Number(process.env.SYNC_STEP_MS) || 20_000;
const STOP_MS = 20_000;
const FIRST_RETRY_MS = Number(process.env.SYNC_RETRY_MS) || 10_000;
const LAST_RETRY_MS = 5 * 60_000;

// nothing but this process needs the key
const env = { ...process.env, NODE_OPTIONS: `--import=${path.join(HERE, 'gate.mjs')}` };
delete env.SYNC_KEY;
delete env.SYNC_GATE;

const log = (text) => console.log(`[sync] ${text}`);
const status = {
	/** off | starting | on | waiting (stopped, and tried again later) */
	state: 'off',
	/** While waiting: login | no-vault | offline | refused | unknown */
	problem: null,
	/** When the vault was last brought up to date by this process. */
	syncedAt: null
};

let installed = false;
let busy = false;
let closing = false;
let child = null;
let stopping = null;
let step = null;
let retry = null;
let delay = FIRST_RETRY_MS;

/** Its own process group, because the shell script starts other programs. */
const signal = (running, name) => {
	try {
		process.kill(-running.pid, name);
	} catch {
		// already gone
	}
};

function start() {
	if (closing || child || !existsSync(READY)) return;
	clearTimeout(retry);
	Object.assign(status, { state: 'starting', problem: null });
	const running = spawn('sh', [path.join(HERE, 'entrypoint.sh'), 'run'], {
		env,
		detached: true,
		stdio: ['ignore', 'pipe', 'pipe']
	});
	child = running;
	let problem = 'unknown';
	let final = false;
	const read = (stream, out) =>
		createInterface({ input: stream }).on('line', (line) => {
			out.write(`${line}\n`);
			if (child !== running) return;
			// the first pass of two-way sync only downloads
			if (line === `Sync mode confirmed: ${process.env.SYNC_MODE || 'pull-only'}`) final = true;
			if (line.startsWith('Fully synced') && final) {
				const syncedAt = new Date().toISOString();
				Object.assign(status, { state: 'on', problem: null, syncedAt });
				delay = FIRST_RETRY_MS;
				problem = 'unknown';
			}
			// after most of these the program tries again by itself, for ever; after some it ends
			if (/Failed to authenticate/.test(line)) {
				problem = /vault not found/i.test(line) ? 'no-vault' : 'login';
				Object.assign(status, { state: 'waiting', problem });
			} else if (/Disconnected from server|Unable to connect/.test(line)) {
				problem = 'offline';
				Object.assign(status, { state: 'waiting', problem });
			}
			if (/^No account logged in/.test(line)) problem = 'login';
			if (/^Sync refused|^STOPPED before sending/.test(line)) problem = 'refused';
		});
	read(running.stdout, process.stdout);
	read(running.stderr, process.stderr);
	running.on('error', () => {});
	// if only the shell was killed, what it started must not live on
	running.on('exit', () => signal(running, 'SIGTERM'));
	running.on('close', (code) => {
		if (child !== running) return;
		child = null;
		if (closing) return;
		Object.assign(status, { state: 'waiting', problem });
		log(`stopped (${code}), next try in ${Math.round(delay / 1000)} s`);
		retry = setTimeout(start, delay);
		delay = Math.min(delay * 2, LAST_RETRY_MS);
	});
}

async function stop() {
	clearTimeout(retry);
	const running = child;
	child = null;
	Object.assign(status, { state: 'off', problem: null });
	if (running) {
		// 'close' and not 'exit': it waits for everything the shell started
		const gone = new Promise((done) => running.once('close', done));
		signal(running, 'SIGTERM');
		const force = setTimeout(() => signal(running, 'SIGKILL'), STOP_MS);
		stopping = gone.then(() => clearTimeout(force));
	}
	// also when another call began it
	await stopping;
}

/** Obsidian Headless, once. What it says is returned, never logged. */
async function ob(args) {
	if (closing) return { ok: false, code: null, said: '' };
	return new Promise((done) => {
		const running = spawn(process.execPath, [path.join(HERE, 'private-args.mjs'), PROGRAM], {
			env,
			detached: true,
			stdio: ['pipe', 'pipe', 'pipe']
		});
		step = running;
		let said = '';
		const hear = (chunk) => (said = (said + chunk).slice(-20_000));
		running.stdout.on('data', hear);
		running.stderr.on('data', hear);
		running.stdin.on('error', () => {});
		const timer = setTimeout(() => {
			hear('timed out');
			signal(running, 'SIGKILL');
		}, STEP_MS);
		running.on('error', () => {
			clearTimeout(timer);
			done({ ok: false, code: null, said });
		});
		running.on('close', (code) => {
			clearTimeout(timer);
			if (step === running) step = null;
			done({ ok: code === 0, code, said });
		});
		running.stdin.end(JSON.stringify(args));
	});
}

const unreachable = (said) =>
	/HTTP Error|fetch failed|timed out|ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN/.test(said);

/** Ends the login. The program forgets it only after Obsidian has answered, so do that here too. */
async function logout() {
	await ob(['logout']);
	rmSync(path.join(PROGRAM_STATE, 'auth_token'), { force: true });
}

/** The ids of the vaults that this folder was set up for. */
function configured() {
	const root = path.join(PROGRAM_STATE, 'sync');
	return (existsSync(root) ? readdirSync(root) : []).filter((id) => {
		const file = path.join(root, id, 'config.json');
		if (!existsSync(file)) return false;
		const { vaultPath } = JSON.parse(readFileSync(file, 'utf8'));
		return path.resolve(vaultPath) === path.resolve(VAULT_DIR);
	});
}

/**
 * The id of the vault to use. The folder belongs to the first vault it was connected to: another
 * one, even of the same name, would be mixed with it and could get its notes.
 */
async function findVault() {
	const list = await ob(['sync-list-remote', '--json']);
	if (!list.ok) return { error: unreachable(list.said) ? 'network' : 'unknown' };
	const { vaults, shared } = JSON.parse(list.said);
	const found = [...vaults, ...shared].filter(({ id, name }) => id === VAULT || name === VAULT);
	if (!found.length) return { error: 'no-vault' };
	if (found.length > 1) return { error: 'many-vaults' };
	const [{ id }] = found;
	return configured().some((known) => known !== id) ? { error: 'other-vault' } : { id };
}

async function connect({ email, password, code, vaultPassword }) {
	for (const value of [email, password]) {
		if (typeof value !== 'string' || !value) return 'invalid';
	}
	await stop();
	rmSync(READY, { force: true });
	delay = FIRST_RETRY_MS;

	// `=` keeps a value that starts with a dash from being read as an option
	const login = await ob([
		'login',
		`--email=${email}`,
		`--password=${password}`,
		...(code ? [`--mfa=${code}`] : [])
	]);
	if (!login.ok) {
		if (unreachable(login.said)) return 'network';
		if (login.said.includes('2FA code')) return code ? 'code' : 'code-needed';
		return login.code === 2 ? 'login' : 'unknown';
	}
	const error = await setUp(vaultPassword);
	if (error) {
		await logout();
		return error;
	}
	closeSync(openSync(READY, 'w', 0o600));
	start();
	return null;
}

async function setUp(vaultPassword) {
	const vault = await findVault();
	if (vault.error) return vault.error;
	// --json: never ask for a missing password
	const setup = await ob([
		'sync-setup',
		`--vault=${vault.id}`,
		`--path=${VAULT_DIR}`,
		`--device-name=${process.env.SYNC_DEVICE || 'secondBrain'}`,
		...(vaultPassword ? [`--password=${vaultPassword}`] : []),
		'--json'
	]);
	if (setup.ok) return null;
	if (unreachable(setup.said)) return 'network';
	if (setup.said.includes('Password not provided')) return 'vault-password-needed';
	return setup.said.includes('Failed to validate password') ? 'vault-password' : 'unknown';
}

/** The list of synced files stays: without it, notes deleted elsewhere would come back. */
async function disconnect() {
	await stop();
	rmSync(READY, { force: true });
	await logout();
	return null;
}

const CHANGES = { connect, disconnect };

async function answer(message) {
	const { action } = message;
	if (action === 'status') return { ...status, installed };
	if (!Object.hasOwn(CHANGES, action)) return { error: 'invalid' };
	if (!installed) return { error: 'installing' };
	if (busy) return { error: 'busy' };
	busy = true;
	try {
		const error = await CHANGES[action](message);
		log(`${action}: ${error ?? 'done'}`);
		return { error };
	} finally {
		busy = false;
	}
}

async function body(req) {
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > MAX_BODY) return null;
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString('utf8');
}

const server = createServer(async (req, res) => {
	const reply = (code, data) => {
		res.writeHead(code, { 'content-type': 'application/json', connection: 'close' });
		res.end(JSON.stringify(data));
	};
	try {
		if (req.method === 'GET' && req.url === '/healthz') return reply(200, { ok: true });
		if (req.method !== 'POST' || req.url !== '/') return reply(404, {});
		const sealed = await body(req);
		const message = sealed && open(sealed);
		// what was used before a restart is not remembered, so nothing from before it counts
		if (!message || message.at < STARTED) return reply(403, {});
		reply(200, await answer(message));
	} catch (err) {
		// the name only: a message could quote what was sent
		log(`request failed (${err?.name})`);
		if (!res.headersSent) reply(500, {});
	}
});

/** Installs Obsidian Headless, which the login needs too. */
function install() {
	const running = spawn('sh', [path.join(HERE, 'entrypoint.sh'), 'install'], {
		env,
		detached: true,
		stdio: ['ignore', 'inherit', 'inherit']
	});
	running.on('error', () => {});
	running.on('close', (code) => {
		if (closing) return;
		if (code !== 0) return void setTimeout(install, 30_000);
		installed = true;
		if (!existsSync(READY)) log('Not connected. Connect Obsidian in the web app: Settings.');
		start();
	});
}

async function close() {
	if (closing) return;
	closing = true;
	server.close();
	if (step) signal(step, 'SIGTERM');
	await stop();
	process.exit(0);
}
process.on('SIGTERM', close);
process.on('SIGINT', close);

mkdirSync(STATE, { recursive: true });
server.listen(Number(process.env.PORT ?? 3001), () => log(`listening on ${server.address().port}`));
install();
