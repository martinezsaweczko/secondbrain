/** Installing Claude Code at start, with a stand-in for pnpm. The smoke test uses the real one. */
import assert from 'node:assert/strict';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { ensureProgram, type ProgramOptions } from '../src/program.ts';
import { readSettings } from '../src/settings.ts';

let dir: string;
let source: string;
let programDir: string;
let installs: string[];

const lock = (text: string) => writeFileSync(path.join(source, 'pnpm-lock.yaml'), text);
const folders = () => readdirSync(programDir);

beforeEach(() => {
	dir = mkdtempSync(path.join(os.tmpdir(), 'sb-program-'));
	source = path.join(dir, 'source');
	programDir = path.join(dir, 'state/program');
	installs = [];
	mkdirSync(source);
	writeFileSync(path.join(source, 'package.json'), '{}');
	writeFileSync(path.join(source, 'pnpm-workspace.yaml'), '');
	lock('one');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const ensure = (extra: Partial<ProgramOptions> = {}) =>
	ensureProgram({
		programDir,
		source,
		signal: new AbortController().signal,
		retryMs: 1,
		install: async (at) => {
			installs.push(at);
			writeFileSync(path.join(at, 'claude'), 'x');
		},
		check: async (at) => {
			if (!existsSync(path.join(at, 'claude'))) throw new Error('incomplete');
		},
		...extra
	});

describe('the installed program', () => {
	it('is installed once and then used as it is', async () => {
		const first = await ensure();
		assert.ok(first && existsSync(path.join(first, 'claude')));
		assert.equal(await ensure(), first);
		assert.equal(installs.length, 1);
		assert.deepEqual(folders(), [path.basename(first)]);
	});

	it('is replaced by a new locked version', async () => {
		const first = await ensure();
		lock('two');
		const second = await ensure();
		assert.notEqual(second, first);
		assert.deepEqual(folders(), [path.basename(second!)]);
	});

	it('keeps the old version until the new one is complete', async () => {
		const first = await ensure();
		lock('two');
		const seen: boolean[] = [];
		await ensure({
			install: async (at) => {
				seen.push(existsSync(first!));
				if (seen.length === 1) throw Object.assign(new Error(), { stderr: 'ENOTFOUND' });
				writeFileSync(path.join(at, 'claude'), 'x');
			}
		});
		assert.deepEqual(seen, [true, true]);
		assert.equal(existsSync(first!), false);
	});

	it('is never a half-finished one, whatever cut it short', async () => {
		// a process killed while installing leaves this
		mkdirSync(path.join(programDir, '.new-abc'), { recursive: true });
		writeFileSync(path.join(programDir, '.new-abc/claude'), 'half');
		let tries = 0;
		const got = await ensure({
			install: async (at) => {
				tries++;
				// the second "succeeds" without Claude Code, as pnpm does for optional packages
				if (tries === 1) throw new Error('network');
				if (tries === 3) writeFileSync(path.join(at, 'claude'), 'x');
			}
		});
		assert.equal(tries, 3);
		assert.deepEqual(folders(), [path.basename(got!)]);
	});

	it('is installed again when it does not run any more', async () => {
		const first = await ensure();
		rmSync(path.join(first!, 'claude'));
		assert.equal(await ensure(), first);
		assert.equal(installs.length, 2);
	});

	for (const [name, change] of [
		['changed', (at: string) => writeFileSync(path.join(at, 'claude'), 'other')],
		['made to run', (at: string) => chmodSync(path.join(at, 'claude'), 0o755)],
		['joined by another', (at: string) => writeFileSync(path.join(at, 'extra.js'), '')],
		[
			'swapped for a link',
			(at: string) => {
				rmSync(path.join(at, 'claude'));
				symlinkSync('/etc/hostname', path.join(at, 'claude'));
			}
		],
		['without its record', (at: string) => rmSync(path.join(at, 'installed.sha256'))]
	] as const) {
		it(`is installed again when a file was ${name}, before any of it runs`, async () => {
			const first = (await ensure())!;
			change(first);
			const ran: string[] = [];
			await ensure({ check: async (at) => void ran.push(path.basename(at)) });
			assert.equal(installs.length, 2);
			assert.ok(!ran.includes(path.basename(first)), 'the changed one was run');
		});
	}

	it('leaves nothing behind when the worker is stopped meanwhile', async () => {
		const stop = new AbortController();
		const got = await ensure({
			signal: stop.signal,
			install: async (at) => {
				writeFileSync(path.join(at, 'claude'), 'x');
				stop.abort();
				stop.signal.throwIfAborted();
			}
		});
		assert.equal(got, null);
		assert.deepEqual(folders(), []);
	});

	it('is never kept in the vault, nor the vault in it', () => {
		const env = { DATABASE_URL: 'mysql://x', VAULT_DIR: '/vault' };
		for (const PROGRAM_DIR of ['/vault', '/vault/program', '/vault/../vault/x', '/']) {
			assert.throws(() => readSettings({ ...env, PROGRAM_DIR }), /separate folders/);
		}
		assert.equal(readSettings({ ...env, PROGRAM_DIR: '/vaults/p' }).programDir, '/vaults/p');
	});
});
