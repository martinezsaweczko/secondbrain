/** Ask, as the routes serve it: who may ask and look, against a real MySQL. */
import { isActionFailure, isRedirect } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeDb } from '../lib/server/db/app.ts';
import { noteJobs, questions, recordings, users } from '../lib/server/db/schema.ts';
import { createTestDb, type TestDb } from '../lib/server/db/test-db.ts';
import { MAX_OPEN } from '../lib/server/questions/repo.ts';
import type { QuestionView } from '../lib/server/questions/view.ts';
import { MAX_QUESTION } from '../lib/server/recordings/queue.ts';
import type { Settings } from '../lib/server/settings.ts';

const state = vi.hoisted(() => ({ settings: {} as Settings }));
vi.mock('#lib/server/config.ts', () => ({ config: () => state.settings }));

const form = await import('../routes/ask/+page.server.ts');
const page = await import('../routes/ask/[id]/+page.server.ts');
const look = await import('../routes/api/questions/[id]/+server.ts');
const upload = await import('../routes/api/recordings/+server.ts');
const recording = await import('../routes/(save)/r/[id]/+page.server.ts');

let t: TestDb;
type Person = App.Locals['user'];
let ana: NonNullable<Person>;
let bea: NonNullable<Person>;

beforeAll(async () => {
	t = await createTestDb();
	state.settings = {
		databaseUrl: t.url,
		recordingsDir: mkdtempSync(path.join(tmpdir(), 'sb-ask-')),
		vaultOwner: 'ana@example.com',
		vaultName: 'Test Vault'
	} as Settings;
}, 60_000);
afterAll(async () => {
	await closeDb();
	await t.drop();
	rmSync(state.settings.recordingsDir, { recursive: true, force: true });
});
beforeEach(async () => {
	await t.db.delete(users);
	const add = async (email: string) => {
		const values = { email, googleSub: email, status: 'approved', createdAt: new Date() } as const;
		const [{ insertId }] = await t.db.insert(users).values(values);
		// an admin has no more rights here than anyone else
		return { id: insertId, email, name: '', role: 'admin', status: 'approved' } as const;
	};
	ana = await add('ana@example.com');
	bea = await add('bea@example.com');
});

interface Call {
	id?: string;
	query?: string;
	fields?: Record<string, string>;
	headers?: Record<string, string>;
	body?: Uint8Array<ArrayBuffer>;
}

