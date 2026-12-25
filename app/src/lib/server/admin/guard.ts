import type { CurrentUser } from '#lib/types.ts';
import { error } from '@sveltejs/kit';

/** The second lock behind the hook: call it in every load and action under /admin. */
export function requireAdmin(locals: App.Locals): CurrentUser {
	const { user } = locals;
	if (user?.role !== 'admin' || user.status !== 'approved') error(403, 'Forbidden');
	return user;
}
