import { MAX_TRANSCRIPT } from '#lib/recording.ts';
import { config } from '#lib/server/config.ts';
import { db } from '#lib/server/db/app.ts';
import { validTimezone } from '#lib/server/notes/owner.ts';
import { createNotes, discardText, editText, getNotes, undoNotes } from '#lib/server/notes/repo.ts';
import { notesView, ownsVault } from '#lib/server/notes/view.ts';
import { askInstead, get as getQuestion } from '#lib/server/questions/repo.ts';
import { requireUser, requireVault } from '#lib/server/recordings/guard.ts';
import { MAX_QUESTION } from '#lib/server/recordings/queue.ts';
import {
	approve,
	discard,
	get,
	Refused,
	retry,
	stopAgain,
	swapTexts,
	transcribeAgain,
	type Outcome
} from '#lib/server/recordings/repo.ts';
import { detail } from '#lib/server/recordings/view.ts';
import { strings } from '#lib/strings.ts';
import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params, depends }) => {
	const user = requireUser(locals);
	depends('app:recordings');
	const row = await get(db(), user.id, params.id);
	// asked instead, or recorded as a question: it has a page of its own
	if (row?.purpose !== 'note' && (await getQuestion(db(), user.id, params.id))) {
		redirect(303, `/ask/${params.id}`);
	}
	// someone else's and one that never existed answer alike
	if (row?.purpose !== 'note') error(404, 'Not found');
	const notes = row.state === 'approved' ? await getNotes(db(), user.id, params.id) : null;
	return { open: detail(row, notesView(notes, ownsVault(user), config().vaultName)) };
};

function done(outcome: Outcome, to: string) {
	if (outcome === 'missing') error(404, 'Not found');
	if (outcome === 'state') return fail(409, { message: strings.review.changed });
	redirect(303, to);
}

const here = (id: string) => `/r/${id}`;

/** The transcript as sent. Browsers send form line breaks as CRLF. */
const textOf = (form: FormData) =>
	String(form.get('transcript') ?? '')
		.replace(/\r\n/g, '\n')
		.trim();

/** What the review showed, or null for a version that no page can have sent. */
function shownIn(form: FormData) {
	const version = form.get('version');
	if (typeof version !== 'string' || !/^\d{1,15}$/.test(version)) return null;
	return { text: textOf(form), version: Number(version) };
}

export const actions: Actions = {
	/** Has the other model listen too. The text as sent is kept, to compare or to go back to. */
	again: async ({ request, locals, params }) => {
		const user = requireUser(locals);
		const shown = shownIn(await request.formData());
		if (!shown) return fail(400, { message: strings.review.changed });
		if (shown.text.length > MAX_TRANSCRIPT) return fail(400, { message: strings.review.tooLong });
		try {
			return done(await transcribeAgain(db(), user.id, params.id, shown), here(params.id));
		} catch (err) {
			if (err instanceof Refused) return fail(429, { message: strings.review.tooMany });
			throw err;
		}
	},
	/** Shows the other of the two texts, and keeps this one as sent. */
	swap: async ({ request, locals, params }) => {
		const user = requireUser(locals);
		const shown = shownIn(await request.formData());
		if (!shown) return fail(400, { message: strings.review.changed });
		if (shown.text.length > MAX_TRANSCRIPT) return fail(400, { message: strings.review.tooLong });
		return done(await swapTexts(db(), user.id, params.id, shown), here(params.id));
	},
	/** Gives up on the other model's text before it is there. */
	back: async ({ locals, params }) => {
		const user = requireUser(locals);
		return done(await stopAgain(db(), user.id, params.id), here(params.id));
	},
	save: async ({ request, locals, params }) => {
		const user = requireUser(locals);
		const form = await request.formData();
		const text = textOf(form);
		if (!text) return fail(400, { message: strings.review.empty });
		if (text.length > MAX_TRANSCRIPT) return fail(400, { message: strings.review.tooLong });
		// read here, not in the page: what the page showed may be old
		const notes = ownsVault(user) ? { timezone: validTimezone(form.get('timezone')) } : null;
		return done(
			await approve(db(), config().recordingsDir, user.id, params.id, text, undefined, notes),
			notes ? here(params.id) : '/?done=saved'
		);
	},
	ask: async ({ request, locals, params }) => {
		const user = requireVault(locals);
		const form = await request.formData();
		const text = textOf(form).toWellFormed();
		if (!text) return fail(400, { message: strings.review.empty });
		// refused, not cut: the recording goes, and the rest of its text would go with it
		if ([...text].length > MAX_QUESTION) return fail(400, { message: strings.review.tooLongToAsk });
		const timezone = validTimezone(form.get('timezone'));
		return done(await askInstead(db(), user.id, params.id, text, timezone), `/ask/${params.id}`);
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
