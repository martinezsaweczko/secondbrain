import { db } from '#lib/server/db/app.ts';
import { list } from '#lib/server/history/repo.ts';
import { entryOf, MAX_FIND } from '#lib/server/history/view.ts';
import { requireUser } from '#lib/server/recordings/guard.ts';
import type { PageServerLoad } from './$types';

/** On a wide screen the newest entry is already open beside the list. */
export const load: PageServerLoad = async ({ locals, url, depends, isDataRequest }) => {
	const user = requireUser(locals);
	depends('app:entry');
	const find = (url.searchParams.get('find') ?? '').slice(0, MAX_FIND);
	const after = url.searchParams.get('after') ?? '';
	const newest = async () => {
		const [first] = (await list(db(), user.id, { find, after, size: 1 })).entries;
		const found = first ? await entryOf(db(), user, first.id) : null;
		return found?.entry ?? null;
	};
	// only an extra: the list says it when there is something wrong
	const entry = newest().catch(() => null);
	return { entry: isDataRequest ? entry : await entry };
};
