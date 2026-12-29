/** History and its settings, as the routes serve them, against a real MySQL. */
import { isActionFailure, isRedirect } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cutoff } from '../lib/history.ts';
import { closeDb } from '../lib/server/db/app.ts';
import { noteJobs, notes, questions, recordings, users } from '../lib/server/db/schema.ts';
import { createTestDb, type TestDb } from '../lib/server/db/test-db.ts';
import type { EntryView, PageView } from '../lib/server/history/view.ts';
import type { OpenQuestion } from '../lib/server/questions/open.ts';
import { MAX_OPEN } from '../lib/server/questions/repo.ts';
import { MAX_QUESTION } from '../lib/server/recordings/queue.ts';
import type { Settings } from '../lib/server/settings.ts';
import { strings } from '../lib/strings.ts';

const state = vi.hoisted(() => ({ settings: {} as Settings }));
vi.mock('#lib/server/config.ts', () => ({ config: () => state.settings }));

const layout = await import('../routes/history/+layout.server.ts');
const home = await import('../routes/history/+page.server.ts');
const one = await import('../routes/history/[id]/+page.server.ts');
const more = await import('../routes/api/history/+server.ts');
const settings = await import('../routes/settings/+page.server.ts');
const askHome = await import('../routes/ask/+page.server.ts');
const askPage = await import('../routes/ask/[id]/+page.server.ts');
const open = await import('../routes/api/questions/+server.ts');

let t: TestDb;
type Person = App.Locals['user'];
let ana: NonNullable<Person>;
let bea: NonNullable<Person>;

beforeAll(async () => {
	t = await createTestDb();
	state.settings = {
		databaseUrl: t.url,
		vaultOwner: 'ana@example.com',
		vaultName: 'Test Vault',
		sync: null
	} as Settings;
}, 60_000);
afterAll(async () => {
	await closeDb();
	await t.drop();
});
beforeEach(async () => {
	await t.db.delete(users);
	const add = async (email: string, role: 'user' | 'admin') => {
		const values = { email, googleSub: email, status: 'approved', createdAt: new Date() } as const;
		const [{ insertId }] = await t.db.insert(users).values(values);
		return { id: insertId, email, name: '', role, status: 'approved' } as const;
	};
	ana = await add('ana@example.com', 'user');
	// an admin has no more rights here than anyone else, and she has no vault
	bea = await add('bea@example.com', 'admin');
});

interface Call {
	id?: string;
	query?: string;
	fields?: Record<string, string>;
	headers?: Record<string, string>;
	body?: string;
	/** Asked for by the page itself, not as a document. */
	data?: boolean;
	/** When this session was signed in with Google. */
	signedInAt?: Date | null;
}

/** What a handler answers this person: the status, where it leads and what it returned. */
async function call(
	who: Person,
	handler: unknown,
	{ id, query, fields, headers, body, data, signedInAt }: Call = {}
) {
	const url = new URL(`http://localhost/x${query ?? ''}`);
	const sent = body ?? (fields && new URLSearchParams(fields));
	const event = {
		locals: { user: who, signedInAt },
		params: { id: id ?? '' },
		depends: () => {},
		isDataRequest: !!data,
		url,
		request: new Request(url, { method: sent ? 'POST' : 'GET', body: sent, headers })
	};
	try {
		const result = await (handler as (e: unknown) => unknown)(event);
		if (result instanceof Response) return { status: result.status, data: await result.json() };
		if (isActionFailure(result)) return { status: result.status, data: result.data };
		return { status: 200, data: result as never };
	} catch (err) {
		if (isRedirect(err)) return { status: err.status, to: err.location };
		return { status: (err as { status: number }).status };
	}
}

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

