/** What the server's copy may change in the user's vault. Used before a sync and during it. */

/** The worker only creates notes here, and removes them again with Undo. */
export const INBOX = 'inbox';

export const mayChange = (path) => path.startsWith(`${INBOX}/`);

const wholeNumber = (name, fallback) => {
	const value = process.env[name] || String(fallback);
	if (!/^\d{1,4}$/.test(value)) throw new Error(`${name} must be a whole number.`);
	return Number(value);
};

/** One recording makes at most 10 notes, so this is Undo for two full recordings. */
export const maxDeletes = () => wholeNumber('SYNC_MAX_DELETES', 20);
export const backupsToKeep = () => wholeNumber('SYNC_BACKUPS', 3);
