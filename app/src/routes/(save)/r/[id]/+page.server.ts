import { MAX_TRANSCRIPT } from '#lib/recording.ts';
import { config } from '#lib/server/config.ts';
import { db } from '#lib/server/db/app.ts';
import { validTimezone } from '#lib/server/notes/owner.ts';
import { createNotes, discardText, editText, getNotes, undoNotes } from '#lib/server/notes/repo.ts';
import { notesView, ownsVault } from '#lib/server/notes/view.ts';
import { requireUser } from '#lib/server/recordings/guard.ts';
import { approve, discard, get, retry, type Outcome } from '#lib/server/recordings/repo.ts';
import { detail } from '#lib/server/recordings/view.ts';
import { strings } from '#lib/strings.ts';
import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params, depends }) => {
	const user = requireUser(locals);
	depends('app:recordings');
	const row = await get(db(), user.id, params.id);
	// someone else's and one that never existed answer alike
	if (!row) error(404, 'Not found');
	const notes = row.state === 'approved' ? await getNotes(db(), user.id, params.id) : null;
	return { open: detail(row, notesView(notes, ownsVault(user), config().vaultName)) };
};

function done(outcome: Outcome, to: string) {
	if (outcome === 'missing') error(404, 'Not found');
	if (outcome === 'state') return fail(409, { message: strings.review.changed });
	redirect(303, to);
}

/** For the owner of the vault only: nobody else's text may start or undo anything in it. */
function requireVault(locals: App.Locals) {
	const user = requireUser(locals);
	if (!ownsVault(user)) error(403, 'No vault');
	return user;
}

const here = (id: string) => `/r/${id}`;

export const actions: Actions = {
	save: async ({ request, locals, params }) => {
		const user = requireUser(locals);
		const form = await request.formData();
		// browsers send form line breaks as CRLF
		const text = String(form.get('transcript') ?? '')
			.replace(/\r\n/g, '\n')
			.trim();
		if (!text) return fail(400, { message: strings.review.empty });
		if (text.length > MAX_TRANSCRIPT) return fail(400, { message: strings.review.tooLong });
		// read here, not in the page: what the page showed may be old
		const notes = ownsVault(user) ? { timezone: validTimezone(form.get('timezone')) } : null;
		return done(
			await approve(db(), config().recordingsDir, user.id, params.id, text, undefined, notes),
			notes ? here(params.id) : '/?done=saved'
		);
	},
	discard: async ({ locals, params }) => {
		const user = requireUser(locals);
		const outcome = await discard(db(), config().recordingsDir, user.id, params.id);
		return done(
			outcome === 'state' ? await discardText(db(), user.id, params.id) : outcome,
			'/?done=discarded'
		);
	},
	notes: async ({ request, locals, params }) => {
		const user = requireVault(locals);
		const timezone = validTimezone((await request.formData()).get('timezone'));
		return done(await createNotes(db(), user.id, params.id, timezone), here(params.id));
	},
	undo: async ({ locals, params }) => {
		const user = requireVault(locals);
		return done(await undoNotes(db(), user.id, params.id), here(params.id));
	},
	edit: async ({ locals, params }) => {
		const user = requireUser(locals);
		return done(await editText(db(), user.id, params.id), here(params.id));
	},
	retry: async ({ locals, params }) => {
		const user = requireUser(locals);
		return done(await retry(db(), user.id, params.id), '/');
	}
};
