/**
 * The folders in which the worker may change notes that are already there. The web app stores the
 * list and the worker reads it, so this module knows nothing of either.
 */
export const MAX_EDITABLE = 20;
const MAX_LENGTH = 200;
/** Not for the list, whatever is in them. */
const RESERVED = new Set(['templates', 'daily-notes', 'lost+found']);

export class FolderError extends Error {
	readonly code: 'path' | 'reserved' | 'many' | 'long';

	constructor(code: FolderError['code']) {
		super(`Folder list refused: ${code}`);
		this.name = 'FolderError';
		this.code = code;
	}
}

export const foldFolder = (text: string) => text.normalize('NFC').toLowerCase();

/**
 * One folder, spelled as typed (the worker may create it with that name), or '' for an entry with
 * nothing in it.
 */
function folderOf(entry: string): string {
	const typed = entry
		.normalize('NFC')
		.replace(/[\u00a0\u202f]/g, ' ')
		.trim();
	if (typed.startsWith('/')) throw new FolderError('path');
	const folder = typed.replace(/\/+$/, '').trim();
	if (!folder) return '';
	if (folder.length > MAX_LENGTH) throw new FolderError('long');
	const parts = folder.split('/');
	// a part that starts with a dot covers `.` and `..` too
	if (/[\p{Cc}\\]/u.test(folder) || parts.some((part) => !part || part.startsWith('.'))) {
		throw new FolderError('path');
	}
	if (RESERVED.has(foldFolder(parts[0]))) throw new FolderError('reserved');
	return folder;
}

/** The list as typed, one folder per line or between commas. Throws `FolderError`. */
export function parseEditable(text: string): string[] {
	const found = new Map<string, string>();
	for (const entry of text.split(/[\n,]/)) {
		const folder = folderOf(entry);
		if (folder && !found.has(foldFolder(folder))) found.set(foldFolder(folder), folder);
		if (found.size > MAX_EDITABLE) throw new FolderError('many');
	}
	return [...found.values()];
}

/** Whether notes in this folder, or in one inside a listed folder, may be changed. */
export const mayEdit = (editable: string[], folder: string) => {
	const f = foldFolder(folder);
	return editable.some((e) => {
		const b = foldFolder(e);
		return f === b || f.startsWith(`${b}/`);
	});
};
