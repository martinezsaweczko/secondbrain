/** Runs the real entrypoint, guard and gate with invented files and a stand-in for the program. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SYNC = path.dirname(HERE);
const sha256 = (text) => createHash('sha256').update(text).digest('hex');

let root, vault, state, data;
const NOTES = {
	'projects/one.md': 'one',
	'projects/two.md': 'two',
	'projects/caf\u00e9.md': 'accent',
	'pictures/a.png': 'picture',
	'inbox/first.md': 'first'
};

const write = (file, text) => {
	mkdirSync(path.dirname(path.join(vault, file)), { recursive: true });
	writeFileSync(path.join(vault, file), text);
};
const lose = (file) => rmSync(path.join(vault, file), { recursive: true });
const calls = () =>
	existsSync(path.join(root, 'calls'))
		? readFileSync(path.join(root, 'calls'), 'utf8').split('\n').slice(0, -1)
		: [];

function database(change) {
	const db = new DatabaseSync(path.join(data, 'state.db'));
	change(db);
	db.close();
}
const know = (db, file, hash, extra = {}) =>
	db
		.prepare('INSERT OR REPLACE INTO server_files VALUES (?, ?)')
		.run(file, JSON.stringify({ path: file, hash, folder: false, deleted: false, ...extra }));

function run(command, env = {}) {
	const result = spawnSync('sh', [path.join(SYNC, 'entrypoint.sh'), command], {
		encoding: 'utf8',
		env: {
			PATH: `${path.join(HERE, 'fake')}:${process.env.PATH}`,
			VAULT_DIR: vault,
			STATE_DIR: state,
			SYNC_MODE: 'bidirectional',
			FAKE_CONFIG: path.join(data, 'config.json'),
			FAKE_CALLS: path.join(root, 'calls'),
			...env
		}
	});
	return { status: result.status, output: result.stdout + result.stderr };
}
const DOWNLOAD = 'pull-only conflict once gate=';
const TWO_WAY = 'bidirectional conflict continuous gate=inbox';
const refused = (result, reason) => {
	assert.equal(result.status, 1, result.output);
	assert.match(result.output, reason);
	assert.ok(!calls().some((call) => call.startsWith('bidirectional')), 'two-way sync was started');
};

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), 'sync-test-'));
	vault = path.join(root, 'vault');
	state = path.join(root, 'state');
	data = path.join(state, 'obsidian-headless', 'sync', 'invented');
	mkdirSync(data, { recursive: true });
	mkdirSync(path.join(state, 'program'));
	cpSync(path.join(SYNC, 'pnpm-lock.yaml'), path.join(state, 'program', 'installed.yaml'));
	writeFileSync(path.join(data, 'config.json'), JSON.stringify({ vaultPath: vault }));
	database((db) => {
		db.exec('CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)');
		db.exec('CREATE TABLE server_files (path TEXT PRIMARY KEY, data TEXT)');
		db.exec('CREATE TABLE pending_files (uid INTEGER PRIMARY KEY, path TEXT, data TEXT)');
		db.exec("INSERT INTO meta VALUES ('initial', 'false')");
		for (const folder of ['projects', 'pictures', 'inbox']) know(db, folder, '', { folder: true });
		for (const [file, text] of Object.entries(NOTES)) know(db, file, sha256(text));
		// known, but never in the vault: deleted, of a type that does not sync, hidden
		know(db, 'projects/old.md', sha256('old'), { deleted: true });
		know(db, 'projects/file.zip', sha256('zip'));
		know(db, '.obsidian/app.json', sha256('{}'));
	});
	for (const [file, text] of Object.entries(NOTES)) write(file, text);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test('the rules were checked against this version of the program', () => {
	const { dependencies } = JSON.parse(readFileSync(path.join(SYNC, 'package.json'), 'utf8'));
	assert.equal(
		dependencies['obsidian-headless'],
		'0.0.14',
		'read its source again, then change this'
	);
});

test('without SYNC_MODE it only downloads, and nothing may leave', () => {
	const result = run('run', { SYNC_MODE: '' });
	assert.equal(result.status, 0, result.output);
	assert.deepEqual(calls(), ['pull-only conflict continuous gate=']);
});

test('two-way: downloads first, then starts with the gate, keeping both sides of a conflict', () => {
	const result = run('run');
	assert.equal(result.status, 0, result.output);
	assert.deepEqual(calls(), [DOWNLOAD, TWO_WAY]);
});

test('accepts what the worker does, hidden files, and names in another Unicode form', () => {
	write('inbox/new.md', 'new');
	write('.secondbrain/x.done', 'x');
	write('projects/.hidden.md', 'x');
	write('projects/ignored.zip', 'x');
	mkdirSync(path.join(vault, 'left-behind'));
	lose('inbox/first.md');
	renameSync(path.join(vault, 'projects/caf\u00e9.md'), path.join(vault, 'projects/cafe\u0301.md'));
	const result = run('run');
	assert.equal(result.status, 0, result.output);
});

test('refuses an empty vault', () => {
	for (const folder of readdirSync(vault)) lose(folder);
	refused(run('run'), /vault is empty/);
	assert.deepEqual(calls(), []);
	assert.ok(!existsSync(path.join(state, 'backups')), 'an empty vault was backed up');
});

test('refuses a vault folder that does not exist', () => {
	renameSync(vault, `${vault}-gone`);
	refused(run('run'), /ENOENT/);
});

test('refuses when one file outside inbox/ is missing', () => {
	lose('projects/one.md');
	refused(run('run'), /missing: projects\/one\.md/);
	assert.deepEqual(calls(), []);
});

test('refuses when a folder is missing, inbox/ included', () => {
	lose('inbox');
	refused(run('run'), /missing: inbox/);
});

test('refuses older or edited contents', () => {
	write('projects/one.md', 'an older one');
	refused(run('run'), /changed: projects\/one\.md/);
});

test('refuses files the service does not know, outside inbox/', () => {
	write('projects/deleted-elsewhere.md', 'x');
	refused(run('run'), /unknown: projects\/deleted-elsewhere\.md/);
});

test('refuses when more notes are gone from inbox/ than Undo explains', () => {
	database((db) => know(db, 'inbox/second.md', sha256('second')));
	lose('inbox/first.md');
	refused(run('run', { SYNC_MAX_DELETES: '1' }), /2 synced files are missing from inbox/);
});

test('refuses when the first download is not complete', () => {
	database((db) => db.exec("UPDATE meta SET value = 'true'"));
	refused(run('run'), /first download has not finished/);
	assert.deepEqual(calls(), [DOWNLOAD]);
});

test('repairs a download that was cut off, and checks again after it', () => {
	write('projects/one.md', 'o');
	database((db) =>
		db
			.prepare('INSERT INTO pending_files VALUES (?, ?, ?)')
			.run(9, 'projects/one.md', '{"path":"projects/one.md"}')
	);
	const repaired = JSON.stringify([path.join(vault, 'projects/one.md'), 'one']);
	assert.equal(run('run', { FAKE_DOWNLOAD: repaired }).status, 0);
	assert.deepEqual(calls(), [DOWNLOAD, TWO_WAY]);

	rmSync(path.join(root, 'calls'));
	const stillBroken = JSON.stringify([path.join(vault, 'projects/one.md'), 'o']);
	refused(run('run', { FAKE_DOWNLOAD: stillBroken }), /changed: projects\/one\.md/);
});

test('copies the vault before the download, once a day, and keeps the newest', () => {
	const backups = path.join(state, 'backups');
	for (const day of ['2020-01-01', '2020-01-02', '2020-01-03'])
		mkdirSync(path.join(backups, day), { recursive: true });
	write('inbox/new.md', 'mine');
	const replaced = JSON.stringify([path.join(vault, 'inbox/new.md'), 'theirs']);
	assert.equal(run('run', { FAKE_DOWNLOAD: replaced }).status, 0);
	const days = readdirSync(backups).sort();
	assert.deepEqual(days.slice(0, 2), ['2020-01-02', '2020-01-03']);
	assert.equal(days.length, 3);
	const copy = path.join(backups, days[2], 'inbox/new.md');
	assert.equal(readFileSync(copy, 'utf8'), 'mine');
	assert.equal(run('run').status, 0);
	assert.equal(readFileSync(copy, 'utf8'), 'mine');
});

const remove = (file) => [
	'Deleting remote file',
	file,
	{ op: 'push', deleted: true, folder: false }
];
const upload = (file) => ['Uploading file', file, { op: 'push', deleted: false, folder: false }];
const sent = () => calls().filter((call) => call.startsWith('sent'));
const send = (messages, env) => run('run', { FAKE_SEND: JSON.stringify(messages), ...env });

test('gate: notes in inbox/ may come and go, and folders may be made', () => {
	const result = send([
		['', '', { op: 'init' }],
		upload('inbox/new.md'),
		remove('inbox/first.md'),
		['Uploading', 'left-behind', { op: 'push', deleted: false, folder: true }]
	]);
	assert.equal(result.status, 0, result.output);
	assert.equal(sent().length, 4);
});

for (const [name, message] of [
	['a deletion outside inbox/', remove('projects/one.md')],
	['a change outside inbox/', upload('projects/one.md')],
	['a file next to inbox/', upload('inbox.md')],
	[
		'the deletion of inbox/ itself',
		['Deleting remote folder', 'inbox', { op: 'push', deleted: true, folder: true }]
	],
	[
		'a change that was not announced',
		['', 'inbox/x.md', { op: 'push', deleted: false, folder: false }]
	],
	[
		'a deletion announced as an upload',
		['Uploading file', 'inbox/x.md', { op: 'push', deleted: true, folder: false }]
	],
	['an unknown request', ['', '', { op: 'purge' }]]
]) {
	test(`gate: stops ${name}`, () => {
		const result = send([message, upload('inbox/after.md')]);
		assert.equal(result.status, 1, result.output);
		assert.match(result.output, /STOPPED before sending/);
		assert.deepEqual(sent(), []);
	});
}

test('gate: one announcement is good for one message', () => {
	const again = ['', 'inbox/x.md', { op: 'push', deleted: false, folder: false }];
	assert.equal(send([upload('inbox/x.md'), again]).status, 1);
	assert.equal(sent().length, 1);
});

test('gate: stops when many notes vanish from inbox/ while running', () => {
	const result = send(
		[1, 2, 3, 4].map((n) => remove(`inbox/${n}.md`)),
		{ SYNC_MAX_DELETES: '2' }
	);
	assert.equal(result.status, 1);
	assert.match(result.output, /more than 2 deletions/);
	assert.equal(sent().length, 2);
});

test('gate: nothing leaves in pull-only mode, whatever the program does', () => {
	const env = { SYNC_MODE: 'pull-only', FAKE_ALWAYS_SEND: '1', SYNC_GATE: 'inbox' };
	assert.equal(send([upload('inbox/new.md')], env).status, 1);
	assert.deepEqual(sent(), []);
});
