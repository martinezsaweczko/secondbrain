/**
 * Corrections to transcripts that are not saved yet, so that looking at the list does not lose
 * them, and so that signing out can ask first. Module state: a full page load forgets them.
 */
const drafts = new Map<string, string>();

export const draftOf = (id: string) => drafts.get(id);

export const dropDraft = (id: string) => void drafts.delete(id);

/** Text typed back to what is stored is nothing to lose. */
export function keepDraft(id: string, text: string, stored: string) {
	// a textarea gives back every line ending as \n
	if (text === stored.replace(/\r\n?/g, '\n')) drafts.delete(id);
	else drafts.set(id, text);
}

export const unsavedCorrections = () => drafts.size;
