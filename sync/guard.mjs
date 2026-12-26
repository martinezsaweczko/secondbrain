/**
 * Run before a two-way sync, while Obsidian Headless is not running.
 *
 *   node guard.mjs check [--before-download]   does the vault still match what was synced?
 *   node guard.mjs backup                      copy the vault, at most once a day
 *   node guard.mjs wait                        until no other copy of the program holds the vault
 *
 * Obsidian Headless treats a file that it knows and does not find as deleted by the user, and
 * deletes it on every device. The same goes for older contents: they replace the newer ones. So the
 * vault has to be exactly what the last sync left there, except for what the worker does: new notes
 * in inbox/, and a few that Undo removed.
 */
import { createHash } from 'node:crypto';
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync
} from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { backupsToKeep, INBOX, maxDeletes, mayChange } from './rules.mjs';

const VAULT = process.env.VAULT_DIR || '/vault';
const STATE = process.env.STATE_DIR || '/state';

class Refusal extends Error {}

/** The program's own settings and list of files, for this vault. */
function readState() {
	const root = path.join(STATE, 'obsidian-headless', 'sync');
	const found = [];
	for (const id of existsSync(root) ? readdirSync(root) : []) {
		const file = path.join(root, id, 'config.json');
		if (!existsSync(file)) continue;
		const config = JSON.parse(readFileSync(file, 'utf8'));
		if (path.resolve(config.vaultPath) === path.resolve(VAULT)) found.push({ id, config });
	}
	if (found.length > 1) throw new Refusal('This folder is set up for more than one vault.');
	for (const { id, config } of found) {
		const database = path.join(root, id, 'state.db');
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
				complete:
					db.prepare("SELECT value FROM meta WHERE key = 'initial'").get()?.value === 'false',
				known: rows('server_files').filter((file) => !file.deleted),
				pending: new Set(rows('pending_files').map((file) => file.path))
			};
		} finally {
			db.close();
		}
	}
	throw new Refusal('The vault is not set up yet.');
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
			if (name.startsWith('.')) continue;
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

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

function check(beforeDownload) {
	const { config, complete, known, pending } = readState();
	if (!complete && !beforeDownload) throw new Refusal('The first download has not finished.');
	const synced = syncs(config);
	const vault = readVault();
	// a download that was cut off is repaired by the next one
	const settled = (file) => !(beforeDownload && pending.has(file));

	const problems = [];
	let undone = 0;
	const expected = new Set();
	for (const file of known) {
		expected.add(file.path);
		if (!synced(file.path, file.folder) || !settled(file.path)) continue;
		const here = vault.get(file.path);
		if (!here && mayChange(file.path)) undone++;
		else if (!here || here.folder !== file.folder) problems.push(`missing: ${file.path}`);
		else if (!file.folder && sha256(path.join(VAULT, here.real)) !== file.hash)
			problems.push(`changed: ${file.path}`);
	}
	// before the first download there is nothing to compare with
	if (complete) {
		for (const [file, { folder }] of vault) {
			if (folder || expected.has(file) || mayChange(file)) continue;
			if (synced(file, false) && settled(file)) problems.push(`unknown: ${file}`);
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
		throw new Refusal(`${undone} synced files are missing from ${INBOX}/ (limit ${limit}).`);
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
		filter: (from) => from === VAULT || !path.basename(from).startsWith('.')
	});
	renameSync(unfinished, today);
	const dated = readdirSync(root)
		.filter((name) => /^\d{4}-\d\d-\d\d$/.test(name))
		.sort();
	for (const old of dated.slice(0, -keep)) rmSync(path.join(root, old), { recursive: true });
	console.log(`Vault copied to ${today}`);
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
	else if (command === 'wait') await wait();
	else throw new Error('Use check, backup or wait.');
} catch (err) {
	console.error(err instanceof Refusal ? err.message : err);
	console.error('Sync refused. Nothing was sent. See "Vault sync" in docs/design.md.');
	process.exit(1);
}
