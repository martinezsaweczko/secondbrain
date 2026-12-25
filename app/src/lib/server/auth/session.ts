/**
 * The session cookie: a random token, of which the database keeps only the hash. Pure.
 *
 * The token is not rotated on renewal. Rotating would sign a person out whenever two requests
 * renew at once, or a response is lost, unless old tokens stayed valid for a while. What it
 * would protect against is limited here: the cookie is httpOnly and host-bound, and sign out,
 * sign out everywhere and block delete the row. Each sign-in makes a new token.
 */
import { createHash, randomBytes } from 'node:crypto';

export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
/** A session in use is extended once it was last extended longer ago than this. */
export const SESSION_RENEW_AFTER_SECONDS = 24 * 60 * 60;

/** `__Host-` makes browsers insist on Secure, path `/` and no domain. */
export const sessionCookieName = (secure: boolean) => (secure ? '__Host-sb_session' : 'sb_session');

/** 256 random bits. */
export const newSessionToken = () => randomBytes(32).toString('base64url');

export const isSessionToken = (value: string | undefined): value is string =>
	!!value && /^[A-Za-z0-9_-]{43}$/.test(value);

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export const needsRenewal = (lastRenewedAt: Date, now = Date.now()) =>
	now - lastRenewedAt.getTime() > SESSION_RENEW_AFTER_SECONDS * 1000;