async function question(
	who: NonNullable<Person>,
	days = 0,
	values: Partial<typeof questions.$inferInsert> = {}
) {
	const id = randomUUID();
	const at = daysAgo(days);
	await t.db.insert(questions).values({
		id,
		userId: who.id,
		text: 'Which floor?',
		state: 'done',
		answer: 'Oak [1]',
		found: true,
		sources: JSON.stringify([
			{ folder: '', file: 'Suelo.md', title: 'Suelo', date: null, excerpt: 'mate' }
		]),
		askedAt: at,
		answeredAt: at,
		updatedAt: at,
		...values
	});
	return id;
}
async function recording(
	who: NonNullable<Person>,
	days = 0,
	job: Partial<typeof noteJobs.$inferInsert> | null = { state: 'done' },
	values: Partial<typeof recordings.$inferInsert> = {}
) {
	const id = randomUUID();
	const at = daysAgo(days);
	await t.db.insert(recordings).values({
		id,
		userId: who.id,
		clientId: randomUUID(),
		state: 'approved',
		transcript: 'La cebolla despacio',
		seconds: 65,
		recordedAt: at,
		approvedAt: at,
		createdAt: at,
		updatedAt: at,
		...values
	});
	if (!job) return id;
	await t.db.insert(noteJobs).values({ recordingId: id, requestedAt: at, updatedAt: at, ...job });
	const note = {
		recordingId: id,
		content: 'x',
		sha256: 'x'.repeat(64),
		createdAt: at,
		status: 'published' as const
	};
	await t.db.insert(notes).values([
		{
			...note,
			id: randomUUID(),
			position: 0,
			folder: 'a & b',
			file: 'Lentejas.md',
			title: 'Lentejas'
		},
		{ ...note, id: randomUUID(), position: 1, file: 'Dos.md', title: 'Dos', status: 'missing' }
	]);
	return id;
}

const first = async (who: Person, query = '') =>
	((await call(who, layout.load, { query })).data as unknown as { first: PageView }).first;
const post = async (who: Person, body: unknown) =>
	call(who, more.POST, { body: typeof body === 'string' ? body : JSON.stringify(body) });
const entry = async (who: Person, id: string) =>
	((await call(who, one.load, { id })).data as unknown as { entry: EntryView }).entry;
const left = async () => ({
	questions: (await t.db.select().from(questions)).length,
	recordings: (await t.db.select().from(recordings)).filter((r) => r.state === 'approved').length
});

describe('the list', () => {
	it('is one’s own, in pages and searched, with and without JavaScript', async () => {
		for (let i = 0; i < 32; i++) await question(ana, i + 1);
		const newest = await recording(ana);
		await question(bea);
		const page = await first(ana);
		expect(page.entries).toHaveLength(30);
		expect(page.entries[0]).toMatchObject({ id: newest, title: 'Lentejas', kind: 'recording' });
		expect(await first(ana, `?after=${page.next}`)).toMatchObject({ next: null });
		const { data } = await post(ana, { after: page.next });
		expect(data).toMatchObject({ userId: ana.id, next: null });
		expect((data as unknown as PageView).entries).toHaveLength(3);
		expect((await first(ana, '?find=CEBOLLA')).entries).toMatchObject([{ id: newest }]);
		expect((await post(ana, { find: 'cebolla' })).data).toMatchObject({
			entries: [{ id: newest }]
		});
		expect((await post(ana, { size: 100_000 })).data).toMatchObject({ next: null });
		expect((await first(bea)).entries).toHaveLength(1);
	});

	it('opens before its entries are there, except as a document', async () => {
		await question(ana);
		const { data } = await call(ana, layout.load, { data: true });
		const { first } = data as unknown as { first: Promise<PageView> };
		expect(first).toBeInstanceOf(Promise);
		expect((await first).entries).toHaveLength(1);
	});

	it('opens the newest entry beside it, or none', async () => {
		expect((await call(ana, home.load)).data).toEqual({ entry: null });
		const id = await question(ana);
		expect((await call(ana, home.load)).data).toMatchObject({ entry: { id } });
		expect((await call(ana, home.load, { query: '?find=nothing' })).data).toEqual({ entry: null });
	});

	it('refuses what is not a request for a page', async () => {
		for (const body of ['[', 'null', '"x"', { find: 1 }, { after: {} }]) {
			expect((await post(ana, body)).status).toBe(400);
		}
		for (const size of [0, -1, 1.5, '3', null]) {
			expect((await post(ana, { size })).status).toBe(400);
		}
		expect((await post(ana, { after: "1' OR 1=1" })).status).toBe(200);
	});

	it('logs only a code when it cannot be loaded, never the words looked for', async () => {
		const logged: unknown[] = [];
		const spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((level) =>
			vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args))
		);
		await t.pool.query('RENAME TABLE questions TO questions_gone');
		try {
			expect(await first(ana, '?find=secret')).toBeNull();
			await post(ana, { find: 'secret' });
		} finally {
			await t.pool.query('RENAME TABLE questions_gone TO questions');
			spies.forEach((spy) => spy.mockRestore());
		}
		expect(JSON.stringify(logged)).toContain('ER_NO_SUCH_TABLE');
		expect(JSON.stringify(logged)).not.toContain('secret');
	});
});

