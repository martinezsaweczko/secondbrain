/**
 * The only code that touches the vault. Claude never does: it works in a private copy that holds
 * just the notes it may read (`snapshot`), and what it writes there is checked and then published
 * here, one new file at a time, in a folder that exists already. A daily note may grow: text is
 * added at its end, and Undo takes out that same text. And in the folders that the vault's owner
 * opened for it (`editable`), a note that exists may be replaced by a new text of it, which Undo
 * replaces by the old one, and a folder that is missing is made for a new note.
 */
import { createHash } from 'node:crypto';
import { constants, readFileSync, renameSync, type Dirent } from 'node:fs';
import {
	chmod,
	link,
	lstat,
	mkdir,
	open,
	readdir,
	readFile,
	realpath,
	rename,
	rm,
	unlink,
	writeFile
} from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { mayEdit } from '../../app/src/lib/server/notes/folders.ts';
import { fold } from './settings.ts';

export const INBOX = 'inbox';
/** Hidden, so Obsidian Sync leaves it alone. On the vault's own volume, as linking needs. */
export const MARKERS = '.secondbrain';
/** Hashes of all notes put in the vault, so that the sync can tell them from the user's own. */
const CREATED = 'created';
/** Hash and place of all notes that Undo took out: only those may be deleted on other devices. */
const UNDONE = 'undone';
/** One note for each day, in the folder of its month: `daily-notes/YYYY/YYYY-MM/YYYY-MM-DD.md`. */
export const DAILY = 'daily-notes';
/** `daily-notes`, the folder of a year in it, or that of a month in that. */
const DAILY_TREE = new RegExp(`^${DAILY}(?:/(\\d{4})(?:/\\1-\\d\\d)?)?$`);
/**
 * Every change to a daily note, as `hash-after hash-before what:id path`. With it the sync can tell
 * that a changed note is the one Obsidian has, plus or minus text of the worker.
 */
const ADDED = 'added';
/** No ordinary notes here: templates are not notes, a day has one, and the last is the disk's. */
const RESERVED = new Set(['templates', DAILY, 'lost+found']);
/** A daily note that changed less than this ago may still be being written by the sync. */
const SETTLE_MS = 2000;
const MAX_READ_BYTES = 1024 * 1024;

export const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');

/** The vault is not there, or not as expected. Waiting may help; writing certainly would not. */
export class VaultError extends Error {}

const missing = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT';
const lstatOrNull = (file: string) =>
	lstat(file).catch((err) => {
		if (missing(err)) return null;
		throw err;
	});

/** May a new note go in this folder, if it exists? `relative` is as the vault spells it. */
export function takesNotes(relative: string): boolean {
	const parts = relative.split('/');
	return (
		relative.length <= 500 &&
		// Obsidian Sync changes names that are written otherwise, and would not find the note
		relative === relative.replace(/[\u00a0\u202f]/g, ' ').normalize('NFC') &&
		!/[\0-\x1f\x7f\\]/.test(relative) &&
		parts.every((part) => part && !part.startsWith('.')) &&
		!RESERVED.has(fold(parts[0]))
	);
}

/** The day of `YYYY-MM-DD.md`, or null when that is no daily note. */
export function dayOf(file: string): string | null {
	const day = /^(\d{4}-\d\d-\d\d)\.md$/.exec(file)?.[1];
	const date = day ? new Date(`${day}T00:00:00Z`) : null;
	return day && date && !isNaN(+date) && date.toISOString().startsWith(day) ? day : null;
}

/** Where the note of a day is, relative to the vault. */
export const dailyFolder = (day: string) => `${DAILY}/${day.slice(0, 4)}/${day.slice(0, 7)}`;

/** Is this the note of a day, in the folder of its month? */
export function isDailyNote(folder: string, file: string): boolean {
	const day = dayOf(file);
	return !!day && folder === dailyFolder(day);
}

/** What is added to a daily note that exists: without properties and title, which it has already. */
export const addition = (content: string) =>
	content
		.replace(/^\s*---\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/, '')
		.replace(/^\s*#[ \t][^\r\n]*/, '')
		.trim();

/** A regular file, read without following a link. */
async function readPlain(file: string): Promise<Buffer> {
	const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		if (!(await handle.stat()).isFile()) throw new VaultError('not a regular file');
		return await handle.readFile();
	} finally {
		await handle.close();
	}
}

