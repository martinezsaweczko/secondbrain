/** What the pages receive about the notes of one recording. */
import { config } from '../config.ts';
import { parseNote } from './note.ts';
import type { Notes } from './repo.ts';

export const ownsVault = (user: { email: string }) => user.email === config().vaultOwner;

/** Opens the note in the Obsidian app. An empty folder is the top of the vault. */
export const obsidianLink = (vault: string, folder: string, file: string) =>
	`obsidian://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(`${folder && `${folder}/`}${file.replace(/\.md$/, '')}`)}`;

export function notesView(found: Notes | null, owner: boolean, vaultName: string | null) {
	// left from when this person had the vault: nobody will finish it
	const settled = found && (found.job.state === 'done' || found.job.state === 'undone');
	if (!found || (!owner && !settled)) return { owner, state: null } as const;
	const { job, notes } = found;
	const since = job.startedAt ?? job.requestedAt;
	return {
		owner,
		state: job.state,
		errorCode: job.errorCode,
		busyFor: Math.max(0, Math.round((Date.now() - +since) / 1000)),
		/** Asked for a while ago, and no worker has taken it. */
		unanswered:
			(job.state === 'queued' || job.state === 'undoing') &&
			Date.now() - +job.updatedAt > 5 * 60_000,
		suggestions: job.suggestions ? (JSON.parse(job.suggestions) as string[]) : [],
		notes: notes.map((note) => ({
			id: note.id,
			status: note.status,
			action: note.action,
			file: note.file,
			folder: note.folder,
			/** Text in the note of a day, which may hold more than this. */
			daily: note.folder.startsWith('daily-notes/'),
			content: note.content,
			...parseNote(note.content, note.file),
			href: vaultName ? obsidianLink(vaultName, note.folder, note.file) : null
		}))
	};
}

export type NotesView = ReturnType<typeof notesView>;
