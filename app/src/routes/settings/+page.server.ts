import { groupByStatus, listUsers } from '#lib/server/admin/users.ts';
import { config } from '#lib/server/config.ts';
import { db } from '#lib/server/db/app.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	const admin = locals.user?.role === 'admin';
	return {
		email: locals.user?.email ?? '',
		/** How many people wait for a decision; null for everyone but the admin. */
		waiting: admin ? groupByStatus(await listUsers(db())).pending.length : null,
		obsidian: admin && config().sync !== null
	};
};
