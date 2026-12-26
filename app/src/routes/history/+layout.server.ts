import { db } from '#lib/server/db/app.ts';
import { MAX_FIND, pageOf, periodOf } from '#lib/server/history/view.ts';
import { requireUser } from '#lib/server/recordings/guard.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals, url, isDataRequest }) => {
	const user = requireUser(locals);
	// in the address only without JavaScript
	const find = (url.searchParams.get('find') ?? '').slice(0, MAX_FIND);
	const after = url.searchParams.get('after') ?? '';
	const first = pageOf(db(), user.id, { find, after }).catch((err: unknown) => {
		const { cause, code } = err as { cause?: { code?: string }; code?: string };
		console.error(`[history] not loaded (${cause?.code ?? code ?? 'unknown'})`);
		return null;
	});
	return {
		find,
		after,
		months: await periodOf(db(), user.id),
		// coming from another screen, this one opens at once and says that it is loading
		first: isDataRequest ? first : await first
	};
};
