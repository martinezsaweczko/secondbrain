/**
 * One page of the history. By POST, though it changes nothing: what somebody looks for must not be
 * part of an address, which proxies write down.
 */
import { db } from '#lib/server/db/app.ts';
import { MAX_FIND, pageOf } from '#lib/server/history/view.ts';
import { requireUser } from '#lib/server/recordings/guard.ts';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** As many as somebody may have open when they come back to the list. */
const MAX_SIZE = 300;

export const POST: RequestHandler = async ({ locals, request }) => {
	const user = requireUser(locals);
	const body: unknown = await request.json().catch(() => null);
	const { find = '', after = '', size } = (body ?? {}) as Record<string, unknown>;
	if (
		typeof body !== 'object' ||
		!body ||
		typeof find !== 'string' ||
		typeof after !== 'string' ||
		(size !== undefined && !(Number.isInteger(size) && Number(size) > 0))
	) {
		error(400, 'Bad request');
	}
	const page = await pageOf(db(), user.id, {
		find: find.slice(0, MAX_FIND),
		after,
		size: size === undefined ? undefined : Math.min(Number(size), MAX_SIZE)
	});
	return json({ userId: user.id, ...page });
};