describe('one entry', () => {
	it('is a question with its answer as it was, or what was said and its notes', async () => {
		const asked = await entry(ana, await question(ana));
		expect(asked).toMatchObject({ kind: 'question', owner: true, q: { answer: 'Oak [1]' } });
		const said = await entry(ana, await recording(ana));
		expect(said).toMatchObject({
			kind: 'recording',
			title: 'Lentejas',
			seconds: 65,
			undone: false,
			notes: [
				{
					status: 'published',
					href: 'obsidian://open?vault=Test%20Vault&file=a%20%26%20b%2FLentejas'
				},
				{ status: 'missing' }
			]
		});
		expect(await entry(ana, await recording(ana, 0, { state: 'undone' }))).toMatchObject({
			undone: true
		});
		expect(await entry(bea, await recording(bea, 0, null))).toMatchObject({
			title: null,
			owner: false,
			notes: []
		});
	});

	it('leads to its own page while it is not finished', async () => {
		const waiting = await question(ana, 0, { state: 'queued' });
		expect((await call(ana, one.load, { id: waiting })).to).toBe(`/ask/${waiting}`);
		const review = await recording(ana, 0, null, { state: 'review', approvedAt: null });
		expect((await call(ana, one.load, { id: review })).to).toBe(`/r/${review}`);
		for (const [id, href] of [
			[waiting, `/ask/${waiting}`],
			[review, `/r/${review}`]
		]) {
			expect(await call(ana, one.actions.delete, { id, fields: {} })).toMatchObject({
				status: 409,
				data: { href }
			});
		}
		expect(await t.db.select().from(questions)).toHaveLength(1);
		const [row] = await t.db.select().from(recordings);
		expect(row.state).toBe('review');
	});

	it('is deleted by a form only, and only its own', async () => {
		const [asked, said] = [await question(ana), await recording(ana)];
		// the address of the confirmation deletes nothing
		const { data } = await call(ana, one.load, { id: asked, query: '?delete' });
		expect(data).toMatchObject({ confirm: true });
		expect(await left()).toEqual({ questions: 1, recordings: 1 });
		for (const id of [asked, said]) {
			expect(await call(ana, one.actions.delete, { id, fields: {} })).toEqual({
				status: 303,
				to: '/history?done=deleted'
			});
			expect((await call(ana, one.load, { id })).status).toBe(404);
		}
		expect(await left()).toEqual({ questions: 0, recordings: 0 });
	});

	it('does not exist for anyone else', async () => {
		const ids = [await question(bea), await recording(bea), randomUUID(), 'nonsense'];
		for (const id of ids) {
			expect((await call(ana, one.load, { id })).status).toBe(404);
			expect((await call(ana, one.actions.delete, { id, fields: {} })).status).toBe(404);
			expect((await call(ana, one.actions.again, { id, fields: {} })).status).toBe(404);
		}
		expect(await left()).toEqual({ questions: 1, recordings: 1 });
	});

	it('is asked again as an entry of its own, by the owner of the vault', async () => {
		const id = await question(ana, 3, { found: false });
		const again = (who: Person, id: string) =>
			call(who, one.actions.again, { id, fields: { timezone: 'Europe/Madrid' } });
		const { to } = await again(ana, id);
		expect(to).not.toBe(`/ask/${id}`);
		const rows = await t.db.select().from(questions);
		expect(rows).toHaveLength(2);
		expect(rows.find((q) => q.id !== id)).toMatchObject({
			text: 'Which floor?',
			state: 'queued',
			timezone: 'Europe/Madrid'
		});
		for (let i = 1; i < MAX_OPEN; i++) await again(ana, id);
		expect((await again(ana, id)).status).toBe(429);
		expect((await again(bea, await question(bea))).status).toBe(403);
		expect((await again(ana, await recording(ana))).status).toBe(404);
	});
});

