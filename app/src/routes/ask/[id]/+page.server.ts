import { config } from '#lib/server/config.ts';
import { db } from '#lib/server/db/app.ts';
import { ownsVault } from '#lib/server/notes/view.ts';
import { askAgain, get, remove } from '#lib/server/questions/repo.ts';
import { questionView } from '#lib/server/questions/view.ts';
import { requireUser, requireVault } from '#lib/server/recordings/guard.ts';
import { MAX_QUESTION } from '#lib/server/recordings/queue.ts';
import { discard, get as getRecording, retry } from '#lib/server/recordings/repo.ts';
import { strings } from '#lib/strings.ts';
import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params, depends }) => {
	const user = requireUser(locals);
	depends('app:question');
	const row = await get(db(), user.id, params.id);
	if (!row) {
		// too long for a question: it became a recording to check, under the same id
		const kept = await getRecording(db(), user.id, params.id);
		if (kept?.purpose === 'note') {
			const long = kept.state === 'review' && [...(kept.transcript ?? '')].length > MAX_QUESTION;
			redirect(303, `/r/${params.id}${long ? '?long' : ''}`);
		}
		// someone else's and one that never existed answer alike
		error(404, 'Not found');
	}
	return { question: questionView(row, config().vaultName), ownsVault: ownsVault(user) };
};

export const actions: Actions = {
	/** Tries a failed one again: the answer, or hearing the recording. */
	again: async ({ locals, params }) => {
		const user = requireVault(locals);
		const row = await get(db(), user.id, params.id);
		if (!row) error(404, 'Not found');
		const outcome = await ('question' in row ? askAgain : retry)(db(), user.id, params.id);
		if (outcome === 'missing') error(404, 'Not found');
		if (outcome === 'state') return fail(409, { message: strings.answer.changed });
		redirect(303, `/ask/${params.id}`);
	},
	/** Not wanted after all: deletes it. A worker that is answering finds its writes ignored. */
	cancel: async ({ locals, params }) => {
		const user = requireUser(locals);
		const row = await get(db(), user.id, params.id);
		if (!row) error(404, 'Not found');
		if ('recording' in row) await discard(db(), config().recordingsDir, user.id, params.id);
		// also after a discard: it may have become text just before
		await remove(db(), user.id, params.id);
		redirect(303, '/ask');
	}
};
