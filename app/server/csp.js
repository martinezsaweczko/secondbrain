/** The Content-Security-Policy of rendered pages; vite.config.ts hands it to SvelteKit. */

/** @type {NonNullable<NonNullable<import('@sveltejs/kit/vite').Config['csp']>['directives']>} */
export const cspDirectives = {
	'default-src': ['self'],
	'script-src': ['self'],
	'style-src': ['self'],
	// exactly the style attribute of Kit's own screen-reader route announcer
	'style-src-attr': ['unsafe-hashes', 'sha256-S8qMpvofolR8Mpjy4kQvEm7m1q8clzU4dfDH0AmvZjo='],
	'img-src': ['self', 'data:'],
	'font-src': ['self'],
	'connect-src': ['self'],
	'manifest-src': ['self'],
	'object-src': ['none'],
	'base-uri': ['none'],
	'form-action': ['self'],
	'frame-ancestors': ['none']
};