/** `dir/name` as a real folder. A link in its place could lead out of the vault. */
async function realFolder(dir: string, name: string): Promise<string> {
	const folder = path.join(dir, name);
	if (!(await lstatOrNull(folder))) {
		await mkdir(folder, { mode: 0o755 }).catch((err) => {
			// made by someone else just now; it is looked at below
			if (err.code !== 'EEXIST') throw err;
		});
	}
	if (!(await lstat(folder)).isDirectory()) throw new VaultError(`${name} is not a folder`);
	return folder;
}

/**
 * Copies the notes Claude may read into `to`. What is not copied cannot be read, searched or
 * listed: hidden files and folders (`.obsidian`, `.trash`, `.git`, `.claude`), blocked folders,
 * links, and anything that is not Markdown. The notes are read-only; new ones can be added in the
 * folders that take them, unless the whole copy is `readOnly`. In the `editable` folders the notes
 * can be written too, and each of those folders is there, even if the vault has none yet.
 */
export async function snapshot(
	vaultDir: string,
	to: string,
	blocked: string[],
	{ readOnly = false, editable = [] as string[] } = {}
) {
	let count = 0;
	const seen = new Set<string>();
	const copy = async (relative: string) => {
		const target = path.join(to, relative);
		await mkdir(target, { recursive: true, mode: 0o700 });
		const entries = await readdir(path.join(vaultDir, relative), { withFileTypes: true });
		const files: Dirent[] = [];
		for (const entry of entries) {
			if (entry.name.startsWith('.') || (!relative && entry.name === 'lost+found')) continue;
			const inside = path.join(relative, entry.name);
			if (blocked.includes(fold(inside))) {
				seen.add(fold(inside));
				continue;
			}
			if (entry.isDirectory()) await copy(inside);
			else if (entry.isFile() && /\.md$/i.test(entry.name)) files.push(entry);
		}
		for (let i = 0; i < files.length; i += 16) {
			await Promise.all(
				files.slice(i, i + 16).map(async ({ name }) => {
					const from = path.join(vaultDir, relative, name);
					try {
						if ((await lstat(from)).size > MAX_READ_BYTES) return;
						const mode = !readOnly && mayEdit(editable, relative) ? 0o600 : 0o400;
						await writeFile(path.join(target, name), await readPlain(from), { mode });
						count++;
					} catch (err) {
						// renamed or removed by the sync meanwhile
						if (!missing(err) && (err as NodeJS.ErrnoException).code !== 'ELOOP') throw err;
					}
				})
			);
		}
		// the folder of a new month or year is made in the copy by the tool that writes the note
		if (readOnly || !(takesNotes(relative) || DAILY_TREE.test(relative)))
			await chmod(target, 0o500);
	};
	const top = await lstatOrNull(vaultDir);
	if (!top?.isDirectory()) throw new VaultError('no vault');
	await copy('');
	// an empty folder is a vault that was not downloaded yet
	if (!count) throw new VaultError('empty vault');
	if (!readOnly) {
		// what a new note may need: the inbox, and the folders in which folders can be made
		const needed = [INBOX, ...editable.filter((folder) => takesNotes(folder))];
		await chmod(to, 0o700);
		for (const folder of needed) {
			const hidden = blocked.some((b) => fold(folder) === b || fold(folder).startsWith(`${b}/`));
			if (hidden) continue;
			// as the vault spells it, where it is there: `Holidays` and `holidays` are one on a phone
			let at = to;
			for (const part of folder.split('/')) {
				const names = await readdir(at).catch(() => []);
				at = path.join(at, names.find((name) => fold(name) === fold(part)) ?? part);
				if (!(await lstatOrNull(at))) await mkdir(at, { mode: 0o700 });
			}
		}
		await chmod(to, 0o500);
	}
	return { count, unknownBlocked: blocked.filter((folder) => !seen.has(folder)).length };
}

