/** What the server's copy may change in the user's vault. Used before a sync and during it. */

/** Everything may change here. Elsewhere only the worker's own notes come and go (state.mjs). */
export const INBOX = 'inbox';

export const mayChange = (path) => path.startsWith(`${INBOX}/`);

/** The only notes the worker may change: it adds text at their end, and Undo takes that out. */
export const isDaily = (path) => /^daily-notes\/(\d{4})\/\1-(\d\d)\/\1-\2-\d\d\.md$/.test(path);

/**
 * Could the worker have changed this file at all? Only a note, never a hidden one, a template or
 * something in `daily-notes/` that is not the note of a day. Which folders are open for changes is
 * the owner's setting, and the worker holds to it; the sync knows a change of the worker by the
 * steps that it wrote down (state.mjs).
 */
export const mayBeChanged = (path) =>
	isDaily(path) ||
	(/\.md$/.test(path) &&
		path.split('/').every((part) => part && !part.startsWith('.') && part !== '..') &&
		!/^(templates|daily-notes|lost\+found)\//i.test(path));

/** Where the note of a day is, in the folder of its month, from its file name `YYYY-MM-DD.md`. */
export const dailyPath = (name) => `daily-notes/${name.slice(0, 4)}/${name.slice(0, 7)}/${name}`;

const wholeNumber = (name, fallback) => {
	const value = process.env[name] || String(fallback);
	if (!/^\d{1,4}$/.test(value)) throw new Error(`${name} must be a whole number.`);
	return Number(value);
};

/** One recording makes at most 10 notes, so this is Undo for two full recordings. */
export const maxDeletes = () => wholeNumber('SYNC_MAX_DELETES', 20);
export const backupsToKeep = () => wholeNumber('SYNC_BACKUPS', 3);
