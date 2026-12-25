import { requireAdmin } from '#lib/server/admin/guard.ts';
import { applyAdminAction, groupByStatus, listUsers } from '#lib/server/admin/users.ts';
import { findUserById } from '#lib/server/auth/accounts.ts';
import { sessionCache } from '#lib/server/auth/index.ts';
import { db } from '#lib/server/db/app.ts';
import type { UserRow } from '#lib/server/db/schema.ts';
import { strings } from '#lib/strings.ts';
import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

type Decision = 'allow' | 'block';
const isDecision = (value: unknown): value is Decision => value === 'allow' || value === 'block';

const person = (row: UserRow) => ({
	id: row.id,
	name: row.name || row.email,
	email: row.email,
	role: row.role,
	status: row.status,
	/** When they reached the state they are in. */
	since: (row.status === 'blocked'
		? (row.blockedAt ?? row.createdAt)
		: row.status === 'approved'
			? (row.approvedAt ?? row.createdAt)
			: row.createdAt
	).toISOString()
});

export const load: PageServerLoad = async ({ locals, url }) => {
	const me = requireAdmin(locals);
	const groups = groupByStatus(await listUsers(db()));
	const everyone = [...groups.pending, ...groups.approved, ...groups.blocked];
	const byId = (name: string) => everyone.find((r) => r.id === Number(url.searchParams.get(name)));

	// `?confirm=block&id=12`: the confirmation step is a page state, so it works without JavaScript
	const asked = url.searchParams.get('confirm');
	const target = byId('id');
	const confirm =
		isDecision(asked) &&
		target &&
		target.id !== me.id &&
		(asked === 'block' ? target.status !== 'blocked' : target.status !== 'approved')
			? { decision: asked, person: person(target) }
			: null;

	const done = url.searchParams.get('done');
	const changed = byId('person');
	return {
		me: me.id,
		pending: groups.pending.map(person),
		allowed: groups.approved.map(person),
		blocked: groups.blocked.map(person),
		confirm,
		notice:
			changed && (done === 'allowed' || done === 'blocked')
				? strings.people.done[done](changed.name || changed.email)
				: null
	};
};

export const actions: Actions = {
	default: async ({ request, locals }) => {
		const actor = requireAdmin(locals);
		const form = await request.formData();
		const decision = form.get('decision');
		const id = Number(form.get('id'));
		if (!isDecision(decision) || !Number.isSafeInteger(id) || id < 1) {
			return fail(400, { message: strings.people.errors.invalid });
		}

		let action: 'approve' | 'unblock' | 'block' = 'block';
		if (decision === 'allow') {
			const row = await findUserById(db(), id);
			action = row?.status === 'blocked' ? 'unblock' : 'approve';
		}
		const result = await applyAdminAction(db(), actor, action, id);
		sessionCache.invalidate();
		if (!result.ok) return fail(409, { message: strings.people.errors[result.error] });
		redirect(
			303,
			`/admin/people?done=${decision === 'allow' ? 'allowed' : 'blocked'}&person=${id}`
		);
	}
};
