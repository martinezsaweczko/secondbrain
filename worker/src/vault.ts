/**
 * The only code that touches the vault. Claude never does: it works in a private copy that holds
 * just the notes it may read (`snapshot`), and what it writes there is checked and then published
 * here, one new file at a time, directly in `inbox/`.
 */
import { createHash } from 'node:crypto';
import { constants, type Dirent } from 'node:fs';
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
import { fold } from './settings.ts';

export const INBOX = 'inbox';
/** Hidden, so Obsidian Sync leaves it alone. On the vault's own volume, as linking needs. */
export const MARKERS = '.secondbrain';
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
 * links, and anything that is not Markdown. All of it is read-only, except `inbox/` for new files.
 */
export async function snapshot(vaultDir: string, to: string, blocked: string[]) {
	let count = 0;
	const seen = new Set<string>();
	const copy = async (relative: string) => {
		const target = path.join(to, relative);
		await mkdir(target, { recursive: true, mode: 0o700 });
		const entries = await readdir(path.join(vaultDir, relative), { withFileTypes: true });
		const files: Dirent[] = [];
		for (const entry of entries) {
			if (entry.name.startsWith('.')) continue;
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
						await writeFile(path.join(target, name), await readPlain(from), { mode: 0o400 });
						count++;
					} catch (err) {
						// renamed or removed by the sync meanwhile
						if (!missing(err) && (err as NodeJS.ErrnoException).code !== 'ELOOP') throw err;
					}
				})
			);
		}
		if (relative !== INBOX) await chmod(target, 0o500);
	};
	const top = await lstatOrNull(vaultDir);
	if (!top?.isDirectory()) throw new VaultError('no vault');
	await copy('');
	// an empty folder is a vault that was not downloaded yet
	if (!count) throw new VaultError('empty vault');
	if (!(await lstatOrNull(path.join(to, INBOX)))) {
		await chmod(to, 0o700);
		await mkdir(path.join(to, INBOX), { mode: 0o700 });
		await chmod(to, 0o500);
	}
	return { count, unknownBlocked: blocked.filter((folder) => !seen.has(folder)).length };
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
	file: string;
	content: string;
	sha256: string;
}

/** Is there any note? Hidden folders do not count: they can be all that is left. */
async function hasNotes(dir: string): Promise<boolean> {
	const entries = (await readdir(dir, { withFileTypes: true })).filter(
		(entry) => !entry.name.startsWith('.')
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
	return { inbox, markers: await realFolder(root, MARKERS) };
}

async function writeSynced(file: string, content: string) {
	const handle = await open(file, 'wx', 0o644);
	try {
		await handle.writeFile(content);
		await handle.sync();
	} finally {
		await handle.close();
	}
}

/**
 * Puts one note in `inbox/`, whole and only if the name is free: a hard link either appears with
 * all of its content or fails because something is there. Safe to repeat after a crash at any
 * point: the marker tells whether this very note got there before, even if it was edited, moved
 * or deleted since. 'taken': choose another name.
 */
export async function publish(vaultDir: string, note: Planned): Promise<'published' | 'taken'> {
	const { inbox, markers } = await places(vaultDir);
	const draft = path.join(markers, `${note.id}.new`);
	const done = path.join(markers, `${note.id}.done`);
	if (await lstatOrNull(done)) return 'published';
	const before = await lstatOrNull(draft);
	if (before && before.nlink > 1) {
		await rename(draft, done);
		return 'published';
	}
	if (before) await unlink(draft);

	const target = path.join(inbox, note.file);
	// phones and Macs do not tell `Note.md` from `note.md`
	if ((await readdir(inbox)).some((name) => fold(name) === fold(note.file))) return 'taken';
	await writeSynced(draft, note.content);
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

/**
 * Removes a note from `inbox/` if it is still exactly what was created. It is first moved aside
 * and looked at again, so an edit that arrives at that moment is put back and not lost.
 */
export async function remove(
	vaultDir: string,
	note: Planned
): Promise<'removed' | 'changed' | 'missing'> {
	const { inbox, markers } = await places(vaultDir, `${note.id}.undo`);
	const target = path.join(inbox, note.file);
	const aside = path.join(markers, `${note.id}.undo`);
	const same = async (file: string) => sha256(await readPlain(file)) === note.sha256;

	if (!(await lstatOrNull(aside))) {
		const found = await lstatOrNull(target);
		if (!found) return 'missing';
		if (!found.isFile() || !(await same(target))) return 'changed';
		await rename(target, aside);
	}
	if (await same(aside)) {
		await unlink(aside);
		return 'removed';
	}
	try {
		await link(aside, target);
	} catch (err) {
		// something new has the name by now: keep both
		if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
		await link(aside, path.join(inbox, `${note.file.slice(0, -3)}-${note.id.slice(0, 8)}.md`));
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

/** The new notes of a private copy, by the names the gate let through. */
export async function drafts(copy: string, names: Iterable<string>) {
	const found: { file: string; content: string }[] = [];
	for (const file of names) {
		const place = path.join(copy, INBOX, file);
		const info = await lstatOrNull(place);
		// allowed, but the tool did not write it after all
		if (!info) continue;
		if (!info.isFile() || info.nlink !== 1) throw new VaultError('not a plain draft');
		found.push({ file, content: await readFile(place, 'utf8') });
	}
	return found;
}