describe('how long it is kept', () => {
	const keep = (who: Person, fields: Record<string, string>, from = '') =>
		call(who, settings.actions.keep, { fields, query: `?/keep${from}` });
	const clear = (who: Person, fields: Record<string, string> = {}) =>
		call(who, settings.actions.clear, { fields });
	const load = async (who: Person, query = '') =>
		(await call(who, settings.load, { query })).data as unknown as {
			months: number;
			total: number;
			confirm: { months: number | null; n: number; before: number | null } | null;
			notice: string | null;
		};
	const months = async (who: NonNullable<Person>) =>
		(await t.db.select().from(users).where(eq(users.id, who.id)))[0].historyMonths;

	it('changes at once when nothing would go, for people without a vault too', async () => {
		await question(bea, 5);
		expect((await keep(bea, { months: '1' })).to).toBe('/settings?done=kept&n=0#keep');
		expect(await months(bea)).toBe(1);
		expect((await keep(bea, { months: '0' }, '&from=history')).to).toBe(
			'/settings?done=kept&n=0&from=history#keep'
		);
		expect(await load(bea, '?done=kept&n=0')).toMatchObject({
			months: 0,
			total: 1,
			notice: 'History is now kept forever'
		});
		expect(await months(ana)).toBe(6);
	});

	it('asks first when entries would go, and deletes what was counted', async () => {
		await question(ana, 100);
		await recording(ana, 100);
		await question(ana, 1);
		await question(bea, 100);
		expect((await keep(ana, { months: '1' })).to).toBe('/settings?keep=1#keep');
		expect([await months(ana), await left()]).toEqual([6, { questions: 3, recordings: 1 }]);
		const { confirm } = await load(ana, '?keep=1');
		expect(confirm).toMatchObject({ months: 1, n: 2 });
		expect(await left()).toEqual({ questions: 3, recordings: 1 });
		const done = await keep(ana, { months: '1', before: String(confirm!.before) });
		expect(done.to).toBe('/settings?done=kept&n=2#keep');
		expect([await months(ana), await left()]).toEqual([1, { questions: 2, recordings: 0 }]);
	});

	it('never deletes more than was shown, whatever moment is sent', async () => {
		const old = await question(ana, 100);
		// too old only since it was counted
		await question(ana, 35);
		const before = String(+daysAgo(50));
		expect((await keep(ana, { months: '1', before })).to).toContain('n=1');
		expect(await t.db.select().from(questions).where(eq(questions.id, old))).toEqual([]);
		// a moment later than the period allows is no way to delete newer ones
		await question(ana, 5);
		await keep(ana, { months: '3', before: String(Date.now()) });
		expect(await left()).toMatchObject({ questions: 2 });
		for (const wrong of ['', 'x', '-1', '1e3', '99999999999999', String(Date.now() + 1e6)]) {
			expect((await keep(ana, { months: '1', before: wrong })).status).toBe(400);
		}
		expect([await months(ana), await left()]).toMatchObject([3, { questions: 2 }]);
	});

	it('takes only the periods there are', async () => {
		await question(ana, 400);
		for (const fields of [
			{},
			{ months: '' },
			{ months: '2' },
			{ months: ' 0' },
			{ months: '-1' }
		]) {
			expect((await keep(ana, fields as Record<string, string>)).status).toBe(400);
			expect(await months(ana)).toBe(6);
		}
		expect((await load(ana, '?keep=2')).confirm).toBeNull();
		expect((await load(ana, '?keep=')).confirm).toBeNull();
	});

	it('deletes everything only once confirmed, and asks again when there is more by then', async () => {
		await question(ana, 100);
		await recording(ana, 1);
		await recording(ana, 1, null);
		await question(bea);
		expect((await clear(ana)).to).toBe('/settings?clear#keep');
		expect((await load(ana, '?clear')).confirm).toMatchObject({ months: null, n: 3 });
		await question(ana);
		expect((await clear(ana, { n: '3' })).to).toBe('/settings?clear#keep');
		for (const n of ['', 'x', '-1', '1e9', '99999999999']) {
			expect((await clear(ana, { n })).status).toBe(400);
		}
		expect(await left()).toEqual({ questions: 3, recordings: 2 });
		expect((await clear(ana, { n: '4' })).to).toContain('done=cleared');
		// only hers are gone
		expect(await left()).toEqual({ questions: 1, recordings: 0 });
		expect(await load(ana, '?clear')).toMatchObject({ total: 0, confirm: null });
	});

	it('does not call it empty while a failed Undo keeps something in it', async () => {
		const id = await recording(ana, 100, { state: 'done', errorCode: 'undo' });
		expect(await load(ana, '?clear')).toMatchObject({ total: 0, stuck: true, confirm: null });
		expect(await call(ana, one.actions.delete, { id, fields: {} })).toMatchObject({
			status: 409,
			data: { href: `/r/${id}` }
		});
		expect((await load(bea)) as object).toMatchObject({ total: 0, stuck: false });
	});

	it('keeps texts that never became notes, whatever their age', async () => {
		await recording(ana, 400, null);
		expect((await keep(ana, { months: '1' })).to).toContain('done=kept&n=0');
		expect(await left()).toMatchObject({ recordings: 1 });
		expect((await load(ana, '?clear')).confirm).toMatchObject({ n: 1 });
	});

	it('counts for the period that was asked about', async () => {
		await question(ana, 100);
		const { confirm } = await load(ana, '?keep=1');
		expect(Math.abs(confirm!.before! - +cutoff(1)!)).toBeLessThan(5000);
		expect((await load(ana, '?keep=6')).confirm).toBeNull();
		expect((await load(ana, '?keep=0')).confirm).toBeNull();
	});
});