/** Removes the copies left by runs that were killed. Each loop has its own `prefix`. */
export async function clearCopies(workDir: string, prefix: string): Promise<void> {
	await mkdir(workDir, { recursive: true, mode: 0o700 });
	for (const name of await readdir(workDir)) {
		if (name.startsWith(prefix)) await removeCopy(path.join(workDir, name));
	}
}

/** Removes a private copy, read-only folders included. */
export async function removeCopy(dir: string): Promise<void> {
	const open_ = async (folder: string) => {
		await chmod(folder, 0o700);
		for (const entry of await readdir(folder, { withFileTypes: true })) {
			if (entry.isDirectory()) await open_(path.join(folder, entry.name));
		}
	};
	if (await lstatOrNull(dir)) await open_(dir);
	await rm(dir, { recursive: true, force: true });
}

/** `name.md`, then `name-2.md`, `name-3.md`... With an id: a name that is surely free. */
export const nextName = (file: string, id?: string) => {
	if (id) return `${file.slice(0, 80).replace(/(?:-\d+)?(?:\.md)?$/, '')}-${id.slice(0, 8)}.md`;
	const [, base, n] = /^(.*?)(?:-(\d{1,2}))?\.md$/.exec(file)!;
	return `${base}-${n ? Number(n) + 1 : 2}.md`;
};

export interface Planned {
	id: string;
	/** Relative to the vault. */
	folder: string;
	file: string;
	content: string;
	sha256: string;
}

/** A new text for a note that exists, and what it replaces. */
export interface Change extends Planned {
	beforeContent: string | null;
	beforeSha256: string | null;
}

/** Is there any note? Hidden folders do not count: they can be all that is left. */
async function hasNotes(dir: string): Promise<boolean> {
	const entries = (await readdir(dir, { withFileTypes: true })).filter(
		(entry) => !entry.name.startsWith('.') && entry.name !== 'lost+found'
	);
	if (entries.some((entry) => entry.isFile() && /\.md$/i.test(entry.name))) return true;
	for (const entry of entries) {
		if (entry.isDirectory() && (await hasNotes(path.join(dir, entry.name)))) return true;
	}
	return false;
}

/**
 * The folders to work in. A vault without notes is a volume that is empty, wrong or not downloaded
 * yet: nothing found or missing there says anything about the real one.
 */
async function places(vaultDir: string, moved?: string) {
	const root = await realpath(vaultDir).catch(() => {
		throw new VaultError('no vault');
	});
	// `moved`: this marker holds a note, perhaps the only one, that was taken out a moment ago
	const known = moved && (await lstatOrNull(path.join(root, MARKERS, moved)));
	if (!known && !(await hasNotes(root))) throw new VaultError('empty vault');
	const inbox = await realFolder(root, INBOX);
	return { root, inbox, markers: await realFolder(root, MARKERS) };
}

/**
 * The real folder, or null when it is gone. A link on the way could lead out of the vault. With
 * `make`, what is missing of it is made.
 */
async function existing(
	root: string,
	relative: string,
	daily = false,
	make = false
): Promise<string | null> {
	if (!(daily ? DAILY_TREE.test(relative) : takesNotes(relative))) {
		throw new VaultError('not a folder for notes');
	}
	let folder = root;
	for (const part of relative.split('/')) {
		if (make) {
			// under the spelling that is there: `Trips` and `trips` are one folder on a phone
			const names = await readdir(folder);
			const twin = names.includes(part) ? part : names.find((name) => fold(name) === fold(part));
			folder = await realFolder(folder, twin ?? part);
			continue;
		}
		folder = path.join(folder, part);
		const info = await lstatOrNull(folder);
		if (!info) return null;
		if (!info.isDirectory()) throw new VaultError('not a folder');
	}
	return folder;
}

/** Before the note itself: the sync must never see one it cannot tell apart. */
async function record(markers: string, name: string, line: string) {
	const handle = await open(path.join(markers, name), 'a', 0o644);
	try {
		// first ends a line that a full disk cut off; empty lines do not count
		await handle.writeFile(`\n${line}\n`);
		await handle.sync();
	} finally {
		await handle.close();
	}
}

async function writeSynced(file: string, content: string | Buffer, flag = 'wx') {
	const handle = await open(file, flag, 0o644);
	try {
		await handle.writeFile(content);
		await handle.sync();
	} finally {
		await handle.close();
	}
}

