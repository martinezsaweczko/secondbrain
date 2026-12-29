/** What a person may do with the notes of a text, and what is told about them. */
import { randomUUID } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrationsFolder, runMigrations } from '../db/migrate.ts';
import { noteJobs, notes, recordings, users } from '../db/schema.ts';
import { createTestDb, type TestDb } from '../db/test-db.ts';
import * as recs from '../recordings/repo.ts';
import { parseNote } from './note.ts';
import { parseVaultOwner, validTimezone } from './owner.ts';
import * as queue from './queue.ts';
import * as repo from './repo.ts';
import { notesView, obsidianLink } from './view.ts';

let t: TestDb;
let ana: number;
let bea: number;
const OWNER = 'ana@example.com';

beforeAll(async () => {
	t = await createTestDb();
}, 60_000);
afterAll(() => t.drop());
beforeEach(async () => {
	await t.db.delete(users);
	for (const name of ['ana', 'bea']) {
		await t.db.insert(users).values({
			email: `${name}@example.com`,
			googleSub: name,
			status: 'approved',
			createdAt: new Date()
		});
	}
	[ana, bea] = (await t.db.select().from(users).orderBy(users.email)).map((u) => u.id);
});

async function text(userId = ana, state: 'approved' | 'review' = 'approved', at = new Date()) {
	const id = randomUUID();
	await t.db.insert(recordings).values({
		id,
		userId,
		clientId: randomUUID(),
		state,
		transcript: 'lo que dije',
		recordedAt: at,
		createdAt: at,
		updatedAt: at,
		approvedAt: state === 'approved' ? at : null
	});
	return id;
}
const job = async (id: string) =>
	(await t.db.select().from(noteJobs).where(eq(noteJobs.recordingId, id)))[0];
const recording = async (id: string) =>
	(await t.db.select().from(recordings).where(eq(recordings.id, id)))[0];
const draft = (file: string) => ({
	folder: 'inbox',
	file,
	title: file,
	content: `# ${file}`,
	sha256: 'a'.repeat(64)
});
/** As the worker does it. */
async function written(id: string) {
	await repo.createNotes(t.db, ana, id, null);
	const mine = (await queue.claim(t.db, OWNER))!;
	expect(mine.id).toBe(id);
	expect(await queue.plan(t.db, mine, [draft('one.md'), draft('two.md')], ['tip'])).toBe(true);
	for (const note of await queue.notesOf(t.db, id)) {
		await queue.setNote(t.db, mine, note.id, { status: 'published' });
	}
	expect(await queue.complete(t.db, mine)).toBe(true);
}

describe('asking for notes', () => {
	it('commits the job with the text, only when there is a vault', async () => {
		const [withVault, without] = [await text(ana, 'review'), await text(ana, 'review')];
		const timezone = 'Europe/Madrid';
		await recs.approve(t.db, '/nowhere', ana, withVault, 'ok', undefined, { timezone });
		await recs.approve(t.db, '/nowhere', ana, without, 'ok');
		expect(await job(withVault)).toMatchObject({ state: 'queued', timezone, attempts: 0 });
		expect(await job(without)).toBeUndefined();
		// pressed twice: one job
		await recs.approve(t.db, '/nowhere', ana, withVault, 'other', undefined, { timezone: null });
		expect(await job(withVault)).toMatchObject({ timezone });
	});

	it('leaves texts from before alone, until someone asks', async () => {
		const id = await text();
		expect(await queue.claim(t.db, OWNER)).toBeNull();
		expect(await repo.createNotes(t.db, ana, id, 'Europe/Madrid')).toBe('ok');
		expect(await repo.createNotes(t.db, ana, id, null)).toBe('ok');
		expect(await queue.claim(t.db, OWNER)).toMatchObject({ id, timezone: 'Europe/Madrid' });
		expect(await queue.claim(t.db, OWNER)).toBeNull();
	});

	it('goes to the owner’s worker only', async () => {
		await repo.createNotes(t.db, bea, await text(bea), null);
		expect(await queue.claim(t.db, OWNER)).toBeNull();
		expect(await queue.claim(t.db, null)).toBeNull();
		expect(await queue.claim(t.db, 'bea@example.com')).not.toBeNull();
	});

	it('is not possible for a text in review, or notes that are there', async () => {
		expect(await repo.createNotes(t.db, ana, await text(ana, 'review'), null)).toBe('state');
		const id = await text();
		await written(id);
		expect(await repo.createNotes(t.db, ana, id, null)).toBe('state');
	});
});