describe('the speech model', () => {
	const choose = (who: Person, fields: Record<string, string>, from = '') =>
		call(who, settings.actions.model, { fields, query: `?/model${from}` });
	const chosen = async (who: NonNullable<Person>) =>
		(await t.db.select().from(users).where(eq(users.id, who.id)))[0].speechModel;

	it('is Whisper until one chooses, for oneself only', async () => {
		expect((await call(ana, settings.load)).data).toMatchObject({ model: 'whisper', notice: null });
		expect((await choose(ana, { model: 'parakeet' })).to).toBe('/settings?done=model#model');
		expect([await chosen(ana), await chosen(bea)]).toEqual(['parakeet', 'whisper']);
		expect((await call(ana, settings.load, { query: '?done=model' })).data).toMatchObject({
			model: 'parakeet',
			notice: 'New recordings now use Fast'
		});
		expect((await choose(ana, { model: 'whisper' }, '&from=ask')).to).toBe(
			'/settings?done=model&from=ask#model'
		);
		expect(await chosen(ana)).toBe('whisper');
	});

	it('is one of the two', async () => {
		for (const fields of [{}, { model: '' }, { model: 'Whisper' }, { model: 'large-v3' }]) {
			expect(await choose(ana, fields as Record<string, string>)).toMatchObject({
				status: 400,
				data: { about: 'model' }
			});
		}
		expect(await chosen(ana)).toBe('whisper');
		// stored by a version that knew more of them
		await t.db.update(users).set({ speechModel: 'next' }).where(eq(users.id, ana.id));
		expect((await call(ana, settings.load)).data).toMatchObject({ model: 'whisper' });
	});

	it('is named with a past recording, when it is known', async () => {
		const known = await recording(ana, 0, null, { heardBy: 'parakeet' });
		expect(await entry(ana, known)).toMatchObject({ heardBy: 'parakeet' });
		expect(await entry(ana, await recording(ana, 0, null))).toMatchObject({ heardBy: null });
	});
});