/**
 * Puts one note in its folder, whole and only if the name is free: a hard link either appears with
 * all of its content or fails because something is there. Safe to repeat after a crash at any
 * point: the marker tells whether this very note got there before, even if it was edited, moved
 * or deleted since. 'taken': choose another name. 'gone': the folder is, choose another.
 */
export async function publish(
	vaultDir: string,
	note: Planned,
	blocked: string[] = [],
	editable: string[] = []
): Promise<'published' | 'taken' | 'gone'> {
	if (isDailyNote(note.folder, note.file)) return publishDaily(vaultDir, note, blocked);
	const { root, markers } = await places(vaultDir);
	const draft = path.join(markers, `${note.id}.new`);
	const done = path.join(markers, `${note.id}.done`);
	if (await lstatOrNull(done)) return 'published';
	const before = await lstatOrNull(draft);
	if (before && before.nlink > 1) {
		await rename(draft, done);
		return 'published';
	}
	if (before) await unlink(draft);

	// blocked since Claude chose it
	const place = fold(note.folder);
	if (blocked.some((b) => place === b || place.startsWith(`${b}/`))) return 'gone';
	const folder = await existing(root, note.folder, false, mayEdit(editable, note.folder));
	if (!folder) return 'gone';
	const target = path.join(folder, note.file);
	// phones and Macs do not tell `Note.md` from `note.md`
	if ((await readdir(folder)).some((name) => fold(name) === fold(note.file))) return 'taken';
	await writeSynced(draft, note.content);
	await record(markers, CREATED, note.sha256);
	try {
		await link(draft, target);
	} catch (err) {
		await unlink(draft);
		if ((err as NodeJS.ErrnoException).code === 'EEXIST') return 'taken';
		throw err;
	}
	await rename(draft, done);
	return 'published';
}

const recorded = async (markers: string, name: string) =>
	(await lstatOrNull(path.join(markers, name)))
		? (await readPlain(path.join(markers, name))).toString('utf8').split('\n')
		: [];

const has = async (markers: string, what: string) =>
	(await recorded(markers, ADDED)).some((line) => line.split(' ')[2] === what);

/** The text as it stands in a daily note. Always the same, so that Undo finds it. */
const block = (note: Planned) => Buffer.from(`\n\n${addition(note.content)}\n`);

/**
 * Replaces a daily note by `change` of it. Undefined: `change` did not want to. The new text takes
 * its place in one step, right after another look at the old one, so an edit that arrives
 * meanwhile is not lost: the change is then made to that.
 */
async function rewrite(
	markers: string,
	target: string,
	note: Planned,
	what: string,
	change: (old: Buffer) => Buffer | undefined
): Promise<true | undefined> {
	const draft = path.join(markers, `${note.id}.new`);
	for (let tries = 0; tries < 10; tries++) {
		const info = await lstat(target);
		if (!info.isFile()) throw new VaultError('not a plain note');
		// the sync writes in place: half of a note must not be taken for all of it
		const age = Date.now() - info.ctimeMs;
		if (age < SETTLE_MS) {
			await sleep(Math.min(SETTLE_MS - age, SETTLE_MS));
			continue;
		}
		const old = await readPlain(target);
		const next = change(old);
		if (!next) return undefined;
		const [before, after] = [sha256(old), sha256(next)];
		// not removed first: with its line in ADDED, a missing draft means that this was done
		await writeSynced(draft, next, 'w');
		// also as a note of its own, which it becomes if it is in conflict with an edit elsewhere
		await record(markers, CREATED, after);
		await record(
			markers,
			ADDED,
			`${after} ${before} ${what}:${note.id} ${note.folder}/${note.file}`
		);
		// nothing of this process can come in between
		if (sha256(readFileSync(target)) !== before) continue;
		renameSync(draft, target);
		return true;
	}
	throw new VaultError('the daily note keeps changing');
}

