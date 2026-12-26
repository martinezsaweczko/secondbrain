/** The history of one person, against a real MySQL. */
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cutoff } from '../../history.ts';
import { noteJobs, noteRuns, notes, questions, recordings, users } from '../db/schema.ts';
import { createTestDb, type TestDb } from '../db/test-db.ts';
import * as repo from './repo.ts';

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
	ana = await add('ana@example.com');
	bea = await add('bea@example.com');
});

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

async function question(values: Partial<typeof questions.$inferInsert> = {}, days = 0) {
	const id = randomUUID();
	const at = daysAgo(days);
	await t.db.insert(questions).values({
		id,
		userId: ana,
		text: '¿Qué suelo elegimos?',
		state: 'done',
		answer: 'Roble [1]',
		found: true,
		sources: JSON.stringify([
			{ folder: 'casa', file: 'a.md', title: 'Decisión de cocina', date: null, excerpt: 'mate' }
		]),
		askedAt: at,
		answeredAt: at,
		updatedAt: at,
		...values
	});
	return id;
}

type Job = Partial<typeof noteJobs.$inferInsert> | null;
async function recording(
	values: Partial<typeof recordings.$inferInsert> = {},
	days = 0,
	job: Job = { state: 'done' },
	title = 'Lentejas de la tía Pilar'
) {
	const id = randomUUID();
	const at = daysAgo(days);
	await t.db.insert(recordings).values({
		id,
		userId: ana,
		clientId: randomUUID(),
		state: 'approved',
		transcript: 'La cebolla se sofríe despacio',
		seconds: 4,
		recordedAt: at,
		approvedAt: at,
		createdAt: at,
		updatedAt: at,
		...values
	});
	if (!job) return id;
	await t.db.insert(noteJobs).values({ recordingId: id, requestedAt: at, updatedAt: at, ...job });
	await t.db.insert(notes).values({
		id: randomUUID(),
		recordingId: id,
		position: 0,
		file: 'x.md',
		title,
		content: 'x',
		sha256: 'x'.repeat(64),
		status: job.state === 'undone' ? 'removed' : 'published',
		createdAt: at
	});
	return id;
}
const ids = async (options?: Parameters<typeof repo.list>[2], user = ana) =>
	(await repo.list(t.db, user, options)).entries.map((entry) => entry.id);
const left = async (id: string) =>
	(await t.db.select().from(recordings).where(eq(recordings.id, id)))[0];

/** Everything that somebody or something still has to act on. */
const unfinished = async (days: number) => [
	await recording({ state: 'review', approvedAt: null }, days, null),
	await recording({ state: 'failed', approvedAt: null }, days, null),
	await recording({ state: 'uploaded', approvedAt: null }, days, null),
	await recording({}, days, { state: 'queued' }),
	await recording({}, days, { state: 'writing' }),
	await recording({}, days, { state: 'failed' }),
	await recording({}, days, { state: 'undoing' })
];

describe('the list', () => {
	it('has both kinds, newest first, and only what is finished', async () => {
		await unfinished(1);
		await question({ state: 'answering' });
		await question({ userId: bea });
		const old = await recording({}, 3, { state: 'undone' });
		const failed = await question({ state: 'failed', sources: null, found: null }, 2);
		const none = await question({ found: false, sources: '[]' }, 1);
		const plain = await recording({ transcript: 'hola' }, 0.5, null);
		const saved = await recording({}, 0.2);
		const asked = await question();
		const { entries, next } = await repo.list(t.db, ana);
		expect(next).toBeNull();
		expect(entries.map(({ id, kind, notes, result }) => [id, kind, notes, result])).toEqual([
			[asked, 'question', 1, 'answered'],
			[saved, 'recording', 1, 'saved'],
			[plain, 'recording', 0, 'saved'],
			[none, 'question', 0, 'nothing'],
			[failed, 'question', 0, 'failed'],
			[old, 'recording', 0, 'undone']
		]);
		expect(entries.map((entry) => entry.title).slice(0, 3)).toEqual([
			'¿Qué suelo elegimos?',
			'Lentejas de la tía Pilar',
			'hola'
		]);
		expect(entries[0].at).toBeInstanceOf(Date);
	});

	it('comes in pages without gaps or repeats, also when the times are equal', async () => {
		const askedAt = daysAgo(1);
		for (let i = 0; i < 4; i++) await question({ askedAt });
		for (let i = 0; i < 3; i++) await recording({ recordedAt: askedAt });
		const seen: string[] = [];
		let after: string | null = '';
		for (let i = 0; i < 4 && after !== null; i++) {
			const page: repo.Page = await repo.list(t.db, ana, { after, size: 2 });
			seen.push(...page.entries.map((entry) => entry.id));
			after = page.next;
		}
		expect(seen).toHaveLength(7);
		expect(new Set(seen).size).toBe(7);
		expect(after).toBeNull();
		for (const after of [
			"x' OR 1=1",
			`999999999999999_${randomUUID()}`,
			`9999999999999_${randomUUID()}`
		]) {
			expect(await ids({ after })).toHaveLength(7);
		}
	});

	it('is searched without accents and capitals, in all the texts, by every word', async () => {
		const asked = await question();
		const saved = await recording();
		expect(await ids({ find: 'QUE SUELO' })).toEqual([asked]);
		expect(await ids({ find: 'roble' })).toEqual([asked]);
		expect(await ids({ find: 'decision' })).toEqual([asked]);
		expect(await ids({ find: 'mate' })).toEqual([asked]);
		expect(await ids({ find: 'sofrie' })).toEqual([saved]);
		expect(await ids({ find: 'pilar cebolla' })).toEqual([saved]);
		expect(await ids({ find: 'pilar roble' })).toEqual([]);
		// neither the names of the fields nor wildcards
		for (const find of ['excerpt', '%', '_', '\\', "'", '"', '[{']) {
			expect(await ids({ find })).toEqual([]);
		}
		const quoted = await question({
			sources: JSON.stringify([{ title: 'x', excerpt: 'dijo "sí" en C:\\casa' }])
		});
		expect(await ids({ find: '"si" C:\\casa' })).toEqual([quoted]);
		expect(await ids({ find: 'roble' }, bea)).toEqual([]);
	});
});

