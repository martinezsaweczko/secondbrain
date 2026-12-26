/** The path of a question, spoken or typed, to its answer, against a real MySQL. */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { noteRuns, questions, recordings, users } from '../db/schema.ts';
import { createTestDb, type TestDb } from '../db/test-db.ts';
import * as noteQueue from '../notes/queue.ts';
import * as hearing from '../recordings/queue.ts';
import { list } from '../recordings/repo.ts';
import * as queue from './queue.ts';
import * as repo from './repo.ts';

const OWNER = 'ana@example.com';
let t: TestDb;
let ana: number;
let bea: number;

beforeAll(async () => {
	t = await createTestDb();
}, 60_000);
afterAll(() => t.drop());
beforeEach(async () => {
	await t.db.delete(noteRuns);
	await t.db.delete(users);
	const add = async (email: string) =>
		(
			await t.db
				.insert(users)
				.values({ email, googleSub: email, status: 'approved', createdAt: new Date() })
		)[0].insertId;
	ana = await add(OWNER);
	bea = await add('bea@example.com');
});

const asked = async (userId = ana, text = '¿Qué suelo?') => {
	const result = await repo.ask(t.db, userId, text, 'Europe/Madrid');
	if (result === 'too-many') throw new Error(result);
	return result.id;
};
const claim = async () => (await queue.claim(t.db, OWNER))!;
const row = async (id: string) =>
	(await t.db.select().from(questions).where(eq(questions.id, id)))[0];
const later = (id: string) =>
	t.db.execute(sql`UPDATE questions SET lease_until = '2020-01-01' WHERE id = ${id}`);

async function recorded(values: Partial<typeof recordings.$inferInsert> = {}) {
	const id = randomUUID();
	const at = new Date();
	await t.db.insert(recordings).values({
		id,
		userId: ana,
		clientId: randomUUID(),
		audioFile: `${ana}/${id}.webm`,
		seconds: 4,
		purpose: 'question',
		timezone: 'Europe/Madrid',
		recordedAt: at,
		createdAt: at,
		updatedAt: at,
		...values
	});
	return id;
}

describe('the queue', () => {
	it('answers, growing, and only for who holds the question', async () => {
		const id = await asked();
		const job = await claim();
		expect(job).toMatchObject({ id, text: '¿Qué suelo?', timezone: 'Europe/Madrid', attempts: 1 });
		expect(await queue.claim(t.db, OWNER)).toBeNull();
		expect(await queue.progress(t.db, job, 'Roble')).toBe(true);
		expect((await row(id)).answer).toBe('Roble');
		const sources = [
			{ folder: 'projects', file: 'a.md', title: 'A', date: null, excerpt: 'roble' }
		];
		const thief = { ...job, token: randomUUID() };
		expect(await queue.complete(t.db, thief, { answer: 'x', found: true, sources })).toBe(false);
		expect(await queue.complete(t.db, job, { answer: 'Roble [1]', found: true, sources })).toBe(
			true
		);
		const done = await row(id);
		expect(done).toMatchObject({ state: 'done', answer: 'Roble [1]', found: true, token: null });
		expect(JSON.parse(done.sources!)).toEqual(sources);
		expect(done.answeredAt).not.toBeNull();
		expect(await queue.progress(t.db, job, 'late')).toBe(false);
	});

	it('takes nothing of anybody but the owner', async () => {
		await asked(bea);
		expect(await queue.claim(t.db, OWNER)).toBeNull();
		expect(await queue.claim(t.db, null)).toBeNull();
	});

	it('tries twice, also after a crash, and drops half an answer', async () => {
		const id = await asked();
		const first = await claim();
		await queue.progress(t.db, first, 'half');
		await queue.fail(t.db, first, 'claude');
		expect(await row(id)).toMatchObject({ state: 'queued', answer: null, errorCode: 'claude' });
		await later(id);
		await claim();
		await later(id);
		expect(await queue.claim(t.db, OWNER)).toBeNull();
		await queue.closeExhausted(t.db);
		expect((await row(id)).state).toBe('failed');
		expect(await repo.askAgain(t.db, bea, id)).toBe('missing');
		expect(await repo.askAgain(t.db, ana, id)).toBe('ok');
		expect((await claim()).attempts).toBe(1);
	});

	it('gives back what it could not finish, without counting it', async () => {
		await asked();
		await queue.release(t.db, await claim());
		expect((await claim()).attempts).toBe(1);
	});

	it('starts runs beside the notes without either giving up', async () => {
		const limit = { runs: 1000, costUsd: 1000, runCostUsd: 0.1 };
		await asked();
		const mine = await claim();
		const id = await recorded({ purpose: 'note', state: 'approved', transcript: 'x' });
		await t.db.execute(sql`INSERT INTO note_jobs (recording_id, requested_at, updated_at)
			VALUES (${id}, NOW(), NOW())`);
		const note = (await noteQueue.claim(t.db, OWNER))!;
		for (let i = 0; i < 15; i++) {
			const runs = await Promise.all([
				queue.startRun(t.db, mine, 'm', limit),
				noteQueue.startRun(t.db, note, 'm', limit)
			]);
			expect(runs).toEqual([expect.any(Number), expect.any(Number)]);
		}
	});

	it('writes nothing for a question that was deleted meanwhile', async () => {
		const id = await asked();
		const job = await claim();
		expect(await repo.remove(t.db, bea, id)).toBe('missing');
		expect(await repo.remove(t.db, ana, id)).toBe('ok');
		expect(await queue.renew(t.db, job)).toBe(false);
	});

	it('has limits of its own, which deleting does not reset', async () => {
		const limit = { runs: 1, costUsd: 1, runCostUsd: 0.5 };
		const id = await asked();
		const run = await queue.startRun(t.db, await claim(), 'm', limit);
		expect(run).toEqual(expect.any(Number));
		await repo.remove(t.db, ana, id);
		await asked();
		expect(await queue.startRun(t.db, await claim(), 'm', limit)).toBe('limit');
		// and the notes do not feel it
		const text = await recorded({ purpose: 'note', state: 'approved', transcript: 'x' });
		await t.db.execute(sql`INSERT INTO note_jobs (recording_id, requested_at, updated_at)
			VALUES (${text}, NOW(), NOW())`);
		const job = (await noteQueue.claim(t.db, OWNER))!;
		expect(await noteQueue.startRun(t.db, job, 'm', limit)).toEqual(expect.any(Number));
	});
});