/** Creates the note of a day, or adds to it. Safe to repeat after a crash, like `publish`. */
async function publishDaily(
	vaultDir: string,
	note: Planned,
	blocked: string[]
): Promise<'published' | 'gone'> {
	const { root, markers } = await places(vaultDir);
	const draft = path.join(markers, `${note.id}.new`);
	const done = path.join(markers, `${note.id}.done`);
	if (await lstatOrNull(done)) return 'published';
	const before = await lstatOrNull(draft);
	if (before && before.nlink > 1) {
		await rename(draft, done);
		return 'published';
	}
	if (!before && (await has(markers, `add:${note.id}`))) return 'published';

	const place = fold(note.folder);
	if (blocked.some((b) => place === b || place.startsWith(`${b}/`))) return 'gone';
	let folder = await existing(root, DAILY, true);
	if (!folder) return 'gone';
	// the first note of a month, or of a year, makes its folder
	for (const part of note.folder.split('/').slice(1)) folder = await realFolder(folder, part);
	const target = path.join(folder, note.file);
	if (!(await lstatOrNull(target))) {
		await writeSynced(draft, note.content, 'w');
		await record(markers, CREATED, note.sha256);
		// Obsidian may still have the one that Undo took out
		for (const line of await recorded(markers, UNDONE)) {
			const [hash, ...where] = line.split(' ');
			if (where.join(' ') !== `${note.folder}/${note.file}`) continue;
			await record(
				markers,
				ADDED,
				`${note.sha256} ${hash} new:${note.id} ${note.folder}/${note.file}`
			);
		}
		try {
			await link(draft, target);
			await rename(draft, done);
			return 'published';
		} catch (err) {
			// it came just now from another device: add to it
			if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
		}
	}
	await rewrite(markers, target, note, 'add', (old) => Buffer.concat([old, block(note)]));
	return 'published';
}

/**
 * The note that a change is for, or null: it is gone or no plain file, or its folder is not open
 * for changes.
 */
async function changeable(root: string, note: Change, editable: string[], blocked: string[]) {
	const place = fold(note.folder);
	if (!mayEdit(editable, note.folder)) return null;
	if (blocked.some((b) => place === b || place.startsWith(`${b}/`))) return null;
	// also the name: one that Obsidian Sync writes otherwise could not be told from another note
	if (path.basename(note.file) !== note.file || !takesNotes(`${note.folder}/${note.file}`)) {
		return null;
	}
	const folder = await existing(root, note.folder);
	const target = folder && path.join(folder, note.file);
	return target && (await lstatOrNull(target))?.isFile() ? target : null;
}

/**
 * Replaces a note by a new text of it, if it still is what Claude read. 'skipped': it is not, or it
 * is gone, and nothing was done. Safe to repeat after a crash, like `publish`.
 */
export async function change(
	vaultDir: string,
	note: Change,
	editable: string[],
	blocked: string[] = []
): Promise<'published' | 'skipped'> {
	const { root, markers } = await places(vaultDir);
	const begun = await lstatOrNull(path.join(markers, `${note.id}.new`));
	if (!begun && (await has(markers, `edit:${note.id}`))) return 'published';
	const target = await changeable(root, note, editable, blocked);
	if (!target || !note.beforeSha256) return 'skipped';
	const done = await rewrite(markers, target, note, 'edit', (old) =>
		sha256(old) === note.beforeSha256 ? Buffer.from(note.content) : undefined
	);
	return done ? 'published' : 'skipped';
}

/** Undo of `change`: the text from before comes back, if the note still is what was written. */
export async function restore(
	vaultDir: string,
	note: Change
): Promise<'removed' | 'changed' | 'missing'> {
	const { root, markers } = await places(vaultDir);
	// written down by an earlier try. That alone does not say that it was done: looked at again
	const tried = await has(markers, `unedit:${note.id}`);
	// the folder may be closed for changes since: what the worker did there it may still undo
	const target = await changeable(root, note, [note.folder], []);
	if (!target) return tried ? 'removed' : 'missing';
	const before = note.beforeContent;
	// not what was kept: nothing of it goes into the vault
	if (before === null || sha256(before) !== note.beforeSha256) return 'changed';
	const back = await rewrite(markers, target, note, 'unedit', (old) =>
		sha256(old) === note.sha256 ? Buffer.from(before) : undefined
	);
	if (back) return 'removed';
	// no longer the new text: put back before, and perhaps changed since, or changed by the person
	return tried && sha256(await readPlain(target)) === note.beforeSha256 ? 'removed' : 'changed';
}