describe('one person and another', () => {
	it('sees and changes only one’s own', async () => {
		const id = await text();
		await written(id);
		for (const attempt of [
			repo.createNotes(t.db, bea, id, null),
			repo.undoNotes(t.db, bea, id),
			repo.editText(t.db, bea, id),
			repo.discardText(t.db, bea, id),
			repo.undoNotes(t.db, ana, 'nonsense')
		]) {
			expect(await attempt).toBe('missing');
		}
		expect(await repo.getNotes(t.db, bea, id)).toBeNull();
		expect(await recs.list(t.db, bea, true)).toEqual([]);
		expect((await job(id)).state).toBe('done');
	});
});

describe('undo and afterwards', () => {
	it('is asked for once, and lets the text be edited only when nothing is left', async () => {
		const id = await text();
		expect(await repo.undoNotes(t.db, ana, id)).toBe('state');
		await written(id);
		expect(await repo.editText(t.db, ana, id)).toBe('state');
		expect(await repo.discardText(t.db, ana, id)).toBe('state');
		expect(await repo.undoNotes(t.db, ana, id)).toBe('ok');
		expect(await repo.undoNotes(t.db, ana, id)).toBe('ok');

		const mine = (await queue.claim(t.db, OWNER))!;
		expect(mine.kind).toBe('undo');
		for (const note of await queue.notesOf(t.db, id)) {
			await queue.setNote(t.db, mine, note.id, { status: 'removed' });
		}
		await queue.completeUndo(t.db, mine);
		expect((await job(id)).state).toBe('undone');

		expect(await repo.editText(t.db, ana, id)).toBe('ok');
		expect(await recording(id)).toMatchObject({ state: 'review', transcript: 'lo que dije' });
		expect(await job(id)).toBeUndefined();
		expect(await t.db.select().from(notes)).toEqual([]);
	});

	it('discards the text when asked', async () => {
		const id = await text();
		await written(id);
		await t.db.update(noteJobs).set({ state: 'undone' });
		expect(await repo.discardText(t.db, ana, id)).toBe('ok');
		expect(await recording(id)).toMatchObject({ state: 'discarded', transcript: null });
	});

	it('after a failure half way, goes on with the same notes and offers no edit', async () => {
		const id = await text();
		await repo.createNotes(t.db, ana, id, null);
		const mine = (await queue.claim(t.db, OWNER))!;
		await queue.plan(t.db, mine, [draft('one.md')], []);
		await queue.fail(t.db, mine, 'error', true);
		expect(await repo.editText(t.db, ana, id)).toBe('state');
		expect(await repo.createNotes(t.db, ana, id, null)).toBe('ok');
		expect(await queue.notesOf(t.db, id)).toHaveLength(1);
	});
});

describe('a worker that lost its lease', () => {
	it('changes nothing', async () => {
		const id = await text();
		await repo.createNotes(t.db, ana, id, null);
		const mine = (await queue.claim(t.db, OWNER))!;
		await queue.plan(t.db, mine, [draft('one.md')], []);
		const [note] = await queue.notesOf(t.db, id);
		await t.db.update(noteJobs).set({ leaseUntil: new Date(Date.now() - 60_000) });
		expect(await queue.renew(t.db, mine)).toBe(false);
		expect(await queue.plan(t.db, mine, [draft('x.md')], [])).toBe(false);
		expect(await queue.setNote(t.db, mine, note.id, { status: 'published' })).toBe(false);
		expect(await queue.complete(t.db, mine)).toBe(false);
		expect(await queue.fail(t.db, mine, 'error', true)).toBe(false);
		expect(await queue.notesOf(t.db, id)).toMatchObject([{ status: 'planned', file: 'one.md' }]);
	});
});

