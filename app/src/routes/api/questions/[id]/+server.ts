/** One question as it stands. Its page asks this while the answer is on its way. */
import { config } from '#lib/server/config.ts';
import { db } from '#lib/server/db/app.ts';
import { get } from '#lib/server/questions/repo.ts';
import { questionView } from '#lib/server/questions/view.ts';
import { requireUser } from '#lib/server/recordings/guard.ts';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, params }) => {
	const user = requireUser(locals);
	const row = await get(db(), user.id, params.id);
	if (!row) error(404, 'Not found');
	return json(questionView(row, config().vaultName));
};
