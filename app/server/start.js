/** Production entry point: adapter-node's server plus the headers on every response. */
import { addOnWrite, originOf, securityHeaders } from './headers.js';

const publicOrigin = originOf(process.env.PUBLIC_ORIGIN);

// SvelteKit's cross-site check compares Origin with this; one setting feeds both.
if (publicOrigin) process.env.ORIGIN = publicOrigin;

// after ORIGIN: adapter-node reads it when it loads. A variable keeps this out of type checking,
// which must not depend on a previous build.
const entry = '../build/index.js';
const { server } = await import(entry);

const headers = securityHeaders(publicOrigin);
server.prependListener(
	'request',
	/** @type {import('node:http').RequestListener} */ ((_req, res) => addOnWrite(res, headers))
);
