import type { CurrentUser } from '#lib/types.ts';
import { error } from '@sveltejs/kit';

/** The second lock behind the hook: call it in every load, action and endpoint for recordings. */
export function requireUser(locals: App.Locals): CurrentUser {
	const { user } = locals;
	if (!user) error(401, 'Signed out');
	if (user.status !== 'approved') error(403, 'Forbidden');
	return user;
}
