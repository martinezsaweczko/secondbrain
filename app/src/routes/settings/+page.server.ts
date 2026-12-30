import { groupByStatus, listUsers } from '#lib/server/admin/users.ts';
import { signedInRecently } from '#lib/server/auth/session.ts';
import { config } from '#lib/server/config.ts';
import { db } from '#lib/server/db/app.ts';
import { cutoff, isPeriod } from '#lib/history.ts';
import { count, keepFor, list, removeAll } from '#lib/server/history/repo.ts';
import { users } from '#lib/server/db/schema.ts';
import { periodOf, speechModelOf } from '#lib/server/history/view.ts';
import { FolderError, parseEditable } from '#lib/server/notes/folders.ts';
import { editableFolders } from '#lib/server/notes/queue.ts';
import { setEditableFolders } from '#lib/server/notes/repo.ts';
import { ownsVault } from '#lib/server/notes/view.ts';
import { requireUser, requireVault } from '#lib/server/recordings/guard.ts';
import { isModel } from '#lib/speech.ts';
import { strings } from '#lib/strings.ts';
import { fail, redirect } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import type { Actions, PageServerLoad } from './$types';

/** Null for anything that is not one of the periods; an absent one must not become "forever". */
function periodFrom(value: unknown) {
	const months = typeof value === 'string' && /^\d{1,2}$/.test(value) ? Number(value) : NaN;
	return isPeriod(months) ? months : null;
}

/**
 * The moment that a confirmation counted the entries for. Absent: nothing was confirmed. Null: not
 * a moment there can have been.
 */
function momentFrom(value: unknown) {
	if (value === null) return undefined;
	const at = typeof value === 'string' && /^\d{1,15}$/.test(value) ? Number(value) : NaN;
	return at <= Date.now() ? new Date(at) : null;
}

/** Where the settings were opened from, so that "Back" still leads there after a form. */
const origin = (url: URL) => {
	const from = url.searchParams.get('from');
	return from === 'ask' || from === 'history' ? `&from=${from}` : '';
};

export const load: PageServerLoad = async ({ locals, url }) => {
	const user = requireUser(locals);
	const admin = user.role === 'admin';
	const [months, model, total] = await Promise.all([
		periodOf(db(), user.id),
		speechModelOf(db(), user.id),
		count(db(), user.id)
	]);

	// one whose Undo failed half-way is listed, and stays until that is settled
	const stuck = !total && (await list(db(), user.id, { size: 1 })).entries.length > 0;

	// `?keep=1` and `?clear`: the confirmation is a state of the page, so it needs no JavaScript.
	// It carries what it counted: what is confirmed is what was shown, however late.
	const wanted = periodFrom(url.searchParams.get('keep'));
	const limit = wanted === null ? null : cutoff(wanted);
	const older = limit ? await count(db(), user.id, limit) : 0;
	const confirm =
		wanted !== null && limit && older
			? { months: wanted, n: older, before: +limit }
			: url.searchParams.has('clear') && total
				? { months: null, n: total, before: null }
				: null;

	const done = url.searchParams.get('done');
	const deleted = Number(url.searchParams.get('n'));
	const t = strings.settings;
	/** For the owner of the vault only; null for everyone else. */
	const vault = ownsVault(user)
		? {
				folders: await editableFolders(db(), user.email),
				recent: signedInRecently(locals.signedInAt)
			}
		: null;
	return {
		email: user.email,
		vault,
		/** How many people wait for a decision; null for everyone but the admin. */
		waiting: admin ? groupByStatus(await listUsers(db())).pending.length : null,
		obsidian: admin && config().sync !== null,
		model,
		months,
		total,
		stuck,
		confirm,
		notice:
			done === 'cleared' && !stuck
				? t.allDeleted
				: done === 'kept'
					? Number.isSafeInteger(deleted) && deleted > 0
						? t.deleted(deleted)
						: t.keptNow(months)
					: done === 'model'
						? t.modelNow(model)
						: done === 'folders' && vault
							? t.folders.saved
							: null
	};
};

export const actions: Actions = {
	/** For what is transcribed from now on, by the button or because it was waiting already. */
	model: async ({ request, locals, url }) => {
		const user = requireUser(locals);
		const model = (await request.formData()).get('model');
		if (!isModel(model)) {
			return fail(400, { message: strings.settings.invalid, about: 'model' as const });
		}
		await db().update(users).set({ speechModel: model }).where(eq(users.id, user.id));
		redirect(303, `/settings?done=model${origin(url)}#model`);
	},
	/** Where Claude may change notes that are there. An open session is not enough to widen it. */
	folders: async ({ request, locals, url }) => {
		const user = requireVault(locals);
		const t = strings.settings.folders;
		const about = 'folders' as const;
		const value = (await request.formData()).get('folders');
		if (typeof value !== 'string') {
			return fail(400, { message: strings.settings.invalid, about });
		}
		// what was typed stays on the screen, to be corrected
		if (!signedInRecently(locals.signedInAt)) {
			return fail(403, { message: t.errors.again, about, typed: value });
		}
		let folders: string[];
		try {
			folders = parseEditable(value);
		} catch (err) {
			if (!(err instanceof FolderError)) throw err;
			return fail(400, { message: t.errors[err.code], about, typed: value });
		}
		await setEditableFolders(db(), user.id, folders);
		redirect(303, `/settings?done=folders${origin(url)}#folders`);
	},
	/** Sets the period. When entries would go, only after a confirmation that said how many. */
	keep: async ({ request, locals, url }) => {
		const user = requireUser(locals);
		const form = await request.formData();
		const months = periodFrom(form.get('months'));
		const before = momentFrom(form.get('before'));
		if (months === null || before === null)
			return fail(400, { message: strings.settings.invalid, about: 'keep' as const });
		if (!before) {
			const limit = cutoff(months);
			if (limit && (await count(db(), user.id, limit))) {
				redirect(303, `/settings?keep=${months}${origin(url)}#keep`);
			}
		}
		// not confirmed: whatever became too old since the count is left to the daily clean-up
		const n = await keepFor(db(), user.id, months, before ?? new Date(0));
		redirect(303, `/settings?done=kept&n=${n}${origin(url)}#keep`);
	},
	/**
	 * Deletes everything, texts that never became notes too. The confirmation said how many: if
	 * there are more by now, it asks again.
	 */
	clear: async ({ request, locals, url }) => {
		const user = requireUser(locals);
		const shown = (await request.formData()).get('n');
		if (shown !== null && !(typeof shown === 'string' && /^\d{1,9}$/.test(shown))) {
			return fail(400, { message: strings.settings.invalid, about: 'keep' as const });
		}
		if ((await count(db(), user.id)) > Number(shown ?? 0)) {
			redirect(303, `/settings?clear${origin(url)}#keep`);
		}
		await removeAll(db(), user.id);
		redirect(303, `/settings?done=cleared${origin(url)}#keep`);
	}
};
