/** What Obsidian Headless knows about the vault, and what the worker wrote in it. Reads only. */
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDaily, mayBeChanged } from './rules.mjs';

export const VAULT = process.env.VAULT_DIR || '/vault';
export const STATE = process.env.STATE_DIR || '/state';

export class Refusal extends Error {}

/** The program's own settings for this vault, and the file with its lists. */
export function findState() {
	const root = path.join(STATE, 'obsidian-headless', 'sync');
	const found = [];
	for (const id of existsSync(root) ? readdirSync(root) : []) {
		const file = path.join(root, id, 'config.json');
		if (!existsSync(file)) continue;
		const config = JSON.parse(readFileSync(file, 'utf8'));
		if (path.resolve(config.vaultPath) !== path.resolve(VAULT)) continue;
		found.push({ config, database: path.join(root, id, 'state.db') });
	}
	if (found.length > 1) throw new Refusal('This folder is set up for more than one vault.');
	if (!found.length) throw new Refusal('The vault is not set up yet.');
	return found[0];
}

/**
 * What Obsidian Sync has under this name now, or null. Throws when a newer version, as an edit on the
 * phone, was announced and not downloaded yet: what is known here is out of date then.
 */
export function onServer(file) {
	const db = new DatabaseSync(findState().database, { readOnly: true });
	try {
		if (db.prepare('SELECT 1 FROM pending_files WHERE path = ?').get(file)) {
			throw new Refusal('a newer version waits to be downloaded');
		}
		const row = db.prepare('SELECT data FROM server_files WHERE path = ?').get(file);
		const known = row && JSON.parse(row.data);
		return known && !known.deleted ? known : null;
	} finally {
		db.close();
	}
}

export const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

const lines = (name) => {
	const file = path.join(VAULT, '.secondbrain', name);
	return new Set(existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
};

/**
 * Hashes of all notes the worker ever created (worker/src/vault.ts adds them before the note
 * appears). It is what tells such a note from one of the user's, wherever it is.
 */
export const createdHere = () => lines('created');

/**
 * Was this very text removed from this place by Undo? The worker writes it down before it removes
 * the note. A note that is missing for any other reason, as a failing disk, is not deleted elsewhere.
 */
export function undoneHere() {
	const undone = lines('undone');
	const grew = grewHere();
	return (file, hash) =>
		undone.has(`${hash} ${file}`) ||
		// what was added to it, or changed in it, was taken out first, and Obsidian Sync may not know
		// that yet. Which notes and which steps count is for `grew` to say
		[...undone].some((line) => line.slice(65) === file && grew(file, line.slice(0, 64), hash));
}

/** What the worker does to a daily note, and to a note in a folder that is open for changes. */
const DAILY_STEPS = new Set(['add', 'cut', 'new']);
const NOTE_STEPS = new Set(['edit', 'unedit']);

/**
 * Did the worker make `now` out of `before`, in one or more steps? For a daily note: by adding text
 * or by Undo of that. For another note: by writing a new text of it, in a folder that the vault's
 * owner opened for changes, or by Undo of that. The worker writes each step down before it takes
 * it, with its kind, and a step of the wrong kind for the note does not count. An older copy of the
 * note does not pass, because no step leads from the newer text to it.
 */
export function grewHere() {
	const steps = new Map();
	for (const line of lines('added')) {
		const [, after, before, kind, file] =
			/^([0-9a-f]{64}) ([0-9a-f]{64}) ([a-z]+):\S* (.+)$/.exec(line) ?? [];
		if (!file || !mayBeChanged(file)) continue;
		if (!(isDaily(file) ? DAILY_STEPS : NOTE_STEPS).has(kind)) continue;
		const from = `${after} ${file}`;
		steps.set(from, [...(steps.get(from) ?? []), before]);
	}
	return (file, now, before) => {
		const seen = new Set();
		const next = [now];
		while (next.length) {
			const hash = next.pop();
			if (seen.has(hash)) continue;
			seen.add(hash);
			for (const older of steps.get(`${hash} ${file}`) ?? []) {
				if (older === before) return true;
				next.push(older);
			}
		}
		return false;
	};
}
