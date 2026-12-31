/**
 * The security headers of every response, redirects and errors included. Plain JavaScript: the
 * production entry point (server/start.js) and the SvelteKit hook share it.
 */

/** For anything that is not a rendered page; a page brings SvelteKit's own policy. */
export const DEFAULT_CSP =
	"default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/**
 * `PUBLIC_ORIGIN` as browsers write an origin (lowercase, no path or slash), or undefined.
 *
 * @param {string | undefined} raw
 */
export function originOf(raw) {
	try {
		return raw ? new URL(raw).origin : undefined;
	} catch {
		return undefined;
	}
}

/**
 * @param {string | undefined} publicOrigin
 * @returns {Record<string, string>}
 */
export function securityHeaders(publicOrigin) {
	return {
		'content-security-policy': DEFAULT_CSP,
		'x-content-type-options': 'nosniff',
		'x-frame-options': 'DENY',
		// not 'no-referrer': that would make browsers send `Origin: null` on our own forms
		'referrer-policy': 'same-origin',
		'permissions-policy': 'camera=(), geolocation=(), microphone=(self)',
		'cross-origin-opener-policy': 'same-origin',
		// no other site may embed our scripts, fonts or recordings
		'cross-origin-resource-policy': 'same-origin',
		...(publicOrigin?.startsWith('https://')
			? { 'strict-transport-security': 'max-age=31536000' }
			: {})
	};
}

/**
 * Adds the headers a response does not already have at the moment it is written, so they also
 * reach what SvelteKit answers before its hook runs (cross-site refusals, static files).
 *
 * @param {import('node:http').ServerResponse} res
 * @param {Record<string, string>} headers
 */
export function addOnWrite(res, headers) {
	const writeHead = res.writeHead;
	res.writeHead = /** @type {typeof res.writeHead} */ (
		/** @type {unknown} */ (
			function (/** @type {any[]} */ ...args) {
				for (const [name, value] of Object.entries(headers)) {
					if (!res.hasHeader(name)) res.setHeader(name, value);
				}
				return writeHead.apply(res, /** @type {any} */ (args));
			}
		)
	);
}