describe('deleting', () => {
	it('one recording leaves no text, and only of the person', async () => {
		// the second text is there only when an older version approved it, during an update
		const id = await recording({ previousTranscript: 'La sebolla', previousBy: 'parakeet' });
		expect(await repo.removeRecording(t.db, bea, id)).toBe('missing');
		expect(await repo.removeRecording(t.db, ana, id)).toBe('ok');
		expect(await repo.removeRecording(t.db, ana, id)).toBe('ok');
		expect(await left(id)).toMatchObject({
			state: 'discarded',
			transcript: null,
			previousTranscript: null,
			previousBy: null
		});
		expect(await t.db.select().from(notes)).toEqual([]);
		expect(await t.db.select().from(noteJobs)).toEqual([]);
	});

	it('never touches what is not finished', async () => {
		const open = await unfinished(1000);
		await question({ state: 'queued' }, 1000);
		for (const id of open) expect(await repo.removeRecording(t.db, ana, id)).toBe('state');
		expect(await repo.count(t.db, ana)).toBe(0);
		expect(await repo.removeAll(t.db, ana)).toBe(0);
		expect(await repo.expire(t.db)).toBe(0);
		for (const id of open) expect((await left(id)).state).not.toBe('discarded');
	});

	it('everything: as many as were counted, and nothing of others', async () => {
		await question();
		await recording();
		const other = await question({ userId: bea });
		expect(await repo.count(t.db, ana)).toBe(2);
		expect(await repo.removeAll(t.db, ana)).toBe(2);
		expect(await ids()).toEqual([]);
		expect(await ids({}, bea)).toEqual([other]);
	});

	it('works in batches', async () => {
		const at = new Date();
		await t.db.insert(questions).values(
			Array.from({ length: 450 }, () => ({
				id: randomUUID(),
				userId: ana,
				text: 'x',
				state: 'done' as const,
				askedAt: at,
				updatedAt: at
			}))
		);
		expect(await repo.removeAll(t.db, ana)).toBe(450);
	});
});

describe('the period', () => {
	it('never deletes a text that has no notes, nor one that was settled only now', async () => {
		const bare = await recording({}, 1000, null);
		const late = await recording({}, 1000, { state: 'done', updatedAt: new Date() });
		const undone = await recording({}, 1000, { state: 'undone', updatedAt: new Date() });
		const stuck = await recording({}, 1000, { state: 'done', errorCode: 'undo' });
		expect(await repo.count(t.db, ana, cutoff(1))).toBe(0);
		expect(await repo.expire(t.db)).toBe(0);
		expect(await repo.keepFor(t.db, ana, 1)).toBe(0);
		expect((await ids()).sort()).toEqual([bare, late, undone, stuck].sort());
		// by hand they go, except the one whose Undo is half done
		expect(await repo.count(t.db, ana)).toBe(3);
		expect(await repo.removeRecording(t.db, ana, stuck)).toBe('state');
		expect(await repo.removeAll(t.db, ana)).toBe(3);
		expect(await ids()).toEqual([stuck]);
	});

	it('also ends for spoken questions that never became text', async () => {
		const spoken = { purpose: 'question', state: 'failed', approvedAt: null } as const;
		const old = await recording(spoken, 200, null);
		const recent = await recording(spoken, 100, null);
		await repo.expire(t.db);
		expect((await left(old)).state).toBe('discarded');
		expect((await left(recent)).state).toBe('failed');
	});

	it('is six months unless changed, and counts from when an entry was finished', async () => {
		await question({}, 200);
		await recording({}, 200);
		const late = await recording({ approvedAt: daysAgo(2) }, 200);
		const recent = await question({}, 100);
		await question({ userId: bea }, 200);
		await t.db.update(users).set({ historyMonths: 0 }).where(eq(users.id, bea));
		expect(await repo.expire(t.db)).toBe(2);
		expect((await ids()).sort()).toEqual([late, recent].sort());
		expect(await ids({}, bea)).toHaveLength(1);
	});

	it('deletes at once what the person was told, when it gets shorter', async () => {
		await question({}, 100);
		const shown = cutoff(3)!;
		expect(await repo.count(t.db, ana, shown)).toBe(1);
		const since = new Date(+shown + 5);
		const grew = await question({ askedAt: since, answeredAt: since });
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(await repo.keepFor(t.db, ana, 3, shown)).toBe(1);
		expect(await ids()).toEqual([grew]);
		// a moment that the period does not allow deletes no more than the period
		await question({}, 10);
		expect(await repo.keepFor(t.db, ana, 1, new Date())).toBe(1);
		expect(await ids()).toHaveLength(1);
		expect(await repo.keepFor(t.db, ana, 0)).toBe(0);
	});

	it('knows short months', () => {
		const from = (day: string, months: 1 | 6) =>
			cutoff(months, new Date(`${day}T10:00:00Z`))!.toISOString();
		expect(from('2026-08-31', 6)).toBe('2026-02-28T10:00:00.000Z');
		expect(from('2027-01-15', 1)).toBe('2026-12-15T10:00:00.000Z');
		expect(cutoff(0)).toBeNull();
	});
});
