import { cookieOptions } from '#lib/server/auth/cookies.ts';
import {
	beginSignIn,
	FLOW_COOKIE,
	FLOW_COOKIE_PATH,
	FLOW_TTL_SECONDS
} from '#lib/server/auth/google.ts';
import { googleClient } from '#lib/server/auth/index.ts';
import { config } from '#lib/server/config.ts';
import { error, redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

/** Start Google sign-in: set the signed flow cookie and send the browser to Google. */
export const GET: RequestHandler = async ({ url, cookies }) => {
	const client = googleClient();
	if (!client) error(404, 'Not Found');
	const { sessionSecret, cookieSecure } = config();
	let target: string;
	let external: string[] | undefined;
	try {
		const started = await beginSignIn(client, sessionSecret, url.searchParams.get('next'));
		cookies.set(FLOW_COOKIE, started.cookie, {
			...cookieOptions(cookieSecure, FLOW_COOKIE_PATH),
			maxAge: FLOW_TTL_SECONDS
		});
		target = started.url;
		// Kit refuses external redirects unless allowed: allow exactly the provider's origin
		external = [new URL(started.url).origin];
	} catch (err) {
		console.error(`[auth] could not start Google sign-in: ${(err as Error).message}`);
		target = '/login?error=google';
	}
	redirect(303, target, { external });
};
