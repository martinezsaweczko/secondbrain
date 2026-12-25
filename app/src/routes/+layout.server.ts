import type { LayoutServerLoad } from './$types';

/** Who the recordings kept on this device belong to. */
export const load: LayoutServerLoad = ({ locals }) => ({
	userId: locals.user?.status === 'approved' ? locals.user.id : null
});