describe('the folders Claude may change', () => {
	const t2 = strings.settings.folders;
	const save = (
		who: Person,
		fields: Record<string, string>,
		signedInAt: Date | null = new Date()
	) => call(who, settings.actions.folders, { fields, query: '?/folders', signedInAt });
	const load = async (who: NonNullable<Person>, signedInAt: Date | null = new Date()) =>
		(await call(who, settings.load, { signedInAt })).data;
	const stored = async (who: NonNullable<Person>) =>
		(await t.db.select().from(users).where(eq(users.id, who.id)))[0].editableFolders;

	it('are saved by the owner of the vault, and shown back', async () => {
		expect(await load(ana)).toMatchObject({ vault: { folders: [], recent: true } });
		const saved = await save(ana, { folders: 'Holidays/\r\nprojects/kitchen\r\n' });
		expect(saved.to).toBe('/settings?done=folders#folders');
		expect(await stored(ana)).toBe('["Holidays","projects/kitchen"]');
		expect(await load(ana)).toMatchObject({
			vault: { folders: ['Holidays', 'projects/kitchen'] }
		});
		await save(ana, { folders: ' ' });
		expect(await stored(ana)).toBeNull();
	});

	it('are the owner’s business only', async () => {
		expect((await save(bea, { folders: 'holidays' })).status).toBe(403);
		expect((await save(null, { folders: 'holidays' })).status).toBe(401);
		expect(await load(bea)).toMatchObject({ vault: null });
		expect([await stored(ana), await stored(bea)]).toEqual([null, null]);
	});

	it('need a sign-in in the last 10 minutes', async () => {
		for (const signedInAt of [new Date(Date.now() - 11 * 60_000), null]) {
			expect(await save(ana, { folders: 'holidays' }, signedInAt)).toMatchObject({
				status: 403,
				data: { message: t2.errors.again, about: 'folders', typed: 'holidays' }
			});
			expect(await load(ana, signedInAt)).toMatchObject({ vault: { recent: false } });
		}
		expect(await stored(ana)).toBeNull();
	});

	it('are refused in words, and what was typed comes back', async () => {
		await save(ana, { folders: 'holidays' });
		const many = Array.from({ length: 21 }, (_, i) => `f${i}`).join('\n');
		for (const [folders, message] of [
			['../x', t2.errors.path],
			['templates', t2.errors.reserved],
			[many, t2.errors.many],
			['x'.repeat(201), t2.errors.long]
		]) {
			expect(await save(ana, { folders })).toMatchObject({
				status: 400,
				data: { message, about: 'folders', typed: folders }
			});
		}
		expect(await save(ana, {})).toMatchObject({ status: 400 });
		expect(await stored(ana)).toBe('["holidays"]');
	});
});

describe('questions that are not over', () => {
	it('are on the Ask home, spoken ones that failed too, and only one’s own', async () => {
		const spoken = (state: 'uploaded' | 'transcribing' | 'failed' | 'discarded', days: number) =>
			recording(ana, days, null, { purpose: 'question', state, transcript: null });
		const expected = [
			await question(ana, 0, { state: 'answering' }),
			await question(ana, 1, { state: 'queued' }),
			await spoken('failed', 2),
			await spoken('transcribing', 3),
			await spoken('uploaded', 4)
		];
		await spoken('discarded', 1);
		await question(ana);
		await question(ana, 0, { state: 'failed' });
		await recording(ana, 0, null, { state: 'failed' });
		await question(bea, 0, { state: 'queued' });
		const { data } = await call(ana, open.GET);
		const found = data as unknown as { userId: number; open: OpenQuestion[] };
		expect(found.userId).toBe(ana.id);
		expect(found.open.map((q) => q.id)).toEqual(expected);
		expect(found.open[2]).toMatchObject({ state: 'failed', text: null, seconds: 65 });
		expect((await call(ana, askHome.load)).data).toMatchObject({ open: found.open });
	});

	it('are no question any more when they were too long: their page leads to the recording', async () => {
		const long = await recording(ana, 0, null, {
			state: 'review',
			transcript: 'x'.repeat(MAX_QUESTION + 1)
		});
		expect((await call(ana, askPage.load, { id: long })).to).toBe(`/r/${long}?long`);
		const short = await recording(ana, 0, null, { state: 'review', transcript: 'x' });
		expect((await call(ana, askPage.load, { id: short })).to).toBe(`/r/${short}`);
		expect((await call(bea, askPage.load, { id: long })).status).toBe(404);
	});
});

it('refuses the signed out and the unapproved, even without the hook', async () => {
	const id = await question(ana, 100);
	const handlers = [
		...[layout.load, home.load, one.load, settings.load, askHome.load, open.GET, more.POST],
		...[one.actions.delete, one.actions.again, settings.actions.keep, settings.actions.clear],
		settings.actions.model
	];
	for (const handler of handlers) {
		const fields = { months: '1', before: String(Date.now()), n: '9' };
		expect((await call(null, handler, { id, fields })).status).toBe(401);
		for (const status of ['pending', 'blocked'] as const) {
			expect((await call({ ...ana, status }, handler, { id, fields })).status).toBe(403);
		}
	}
	expect(await left()).toMatchObject({ questions: 1 });
});
