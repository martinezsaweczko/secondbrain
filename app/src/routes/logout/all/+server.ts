import { cookieOptions } from '#lib/server/auth/cookies.ts';
import { sessionCache } from '#lib/server/auth/index.ts';
import { sessionCookieName } from '#lib/server/auth/session.ts';
import { deleteUserSessions } from '#lib/server/auth/sessions.ts';
import { config } from '#lib/server/config.ts';
import { db } from '#lib/server/db/app.ts';
import { error, redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** Sign out everywhere: every session of this account stops working, a copied cookie too. */
export const POST: RequestHandler = async ({ cookies, locals }) => {
	if (locals.user?.status !== 'approved') error(403);
	await deleteUserSessions(db(), locals.user.id);
	sessionCache.invalidate();
	const { cookieSecure } = config();
	cookies.delete(sessionCookieName(cookieSecure), cookieOptions(cookieSecure));
	redirect(303, '/login');
};
