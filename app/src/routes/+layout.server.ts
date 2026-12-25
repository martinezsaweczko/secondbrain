import { config } from '#lib/server/config.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = ({ locals }) => ({
	/** Who the recordings kept on this device belong to, if that person may send them. */
	userId: locals.user?.status === 'approved' ? locals.user.id : null,
	/** Whoever is signed in, let in or not: signing out asks about their recordings. */
	signedIn: locals.user?.id ?? null,
	maxMinutes: config().maxMinutes
});
