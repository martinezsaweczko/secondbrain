/** Runs the real entrypoint, guard and gate with invented files and a stand-in for the program. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	appendFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	utimesSync,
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

test('refuses a folder that is set up for two vaults', () => {
	const other = path.join(path.dirname(data), 'another');
	mkdirSync(other);
	cpSync(path.join(data, 'config.json'), path.join(other, 'config.json'));
	refused(run('run'), /more than one vault/);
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
	refused(run('run', { SYNC_MAX_DELETES: '1' }), /2 synced notes of inbox\/ or of the app are missing/);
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

for (const file of ['inbox/first.md', 'projects/undone.md']) {
	test(`gate: stops the deletion of ${file} while an edit of it waits to be downloaded`, () => {
		undone('projects/undone.md', 'undone');
		database((db) => know(db, 'projects/undone.md', sha256('undone')));
		// it arrives once the sync runs, so after the check
		const result = send([remove(file)], { FAKE_PENDING: file, FAKE_DB: path.join(data, 'state.db') });
		assert.equal(result.status, 1, result.output);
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

test('gate: a restart does not give another allowance of deletions', () => {
	const two = [remove('inbox/1.md'), remove('inbox/2.md')];
	assert.equal(send(two, { SYNC_MAX_DELETES: '3' }).status, 0);
	const again = send(two, { SYNC_MAX_DELETES: '3' });
	assert.equal(again.status, 1);
	assert.match(again.output, /more than 3 deletions/);
	assert.equal(sent().length, 3);
	// and once stopped, it stays stopped
	assert.equal(send(two, { SYNC_MAX_DELETES: '3' }).status, 1);
	assert.equal(sent().length, 3);
});

test('gate: deletions of more than an hour ago no longer count, a changed clock does not help', () => {
	const file = path.join(state, 'deletions.json');
	const minutes = (n) => Date.now() + n * 60_000;
	writeFileSync(file, JSON.stringify([minutes(-90), minutes(-61), minutes(-5)]));
	assert.equal(send([remove('inbox/1.md')], { SYNC_MAX_DELETES: '2' }).status, 0);
	writeFileSync(file, JSON.stringify([minutes(600), minutes(600)]));
	assert.equal(send([remove('inbox/1.md')], { SYNC_MAX_DELETES: '2' }).status, 1);
});

for (const [name, spoil] of [
	['damaged', (file) => writeFileSync(file, '[17')],
	['of another form', (file) => writeFileSync(file, '{"count":0}')],
	['impossible to write', (file) => mkdirSync(`${file}.new`)]
]) {
	test(`gate: no deletion leaves when their count is ${name}`, () => {
		spoil(path.join(state, 'deletions.json'));
		const result = send([upload('inbox/new.md'), remove('inbox/first.md')]);
		assert.equal(result.status, 1);
		assert.match(result.output, /count of deletions cannot be kept/);
		assert.deepEqual(sent(), ['sent push inbox/new.md']);
	});
}

for (const SYNC_MODE of ['pull-only', 'bidirectional']) {
	test(`waits for the lock of a killed sync: ${SYNC_MODE}`, () => {
		const lock = path.join(vault, '.obsidian/.sync.lock');
		mkdirSync(lock, { recursive: true });
		const before = Date.now();
		const result = run('run', { SYNC_MODE });
		assert.equal(result.status, 0, result.output);
		assert.match(result.output, /Waiting for the last sync/);
		assert.ok(Date.now() - before > 5000, 'started while the lock was still fresh');
	});
}

test('gives up when another sync keeps the lock', () => {
	const lock = path.join(vault, '.obsidian/.sync.lock');
	mkdirSync(lock, { recursive: true });
	const later = Date.now() / 1000 + 3600;
	utimesSync(lock, later, later);
	const result = run('run');
	refused(result, /Another sync is running/);
	assert.deepEqual(calls(), []);
});

test('gate: nothing leaves in pull-only mode, whatever the program does', () => {
	const env = { SYNC_MODE: 'pull-only', FAKE_ALWAYS_SEND: '1', SYNC_GATE: 'inbox' };
	assert.equal(send([upload('inbox/new.md')], env).status, 1);
	assert.deepEqual(sent(), []);
});

// ---- the app's own notes, outside inbox/ ----

const created = (...texts) => {
	mkdirSync(path.join(vault, '.secondbrain'), { recursive: true });
	writeFileSync(path.join(vault, '.secondbrain/created'), texts.map((t) => `${sha256(t)}\n`).join(''));
};

const undone = (file, text) => {
	mkdirSync(path.join(vault, '.secondbrain'), { recursive: true });
	writeFileSync(path.join(vault, '.secondbrain/undone'), `\n${sha256(text)} ${file}\n`);
};
test('own notes: a new one may leave from any folder, and Undo may delete it', () => {
	created('new');
	undone('projects/undone.md', 'undone');
	write('projects/new.md', 'new');
	database((db) => know(db, 'projects/undone.md', sha256('undone')));
	const result = send([upload('projects/new.md'), remove('projects/undone.md')]);
	assert.equal(result.status, 0, result.output);
	assert.equal(sent().length, 2);
});

test('own notes: also the copy that a conflict of names leaves', () => {
	created('new');
	write('projects/new (Conflicted copy).md', 'new');
	assert.equal(send([upload('projects/new (Conflicted copy).md')]).status, 0);
	assert.equal(sent().length, 1);
});

for (const [name, prepare, message] of [
	[
		'a note that only looks like one of its own',
		() => write('projects/new.md', 'not ours'),
		upload('projects/new.md')
	],
	[
		'a change to an existing note, even to text of its own',
		// what the guard sees at the start is fine; the change comes later
		() => database((db) => know(db, 'projects/one.md', sha256('one'))),
		upload('projects/one.md')
	],
	[
		'a file of its own that is not a note',
		() => write('projects/file.zip', 'ours'),
		upload('projects/file.zip')
	],
	[
		'the deletion of its own note after an edit elsewhere',
		() => {
			write('projects/edited.md', 'edited');
			database((db) => know(db, 'projects/edited.md', sha256('edited')));
		},
		remove('projects/edited.md')
	],
	['the deletion of a note nobody knows', () => {}, remove('projects/nobody.md')],
	[
		'the deletion of a folder',
		() => {},
		['Deleting remote folder', 'projects', { op: 'push', deleted: true, folder: true }]
	]
]) {
	test(`own notes: stops ${name}`, () => {
		created('ours', 'one');
		undone('projects/edited.md', 'ours');
		prepare();
		const result = send([message]);
		assert.equal(result.status, 1, result.output);
		assert.deepEqual(sent(), []);
	});
}

test('own notes: a start refuses many of them missing, and any without the record', () => {
	undone('projects/a.md', 'a');
	appendFileSync(path.join(vault, '.secondbrain/undone'), `${sha256('b')} ideas/b.md\n`);
	database((db) => {
		know(db, 'projects/a.md', sha256('a'));
		know(db, 'ideas/b.md', sha256('b'));
	});
	refused(run('run', { SYNC_MAX_DELETES: '1' }), /2 synced notes/);
	rmSync(path.join(vault, '.secondbrain'), { recursive: true });
	refused(run('run'), /missing: projects\/a\.md/);
});

test('own notes: one that is missing without Undo is not deleted elsewhere', () => {
	created('a');
	database((db) => know(db, 'projects/a.md', sha256('a')));
	refused(run('run'), /missing: projects\/a\.md/);
	undone('projects/elsewhere.md', 'a');
	refused(run('run'), /missing: projects\/a\.md/);
});

test('own notes: a line that was cut off does not spoil the next one', () => {
	mkdirSync(path.join(vault, '.secondbrain'));
	writeFileSync(path.join(vault, '.secondbrain/created'), `\n3f\n${sha256('new')}\n`);
	write('projects/new.md', 'new');
	assert.equal(send([upload('projects/new.md')]).status, 0);
});

// ---- daily notes, which the worker adds to ----

const MONTH = 'daily-notes/2026/2026-12';
const DAY = `${MONTH}/2026-12-26.md`;
/** Where the note of a day was before 2026-12-28. Nothing there is a daily note. */
const FLAT = 'daily-notes/2026-12-26.md';
const added = (...steps) => {
	mkdirSync(path.join(vault, '.secondbrain'), { recursive: true });
	const lines = steps.map(([after, before, file = DAY]) => `\n${sha256(after)} ${sha256(before)} add:x ${file}\n`);
	appendFileSync(path.join(vault, '.secondbrain/added'), lines.join(''));
};
const serverHas = (file, text) => database((db) => know(db, file, sha256(text)));
const dailyNotes = () => readdirSync(path.join(vault, MONTH)).sort();
const download = (file, text) => ({ FAKE_DOWNLOAD: JSON.stringify([path.join(vault, file), text]) });

