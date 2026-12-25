import { requireAdmin } from '#lib/server/admin/guard.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = ({ locals }) => {
	requireAdmin(locals);
	return {};
};
