/**
 * A self-contained error page for the refusals and failures the hook answers itself: it needs no
 * database, no session and no other file.
 */
import { createHash } from 'node:crypto';
import { DEFAULT_CSP } from '../../../server/headers.js';
import { strings } from '../strings.ts';

const STYLE = `:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;box-sizing:border-box;font:17px/1.45 system-ui,-apple-system,sans-serif;background:#f1f4f7;color:#111927}main{max-width:420px}h1{font-size:28px;line-height:1.1;margin:0 0 8px}p{margin:0 0 16px}a{color:inherit;font-weight:600;display:inline-block;padding:10px 0}@media (prefers-color-scheme:dark){body{background:#0e1318;color:#e9eef3}}`;

const CSP = `${DEFAULT_CSP}; style-src 'sha256-${createHash('sha256').update(STYLE).digest('base64')}'`;

export type ErrorKind = keyof typeof strings.errors;

export function errorResponse(status: number, kind: ErrorKind): Response {
	const { title, text, link, href } = strings.errors[kind];
	const html = `<!doctype html>
<html lang="${strings.lang}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} · ${strings.appName}</title><style>${STYLE}</style></head>
<body><main><h1>${title}</h1><p>${text}</p><a href="${href}">${link}</a></main></body>
</html>`;
	return new Response(html, {
		status,
		headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP }
	});
}
