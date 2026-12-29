/** The history as the pages receive it: dates as text, and one entry by its id. */
import { eq } from 'drizzle-orm';
import type { Period } from '../../history.ts';
import { knownModel, type SpeechModel } from '../../speech.ts';
import type { CurrentUser } from '../../types.ts';
import { config } from '../config.ts';
import type { Db } from '../db/index.ts';
import { users } from '../db/schema.ts';
import { getNotes } from '../notes/repo.ts';
import { obsidianLink, ownsVault } from '../notes/view.ts';
import { get as getQuestion } from '../questions/repo.ts';
import { questionView } from '../questions/view.ts';
import { get as getRecording } from '../recordings/repo.ts';
import { modelOf } from '../recordings/view.ts';
import { list, type Entry } from './repo.ts';

export const MAX_FIND = 200;

export type Row = Omit<Entry, 'at'> & { at: string };

export async function pageOf(db: Db, userId: number, options: Parameters<typeof list>[2]) {
	const { entries, next } = await list(db, userId, options);
	return { entries: entries.map((e): Row => ({ ...e, at: e.at.toISOString() })), next };
}
export type PageView = Awaited<ReturnType<typeof pageOf>>;

export async function periodOf(db: Db, userId: number): Promise<Period> {
	const [row] = await db
		.select({ months: users.historyMonths })
		.from(users)
		.where(eq(users.id, userId));
	return row.months as Period;
}

export async function speechModelOf(db: Db, userId: number): Promise<SpeechModel> {
	const [row] = await db
		.select({ model: users.speechModel })
		.from(users)
		.where(eq(users.id, userId));
	return knownModel(row.model);
}

/** One entry, or null. `elsewhere` is the page of something that is not finished. */
export async function entryOf(db: Db, user: CurrentUser, id: string) {
	const { vaultName } = config();
	const owner = ownsVault(user);
	const asked = await getQuestion(db, user.id, id);
	if (asked) {
		const q = questionView(asked, vaultName);
		if (!('question' in asked) || (q.state !== 'done' && q.state !== 'failed')) {
			return { entry: null, elsewhere: `/ask/${id}` };
		}
		return {
			entry: { kind: 'question' as const, id, at: asked.question.askedAt.toISOString(), owner, q }
		};
	}
	const row = await getRecording(db, user.id, id);
	if (row?.purpose !== 'note') return null;
	const found = row.state === 'approved' ? await getNotes(db, user.id, id) : null;
	const job = found?.job.state ?? null;
	if (row.state !== 'approved' || (job && job !== 'done' && job !== 'undone')) {
		return { entry: null, elsewhere: `/r/${id}` };
	}
	return {
		entry: {
			kind: 'recording' as const,
			id,
			at: row.recordedAt.toISOString(),
			owner,
			seconds: row.seconds,
			transcript: row.transcript ?? '',
			language: row.language,
			heardBy: modelOf(row.heardBy),
			/** As the list calls it, if its notes gave it a name. */
			title: found?.notes[0]?.title ?? null,
			undone: job === 'undone',
			notes: (found?.notes ?? []).map(({ title, status, action, folder, file }) => ({
				title,
				status,
				action,
				href: vaultName ? obsidianLink(vaultName, folder, file) : null
			}))
		}
	};
}
export type EntryView = NonNullable<NonNullable<Awaited<ReturnType<typeof entryOf>>>['entry']>;
