import { checkDatabase } from '#lib/server/db/app.ts';
import { within } from '#lib/server/db/limits.ts';
import type { RequestHandler } from './$types';

/** Readiness: the database answers and is migrated. Says nothing about why when it is not. */
export const GET: RequestHandler = async () => {
	try {
		await within(checkDatabase(), 2000);
		return new Response('ok');
	} catch {
		return new Response('unavailable', { status: 503 });
	}
};