/** Takes out what was added to a daily note, if it is there once and unchanged. */
async function takeOut(markers: string, folder: string | null, note: Planned) {
	// a crash after the last step, before the database knew
	const before = await has(markers, `cut:${note.id}`);
	const target = folder && path.join(folder, note.file);
	if (!target || !(await lstatOrNull(target))) return before ? 'removed' : 'missing';
	const text = block(note);
	const cut = await rewrite(markers, target, note, 'cut', (old) => {
		const at = old.indexOf(text);
		if (at === -1 || old.indexOf(text, at + 1) !== -1) return undefined;
		return Buffer.concat([old.subarray(0, at), old.subarray(at + text.length)]);
	});
	return cut || before ? 'removed' : 'changed';
}

/**
 * Removes a note if it is still exactly what was created. It is first moved aside
 * and looked at again, so an edit that arrives at that moment is put back and not lost.
 */
export async function remove(
	vaultDir: string,
	note: Planned
): Promise<'removed' | 'changed' | 'missing'> {
	const { root, inbox, markers } = await places(vaultDir, `${note.id}.undo`);
	const daily = isDailyNote(note.folder, note.file);
	const folder = await existing(root, note.folder, daily);
	if (daily && (await has(markers, `add:${note.id}`))) {
		return takeOut(markers, folder, note);
	}
	const aside = path.join(markers, `${note.id}.undo`);
	const same = async (file: string) => sha256(await readPlain(file)) === note.sha256;

	if (!(await lstatOrNull(aside))) {
		if (!folder) return 'missing';
		const target = path.join(folder, note.file);
		const found = await lstatOrNull(target);
		if (!found) return 'missing';
		if (!found.isFile() || !(await same(target))) return 'changed';
		await record(markers, UNDONE, `${note.sha256} ${note.folder}/${note.file}`);
		await rename(target, aside);
	}
	if (await same(aside)) {
		await unlink(aside);
		return 'removed';
	}
	// the folder may be gone since; an edited note is never lost
	const back = folder ?? inbox;
	try {
		await link(aside, path.join(back, note.file));
	} catch (err) {
		// something new has the name by now: keep both
		if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
		await link(aside, path.join(back, `${note.file.slice(0, -3)}-${note.id.slice(0, 8)}.md`));
	}
	await unlink(aside);
	return 'changed';
}

/** Forgets that a note was published, once the database knows. */
export const forget = (vaultDir: string, id: string) =>
	rm(path.join(vaultDir, MARKERS, `${id}.done`), { force: true });

/** Removes markers a crash left behind. `unfinished` says which notes still need theirs. */
export async function sweepMarkers(
	vaultDir: string,
	unfinished: (ids: string[]) => Promise<Set<string>>
): Promise<void> {
	const dir = path.join(vaultDir, MARKERS);
	if (!(await lstatOrNull(dir))?.isDirectory()) return;
	const files = (await readdir(dir)).filter((name) => /^[0-9a-f-]{36}\.(new|done)$/.test(name));
	if (!files.length) return;
	const keep = await unfinished(files.map((name) => name.slice(0, 36)));
	for (const name of files) {
		if (!keep.has(name.slice(0, 36))) await rm(path.join(dir, name), { force: true });
	}
}

/** The new notes of a private copy, and the new texts of old ones, by the paths the gate let through. */
export async function drafts(copy: string, paths: Iterable<string>) {
	const found: { path: string; folder: string; file: string; content: string }[] = [];
	for (const relative of paths) {
		const place = path.join(copy, relative);
		const info = await lstatOrNull(place);
		// allowed, but the tool did not write it after all
		if (!info) continue;
		if (!info.isFile() || info.nlink !== 1) throw new VaultError('not a plain draft');
		const folder = path.dirname(relative);
		const name = path.basename(relative);
		// see gate.ts: what to add to a note that exists comes in a file next to it
		const whole = name.replace(/\.add\.md$/, '.md');
		const file = isDailyNote(folder, whole) ? whole : name;
		found.push({ path: relative, folder, file, content: await readFile(place, 'utf8') });
	}
	return found;
}
