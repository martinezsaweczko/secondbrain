import { db } from '#lib/server/db/app.ts';
import { removeRecording } from '#lib/server/history/repo.ts';
import { entryOf } from '#lib/server/history/view.ts';
import { validTimezone } from '#lib/server/notes/owner.ts';
import { ask, remove } from '#lib/server/questions/repo.ts';
import { requireUser, requireVault } from '#lib/server/recordings/guard.ts';
import { strings } from '#lib/strings.ts';
import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params, url }) => {
	const user = requireUser(locals);
	const found = await entryOf(db(), user, params.id);
	// someone else's and one that never existed answer alike
	if (!found) error(404, 'Not found');
	if (!found.entry) redirect(303, found.elsewhere);
	// the confirmation is a state of the page, so it works without JavaScript
	return { entry: found.entry, confirm: url.searchParams.has('delete') };
};

export const actions: Actions = {
	/** The same words, now, as a question of its own. */
	again: async ({ request, locals, params }) => {
		const user = requireVault(locals);
		const form = await request.formData();
		const found = await entryOf(db(), user, params.id);
		if (found?.entry?.kind !== 'question') error(404, 'Not found');
		const asked = await ask(
			db(),
			user.id,
			found.entry.q.text!,
			validTimezone(form.get('timezone'))
		);
		if (asked === 'too-many') return fail(429, { message: strings.ask.tooMany });
		redirect(303, `/ask/${asked.id}`);
	},
	delete: async ({ locals, params }) => {
		const user = requireUser(locals);
		const found = await entryOf(db(), user, params.id);
		// one that is still being answered is cancelled on its own page, not here
		if (found && !found.entry) {
			return fail(409, { message: strings.history.unfinished, href: found.elsewhere });
		}
		const question = found?.entry?.kind === 'question';
		const outcome = await (question ? remove : removeRecording)(db(), user.id, params.id);
		if (outcome === 'state') {
			return fail(409, { message: strings.history.unfinished, href: `/r/${params.id}` });
		}
		if (outcome === 'missing' && !question) error(404, 'Not found');
		redirect(303, '/history?done=deleted');
	}
};