/** What a handler answers this person: the status, where it leads and what it returned. */
async function call(
	who: Person,
	handler: unknown,
	{ id, query, fields, headers, body }: Call = {}
) {
	const url = new URL(`http://localhost/ask${query ?? ''}`);
	const sent = body ?? (fields && new URLSearchParams(fields));
	const event = {
		locals: { user: who },
		params: { id: id ?? '' },
		depends: () => {},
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

const WEBM = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
const send = (who: NonNullable<Person>, headers: Record<string, string>) =>
	call(who, upload.POST, {
		body: WEBM,
		headers: {
			'content-type': 'audio/webm',
			'x-owner': String(who.id),
			'x-client-id': randomUUID(),
			'x-seconds': '3',
			'x-levels': '123',
			'x-recorded-at': new Date().toISOString(),
			...headers
		}
	});

async function asked(
	who: NonNullable<Person>,
	values: Partial<typeof questions.$inferInsert> = {}
) {
	const row = {
		id: randomUUID(),
		userId: who.id,
		text: 'private?',
		askedAt: new Date(),
		updatedAt: new Date(),
		...values
	};
	await t.db.insert(questions).values(row);
	return row.id;
}
async function recorded(
	who: NonNullable<Person>,
	values: Partial<typeof recordings.$inferInsert> = {}
) {
	const at = new Date();
	const id = randomUUID();
	await t.db.insert(recordings).values({
		id,
		userId: who.id,
		clientId: randomUUID(),
		purpose: 'question',
		recordedAt: at,
		createdAt: at,
		updatedAt: at,
		...values
	});
	return id;
}
const seen = async (who: Person, id: string) =>
	(await call(who, look.GET, { id })).data as unknown as QuestionView;

describe('asking', () => {
	it('keeps a typed question with its time zone and opens its page', async () => {
		const fields = { question: ' ¿Qué\r\nsuelo? ', timezone: 'Europe/Madrid' };
		const { status, to } = await call(ana, form.actions.default, { fields });
		const [row] = await t.db.select().from(questions);
		expect(row).toMatchObject({ userId: ana.id, text: '¿Qué\nsuelo?', timezone: 'Europe/Madrid' });
		expect([status, to]).toEqual([303, `/ask/${row.id}`]);
	});

	it('gives the words back when it refuses them', async () => {
		const ask = (question: string) =>
			call(ana, form.actions.default, { fields: { question, timezone: 'nowhere' } });
		expect((await ask('  ')).status).toBe(400);
		const long = 'x'.repeat(MAX_QUESTION + 1);
		expect(await ask(long)).toMatchObject({ status: 400, data: { text: long } });
		for (let i = 0; i < MAX_OPEN; i++) expect((await ask('x')).status).toBe(303);
		expect(await ask('one more')).toMatchObject({ status: 429, data: { text: 'one more' } });
		expect(await t.db.select().from(questions)).toHaveLength(MAX_OPEN);
	});

	it('is for the owner of the vault only, however it is tried', async () => {
		const id = await asked(bea, { state: 'failed' });
		const note = await recorded(bea, { purpose: 'note', state: 'review', transcript: 'x' });
		const fields = { question: 'x', transcript: 'x' };
		expect((await call(bea, form.actions.default, { fields })).status).toBe(403);
		expect((await call(bea, page.actions.again, { id, fields })).status).toBe(403);
		expect((await call(bea, recording.actions.ask, { id: note, fields })).status).toBe(403);
		expect((await send(bea, { 'x-purpose': 'question' })).status).toBe(403);
		expect(await t.db.select().from(questions)).toHaveLength(1);
		expect(await t.db.select().from(recordings)).toMatchObject([{ id: note, state: 'review' }]);
		// she sees why, and may still look at what she asked when the vault was hers
		expect(await call(bea, form.load)).toMatchObject({ status: 200, data: { ownsVault: false } });
		expect((await call(bea, page.load, { id })).status).toBe(200);
	});

	it('starts the form from an earlier question, one’s own only', async () => {
		const id = await asked(ana);
		const from = (who: Person, id: string) => call(who, form.load, { query: `?edit=${id}` });
		expect(await from(ana, id)).toMatchObject({ data: { edit: { id, text: 'private?' } } });
		expect(await from(bea, id)).toMatchObject({ data: { edit: null } });
		expect(await from(ana, 'nonsense')).toMatchObject({ data: { edit: null } });
	});
});

describe('one question', () => {
	const handlers = [
		['page', page.load],
		['look', look.GET],
		['cancel', page.actions.cancel],
		['again', page.actions.again],
		['ask instead', recording.actions.ask],
		['recording page', recording.load]
	] as const;

	it('does not exist for anyone else', async () => {
		const theirs = [await asked(bea, { state: 'failed' }), await recorded(bea)];
		for (const id of [...theirs, randomUUID(), 'nonsense']) {
			for (const [name, handler] of handlers) {
				const fields = name === 'page' || name === 'look' ? undefined : { transcript: 'x' };
				expect((await call(ana, handler, { id, fields })).status, name).toBe(404);
			}
		}
		expect(await t.db.select().from(questions)).toMatchObject([{ state: 'failed' }]);
		expect(await t.db.select().from(recordings)).toMatchObject([{ state: 'uploaded' }]);
	});

	it('is refused to the signed out and the unapproved, even without the hook', async () => {
		const id = await asked(ana);
		const all = [...handlers.map(([, h]) => h), form.load, form.actions.default, upload.POST];
		for (const handler of all) {
			const fields = { question: 'x' };
			expect((await call(null, handler, { id, fields })).status).toBe(401);
			for (const status of ['pending', 'blocked'] as const) {
				expect((await call({ ...ana, status }, handler, { id, fields })).status).toBe(403);
			}
		}
	});

	it('shows how it stands from the recording to the answer, without lease details', async () => {
		const id = await recorded(ana, { state: 'transcribing', startedAt: new Date(), levels: '12' });
		expect(await seen(ana, id)).toMatchObject({ state: 'transcribing', text: null, levels: '12' });
		await t.db.update(recordings).set({ state: 'discarded' });
		await asked(ana, { id, state: 'answering', answer: 'Roble', token: randomUUID() });
		const growing = await seen(ana, id);
		expect(growing).toMatchObject({ state: 'answering', text: 'private?', answer: 'Roble' });
		expect(growing).not.toHaveProperty('token');
		expect(growing).not.toHaveProperty('userId');

		const source = { file: 'Suelo & más.md', title: 'Suelo', date: null, excerpt: 'x' };
		const sources = [
			{ ...source, folder: 'casa' },
			{ ...source, folder: '' }
		];
		await t.db
			.update(questions)
			.set({ state: 'done', found: true, sources: JSON.stringify(sources) });
		expect((await seen(ana, id)).sources.map((s) => s.href)).toEqual([
			'obsidian://open?vault=Test%20Vault&file=casa%2FSuelo%20%26%20m%C3%A1s',
			'obsidian://open?vault=Test%20Vault&file=Suelo%20%26%20m%C3%A1s'
		]);
		state.settings.vaultName = null;
		expect((await seen(ana, id)).sources[0].href).toBeNull();
		state.settings.vaultName = 'Test Vault';
	});

	it('says when nobody is answering, but not while somebody holds it', async () => {
		const ago = (s: number) => new Date(Date.now() - s * 1000);
		const waiting = async (values: Partial<typeof questions.$inferInsert>) =>
			(await seen(ana, await asked(ana, values))).unanswered;
		expect(await waiting({ updatedAt: ago(5) })).toBe(false);
		expect(await waiting({ updatedAt: ago(60) })).toBe(true);
		const held = { state: 'answering', updatedAt: ago(60) } as const;
		expect(await waiting({ ...held, leaseUntil: ago(-20) })).toBe(false);
		expect(await waiting({ ...held, leaseUntil: ago(40) })).toBe(true);
		expect(await waiting({ state: 'failed', updatedAt: ago(60) })).toBe(false);
	});

	it('goes back to waiting when a try fails, and says that the next is the second', async () => {
		const id = await asked(ana, { state: 'answering', attempts: 1, answer: 'Roble [1]' });
		expect(await seen(ana, id)).toMatchObject({ answer: 'Roble [1]', sources: [], retried: false });
		await t.db
			.update(questions)
			.set({ state: 'queued', answer: null, errorCode: 'claude', leaseUntil: new Date() });
		expect(await seen(ana, id)).toMatchObject({ state: 'queued', answer: '', retried: false });
		await t.db.update(questions).set({ state: 'answering', attempts: 2, errorCode: null });
		expect(await seen(ana, id)).toMatchObject({ state: 'answering', answer: '', retried: true });
	});

	it('tries a failed one again, whether it was heard or not', async () => {
		const [id, spoken] = [
			await asked(ana, { state: 'failed', errorCode: 'claude' }),
			await recorded(ana, { state: 'failed', errorCode: 'timeout', audioFile: '1/a.webm' })
		];
		for (const one of [id, spoken]) {
			expect(await call(ana, page.actions.again, { id: one, fields: {} })).toEqual({
				status: 303,
				to: `/ask/${one}`
			});
		}
		expect(await seen(ana, id)).toMatchObject({ state: 'queued', errorCode: null });
		expect(await seen(ana, spoken)).toMatchObject({ state: 'uploaded', errorCode: null });
		const done = await asked(ana, { state: 'done' });
		expect((await call(ana, page.actions.again, { id: done, fields: {} })).status).toBe(409);
	});

	it('is gone once cancelled, recorded or asked', async () => {
		for (const id of [await asked(ana, { state: 'answering' }), await recorded(ana)]) {
			expect((await call(ana, page.actions.cancel, { id, fields: {} })).to).toBe('/ask');
			expect((await call(ana, look.GET, { id })).status).toBe(404);
		}
		expect(await t.db.select().from(recordings)).toMatchObject([{ state: 'discarded' }]);
	});
});

describe('a recording and its purpose', () => {
	it('is stored as what it was recorded for', async () => {
		const zone = { 'x-timezone': 'Europe/Madrid' };
		const sent = async (headers: Record<string, string>) => {
			const { status, data } = await send(ana, headers);
			if (status !== 200) return status;
			const { id } = data as unknown as { id: string };
			const [row] = await t.db.select().from(recordings).where(eq(recordings.id, id));
			return [row.purpose, row.timezone];
		};
		expect(await sent({ 'x-purpose': 'question', ...zone })).toEqual(['question', 'Europe/Madrid']);
		expect(await sent({ 'x-purpose': 'question', 'x-timezone': "'; DROP" })).toEqual([
			'question',
			null
		]);
		expect(await sent({ 'x-purpose': 'note', ...zone })).toEqual(['note', null]);
		expect(await sent({})).toEqual(['note', null]);
		expect(await sent({ 'x-purpose': 'QUESTION' })).toBe(400);
		expect(await sent({ 'x-purpose': '' })).toBe(400);
	});

	it('that was meant as a question is asked with the words as edited, and makes no note', async () => {
		const id = await recorded(ana, { purpose: 'note', state: 'review', transcript: 'blue' });
		const ask = (transcript: string) =>
			call(ana, recording.actions.ask, { id, fields: { transcript, timezone: 'Europe/Madrid' } });
		// too long is refused: cutting it would lose the rest with the recording
		expect((await ask('x'.repeat(MAX_QUESTION + 1))).status).toBe(400);
		expect((await ask(' ')).status).toBe(400);
		expect(await t.db.select().from(recordings)).toMatchObject([{ transcript: 'blue' }]);
		expect(await ask('green?')).toEqual({ status: 303, to: `/ask/${id}` });
		expect(await ask('green?')).toMatchObject({ status: 303 });
		expect(await t.db.select().from(questions)).toMatchObject([
			{ id, text: 'green?', timezone: 'Europe/Madrid', state: 'queued' }
		]);
		expect(await t.db.select().from(noteJobs)).toEqual([]);
		expect(await call(ana, recording.load, { id })).toEqual({ status: 303, to: `/ask/${id}` });
	});

	it('never opens as a note, nor becomes one', async () => {
		const id = await recorded(ana, { state: 'failed', audioFile: '1/a.webm' });
		expect(await call(ana, recording.load, { id })).toEqual({ status: 303, to: `/ask/${id}` });
		const fields = { transcript: 'x' };
		expect((await call(ana, recording.actions.save, { id, fields })).status).toBe(409);
		expect(await t.db.select().from(noteJobs)).toEqual([]);
	});
});

it('logs nothing about a question when the database fails', async () => {
	const id = await asked(ana, { text: 'secret words' });
	const logged: unknown[] = [];
	const spies = (['log', 'warn', 'error', 'info', 'debug'] as const).map((level) =>
		vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args))
	);
	await t.pool.query('RENAME TABLE questions TO questions_gone');
	try {
		await call(ana, look.GET, { id });
		await call(ana, form.actions.default, { fields: { question: 'secret words' } });
	} finally {
		await t.pool.query('RENAME TABLE questions_gone TO questions');
		spies.forEach((spy) => spy.mockRestore());
	}
	expect(JSON.stringify(logged)).not.toContain('secret');
});
