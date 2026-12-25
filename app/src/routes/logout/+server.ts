import { cookieOptions } from '#lib/server/auth/cookies.ts';
import { sessionCache } from '#lib/server/auth/index.ts';
import { hashToken, sessionCookieName, tokenFromCookie } from '#lib/server/auth/session.ts';
import { deleteSession } from '#lib/server/auth/sessions.ts';
import { config } from '#lib/server/config.ts';
import { db } from '#lib/server/db/app.ts';
import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** Sign out this device: its session row goes, so a copy of the cookie is worthless too. */
export const POST: RequestHandler = async ({ cookies }) => {
	const { cookieSecure, sessionSecret } = config();
	const name = sessionCookieName(cookieSecure);
	const token = tokenFromCookie(cookies.get(name), sessionSecret);
	// a cookie already signed out costs no query, however often it is sent
	if (token && (await sessionCache.get(hashToken(token)))) {
		await deleteSession(db(), hashToken(token));
		sessionCache.invalidate(hashToken(token));
	}
	cookies.delete(name, cookieOptions(cookieSecure));
	redirect(303, '/login');
};
