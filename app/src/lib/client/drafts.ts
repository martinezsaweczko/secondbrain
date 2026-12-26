/**
 * Corrections to transcripts that are not saved yet, so that looking at the list does not lose
 * them, and so that signing out can ask first. Module state: a full page load forgets them.
 */
interface Draft {
	text: string;
	/** Of the recording it was typed over. A newer one there means another text is stored. */
	version: number;
}
const drafts = new Map<string, Draft>();

export const draftOf = (id: string) => drafts.get(id);

export const dropDraft = (id: string) => void drafts.delete(id);

/** Text typed back to what is stored is nothing to lose. */
export function keepDraft(id: string, text: string, stored: string, version: number) {
	// a textarea gives back every line ending as \n
	if (text === stored.replace(/\r\n?/g, '\n')) drafts.delete(id);
	else drafts.set(id, { text, version });
}

export const unsavedCorrections = () => drafts.size;