test('daily notes: text added in several steps may leave, and Undo of it', () => {
	serverHas(DAY, 'a');
	write(DAY, 'abc');
	added(['ab', 'a'], ['abc', 'ab']);
	assert.equal(send([upload(DAY)]).status, 0);
	serverHas(DAY, 'abc');
	write(DAY, 'ab');
	added(['ab', 'abc']);
	const result = send([upload(DAY)]);
	assert.equal(result.status, 0, result.output);
	assert.equal(sent().length, 2);
});

test('daily notes: one that the worker made may be deleted by Undo, also after text was added', () => {
	serverHas(DAY, 'ab');
	added(['ab', 'a'], ['a', 'ab']);
	undone(DAY, 'a');
	const result = send([remove(DAY)]);
	assert.equal(result.status, 0, result.output);
});

for (const [name, prepare, message = upload(DAY)] of [
	['an older copy', () => (serverHas(DAY, 'ab'), write(DAY, 'a'))],
	['text on top of another version', () => (serverHas(DAY, 'z'), write(DAY, 'ab'))],
	['an edit nobody wrote down', () => (serverHas(DAY, 'a'), write(DAY, 'abX'))],
	['the deletion of one', () => serverHas(DAY, 'ab'), remove(DAY)],
	[
		'the same in another folder',
		() => (serverHas('projects/x.md', 'a'), write('projects/x.md', 'ab')),
		upload('projects/x.md')
	],
	[
		'the same outside the folder of its month',
		() => (serverHas(FLAT, 'a'), write(FLAT, 'ab')),
		upload(FLAT)
	]
]) {
	test(`daily notes: the start and the gate stop ${name}`, () => {
		added(['ab', 'a'], ['ab', 'a', 'projects/x.md'], ['ab', 'a', FLAT]);
		prepare();
		refused(run('run'), /changed: |missing: /);
		// the same, when it happens while the sync runs
		const file = message[1];
		const gate = spawnSync(
			process.execPath,
			[
				`--import=${path.join(SYNC, 'gate.mjs')}`,
				'-e',
				`console.log(${JSON.stringify(message[0])}, ${JSON.stringify(file)});
				Object.create(WebSocket.prototype).send(${JSON.stringify(JSON.stringify(message[2]))})`
			],
			{ encoding: 'utf8', env: { ...process.env, SYNC_GATE: 'inbox', VAULT_DIR: vault, STATE_DIR: state } }
		);
		assert.match(gate.stderr, /STOPPED before sending/);
	});
}