describe('changes to notes that are there', () => {
	const edit = {
		...draft('trip.md'),
		folder: 'holidays',
		action: 'edit' as const,
		before: { content: '# Trip\n\nold', sha256: 'b'.repeat(64) }
	};
	async function planned() {
		const id = await text();
		await repo.createNotes(t.db, ana, id, null);
		const mine = (await queue.claim(t.db, OWNER))!;
		expect(await queue.plan(t.db, mine, [draft('one.md'), edit], [])).toBe(true);
		return { id, mine, rows: await queue.notesOf(t.db, id) };
	}

	it('are planned with what was there before', async () => {
		const { rows } = await planned();
		expect(rows).toMatchObject([
			{ action: 'create', beforeContent: null, beforeSha256: null },
			{ action: 'edit', beforeContent: edit.before.content, beforeSha256: edit.before.sha256 }
		]);
	});

	it('are shown as what they are, a skipped one too', async () => {
		const { id, mine, rows } = await planned();
		await queue.setNote(t.db, mine, rows[0].id, { status: 'published' });
		expect(await queue.setNote(t.db, mine, rows[1].id, { status: 'skipped' })).toBe(true);
		await queue.complete(t.db, mine);
		expect(notesView(await repo.getNotes(t.db, ana, id), true, null).notes).toMatchObject([
			{ action: 'create', status: 'published' },
			{ action: 'edit', status: 'skipped', content: edit.content }
		]);
		// only what is in the vault counts
		expect(await recs.list(t.db, ana, true)).toMatchObject([{ noteCount: 1 }]);
	});

	it('leave a skipped one out of Undo', async () => {
		const { id, mine, rows } = await planned();
		await queue.setNote(t.db, mine, rows[0].id, { status: 'published' });
		await queue.setNote(t.db, mine, rows[1].id, { status: 'skipped' });
		const ids = rows.map((row) => row.id);
		expect(await queue.unfinished(t.db, ids)).toEqual(new Set());
		await queue.complete(t.db, mine);
		await repo.undoNotes(t.db, ana, id);
		const undo = (await queue.claim(t.db, OWNER))!;
		expect(await queue.unfinished(t.db, ids)).toEqual(new Set([rows[0].id]));
		await queue.setNote(t.db, undo, rows[0].id, { status: 'removed' });
		await queue.completeUndo(t.db, undo);
		expect((await job(id)).state).toBe('undone');
	});
});

describe('the folders that may be changed', () => {
	it('are stored for one person, and none when the list is empty', async () => {
		expect(await queue.editableFolders(t.db, OWNER)).toEqual([]);
		await repo.setEditableFolders(t.db, ana, ['Holidays', 'projects/café']);
		expect(await queue.editableFolders(t.db, OWNER)).toEqual(['Holidays', 'projects/café']);
		expect(await queue.editableFolders(t.db, 'bea@example.com')).toEqual([]);
		expect(await queue.editableFolders(t.db, 'nobody@example.com')).toEqual([]);
		await repo.setEditableFolders(t.db, ana, []);
		const [row] = await t.db.select().from(users).where(eq(users.id, ana));
		expect(row.editableFolders).toBeNull();
	});

	it('are none when what is stored is not a list of names', async () => {
		for (const stored of ['', 'holidays', '{"a":1}', '[1]', 'null']) {
			await t.db.update(users).set({ editableFolders: stored }).where(eq(users.id, ana));
			expect(await queue.editableFolders(t.db, OWNER)).toEqual([]);
		}
	});
});

describe('the list', () => {
	it('offers old texts to the owner, and no one else', async () => {
		const old = await text(ana, 'approved', new Date('2026-12-01'));
		expect(await recs.list(t.db, ana)).toEqual([]);
		expect(await recs.list(t.db, ana, true)).toMatchObject([{ id: old, notesState: null }]);
	});

	it('counts and names the notes', async () => {
		await written(await text());
		expect(await recs.list(t.db, ana, true)).toMatchObject([
			{ notesState: 'done', noteCount: 2, noteTitle: 'one.md' }
		]);
	});
});

describe('what is shown', () => {
	it('has no unfinished job for someone without the vault', async () => {
		const id = await text();
		await repo.createNotes(t.db, ana, id, null);
		const found = await repo.getNotes(t.db, ana, id);
		expect(notesView(found, false, null)).toEqual({ owner: false, state: null });
		expect(notesView(null, true, null)).toEqual({ owner: true, state: null });
		expect(notesView(found, true, null)).toMatchObject({ state: 'queued', unanswered: false });
		found!.job.updatedAt = new Date(Date.now() - 10 * 60_000);
		expect(notesView(found, true, null)).toMatchObject({ unanswered: true });
	});

	it('reads title, tags, links and text from the note', () => {
		const note = parseNote(
			'---\ndate: 2026-12-25\ntags:\n  - inbox\n  - "topic/home"\nstatus: x\n---\n\n# Suelo: junta\n\nVer [[projects/kitchen|la cocina]] y **[[nuria#Tel]]**.\n\n### Pasos\n\n- [ ] llamar\n- medir\n\n## 🔗 Related\n\n- [[nuria]]\n- [[Kitchen]]\n- [[terrace plants]]\n',
			'floor.md'
		);
		expect(note).toEqual({
			title: 'Suelo: junta',
			tags: ['inbox', 'topic/home'],
			links: ['la cocina', 'nuria', 'terrace plants'],
			text: 'Ver la cocina y nuria.\n\nPasos\n\n☐ llamar\n• medir'
		});
		expect(parseNote('---\ntags: [a, "#b"]\n---\njust text', 'some-file.md')).toMatchObject({
			title: 'some-file',
			tags: ['a', 'b'],
			text: 'just text'
		});
		expect(obsidianLink('My Vault', 'projects/my kitchen', 'a-b.md')).toBe(
			'obsidian://open?vault=My%20Vault&file=projects%2Fmy%20kitchen%2Fa-b'
		);
	});

	it('knows one owner and real time zones', () => {
		expect(parseVaultOwner(' Ana@Example.com')).toBe(OWNER);
		expect(parseVaultOwner(' ')).toBeNull();
		expect(() => parseVaultOwner('a@example.com, b@example.com')).toThrow();
		expect(validTimezone('Europe/Madrid')).toBe('Europe/Madrid');
		for (const bad of ['Nowhere/At_All', '', null, 7]) expect(validTimezone(bad)).toBeNull();
	});
});

