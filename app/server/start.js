/** Production entry point: adapter-node's server plus the headers on every response. */
import { addOnWrite, originOf, securityHeaders } from './headers.js';

const publicOrigin = originOf(process.env.PUBLIC_ORIGIN);

// SvelteKit's cross-site check compares Origin with this; one setting feeds both.
if (publicOrigin) process.env.ORIGIN = publicOrigin;

// adapter-node refuses bodies over 512K; a recording may be 25 MB (the upload route checks it)
process.env.BODY_SIZE_LIMIT ||= '26M';

// after both: adapter-node reads them when it loads. A variable keeps this out of type checking,
// which must not depend on a previous build.
const entry = '../build/index.js';
const { server } = await import(entry);

const headers = securityHeaders(publicOrigin);
// 25 MB over a slow phone connection takes longer than Node's five minutes
server.requestTimeout = 15 * 60_000;
server.prependListener(
	'request',
	/** @type {import('node:http').RequestListener} */ ((_req, res) => addOnWrite(res, headers))
);
