/** The questions still on their way. The Ask screen looks here while there are any. */
import { db } from '#lib/server/db/app.ts';
import { listOpen } from '#lib/server/questions/open.ts';
import { requireUser } from '#lib/server/recordings/guard.ts';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals }) => {
	const user = requireUser(locals);
	return json({ userId: user.id, open: await listOpen(db(), user.id) });
};
