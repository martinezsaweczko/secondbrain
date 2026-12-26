/**
 * The question being typed, so that looking elsewhere in the app does not lose it. Module state: a
 * full page load, and so signing out, forgets it.
 */
export const typed = {
	text: '',
	/** The earlier question whose words it started from. */
	from: null as string | null,
	/** Sent back to the form to change the words: the cursor goes there. */
	editing: false
};

/** What the form starts with. Words typed since then win over the question they came from. */
export function startWith(edit: { id: string; text: string } | null): string {
	if (edit && typed.from !== edit.id) Object.assign(typed, { text: edit.text, from: edit.id });
	return typed.text;
}

export const forgetTyped = () => Object.assign(typed, { text: '', from: null, editing: false });
