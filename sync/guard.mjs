/**
 * Run before a two-way sync, while Obsidian Headless is not running.
 *
 *   node guard.mjs check [--before-download]   does the vault still match what was synced?
 *   node guard.mjs backup                      copy the vault, at most once a day
 *   node guard.mjs keep                        put aside notes whose new text was not sent yet
 *   node guard.mjs restore                     bring back those that the download replaced
 *   node guard.mjs wait                        until no other copy of the program holds the vault
 *
 * Obsidian Headless treats a file that it knows and does not find as deleted by the user, and
 * deletes it on every device. The same goes for older contents: they replace the newer ones. So the
 * vault has to be exactly what the last sync left there, except for what the worker does: its new
 * notes, a few of them that Undo removed, text added to daily notes, and new texts of notes in the
 * folders that the owner opened for changes. Outside inbox/ they are told by their contents.
 */
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createdHere, findState, grewHere, Refusal, sha256, STATE, undoneHere, VAULT } from './state.mjs';
import {
	backupsToKeep,
	dailyPath,
	INBOX,
	isDaily,
	maxDeletes,
	mayBeChanged,
	mayChange
} from './rules.mjs';

/** The program's own settings and list of files, for this vault. */
function readState() {
	const { config, database } = findState();
	if (!existsSync(database)) return { config, complete: false, known: [], pending: new Set() };
	const db = new DatabaseSync(database);
	try {
		const rows = (table) =>
			db
				.prepare(`SELECT data FROM ${table}`)
				.all()
				.map((row) => JSON.parse(row.data));
		return {
			config,
			complete: db.prepare("SELECT value FROM meta WHERE key = 'initial'").get()?.value === 'false',
			known: rows('server_files').filter((file) => !file.deleted),
			pending: new Set(rows('pending_files').map((file) => file.path))
		};
	} finally {
		db.close();
	}
}

const KINDS = {
	image: ['bmp', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'avif'],
	audio: ['mp3', 'wav', 'm4a', '3gp', 'flac', 'ogg', 'oga', 'opus', 'webm'],
	video: ['mp4', 'webm', 'ogv', 'mov', 'mkv'],
	pdf: ['pdf']
};

/** Which paths Obsidian Headless 0.0.14 syncs with these settings. */
function syncs({ allowTypes = Object.keys(KINDS), ignoreFolders = [] }) {
	const known = new Set(['md', 'canvas', 'base', ...Object.values(KINDS).flat()]);
	const allowed = new Set([
		'md',
		'canvas',
		'base',
		...allowTypes.flatMap((kind) => KINDS[kind] ?? [])
	]);
	return (file, folder) => {
		if (file === '/' || file.startsWith('.')) return false;
		if (ignoreFolders.some((f) => (folder && file === f) || file.startsWith(`${f}/`))) return false;
		if (folder) return true;
		const name = file.slice(file.lastIndexOf('/') + 1);
		const dot = name.lastIndexOf('.');
		const type = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
		return allowed.has(type) || (!known.has(type) && allowTypes.includes('unsupported'));
	};
}

/** Everything in the vault that is not hidden, by the name the program gives it. */
function readVault() {
	const found = new Map();
	const walk = (folder) => {
		for (const name of readdirSync(path.join(VAULT, folder))) {
			// the second belongs to the disk, and may not even be readable
			if (name.startsWith('.') || (!folder && name === 'lost+found')) continue;
			const real = folder ? `${folder}/${name}` : name;
			// undone by the worker just now
			const info = statSync(path.join(VAULT, real), { throwIfNoEntry: false });
			if (!info) continue;
			const known = real.replace(/[\u00a0\u202f]/g, ' ').normalize('NFC');
			found.set(known, { real, folder: info.isDirectory() });
			if (info.isDirectory()) walk(real);
		}
	};
	// any other error, as from a failing volume, ends the check: nothing is synced then
	walk('');
	return found;
}

function check(beforeDownload) {
	const { config, complete, known, pending } = readState();
	if (!complete && !beforeDownload) throw new Refusal('The first download has not finished.');
	const synced = syncs(config);
	const vault = readVault();
	const created = createdHere();
	const wasUndone = undoneHere();
	const grew = grewHere();
	// a download that was cut off is repaired by the next one
	const settled = (file) => !(beforeDownload && pending.has(file));

	const problems = [];
	let undone = 0;
	const expected = new Set();
	for (const file of known) {
		expected.add(file.path);
		if (!synced(file.path, file.folder) || !settled(file.path)) continue;
		const here = vault.get(file.path);
		if (!here && (mayChange(file.path) || (!file.folder && wasUndone(file.path, file.hash)))) undone++;
		else if (!here || here.folder !== file.folder) problems.push(`missing: ${file.path}`);
		else if (!file.folder) {
			const hash = sha256(path.join(VAULT, here.real));
			if (hash !== file.hash && !grew(file.path, hash, file.hash))
				problems.push(`changed: ${file.path}`);
		}
	}
	// before the first download there is nothing to compare with
	if (complete) {
		for (const [file, { folder, real }] of vault) {
			if (folder || expected.has(file) || mayChange(file)) continue;
			if (!synced(file, false) || !settled(file)) continue;
			if (!/\.md$/.test(file) || !created.has(sha256(path.join(VAULT, real)))) problems.push(`unknown: ${file}`);
		}
	}

	const files = [...vault.values()].filter((entry) => !entry.folder).length;
	if (
		!files &&
		known.some((file) => !file.folder && synced(file.path, false) && settled(file.path))
	)
		throw new Refusal(
			'The vault is empty, but notes were synced before. Is the right volume mounted?'
		);
	if (problems.length) {
		const more = problems.length > 10 ? `\n  ... and ${problems.length - 10} more` : '';
		throw new Refusal(
			`The vault is not what the last sync left there:\n  ${problems.slice(0, 10).join('\n  ')}${more}`
		);
	}
	const limit = maxDeletes();
	if (undone > limit)
		throw new Refusal(`${undone} synced notes of ${INBOX}/ or of the app are missing (limit ${limit}).`);
	console.log(`Vault checked: ${files} files.`);
}

