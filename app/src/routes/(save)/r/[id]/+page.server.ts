import { MAX_TRANSCRIPT } from '#lib/recording.ts';
import { config } from '#lib/server/config.ts';
import { db } from '#lib/server/db/app.ts';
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
	return { open: detail(row) };
};

function done(outcome: Outcome, to: string) {
	if (outcome === 'missing') error(404, 'Not found');
	if (outcome === 'state') return fail(409, { message: strings.review.changed });
	redirect(303, to);
}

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
		return done(
			await approve(db(), config().recordingsDir, user.id, params.id, text),
			'/?done=saved'
		);
	},
	discard: async ({ locals, params }) => {
		const user = requireUser(locals);
		return done(
			await discard(db(), config().recordingsDir, user.id, params.id),
			'/?done=discarded'
		);
	},
	retry: async ({ locals, params }) => {
		const user = requireUser(locals);
		return done(await retry(db(), user.id, params.id), '/');
	}
};