test('daily notes: added text that the download replaces comes back next to the newer note', () => {
	serverHas(DAY, 'a');
	write(DAY, 'ab');
	added(['ab', 'a']);
	created('ab');
	// the stand-in does not keep the list of the program: the newer version is known already
	const result = run('run', download(DAY, 'a, edited on the phone'));
	assert.match(result.output, /Kept both versions/);
	const [copy, note] = dailyNotes();
	assert.match(copy, /^2026-12-26 \(Conflicted copy secondBrain \d{14}\)\.md$/);
	assert.equal(readFileSync(path.join(vault, MONTH, copy), 'utf8'), 'ab');
	assert.equal(readFileSync(path.join(vault, MONTH, note), 'utf8'), 'a, edited on the phone');
	serverHas(DAY, 'a, edited on the phone');
	assert.equal(send([upload(`${MONTH}/${copy}`)]).status, 0);
	assert.equal(dailyNotes().length, 2);
	assert.deepEqual(readdirSync(path.join(state, 'unsent')), []);
});

test('daily notes: nothing is put aside twice, or when the download changes nothing', () => {
	serverHas(DAY, 'a');
	write(DAY, 'ab');
	added(['ab', 'a']);
	created('ab');
	assert.equal(run('run').status, 0);
	assert.deepEqual(dailyNotes(), ['2026-12-26.md']);
	// a new one of the worker, replaced by one that the user made on the same day
	write(`${MONTH}/2026-12-27.md`, 'ab');
	run('run', download(`${MONTH}/2026-12-27.md`, 'mine'));
	assert.equal(dailyNotes().length, 3);
});

// ---- notes in the folders that the owner opened for changes ----

