/** What the server's copy may change in the user's vault. Used before a sync and during it. */

/** Everything may change here. Elsewhere only the worker's own notes come and go (state.mjs). */
export const INBOX = 'inbox';

export const mayChange = (path) => path.startsWith(`${INBOX}/`);

/** The only notes the worker may change: it adds text at their end, and Undo takes that out. */
export const isDaily = (path) => /^daily-notes\/\d{4}-\d\d-\d\d\.md$/.test(path);

const wholeNumber = (name, fallback) => {
	const value = process.env[name] || String(fallback);
	if (!/^\d{1,4}$/.test(value)) throw new Error(`${name} must be a whole number.`);
	return Number(value);
};

/** One recording makes at most 10 notes, so this is Undo for two full recordings. */
export const maxDeletes = () => wholeNumber('SYNC_MAX_DELETES', 20);
export const backupsToKeep = () => wholeNumber('SYNC_BACKUPS', 3);
