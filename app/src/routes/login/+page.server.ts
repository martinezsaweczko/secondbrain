import { googleClient } from '#lib/server/auth/index.ts';
import { sanitizeNext } from '#lib/server/auth/next.ts';
import { strings } from '#lib/strings.ts';
import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

const ERRORS: Record<string, string> = strings.signIn.errors;

export const load: PageServerLoad = ({ locals, url }) => {
	const next = sanitizeNext(url.searchParams.get('next'));
	if (locals.user) redirect(303, next);
	const code = url.searchParams.get('error');
	return {
		next,
		google: googleClient() !== null,
		error: code ? (Object.hasOwn(ERRORS, code) ? ERRORS[code] : ERRORS.google) : null
	};
};