describe('the upgrade from v0.2.0', () => {
	it('keeps every text and queues none of them', async () => {
		const folder = mkdtempSync(path.join(tmpdir(), 'sb-v020-'));
		const old = await createTestDb({ migrate: false });
		try {
			cpSync(migrationsFolder(), folder, { recursive: true });
			const file = path.join(folder, 'meta/_journal.json');
			const { entries } = JSON.parse(readFileSync(file, 'utf8'));
			writeFileSync(file, JSON.stringify({ entries: entries.slice(0, 6) }));
			await runMigrations(old.url, folder);
			await old.pool.query(
				`INSERT INTO users (id, email, google_sub, status, created_at)
				 VALUES (1, '${OWNER}', 'x', 'approved', NOW())`
			);
			for (const state of ['uploaded', 'review', 'approved', 'failed', 'discarded']) {
				await old.pool.query(
					`INSERT INTO recordings (id, user_id, client_id, state, transcript, recorded_at,
					 created_at, updated_at) VALUES (UUID(), 1, UUID(), ?, 'texto', NOW(), NOW(), NOW())`,
					[state]
				);
			}
			const rows = () => old.pool.query('SELECT * FROM recordings ORDER BY id').then(([r]) => r);
			const before = await rows();
			await runMigrations(old.url);
			// newer columns may be added; every old value stays
			const after = (await rows()) as object[];
			expect(after).toHaveLength(5);
			expect(after).toMatchObject(before as object[]);
			expect(await old.db.select().from(noteJobs)).toEqual([]);
			expect(await queue.claim(old.db, OWNER)).toBeNull();
		} finally {
			await old.drop();
			rmSync(folder, { recursive: true, force: true });
		}
	}, 60_000);

	it('from the first notes on: their names stay taken', async () => {
		const folder = mkdtempSync(path.join(tmpdir(), 'sb-names-'));
		const old = await createTestDb({ migrate: false });
		try {
			cpSync(migrationsFolder(), folder, { recursive: true });
			const file = path.join(folder, 'meta/_journal.json');
			const { entries } = JSON.parse(readFileSync(file, 'utf8'));
			writeFileSync(file, JSON.stringify({ entries: entries.slice(0, 9) }));
			await runMigrations(old.url, folder);
			for (const statement of [
				`INSERT INTO users (id, email, google_sub, status, created_at)
				 VALUES (1, '${OWNER}', 'x', 'approved', NOW())`,
				`INSERT INTO recordings (id, user_id, client_id, state, recorded_at, created_at, updated_at)
				 VALUES ('r', 1, 'c', 'approved', NOW(), NOW(), NOW())`,
				`INSERT INTO note_jobs (recording_id, state, requested_at, updated_at)
				 VALUES ('r', 'done', NOW(), NOW())`,
				`INSERT INTO notes (id, recording_id, position, file, title, content, sha256, created_at)
				 VALUES ('n1', 'r', 0, 'floor.md', '', '', '', NOW()), ('n2', 'r', 1, 'Floor.md', '', '', '', NOW())`
			]) {
				await old.pool.query(statement);
			}
			await runMigrations(old.url);
			expect(await queue.takeName(old.db, 'n3', 'floor.md')).toBe(false);
			expect(await queue.takeName(old.db, 'n1', 'floor.md')).toBe(true);
			expect(await queue.takeName(old.db, 'n3', 'grout.md')).toBe(true);
		} finally {
			await old.drop();
			rmSync(folder, { recursive: true, force: true });
		}
	}, 60_000);
});
