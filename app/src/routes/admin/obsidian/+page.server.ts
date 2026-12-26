import { requireAdmin } from '#lib/server/admin/guard.ts';
import { config } from '#lib/server/config.ts';
import { connectObsidian, disconnectObsidian, syncStatus } from '#lib/server/sync/client.ts';
import { signedInRecently } from '#lib/server/auth/session.ts';
import { strings } from '#lib/strings.ts';
import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

const t = strings.obsidian;

function target() {
	const { sync } = config();
	if (!sync) error(404, 'Not Found');
	return sync;
}

/** An open session is not enough to change where the notes go. */
const allowed = (locals: App.Locals) => {
	requireAdmin(locals);
	return signedInRecently(locals.signedInAt);
};

export const load: PageServerLoad = async ({ locals, url }) => {
	const recent = allowed(locals);
	const status = await syncStatus(target());
	const done = url.searchParams.get('done');
	return {
		status,
		recent,
		vault: config().vaultName,
		confirm: recent && url.searchParams.get('confirm') === 'disconnect',
		// not when the page is opened again later and it is no longer true
		notice:
			(done === 'connected' && (status?.state === 'starting' || status?.state === 'on')) ||
			(done === 'disconnected' && status?.state === 'off')
				? t.done[done]
				: null
	};
};

const LIMITS = { email: 320, password: 1024, code: 20, vaultPassword: 1024 };

export const actions: Actions = {
	connect: async ({ request, locals }) => {
		if (!allowed(locals)) return fail(403, { message: t.errors.again });
		const sync = target();
		const form = await request.formData();
		const read = (name: keyof typeof LIMITS) => {
			const value = form.get(name);
			return typeof value === 'string' && value.length <= LIMITS[name] ? value : '';
		};
		const login = {
			email: read('email').trim(),
			// exactly as typed: a password may start or end with a space
			password: read('password'),
			code: read('code').replace(/\s/g, ''),
			vaultPassword: read('vaultPassword')
		};
		if (!login.email || !login.password) return fail(400, { message: t.errors.invalid });
		const problem = await connectObsidian(sync, login);
		if (problem) return fail(409, { message: t.errors[problem] });
		redirect(303, '/admin/obsidian?done=connected');
	},
	disconnect: async ({ locals }) => {
		if (!allowed(locals)) return fail(403, { message: t.errors.again });
		const problem = await disconnectObsidian(target());
		if (problem) return fail(409, { message: t.errors[problem] });
		redirect(303, '/admin/obsidian?done=disconnected');
	}
};
