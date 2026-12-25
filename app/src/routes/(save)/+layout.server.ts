import { db } from '#lib/server/db/app.ts';
import { ownsVault } from '#lib/server/notes/view.ts';
import { requireUser } from '#lib/server/recordings/guard.ts';
import { knownClientIds, list } from '#lib/server/recordings/repo.ts';
import { item } from '#lib/server/recordings/view.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals, depends }) => {
	const user = requireUser(locals);
	depends('app:recordings');
	const owner = ownsVault(user);
	const [rows, known] = await Promise.all([
		list(db(), user.id, owner),
		knownClientIds(db(), user.id)
	]);
	return { items: rows.map((row) => item(row, owner)), known, ownsVault: owner };
};
