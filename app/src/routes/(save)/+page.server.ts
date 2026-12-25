import { db } from '#lib/server/db/app.ts';
import { ownsVault, notesView } from '#lib/server/notes/view.ts';
import { requireUser } from '#lib/server/recordings/guard.ts';
import { get, list } from '#lib/server/recordings/repo.ts';
import { detail } from '#lib/server/recordings/view.ts';
import type { PageServerLoad } from './$types';

/** On a wide screen the newest recording waiting for review is already open. */
export const load: PageServerLoad = async ({ locals, depends }) => {
	const user = requireUser(locals);
	depends('app:recordings');
	const next = (await list(db(), user.id)).find((r) => r.state === 'review');
	const row = next ? await get(db(), user.id, next.id) : null;
	return { open: row ? detail(row, notesView(null, ownsVault(user), null)) : null };
};
