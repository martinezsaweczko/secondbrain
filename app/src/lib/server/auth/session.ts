/**
 * The session cookie: a random token, of which the database keeps only the hash. Pure.
 *
 * The token is not rotated on renewal. Rotating would sign a person out whenever two requests
 * renew at once, or a response is lost, unless old tokens stayed valid for a while. What it
 * would protect against is limited here: the cookie is httpOnly and host-bound, and sign out,
 * sign out everywhere and block delete the row. Each sign-in makes a new token.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
/** A session in use is extended once it was last extended longer ago than this. */
export const SESSION_RENEW_AFTER_SECONDS = 24 * 60 * 60;

/** `__Host-` makes browsers insist on Secure, path `/` and no domain. */
export const sessionCookieName = (secure: boolean) => (secure ? '__Host-sb_session' : 'sb_session');

/** 256 random bits. */
export const newSessionToken = () => randomBytes(32).toString('base64url');

export const isSessionToken = (value: string | undefined): value is string =>
	!!value && /^[A-Za-z0-9_-]{43}$/.test(value);

/**
 * The cookie holds the token and our signature of it. A made-up cookie is turned away here,
 * before any lookup, so that a flood of them never reaches the database.
 */
const signature = (token: string, secret: string) =>
	createHmac('sha256', secret).update(`session:${token}`).digest('base64url');

export const sessionCookieValue = (token: string, secret: string) =>
	`${token}.${signature(token, secret)}`;

/** The token of a cookie we signed, else undefined. Every read of the cookie goes through here. */
export function tokenFromCookie(value: string | undefined, secret: string): string | undefined {
	if (value?.length !== 87 || value[43] !== '.') return undefined;
	const token = value.slice(0, 43);
	const given = Buffer.from(value.slice(44));
	const expected = Buffer.from(signature(token, secret));
	if (!isSessionToken(token) || given.length !== expected.length) return undefined;
	return timingSafeEqual(given, expected) ? token : undefined;
}

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export const needsRenewal = (lastRenewedAt: Date, now = Date.now()) =>
	now - lastRenewedAt.getTime() > SESSION_RENEW_AFTER_SECONDS * 1000;

/** For what an open session alone may not do: the person has to sign in with Google again. */
export const RECENT_SIGN_IN_SECONDS = 10 * 60;

export const signedInRecently = (signedInAt: Date | null, now = Date.now()) =>
	!!signedInAt && now - signedInAt.getTime() < RECENT_SIGN_IN_SECONDS * 1000;
