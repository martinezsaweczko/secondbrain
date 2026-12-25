/** HMAC-signed tokens: `base64url(json).base64url(hmac-sha256)`. Pure. */
import { createHmac, timingSafeEqual } from 'node:crypto';

/** `purpose` keeps a token of one kind from being replayed as another. */
function mac(payload: string, secret: string, purpose: string): string {
	return createHmac('sha256', secret).update(`${purpose}:${payload}`).digest('base64url');
}

export function signToken(data: object, secret: string, purpose: string): string {
	const payload = Buffer.from(JSON.stringify(data)).toString('base64url');
	return `${payload}.${mac(payload, secret, purpose)}`;
}

/** The signed object, or null when the signature does not match. Expiry is the caller's job. */
export function readToken(
	token: string | undefined,
	secret: string,
	purpose: string,
	maxLength = 512
): Record<string, unknown> | null {
	if (!token || token.length > maxLength) return null;
	const [payload, signature, extra] = token.split('.');
	if (!payload || !signature || extra !== undefined) return null;
	const expected = Buffer.from(mac(payload, secret, purpose));
	const given = Buffer.from(signature);
	if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
	try {
		const data: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
		return data && typeof data === 'object' && !Array.isArray(data)
			? (data as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}
