import { ownsVault } from '#lib/server/notes/view.ts';
import type { CurrentUser } from '#lib/types.ts';
import { error } from '@sveltejs/kit';

/** The second lock behind the hook: call it in every load, action and endpoint for recordings. */
export function requireUser(locals: App.Locals): CurrentUser {
	const { user } = locals;
	if (!user) error(401, 'Signed out');
	if (user.status !== 'approved') error(403, 'Forbidden');
	return user;
}

/** For the owner of the vault only: nobody else may ask it, or start or undo anything in it. */
export function requireVault(locals: App.Locals): CurrentUser {
	const user = requireUser(locals);
	if (!ownsVault(user)) error(403, 'No vault');
	return user;
}