describe('a spoken question', () => {
	const heard = (text: string) => ({ text, language: 'es', seconds: 5 });

	it('goes before notes, and becomes a question without review', async () => {
		await recorded({ purpose: 'note', createdAt: new Date(0) });
		const id = await recorded();
		expect(await repo.get(t.db, bea, id)).toBeNull();
		expect(await repo.get(t.db, ana, id)).toHaveProperty('recording');
		expect((await list(t.db, ana)).map((r) => r.id)).not.toContain(id);
		const job = (await hearing.claim(t.db))!;
		expect(job.id).toBe(id);
		expect(await hearing.complete(t.db, job, heard(' ¿Qué suelo? '), 900)).toBe(true);
		expect(await repo.get(t.db, ana, id)).toMatchObject({
			question: { id, text: '¿Qué suelo?', timezone: 'Europe/Madrid', state: 'queued' }
		});
		const [left] = await t.db.select().from(recordings).where(eq(recordings.id, id));
		expect(left).toMatchObject({ state: 'discarded', transcript: null, transcribeMs: 900 });
	});

	it('that is too long for one is kept whole, as a recording to review', async () => {
		const id = await recorded();
		const text = 'palabra '.repeat(1000).trim();
		expect(await hearing.complete(t.db, (await hearing.claim(t.db))!, heard(text))).toBe(true);
		expect(await repo.get(t.db, ana, id)).toBeNull();
		expect(await list(t.db, ana)).toMatchObject([{ id, state: 'review' }]);
		const [kept] = await t.db.select().from(recordings).where(eq(recordings.id, id));
		expect(kept).toMatchObject({ transcript: text, purpose: 'note' });
		expect(await t.db.select().from(questions)).toEqual([]);
	});

	it('left for review by an older transcriber is asked after all', async () => {
		const id = await recorded({ state: 'review', transcript: ' ¿Qué suelo? ', audioFile: null });
		const silent = await recorded({ state: 'review', transcript: '', audioFile: null });
		const note = await recorded({
			purpose: 'note',
			state: 'review',
			transcript: 'x',
			audioFile: null
		});
		const dir = mkdtempSync(path.join(tmpdir(), 'questions-'));
		await hearing.cleanUp(t.db, dir);
		rmSync(dir, { recursive: true });
		expect((await row(id)).text).toBe('¿Qué suelo?');
		expect((await list(t.db, ana)).map((r) => r.id).sort()).toEqual([silent, note].sort());
	});

	it('without words fails, and says so', async () => {
		const id = await recorded();
		await hearing.complete(t.db, (await hearing.claim(t.db))!, heard('  '));
		expect(await repo.get(t.db, ana, id)).toMatchObject({
			recording: { state: 'failed', errorCode: 'no-speech' }
		});
	});

	it('comes to nothing when it was discarded meanwhile', async () => {
		const id = await recorded();
		const job = (await hearing.claim(t.db))!;
		await t.db.update(recordings).set({ state: 'discarded', token: null });
		expect(await hearing.complete(t.db, job, heard('hola'))).toBe(false);
		expect(await repo.get(t.db, ana, id)).toBeNull();
	});
});

describe('asking', () => {
	it('"Ask this instead" moves a text from review, once', async () => {
		const id = await recorded({ purpose: 'note', state: 'review', transcript: 'x' });
		expect(await repo.askInstead(t.db, bea, id, 'suelo', null)).toBe('missing');
		expect(await repo.askInstead(t.db, ana, id, 'suelo', null)).toBe('ok');
		expect(await repo.askInstead(t.db, ana, id, 'suelo', null)).toBe('ok');
		expect(await list(t.db, ana)).toEqual([]);
		expect((await claim()).text).toBe('suelo');
		const saved = await recorded({ purpose: 'note', state: 'approved', transcript: 'x' });
		expect(await repo.askInstead(t.db, ana, saved, 'suelo', null)).toBe('state');
	});

	it('has room for so many open ones, also when they come at once', async () => {
		const all = await Promise.all(
			Array.from({ length: repo.MAX_OPEN + 3 }, () => repo.ask(t.db, ana, 'x', null))
		);
		expect(all.filter((result) => result === 'too-many')).toHaveLength(3);
	});

	it('cuts what is too long, and takes no empty text', () => {
		expect(repo.questionText('  ')).toBeNull();
		expect(repo.questionText(undefined)).toBeNull();
		expect([...repo.questionText('é'.repeat(9000))!]).toHaveLength(hearing.MAX_QUESTION);
	});
});
