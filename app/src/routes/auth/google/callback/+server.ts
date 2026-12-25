import { signInGoogleUser } from '#lib/server/auth/accounts.ts';
import { cookieOptions } from '#lib/server/auth/cookies.ts';
import { FLOW_COOKIE, FLOW_COOKIE_PATH, finishSignIn } from '#lib/server/auth/google.ts';
import { googleClient, sessionCache } from '#lib/server/auth/index.ts';
import { OidcError, type OidcFailure } from '#lib/server/auth/oidc.ts';
import {
	sessionCookieName,
	sessionCookieValue,
	SESSION_TTL_SECONDS,
	tokenFromCookie
} from '#lib/server/auth/session.ts';
import { createSession } from '#lib/server/auth/sessions.ts';
import { config } from '#lib/server/config.ts';
import { db } from '#lib/server/db/app.ts';
import { error, redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** The `?error=` code /login turns into a message. */
const LOGIN_ERROR: Partial<Record<OidcFailure, string>> = {
	denied: 'cancelled',
	unverified: 'unverified',
	conflict: 'account',
	busy: 'busy'
};

/**
 * Google's redirect back. A GET, so `state` (checked against the signed flow cookie) is the CSRF
 * protection.
 */
export const GET: RequestHandler = async ({ url, cookies }) => {
	const client = googleClient();
	if (!client) error(404, 'Not Found');
	const { sessionSecret, cookieSecure, adminEmails } = config();
	const flowCookie = cookies.get(FLOW_COOKIE);
	// single use, whatever happens next
	cookies.delete(FLOW_COOKIE, cookieOptions(cookieSecure, FLOW_COOKIE_PATH));

	let target: string;
	try {
		const { identity, next } = await finishSignIn(
			client,
			sessionSecret,
			url.searchParams,
			flowCookie
		);
		const user = await signInGoogleUser(db(), identity, adminEmails);
		const name = sessionCookieName(cookieSecure);
		const replaced = tokenFromCookie(cookies.get(name), sessionSecret);
		const token = await createSession(db(), user.id, replaced);
		// the sign-in may have changed the row (ADMIN_EMAILS) and replaced a session
		sessionCache.invalidate();
		cookies.set(name, sessionCookieValue(token, sessionSecret), {
			...cookieOptions(cookieSecure),
			maxAge: SESSION_TTL_SECONDS
		});
		// the account id, never the email
		console.log(`[auth] sign-in: user ${user.id} (${user.status}, ${user.role})`);
		// pending and blocked accounts are sent on to their notice by the guard
		target = next;
	} catch (err) {
		const code = err instanceof OidcError ? (LOGIN_ERROR[err.reason] ?? 'google') : 'google';
		// an OidcError's message carries no secrets; anything else might
		console.warn(
			`[auth] sign-in failed: ${err instanceof OidcError ? `${err.reason}: ${err.message}` : 'internal error'}`
		);
		target = `/login?error=${code}`;
	}
	redirect(303, target);
};