/** Before the download, because that can replace a new note that has the same name as a remote one. */
function backup() {
	const keep = backupsToKeep();
	const root = path.join(STATE, 'backups');
	const today = path.join(root, new Date().toISOString().slice(0, 10));
	if (!keep || existsSync(today) || !readVault().size) return;
	mkdirSync(root, { recursive: true, mode: 0o700 });
	const unfinished = path.join(root, 'unfinished');
	rmSync(unfinished, { recursive: true, force: true });
	cpSync(VAULT, unfinished, {
		recursive: true,
		preserveTimestamps: true,
		filter: (from) =>
			from === VAULT ||
			(!path.basename(from).startsWith('.') && from !== path.join(VAULT, 'lost+found'))
	});
	renameSync(unfinished, today);
	const dated = readdirSync(root)
		.filter((name) => /^\d{4}-\d\d-\d\d$/.test(name))
		.sort();
	for (const old of dated.slice(0, -keep)) rmSync(path.join(root, old), { recursive: true });
	console.log(`Vault copied to ${today}`);
}

const UNSENT = path.join(STATE, 'unsent');

/**
 * The download before a two-way sync replaces a note that has a newer version elsewhere, whatever is
 * in it here. For a daily note that is common: the user writes in it too. The same goes for a note
 * that the worker changed. They are kept under their path in the vault.
 */
function keep() {
	// left by a start that was cut off
	restore();
	const { known } = readState();
	const hashes = new Map(known.map((file) => [file.path, file.hash]));
	const created = createdHere();
	const grew = grewHere();
	for (const [file, { real, folder }] of readVault()) {
		if (folder || !mayBeChanged(file)) continue;
		const from = path.join(VAULT, real);
		const hash = sha256(from);
		const there = hashes.get(file);
		// a new note of a day can meet one that the user made elsewhere on that day
		const unsent = there === undefined ? isDaily(file) && created.has(hash) : grew(file, hash, there);
		if (!unsent) continue;
		const to = path.join(UNSENT, file);
		mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
		cpSync(from, `${to}.new`);
		renameSync(`${to}.new`, to);
	}
}

/** A note that was replaced comes back next to the newer one, as after any other conflict. */
function restore() {
	const wasUndone = undoneHere();
	const grew = grewHere();
	const names = existsSync(UNSENT) ? readdirSync(UNSENT, { recursive: true }) : [];
	for (const name of names) {
		const kept = path.join(UNSENT, name);
		if (statSync(kept).isDirectory()) continue;
		// before v0.10.0 only notes of a day were kept, under their name alone
		const file = name.includes('/') ? name : dailyPath(name);
		if (!name.endsWith('.new') && mayBeChanged(file)) {
			const mine = sha256(kept);
			const here = path.join(VAULT, file);
			const now = existsSync(here) ? sha256(here) : null;
			// the same, or changed by the worker since
			const safe = now ? now === mine || grew(file, now, mine) : wasUndone(file, mine);
			if (!safe) {
				const time = new Date().toISOString().replace(/\D/g, '').slice(0, 14);
				const copy = `${file.slice(0, -3)} (Conflicted copy secondBrain ${time}).md`;
				mkdirSync(path.dirname(here), { recursive: true });
				writeFileSync(path.join(VAULT, copy), readFileSync(kept), { mode: 0o644 });
				console.log(`Kept both versions of ${file}`);
			}
		}
		rmSync(kept, { force: true });
	}
	// the folders they were in
	for (const name of existsSync(UNSENT) ? readdirSync(UNSENT) : []) {
		rmSync(path.join(UNSENT, name), { recursive: true, force: true });
	}
}

/**
 * The program holds the vault with a folder that it touches every second, and calls it abandoned
 * after 5. After a hard kill the next start would come too early and fail.
 */
async function wait() {
	const lock = path.join(VAULT, '.obsidian', '.sync.lock');
	const age = () => Date.now() - (statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? 0);
	const until = Date.now() + 15_000;
	if (age() < 5500) console.log('Waiting for the last sync to let go of the vault...');
	while (age() < 5500) {
		if (Date.now() > until) throw new Refusal('Another sync is running on this vault.');
		await new Promise((done) => setTimeout(done, 250));
	}
}

try {
	const [command, option] = process.argv.slice(2);
	if (command === 'check') check(option === '--before-download');
	else if (command === 'backup') backup();
	else if (command === 'keep') keep();
	else if (command === 'restore') restore();
	else if (command === 'wait') await wait();
	else throw new Error('Use check, backup, keep, restore or wait.');
} catch (err) {
	console.error(err instanceof Refusal ? err.message : err);
	console.error('Sync refused. Nothing was sent. See "Vault sync" in docs/design.md.');
	process.exit(1);
}
