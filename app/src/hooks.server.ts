import { building } from '$app/env';
import { cookieOptions } from '#lib/server/auth/cookies.ts';
import { decideAccess, resolveSession } from '#lib/server/auth/current.ts';
import { sessionCache } from '#lib/server/auth/index.ts';
import { isCrossSite } from '#lib/server/auth/origin.ts';
import {
	needsRenewal,
	sessionCookieName,
	sessionCookieValue,
	SESSION_TTL_SECONDS,
	tokenFromCookie
} from '#lib/server/auth/session.ts';
import { findSession, renewSession } from '#lib/server/auth/sessions.ts';
import { config } from '#lib/server/config.ts';
import { closeDb, db, migrated } from '#lib/server/db/app.ts';
import { within } from '#lib/server/db/limits.ts';
import { errorResponse } from '#lib/server/error-page.ts';
import { startMetrics } from '#lib/server/metrics/server.ts';
import type { Handle, HandleServerError, ServerInit } from '@sveltejs/kit/hooks';
import { securityHeaders } from '../server/headers.js';

/** How long a request waits for running migrations before it gets the error page. */
const MIGRATION_WAIT_MS = 15_000;

/** The code of a database error: its message holds the SQL and its values (emails among them). */
const reason = (err: unknown) => {
	const e = err as { code?: string; cause?: { code?: string }; name?: string };
	return e?.cause?.code ?? e?.code ?? e?.name ?? 'unknown';
};

export const init: ServerInit = async () => {
	if (building) return; // never touch the database during `vite build`
	const settings = config(); // fail at startup on a missing or unsafe setting
	if (!settings.google) console.warn('[auth] Google sign-in is not configured.');
	// adapter-node emits this after the HTTP server has closed
	process.once('sveltekit:shutdown' as 'beforeExit', () => void closeDb());
	// Not awaited: with MySQL down the server still starts, answers /healthz and shows an error
	// page, and the next request tries again.
	migrated().catch((err: unknown) =>
		console.warn(`[db] not ready yet (${reason(err)}), will retry`)
	);
	if (settings.metricsPort) void startMetrics(settings.metricsPort, settings.sync);
};

/** Liveness and readiness: no session, and each decides for itself about the database. */
const PROBES = new Set(['/healthz', '/readyz']);
/** Routes that set or clear the session cookie themselves. */
const NO_RENEWAL = new Set(['/logout', '/logout/all', '/auth/google/callback']);

/**
 * Extend a session last extended over a day ago and send the same token again. Returns false when
 * the session is gone: it was ended while this request was on its way.
 */
async function renew(event: Parameters<Handle>[0]['event'], hash: string, token: string) {
	const { cookieSecure, sessionSecret } = config();
	const renewed = await renewSession(db(), hash);
	sessionCache.invalidate(hash);
	// nothing changed: either another request renewed it just now, or it was deleted
	if (!renewed) return (await findSession(db(), hash)) !== null;
	event.cookies.set(sessionCookieName(cookieSecure), sessionCookieValue(token, sessionSecret), {
		...cookieOptions(cookieSecure),
		maxAge: SESSION_TTL_SECONDS
	});
	return true;
}

/** An outage or a flood must not fill the log with one line per request. */
const LOG_EVERY_MS = 5000;
let loggedAt = 0;

const unavailable = (err: unknown) => {
	if (Date.now() - loggedAt >= LOG_EVERY_MS) {
		loggedAt = Date.now();
		console.error(`[db] unavailable (${reason(err)})`);
	}
	return errorResponse(503, 'unavailable');
};

const toLogin = () => new Response(null, { status: 303, headers: { location: '/login' } });

const guarded: Handle = async ({ event, resolve }) => {
	event.locals.user = null;
	event.locals.signedInAt = null;
	// On a remote request Kit fills event.route and event.url from a header the caller chooses, so
	// neither is believed. Remote functions are off; if one is ever added under /admin it must
	// call requireAdmin itself, because this hook cannot tell which function is being called.
	const remote = event.isRemoteRequest;
	const routeId = remote ? null : event.route.id;
	if (routeId !== null && PROBES.has(routeId)) return resolve(event);

	const { publicOrigin, cookieSecure, sessionSecret } = config();
	if (isCrossSite(event.request, publicOrigin)) return errorResponse(403, 'crossSite');

	const token = tokenFromCookie(event.cookies.get(sessionCookieName(cookieSecure)), sessionSecret);
	let session: Awaited<ReturnType<typeof resolveSession>>;
	try {
		await within(migrated(), MIGRATION_WAIT_MS);
		session = await resolveSession(token, (hash) => sessionCache.get(hash));
		event.locals.user = session?.user ?? null;
		event.locals.signedInAt = session?.createdAt ?? null;
	} catch (err) {
		return unavailable(err); // fail closed: without the database nobody is let in
	}

	const access = decideAccess(
		event.locals.user,
		event.request.method,
		routeId,
		remote ? '/' : event.url.pathname,
		remote ? '' : event.url.search
	);
	if (access.kind === 'redirect') {
		return new Response(null, { status: 303, headers: { location: access.location } });
	}
	if (access.kind === 'deny') return errorResponse(access.status, access.reason);

	if (session && needsRenewal(session.lastRenewedAt) && !NO_RENEWAL.has(routeId ?? '')) {
		try {
			if (!(await renew(event, session.hash, token!))) return toLogin();
		} catch (err) {
			return unavailable(err);
		}
	}

	return resolve(event);
};

export const handle: Handle = async (input) => {
	const response = await guarded(input);
	const headers = securityHeaders(config().publicOrigin);
	// a page arrives with SvelteKit's policy and the error page with its own; keep those
	if (response.headers.has('content-security-policy')) delete headers['content-security-policy'];
	// nothing this hook serves may be kept by a browser or a proxy
	headers['cache-control'] = 'no-store';
	for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
	return response;
};

export const handleError: HandleServerError = ({ kind, error }) => {
	// only the code: a failed query's message and stack hold its values
	if (kind === 'unknown') console.error(`[app] request failed (${reason(error)})`);
};