const TRIP = 'holidays/2027/2027-01-01-maldives.md';
const stepped = (kind, after, before, file = TRIP) => {
	mkdirSync(path.join(vault, '.secondbrain'), { recursive: true });
	appendFileSync(
		path.join(vault, '.secondbrain/added'),
		`\n${sha256(after)} ${sha256(before)} ${kind}:x ${file}\n`
	);
};
const gateStops = ([action, file, message]) => {
	const gate = spawnSync(
		process.execPath,
		[
			`--import=${path.join(SYNC, 'gate.mjs')}`,
			'-e',
			`console.log(${JSON.stringify(action)}, ${JSON.stringify(file)});
			Object.create(WebSocket.prototype).send(${JSON.stringify(JSON.stringify(message))})`
		],
		{ encoding: 'utf8', env: { ...process.env, SYNC_GATE: 'inbox', VAULT_DIR: vault, STATE_DIR: state } }
	);
	assert.match(gate.stderr, /STOPPED before sending/);
};

test('changed notes: a new text that the worker wrote down may leave, and Undo of it', () => {
	serverHas(TRIP, 'old');
	write(TRIP, 'new');
	stepped('edit', 'new', 'old');
	assert.equal(send([upload(TRIP)]).status, 0);
	serverHas(TRIP, 'new');
	write(TRIP, 'old');
	stepped('unedit', 'old', 'new');
	const result = send([upload(TRIP)]);
	assert.equal(result.status, 0, result.output);
	assert.equal(sent().length, 2);
});

test('changed notes: one that the worker made, changed and took out again may be deleted', () => {
	// Obsidian Sync still has the changed text: both Undos came before the sync did
	serverHas(TRIP, 'n2');
	stepped('edit', 'n2', 'n1');
	stepped('unedit', 'n1', 'n2');
	undone(TRIP, 'n1');
	const result = send([remove(TRIP)]);
	assert.equal(result.status, 0, result.output);
});

for (const [name, prepare, file = TRIP] of [
	['a change that nobody wrote down', () => (serverHas(TRIP, 'old'), write(TRIP, 'new'))],
	[
		'an older copy',
		() => (serverHas(TRIP, 'new'), write(TRIP, 'old'), stepped('edit', 'new', 'old'))
	],
	[
		'a step of another kind',
		() => (serverHas(TRIP, 'old'), write(TRIP, 'new'), stepped('add', 'new', 'old'))
	],
	[
		'a new text on top of another version',
		() => (serverHas(TRIP, 'theirs'), write(TRIP, 'new'), stepped('edit', 'new', 'old'))
	],
	[
		'a template',
		() => (
			serverHas('templates/trip.md', 'old'),
			write('templates/trip.md', 'new'),
			stepped('edit', 'new', 'old', 'templates/trip.md')
		),
		'templates/trip.md'
	],
	[
		'a file that is not a note',
		() => (
			serverHas('holidays/map.canvas', 'old'),
			write('holidays/map.canvas', 'new'),
			stepped('edit', 'new', 'old', 'holidays/map.canvas')
		),
		'holidays/map.canvas'
	]
]) {
	test(`changed notes: the start and the gate stop ${name}`, () => {
		prepare();
		refused(run('run'), /changed: /);
		gateStops(upload(file));
	});
}

test('changed notes: a new text that the download replaces comes back next to the newer note', () => {
	serverHas(TRIP, 'old');
	write(TRIP, 'new');
	stepped('edit', 'new', 'old');
	created('new');
	const result = run('run', download(TRIP, 'old, edited on the phone'));
	assert.match(result.output, /Kept both versions/);
	const [copy] = readdirSync(path.join(vault, 'holidays/2027')).sort();
	assert.match(copy, /^2027-01-01-maldives \(Conflicted copy secondBrain \d{14}\)\.md$/);
	assert.equal(readFileSync(path.join(vault, 'holidays/2027', copy), 'utf8'), 'new');
	assert.equal(readFileSync(path.join(vault, TRIP), 'utf8'), 'old, edited on the phone');
	assert.deepEqual(readdirSync(path.join(state, 'unsent')), []);
});

test('changed notes: one that was put aside under its name alone, by an older version, comes back', () => {
	serverHas(DAY, 'a, edited on the phone');
	write(DAY, 'a, edited on the phone');
	mkdirSync(path.join(state, 'unsent'), { recursive: true });
	writeFileSync(path.join(state, 'unsent/2026-12-26.md'), 'ab');
	created('ab');
	assert.match(run('run').output, /Kept both versions/);
	assert.equal(dailyNotes().length, 2);
});
