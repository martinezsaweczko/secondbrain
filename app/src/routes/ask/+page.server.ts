import { db } from '#lib/server/db/app.ts';
import { validTimezone } from '#lib/server/notes/owner.ts';
import { ownsVault } from '#lib/server/notes/view.ts';
import { ask, get, questionText } from '#lib/server/questions/repo.ts';
import { listOpen } from '#lib/server/questions/open.ts';
import { requireUser, requireVault } from '#lib/server/recordings/guard.ts';
import { MAX_QUESTION } from '#lib/server/recordings/queue.ts';
import { strings } from '#lib/strings.ts';
import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

/** `?edit=<id>`: starts from the words of an earlier question. Its text never goes in the address. */
export const load: PageServerLoad = async ({ locals, url }) => {
	const user = requireUser(locals);
	const id = url.searchParams.get('edit');
	const [row, open] = await Promise.all([
		id ? get(db(), user.id, id) : null,
		listOpen(db(), user.id)
	]);
	return {
		ownsVault: ownsVault(user),
		open,
		edit: row && 'question' in row ? { id: row.question.id, text: row.question.text } : null
	};
};

export const actions: Actions = {
	default: async ({ request, locals }) => {
		const user = requireVault(locals);
		const form = await request.formData();
		// browsers send form line breaks as CRLF
		const typed = String(form.get('question') ?? '').replace(/\r\n/g, '\n');
		const text = questionText(typed);
		if (!text) return fail(400, { message: strings.ask.empty, text: '' });
		if ([...typed.trim()].length > MAX_QUESTION) {
			return fail(400, { message: strings.ask.tooLong, text: typed });
		}
		const asked = await ask(db(), user.id, text, validTimezone(form.get('timezone')));
		if (asked === 'too-many') return fail(429, { message: strings.ask.tooMany, text: typed });
		redirect(303, `/ask/${asked.id}`);
	}
};
