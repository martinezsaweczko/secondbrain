/** The queue, the files and what a person may do with a recording, against a real MySQL. */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_PENDING, MAX_TRANSCRIPT } from '../../recording.ts';
import { recordings, users } from '../db/schema.ts';
import { createTestDb, type TestDb } from '../db/test-db.ts';
import { askInstead } from '../questions/repo.ts';
import { heard, startFakeWhisper, type FakeWhisper } from './fake-whisper.ts';
import { audioPath, receive, removeAudio, sniff, sweepOrphans } from './files.ts';
import * as queue from './queue.ts';
import * as repo from './repo.ts';
import { healthy, MAX_REPLY_BYTES, timeoutMs } from './whisper.ts';
import { run, work } from './worker.ts';

// long enough, and odd enough, that its time limit is not a round number
const WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(200_003, 7)]);
const MP4 = Buffer.concat([Buffer.from('\0\0\0\x20ftypisom', 'latin1'), Buffer.alloc(200, 7)]);

let t: TestDb;
let dir: string;
let whisper: FakeWhisper;
let ana: number;
let bea: number;

beforeAll(async () => {
	t = await createTestDb();
	whisper = await startFakeWhisper();
}, 60_000);
afterAll(async () => {
	await whisper.close();
	await t.drop();
});
beforeEach(async () => {
	dir = await mkdtemp(path.join(tmpdir(), 'sb-rec-'));
	whisper.reply = heard('hola');
	whisper.up = true;
	whisper.requests = [];
	whisper.models = [];
	whisper.knowsModels = true;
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
afterEach(() => rm(dir, { recursive: true, force: true }));

const body = (bytes: Buffer) => new Blob([new Uint8Array(bytes)]).stream();
const upload = (userId: number, clientId: string = randomUUID(), bytes = WEBM) =>
	repo.store(t.db, dir, userId, {
		clientId,
		seconds: 12,
		levels: '0123',
		recordedAt: new Date(),
		body: body(bytes)
	});
const row = async (id: string) =>
	(await t.db.select().from(recordings).where(eq(recordings.id, id)))[0];
const files = async (userId: number) => readdir(path.join(dir, String(userId))).catch(() => []);
const hasAudio = async (id: string) => {
	const r = await row(id);
	return !!r.audioFile && existsSync(audioPath(dir, r.audioFile));
};
/** As if the lease, or a retry delay, had run out. */
const timePasses = (id: string) =>
	t.db
		.update(recordings)
		.set({ leaseUntil: sql`TIMESTAMPADD(SECOND, -1, UTC_TIMESTAMP(3))` })
		.where(eq(recordings.id, id));
const reviewed = async (userId = ana) => {
	const id = await upload(userId);
	await queue.complete(t.db, (await queue.claim(t.db))!, {
		text: 'lo que dije',
		language: 'es',
		seconds: 12
	});
	return id;
};
const options = (extra: object = {}) => ({
	db: t.db,
	recordingsDir: dir,
	whisperUrl: whisper.url,
	signal: new AbortController().signal,
	...extra
});

describe('upload', () => {
	it('stores the file under the user, with a name that is not theirs, and queues it', async () => {
		const clientId = randomUUID();
		const id = await upload(ana, clientId, MP4);
		expect(await row(id)).toMatchObject({
			userId: ana,
			state: 'uploaded',
			levels: '0123',
			seconds: 12
		});
		const { audioFile } = await row(id);
		expect(audioFile).toMatch(new RegExp(`^${ana}/[0-9a-f-]{36}\\.m4a$`));
		expect(audioFile).not.toContain(clientId);
		expect(await files(ana)).toEqual([path.basename(audioFile!)]);
	});

	it('makes one recording of the same upload sent again, or twice at once', async () => {
		const clientId = randomUUID();
		const ids = await Promise.all([upload(ana, clientId), upload(ana, clientId)]);
		ids.push(await upload(ana, clientId));
		expect(new Set(ids).size).toBe(1);
		expect(await t.db.select().from(recordings)).toHaveLength(1);
		expect(await files(ana)).toHaveLength(1);
		expect(await hasAudio(ids[0])).toBe(true);
	});

	it('takes uploads of eight people at once, each sent twice', async () => {
		await t.db.insert(users).values(
			Array.from({ length: 8 }, (_, i) => ({
				email: `p${i}@example.com`,
				googleSub: `p${i}`,
				status: 'approved' as const,
				createdAt: new Date()
			}))
		);
		const people = (await t.db.select().from(users)).filter((u) => ![ana, bea].includes(u.id));
		for (let round = 0; round < 5; round++) {
			await t.db.delete(recordings);
			const sent = people.flatMap((u) => {
				const clientId = randomUUID();
				return [upload(u.id, clientId), upload(u.id, clientId)];
			});
			const failed = (await Promise.allSettled(sent)).filter((r) => r.status === 'rejected');
			expect(failed).toEqual([]);
			expect(await t.db.select().from(recordings)).toHaveLength(8);
		}
	});

	it('keeps two people who send the same id apart', async () => {
		const clientId = randomUUID();
		expect(await upload(ana, clientId)).not.toBe(await upload(bea, clientId));
	});

	it('does not bring back what was saved or discarded', async () => {
		for (const decide of [
			(id: string) => repo.approve(t.db, dir, ana, id, 'text'),
			(id: string) => repo.discard(t.db, dir, ana, id)
		]) {
			const clientId = randomUUID();
			const id = await upload(ana, clientId);
			await queue.complete(t.db, (await queue.claim(t.db))!, {
				text: 'x',
				language: null,
				seconds: 1
			});
			expect(await decide(id)).toBe('ok');
			expect(await upload(ana, clientId)).toBe(id);
			expect(await files(ana)).toEqual([]);
		}
	});

	it.each([
		['too-large', Buffer.concat([WEBM, Buffer.alloc(25 * 1024 * 1024)])],
		['empty', Buffer.alloc(0)],
		['type', Buffer.from('<html>this says it is audio</html>')]
	])('refuses a body that is %s and leaves nothing', async (reason, bytes) => {
		await expect(upload(ana, randomUUID(), bytes)).rejects.toMatchObject({ reason });
		expect(await files(ana)).toEqual([]);
		expect(await t.db.select().from(recordings)).toEqual([]);
	});

	it('leaves nothing when the connection drops half way', async () => {
		const broken = new ReadableStream<Uint8Array>({
			start(c) {
				c.enqueue(new Uint8Array(WEBM));
				setTimeout(() => c.error(new Error('gone')), 20);
			}
		});
		await expect(
			repo.store(t.db, dir, ana, {
				clientId: randomUUID(),
				seconds: 1,
				levels: '',
				recordedAt: new Date(),
				body: broken
			})
		).rejects.toThrow();
		expect(await files(ana)).toEqual([]);
		expect(await t.db.select().from(recordings)).toEqual([]);
	});

	it('knows audio by its first bytes and takes no other path', () => {
		expect([sniff(WEBM), sniff(MP4), sniff(Buffer.from('RIFF0000WAVEfmt '))]).toEqual([
			'webm',
			'm4a',
			null
		]);
		for (const bad of ['../etc/passwd', '1/../../x.webm', `/tmp/${randomUUID()}.webm`]) {
			expect(() => audioPath(dir, bad)).toThrow();
		}
	});
});

describe('one person and another', () => {
	it('shows and changes only one’s own', async () => {
		const id = await reviewed(ana);
		expect(await repo.get(t.db, bea, id)).toBeNull();
		expect(await repo.list(t.db, bea)).toEqual([]);
		expect(await repo.knownClientIds(t.db, bea)).toEqual([]);
		expect(await repo.approve(t.db, dir, bea, id, 'mine now')).toBe('missing');
		expect(await repo.discard(t.db, dir, bea, id)).toBe('missing');
		await t.db.update(recordings).set({ state: 'failed' }).where(eq(recordings.id, id));
		expect(await repo.retry(t.db, bea, id)).toBe('missing');
		expect(await row(id)).toMatchObject({ state: 'failed', transcript: 'lo que dije' });
		expect(await hasAudio(id)).toBe(true);
		expect(await repo.get(t.db, ana, id)).toMatchObject({ id });
	});
});

describe('queue', () => {
	it('gives one job to one of two workers, and two jobs to two', async () => {
		const id = await upload(ana);
		const [a, b] = await Promise.all([queue.claim(t.db), queue.claim(t.db)]);
		expect([a, b].filter(Boolean)).toHaveLength(1);
		expect(await row(id)).toMatchObject({ state: 'transcribing', attempts: 1 });

		await upload(ana);
		await upload(bea);
		const two = await Promise.all([queue.claim(t.db), queue.claim(t.db)]);
		expect(new Set(two.map((j) => j!.id)).size).toBe(2);
	});

	it('takes over a dead worker’s job, and ignores what that worker says later', async () => {
		const id = await upload(ana);
		const dead = (await queue.claim(t.db))!;
		expect(await queue.claim(t.db)).toBeNull();
		await timePasses(id);

		// expired and not yet taken over: already too late
		expect(await queue.complete(t.db, dead, { text: 'old', language: null, seconds: 1 })).toBe(
			false
		);
		expect(await queue.renew(t.db, dead)).toBe(false);

		const next = (await queue.claim(t.db))!;
		expect(next).toMatchObject({ id, attempts: 2 });
		await queue.fail(t.db, dead, 'error', true);
		await queue.release(t.db, dead);
		expect(await queue.complete(t.db, dead, { text: 'old', language: null, seconds: 1 })).toBe(
			false
		);
		expect(await row(id)).toMatchObject({ state: 'transcribing', transcript: null });
		expect(await queue.complete(t.db, next, { text: 'new', language: 'en', seconds: 3 })).toBe(
			true
		);
		expect(await row(id)).toMatchObject({ state: 'review', transcript: 'new', token: null });
	});

	it('never claims what waits for review, is saved or is discarded', async () => {
		const id = await reviewed();
		expect(await queue.claim(t.db)).toBeNull();
		await repo.approve(t.db, dir, ana, id, 'x');
		await repo.discard(t.db, dir, ana, await upload(ana));
		expect(await queue.claim(t.db)).toBeNull();
	});

	it('waits between attempts and gives up after three', async () => {
		const id = await upload(ana);
		for (let attempt = 1; attempt <= queue.MAX_ATTEMPTS; attempt++) {
			const job = (await queue.claim(t.db))!;
			await queue.fail(t.db, job, 'error');
			if (attempt < queue.MAX_ATTEMPTS) {
				expect(await queue.claim(t.db)).toBeNull();
				await timePasses(id);
			}
		}
		expect(await row(id)).toMatchObject({ state: 'failed', errorCode: 'error', attempts: 3 });
		expect(await hasAudio(id)).toBe(true);
		expect(await repo.retry(t.db, ana, id)).toBe('ok');
		expect(await queue.claim(t.db)).toMatchObject({ id, attempts: 1 });
	});

	it('closes a job whose worker died on every attempt', async () => {
		const id = await upload(ana);
		for (let i = 0; i < queue.MAX_ATTEMPTS; i++) {
			await queue.claim(t.db);
			await queue.closeExhausted(t.db);
			expect((await row(id)).state).toBe('transcribing');
			await timePasses(id);
		}
		expect(await queue.claim(t.db)).toBeNull();
		await queue.closeExhausted(t.db);
		expect(await row(id)).toMatchObject({ state: 'failed', errorCode: 'stopped' });
	});

	it('does not count an attempt that was given back', async () => {
		const id = await upload(ana);
		await queue.release(t.db, (await queue.claim(t.db))!);
		expect(await row(id)).toMatchObject({ state: 'uploaded', attempts: 0 });
	});
});

describe('saving and deleting', () => {
	it('keeps the text, then deletes the audio', async () => {
		const id = await reviewed();
		expect(await repo.approve(t.db, dir, ana, id, 'corrected')).toBe('ok');
		expect(await row(id)).toMatchObject({
			state: 'approved',
			transcript: 'corrected',
			audioFile: null,
			levels: null
		});
		expect(await files(ana)).toEqual([]);
		// pressed twice: the first text stays
		expect(await repo.approve(t.db, dir, ana, id, 'other')).toBe('ok');
		expect((await row(id)).transcript).toBe('corrected');
		expect(await repo.discard(t.db, dir, ana, id)).toBe('state');
	});

	it('loses no text in a crash before the audio is gone, and cleans up later', async () => {
		const kept = await reviewed(); // waits for review: must survive the clean-up
		const id = await reviewed();
		let stored: unknown;
		const crash = async () => {
			// what the database holds at the moment the process would die
			stored ??= await row(id);
			throw new Error('crash');
		};
		expect(await repo.approve(t.db, dir, ana, id, 'corrected', crash)).toBe('ok');
		expect(stored).toMatchObject({ state: 'approved', transcript: 'corrected' });
		expect(await hasAudio(id)).toBe(true);

		await queue.cleanUp(t.db, dir);
		expect(await row(id)).toMatchObject({ transcript: 'corrected', audioFile: null });
		expect(await files(ana)).toHaveLength(1);
		expect(await hasAudio(kept)).toBe(true);
	});

	it('discards text and audio, also after a crash', async () => {
		const id = await reviewed();
		await repo.discard(t.db, dir, ana, id, async () => {
			throw new Error('crash');
		});
		expect(await row(id)).toMatchObject({ state: 'discarded', transcript: null });
		expect(await repo.get(t.db, ana, id)).toBeNull();
		await queue.cleanUp(t.db, dir);
		expect(await files(ana)).toEqual([]);
	});

	it('removes half uploads once they are old, and nothing else', async () => {
		const id = await upload(ana);
		const folder = path.join(dir, String(ana));
		await writeFile(path.join(folder, 'old.part'), 'x');
		await writeFile(path.join(folder, 'new.part'), 'x');
		const yesterday = new Date(Date.now() - 86_400_000);
		await utimes(path.join(folder, 'old.part'), yesterday, yesterday);
		await utimes(audioPath(dir, (await row(id)).audioFile!), yesterday, yesterday);
		await queue.cleanUp(t.db, dir);
		expect((await files(ana)).sort()).toEqual(
			[path.basename((await row(id)).audioFile!), 'new.part'].sort()
		);
		await removeAudio(dir, `${ana}/${randomUUID()}.webm`); // already gone is fine
	});
});

describe('transcriber', () => {
	const once_ = async (extra?: object) => {
		const job = (await queue.claim(t.db))!;
		await run(job, options(extra));
		return row(job.id);
	};

	it('sends the audio and puts the text up for review', async () => {
		await upload(ana);
		const done = await once_();
		expect(done).toMatchObject({ state: 'review', transcript: 'hola', language: 'es' });
		expect(whisper.requests[0].includes(WEBM)).toBe(true);
	});

	it('puts silence up for review and says so', async () => {
		await upload(ana);
		whisper.reply = heard('  ');
		expect(await once_()).toMatchObject({
			state: 'review',
			transcript: '',
			errorCode: 'no-speech'
		});
	});

	it.each([
		[400, 'failed', 'rejected', 1],
		[413, 'failed', 'rejected', 1],
		[500, 'uploaded', 'error', 1],
		[503, 'uploaded', 'waiting', 0]
	])('handles an answer of %i', async (status, state, errorCode, attempts) => {
		await upload(ana);
		whisper.reply = { status };
		expect(await once_()).toMatchObject({ state, errorCode, attempts });
	});

	it('fails an attempt whose audio is not there', async () => {
		const id = await upload(ana);
		await removeAudio(dir, (await row(id)).audioFile!);
		expect(await once_()).toMatchObject({ state: 'uploaded', errorCode: 'missing' });
	});

	it('takes nothing while Whisper is down, and catches up when it is back', async () => {
		const stop = new AbortController();
		const id = await upload(ana);
		whisper.up = false;
		const working = work(options({ signal: stop.signal, idleMs: 20 }));
		await expect.poll(async () => (await row(id)).errorCode, { timeout: 10_000 }).toBe('waiting');
		expect(await row(id)).toMatchObject({ state: 'uploaded', attempts: 0 });
		whisper.up = true;
		await expect.poll(async () => (await row(id)).state, { timeout: 10_000 }).toBe('review');
		stop.abort();
		await working;
		expect(await healthy('http://127.0.0.1:9')).toBe(false);
	});

	it('waits before asking a busy Whisper again, however much is queued', async () => {
		const stop = new AbortController();
		await upload(ana);
		await upload(ana);
		await upload(bea);
		whisper.reply = { status: 503 };
		const working = work(options({ signal: stop.signal, idleMs: 30_000 }));
		await expect.poll(() => whisper.requests.length, { timeout: 10_000 }).toBe(1);
		await new Promise((done) => setTimeout(done, 500));
		stop.abort();
		await working;
		expect(whisper.requests).toHaveLength(1);
	});

	it('passes on to another person when one job is turned away', async () => {
		const first = await upload(ana);
		await upload(ana);
		const other = await upload(bea);
		whisper.reply = { status: 503 };
		expect(await once_()).toMatchObject({ id: first, attempts: 0 });
		expect((await queue.claim(t.db))!.id).toBe(other);
	});

	it('gives the job back when told to stop', async () => {
		const stop = new AbortController();
		const id = await upload(ana);
		whisper.reply = 'hang';
		const job = (await queue.claim(t.db))!;
		const running = run(job, options({ signal: stop.signal }));
		await expect.poll(() => whisper.requests.length, { timeout: 10_000 }).toBe(1);
		stop.abort();
		await running;
		expect(await row(id)).toMatchObject({ state: 'uploaded', attempts: 0, token: null });
	});

	it('keeps its lease while working, and drops a job that was discarded', async () => {
		const id = await upload(ana);
		whisper.reply = 'hang';
		const job = (await queue.claim(t.db, 4))!;
		const first = (await row(id)).leaseUntil!;
		const running = run(job, options({ leaseSeconds: 4 }));
		// until the lease as first given has run out
		const outlived = async () => {
			const [rows] = (await t.db.execute(
				sql`select UTC_TIMESTAMP(3) > ${first} as past`
			)) as unknown as [{ past: number }[]];
			return Number(rows[0].past);
		};
		await expect.poll(outlived, { timeout: 20_000, interval: 200 }).toBe(1);
		expect(await queue.claim(t.db)).toBeNull();
		await repo.discard(t.db, dir, ana, id);
		await running;
		expect(await row(id)).toMatchObject({ state: 'discarded', transcript: null });
	}, 40_000);

	it('allows a long recording a long time, whatever the phone said', () => {
		const hour = 3600;
		expect(timeoutMs(60, 0, hour)).toBeGreaterThanOrEqual(10 * 60_000);
		expect(timeoutMs(hour, 0, hour)).toBeGreaterThanOrEqual(hour * 2 * 1000);
		// a minute at 48 kbit/s said to be a second long: the size says otherwise
		expect(timeoutMs(1, 360_000, hour)).toBeGreaterThanOrEqual(300_000 + 6000 * 60);
		expect(timeoutMs(0, 25 * 1024 * 1024, hour)).toBeGreaterThan(2 * hour * 1000);
		// said to be a day long: never more than the longest recording needs
		expect(timeoutMs(86_400, 0, 600)).toBe(300_000 + 6000 * 600);
		expect(Number.isInteger(timeoutMs(0, 3_000_001, hour))).toBe(true);
	});

	it('does not try again with a recording Whisper calls too long', async () => {
		await upload(ana);
		whisper.reply = { status: 400, body: { detail: { code: 'too_long' } } };
		expect(await once_()).toMatchObject({ state: 'failed', errorCode: 'too-long', attempts: 1 });
	});

	it('stops reading a reply that is too large to be a transcript', async () => {
		await upload(ana);
		whisper.reply = heard('a'.repeat(MAX_REPLY_BYTES));
		expect(await once_()).toMatchObject({
			state: 'uploaded',
			errorCode: 'error',
			transcript: null
		});
	});

	it('cuts a transcript too long to be saved, and says so', async () => {
		await upload(ana);
		whisper.reply = heard('a'.repeat(MAX_TRANSCRIPT + 5));
		const done = await once_();
		expect(done).toMatchObject({ state: 'review', errorCode: 'cut' });
		expect(done.transcript).toHaveLength(MAX_TRANSCRIPT);
	});

	it('runs as a process: answers /healthz and stops cleanly on SIGTERM', async () => {
		const id = await upload(ana);
		whisper.reply = 'hang';
		const port = await new Promise<number>((done) => {
			const probe = net.createServer().listen(0, '127.0.0.1', () => {
				const { port } = probe.address() as net.AddressInfo;
				probe.close(() => done(port));
			});
		});
		const child = spawn(process.execPath, ['server/transcriber.js'], {
			env: {
				PATH: process.env.PATH,
				DATABASE_URL: t.url,
				RECORDINGS_DIR: dir,
				WHISPER_URL: whisper.url,
				PORT: String(port)
			},
			stdio: 'pipe'
		});
		let output = '';
		child.stdout.on('data', (c) => (output += c));
		child.stderr.on('data', (c) => (output += c));
		try {
			await expect.poll(() => whisper.requests.length, { timeout: 10_000 }).toBe(1);
			expect((await fetch(`http://127.0.0.1:${port}/healthz`)).status).toBe(200);
			const exit = once(child, 'exit');
			child.kill('SIGTERM');
			expect((await exit)[0]).toBe(0);
		} finally {
			child.kill('SIGKILL');
		}
		expect(await row(id)).toMatchObject({ state: 'uploaded', attempts: 0 });
		expect(output).not.toContain('Warning');
	}, 20_000);
});

/** A body that arrives only when told to. */
function held(bytes = WEBM) {
	let finish = () => {};
	const body = new ReadableStream<Uint8Array>({
		start(c) {
			c.enqueue(new Uint8Array(bytes));
			finish = () => c.close();
		}
	});
	return { body, finish };
}
const send = (userId: number, clientId: string, body: ReadableStream<Uint8Array>, db = t.db) =>
	repo.store(db, dir, userId, { clientId, seconds: 1, levels: '', recordedAt: new Date(), body });
/** The upload is on disk, so it has passed its first look at the database. */
const arriving = (userId: number) =>
	expect
		.poll(async () => (await files(userId)).filter((f) => f.endsWith('.part')).length, {
			timeout: 10_000
		})
		.toBe(1);
const age = async (file: string, hours: number) => {
	const then = new Date(Date.now() - hours * 3600_000);
	await utimes(path.join(dir, file), then, then);
};
/** The test database, with some of what it does replaced. */
const faulty = (parts: object) =>
	new Proxy(t.db, {
		get: (db, key) => (key in parts ? parts[key as keyof typeof parts] : Reflect.get(db, key, db))
	});
const lost = () =>
	Object.assign(new Error('connection lost'), { code: 'PROTOCOL_CONNECTION_LOST' });

describe('no audio is left behind', () => {
	it.each(['approve', 'discard'] as const)(
		'a second copy that arrives during %s removes its own file',
		async (decision) => {
			const clientId = randomUUID();
			const slow = held();
			const second = send(ana, clientId, slow.body);
			await arriving(ana);
			const id = await upload(ana, clientId);
			await queue.complete(t.db, (await queue.claim(t.db))!, {
				text: 'x',
				language: null,
				seconds: 1
			});
			// after the recording's own file is gone, before its row says so
			const during: typeof removeAudio = async (d, file) => {
				await removeAudio(d, file);
				slow.finish();
				expect(await second).toBe(id);
			};
			const done =
				decision === 'approve'
					? repo.approve(t.db, dir, ana, id, 'text', during)
					: repo.discard(t.db, dir, ana, id, during);
			expect(await done).toBe('ok');
			expect(await files(ana)).toEqual([]);
		}
	);

	it('removes the file at once when the database refuses the row', async () => {
		await t.db.execute(
			sql.raw(`CREATE TRIGGER refuse BEFORE INSERT ON recordings FOR EACH ROW
				SIGNAL SQLSTATE '45000'`)
		);
		try {
			await expect(upload(ana)).rejects.toThrow();
			expect(await files(ana)).toEqual([]);
		} finally {
			await t.db.execute(sql.raw('DROP TRIGGER refuse'));
		}
	});

	it('keeps the recording when only the answer to the commit is lost', async () => {
		const db = faulty({
			transaction: async (run: Parameters<typeof t.db.transaction>[0]) => {
				await t.db.transaction(run);
				throw lost();
			}
		});
		const id = await send(ana, randomUUID(), body(WEBM), db);
		expect(await hasAudio(id)).toBe(true);
	});

	it.each(['the row cannot be read back', 'the commit may still land'])(
		'leaves the file to the sweep when %s',
		async (why) => {
			let reads = 0;
			const db = faulty({
				transaction: (run: Parameters<typeof t.db.transaction>[0]) =>
					t.db.transaction(async (tx) => {
						await run(tx);
						throw lost();
					}),
				...(why === 'the row cannot be read back' && {
					select: (...args: []) => {
						if (++reads > 1) throw lost();
						return t.db.select(...args);
					}
				})
			});
			await expect(send(ana, randomUUID(), body(WEBM), db)).rejects.toThrow('connection lost');
			const [left] = await files(ana);
			expect(left).toMatch(/\.webm$/);
			// as much claimed audio as unclaimed, so the database is evidently the right one
			const other = await upload(bea);
			await age((await row(other)).audioFile!, 25);

			await queue.cleanUp(t.db, dir);
			expect(await files(ana)).toEqual([left]); // young: its row could still be on its way
			await age(`${ana}/${left}`, 23);
			await queue.cleanUp(t.db, dir);
			expect(await files(ana)).toEqual([left]); // a day, to notice a wrong database
			await age(`${ana}/${left}`, 25);
			await queue.cleanUp(t.db, dir);
			expect(await files(ana)).toEqual([]);
		}
	);

	it('sweeps only old files that no row points to', async () => {
		const used = await upload(ana);
		const folder = path.join(dir, String(ana));
		// as stored before file names were random per attempt
		const earlier = await upload(ana);
		const oldName = `${ana}/${(await row(earlier)).clientId}.webm`;
		await rename(audioPath(dir, (await row(earlier)).audioFile!), audioPath(dir, oldName));
		await t.db.update(recordings).set({ audioFile: oldName }).where(eq(recordings.id, earlier));
		const orphan = `${randomUUID()}.webm`;
		const young = `${randomUUID()}.m4a`;
		for (const name of [orphan, young, 'notes.txt']) await writeFile(path.join(folder, name), 'x');
		for (const name of await files(ana)) if (name !== young) await age(`${ana}/${name}`, 25);

		const before = (await files(ana)).sort();
		await expect(
			sweepOrphans(dir, queue.ORPHAN_AGE_MS, async () => {
				throw lost();
			})
		).rejects.toThrow();
		expect((await files(ana)).sort()).toEqual(before);

		await queue.cleanUp(t.db, dir);
		expect((await files(ana)).sort()).toEqual(before.filter((name) => name !== orphan));
		expect(await trashed(ana)).toEqual([orphan]);
		expect(await hasAudio(used)).toBe(true);
		expect(await hasAudio(earlier)).toBe(true);
	});

	const trashed = async (userId: number) =>
		readdir(path.join(dir, '.trash', String(userId))).catch(() => []);
	const stray = async (hours: number) => {
		const name = `${ana}/${randomUUID()}.webm`;
		await mkdir(path.join(dir, String(ana)), { recursive: true });
		await writeFile(path.join(dir, name), 'x');
		await age(name, hours);
		return name;
	};
	const claimed = async () => {
		const id = await upload(bea);
		await age((await row(id)).audioFile!, 25);
		return id;
	};

	it('deletes from the trash 7 days after the move, however old the file was', async () => {
		await claimed();
		const name = await stray(24 * 365);
		await queue.cleanUp(t.db, dir);
		await queue.cleanUp(t.db, dir);
		expect(existsSync(path.join(dir, '.trash', name))).toBe(true);
		await age(`.trash/${name}`, 24 * 7 - 1);
		await queue.cleanUp(t.db, dir);
		expect(existsSync(path.join(dir, '.trash', name))).toBe(true);
		await age(`.trash/${name}`, 24 * 7 + 1);
		await queue.cleanUp(t.db, dir);
		expect(existsSync(path.join(dir, '.trash', name))).toBe(false);
		expect(existsSync(path.join(dir, name))).toBe(false);
	});

	it('puts a file back when its recording turns up, even after 7 days', async () => {
		const id = await upload(ana);
		const { audioFile } = await row(id);
		await claimed();
		await age(audioFile!, 25);
		await t.db.update(recordings).set({ audioFile: null }).where(eq(recordings.id, id));
		await queue.cleanUp(t.db, dir);
		expect(await files(ana)).toEqual([]);
		await age(`.trash/${audioFile}`, 24 * 8);
		await t.db.update(recordings).set({ audioFile }).where(eq(recordings.id, id));
		await queue.cleanUp(t.db, dir);
		expect(await hasAudio(id)).toBe(true);
		expect(await trashed(ana)).toEqual([]);
	});

	it.each([1, 3])('moves nothing when the database knows none of %i old files', async (n) => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const names = [];
		for (let i = 0; i < n; i++) names.push(await stray(24 * 30));
		await queue.cleanUp(t.db, dir);
		for (const name of names) expect(existsSync(path.join(dir, name))).toBe(true);
		expect(await trashed(ana)).toEqual([]);
		expect(warn.mock.calls.join()).toContain(`${n} of ${n}`);
		expect(warn.mock.calls.join()).not.toContain(names[0].slice(-41));
		warn.mockRestore();
	});

	it('moves nothing when most old files are unclaimed', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		await claimed();
		await stray(25);
		await stray(25);
		await queue.cleanUp(t.db, dir);
		expect(await files(ana)).toHaveLength(2);
		vi.restoreAllMocks();
	});

	it('counts a file’s age from when it got its name', async () => {
		const pending = await receive(dir, ana, body(WEBM), 1_000_000);
		const [part] = await files(ana);
		await age(`${ana}/${part}`, 2);
		await pending.keep();
		const info = await stat(audioPath(dir, pending.file));
		expect(Date.now() - info.mtimeMs).toBeLessThan(60_000);
	});
});

describe('speech models', () => {
	const setting = (userId: number, speechModel: string) =>
		t.db.update(users).set({ speechModel }).where(eq(users.id, userId));
	/** One turn of the transcriber. */
	const turn = async () => {
		const job = (await queue.claim(t.db))!;
		await run(job, options());
		return row(job.id);
	};
	const shown = async (id: string, text?: string) => {
		const r = await row(id);
		return { text: text ?? r.transcript ?? '', version: +r.updatedAt };
	};
	const again = async (id: string, text?: string) =>
		repo.transcribeAgain(t.db, ana, id, await shown(id, text));
	const swap = async (id: string, text?: string) =>
		repo.swapTexts(t.db, ana, id, await shown(id, text));
	/** Transcribed by Whisper as "hola", waiting for review. */
	const first = async () => {
		const id = await upload(ana);
		await turn();
		whisper.models = [];
		return id;
	};
	/** What the review shows once there are two texts. */
	const both = async () => {
		const id = await first();
		await again(id, 'hola, corrected');
		whisper.reply = heard('ola');
		await turn();
		return id;
	};
	const restored = {
		state: 'review',
		transcript: 'hola, corrected',
		heardBy: 'whisper',
		previousTranscript: null,
		previousBy: null,
		wantedModel: null,
		token: null,
		leaseUntil: null
	};

	it('uses the one each person chose, and keeps which one it was', async () => {
		await upload(ana);
		expect(await turn()).toMatchObject({ heardBy: 'whisper', language: 'es' });
		await setting(ana, 'parakeet');
		await upload(ana);
		expect(await turn()).toMatchObject({ heardBy: 'parakeet', language: null });
		await upload(bea);
		await turn();
		// from a version that knew more models
		await setting(bea, 'next');
		await upload(bea);
		await turn();
		expect(whisper.models).toEqual(['whisper', 'parakeet', 'whisper', 'whisper']);
	});

	it('applies to spoken questions too', async () => {
		await setting(ana, 'parakeet');
		const id = await upload(ana);
		await t.db.update(recordings).set({ purpose: 'question' }).where(eq(recordings.id, id));
		expect(await turn()).toMatchObject({ state: 'discarded', heardBy: 'parakeet' });
		expect(whisper.models).toEqual(['parakeet']);
	});

	it('names none when the service does not say, or says something unknown', async () => {
		whisper.knowsModels = false;
		await setting(ana, 'parakeet');
		await upload(ana);
		expect(await turn()).toMatchObject({ state: 'review', transcript: 'hola', heardBy: null });
		await upload(ana);
		whisper.reply = { status: 200, body: { text: 'x', model: 'next' } };
		expect(await turn()).toMatchObject({ state: 'review', heardBy: null });
	});

	it('has the other one listen, and keeps the corrected text beside the new one', async () => {
		const id = await first();
		expect(await again(id, 'hola, corrected')).toBe('ok');
		expect(await row(id)).toMatchObject({
			state: 'uploaded',
			attempts: 0,
			errorCode: null,
			transcript: 'hola, corrected',
			previousTranscript: 'hola, corrected',
			previousBy: 'whisper',
			wantedModel: 'parakeet'
		});
		// the person's setting has no say in it
		await setting(ana, 'whisper');
		whisper.reply = heard('ola');
		expect(await turn()).toMatchObject({
			state: 'review',
			transcript: 'ola',
			heardBy: 'parakeet',
			previousTranscript: 'hola, corrected',
			previousBy: 'whisper',
			wantedModel: null,
			// said by Whisper; Parakeet does not tell
			language: 'es',
			errorCode: null
		});
		expect(whisper.models).toEqual(['parakeet']);
		// both have been heard now
		expect(await again(id)).toBe('state');
		expect(await hasAudio(id)).toBe(true);
	});

	it('goes from Parakeet to Whisper, and from an unnamed one to Parakeet', async () => {
		await setting(ana, 'parakeet');
		const id = await first();
		await again(id);
		expect((await row(id)).wantedModel).toBe('whisper');
		await turn();
		whisper.knowsModels = false;
		const old = await first();
		await again(old);
		expect((await row(old)).wantedModel).toBe('parakeet');
	});

	it('does it once when pressed twice, one after the other or at once', async () => {
		const id = await first();
		const page = await shown(id, 'hola, corrected');
		const press = () => repo.transcribeAgain(t.db, ana, id, page);
		expect(await Promise.all([press(), press()])).toEqual(['ok', 'ok']);
		expect(await press()).toBe('ok');
		expect(await row(id)).toMatchObject({ state: 'uploaded', previousTranscript: page.text });
		whisper.reply = heard('ola');
		await turn();
		// a tap that arrives only now does not bring the old text back over the new one
		await press();
		expect(await row(id)).toMatchObject({ state: 'review', transcript: 'ola' });
		expect(whisper.models).toEqual(['parakeet']);
	});

	it('is refused where it could lose something', async () => {
		const id = await first();
		const page = await shown(id);
		// someone else, an id that is none, and a page that shows an older text
		expect(await repo.transcribeAgain(t.db, bea, id, page)).toBe('missing');
		expect(await repo.transcribeAgain(t.db, ana, 'nonsense', page)).toBe('missing');
		const older = { ...page, version: page.version - 1 };
		expect(await repo.transcribeAgain(t.db, ana, id, older)).toBe('state');
		expect(await swap(id)).toBe('state');
		// a question, and one whose audio is gone
		const change = (set: object) => t.db.update(recordings).set(set).where(eq(recordings.id, id));
		await change({ purpose: 'question' });
		expect(await again(id)).toBe('state');
		const { audioFile } = await row(id);
		await change({ purpose: 'note', audioFile: null });
		expect(await again(id)).toBe('state');
		await change({ audioFile });
		for (const state of ['uploaded', 'transcribing', 'failed', 'approved'] as const) {
			await change({ state });
			expect(await again(id)).toBe('state');
			expect(await swap(id)).toBe('state');
		}
		await change({ state: 'discarded' });
		expect(await again(id)).toBe('missing');
		expect(await row(id)).toMatchObject({ transcript: 'hola', previousTranscript: null });
	});

	it('and approving in another tab: whichever is first, no text is lost', async () => {
		const id = await first();
		const page = await shown(id);
		const results = await Promise.all([
			repo.transcribeAgain(t.db, ana, id, page),
			repo.approve(t.db, dir, ana, id, 'approved text')
		]);
		expect(results.sort()).toEqual(['ok', 'state']);
		const after = await row(id);
		expect([after.state, after.transcript]).toEqual(
			after.state === 'approved' ? ['approved', 'approved text'] : ['uploaded', 'hola']
		);
	});

	it('counts for the limit of what one person has waiting', async () => {
		const id = await first();
		await t.db.insert(recordings).values(
			Array.from({ length: MAX_PENDING }, () => ({
				id: randomUUID(),
				userId: ana,
				clientId: randomUUID(),
				state: 'failed' as const,
				recordedAt: new Date(),
				createdAt: new Date(),
				updatedAt: new Date()
			}))
		);
		await expect(again(id)).rejects.toMatchObject({ reason: 'too-many' });
		expect(await row(id)).toMatchObject({ state: 'review', transcript: 'hola' });
	});

	it('never stores an empty box over words, but may start from silence', async () => {
		const id = await first();
		await again(id, '');
		expect((await row(id)).previousTranscript).toBe('hola');
		await turn();
		whisper.reply = heard('');
		const silent = await first();
		await again(silent);
		whisper.reply = heard('now I hear it');
		expect(await turn()).toMatchObject({ transcript: 'now I hear it', previousTranscript: '' });
		await swap(silent);
		expect(await row(silent)).toMatchObject({ transcript: '', errorCode: 'no-speech' });
		await swap(silent);
		expect(await row(silent)).toMatchObject({ transcript: 'now I hear it', errorCode: null });
	});

	it('goes back to the earlier text when it finally fails, and says why', async () => {
		const id = await first();
		await again(id, 'hola, corrected');
		whisper.reply = { status: 500 };
		for (let attempt = 1; attempt < queue.MAX_ATTEMPTS; attempt++) {
			expect(await turn()).toMatchObject({ state: 'uploaded', errorCode: 'error' });
			await timePasses(id);
		}
		expect(await turn()).toMatchObject({ ...restored, errorCode: 'error' });
		// at once when trying again cannot help
		await again(id);
		whisper.reply = { status: 400 };
		expect(await turn()).toMatchObject({ ...restored, errorCode: 'rejected' });
		// and it can be asked for once more
		await again(id);
		whisper.reply = heard('ola');
		expect(await turn()).toMatchObject({ transcript: 'ola', errorCode: null });
		expect(await hasAudio(id)).toBe(true);
	});

	it('goes back to the earlier text when the file is not there any more', async () => {
		const id = await first();
		await removeAudio(dir, (await row(id)).audioFile!);
		await again(id, 'hola, corrected');
		for (let i = 0; i < queue.MAX_ATTEMPTS; i++) {
			await timePasses(id);
			await turn();
		}
		expect(await row(id)).toMatchObject({
			...restored,
			errorCode: 'missing'
		});
	});

	it('goes back to the earlier text when the other one hears nothing', async () => {
		const id = await first();
		await again(id, 'hola, corrected');
		whisper.reply = heard(' ');
		expect(await turn()).toMatchObject({ ...restored, errorCode: 'again-silent' });
		// neither heard anything
		const silent = await first();
		await again(silent);
		expect(await turn()).toMatchObject({ ...restored, transcript: '', errorCode: 'no-speech' });
	});

	it('goes back to the earlier text when the worker died on every attempt', async () => {
		const id = await first();
		await again(id, 'hola, corrected');
		for (let i = 0; i < queue.MAX_ATTEMPTS; i++) {
			await queue.claim(t.db);
			await queue.closeExhausted(t.db);
			expect((await row(id)).state).toBe('transcribing');
			await timePasses(id);
		}
		await queue.closeExhausted(t.db);
		expect(await row(id)).toMatchObject({ ...restored, errorCode: 'stopped' });
	});

	it('repairs what the versions before it leave during an update', async () => {
		const id = await first();
		await again(id, 'hola, corrected');
		// an older transcriber gives up in its own way
		await t.db
			.update(recordings)
			.set({ state: 'failed', errorCode: 'timeout' })
			.where(eq(recordings.id, id));
		const plain = await upload(ana);
		await t.db.update(recordings).set({ state: 'failed' }).where(eq(recordings.id, plain));
		await queue.closeExhausted(t.db);
		expect(await row(id)).toMatchObject({ ...restored, errorCode: 'timeout' });
		expect((await row(plain)).state).toBe('failed');
		// an older web app approves and knows of one text only
		const approved = await both();
		const review = await both();
		await t.db.update(recordings).set({ state: 'approved' }).where(eq(recordings.id, approved));
		await queue.cleanUp(t.db, dir);
		expect(await row(approved)).toMatchObject({
			transcript: 'ola',
			previousTranscript: null,
			previousBy: null
		});
		expect(await row(review)).toMatchObject({ previousTranscript: 'hola, corrected' });
	});

	it('says when the new text was cut, and keeps the earlier one', async () => {
		const id = await first();
		await again(id);
		whisper.reply = heard('a'.repeat(MAX_TRANSCRIPT + 5));
		const { transcript, ...rest } = await turn();
		expect(transcript).toHaveLength(MAX_TRANSCRIPT);
		expect(rest).toMatchObject({ errorCode: 'cut', previousTranscript: 'hola' });
	});

	it('switches between the two texts, each with its own corrections', async () => {
		const id = await both();
		expect(await swap(id, 'ola, corrected')).toBe('ok');
		expect(await row(id)).toMatchObject({
			state: 'review',
			transcript: 'hola, corrected',
			heardBy: 'whisper',
			previousTranscript: 'ola, corrected',
			previousBy: 'parakeet'
		});
		const page = await shown(id, 'hola, corrected twice');
		expect(await repo.swapTexts(t.db, bea, id, page)).toBe('missing');
		const press = () => repo.swapTexts(t.db, ana, id, page);
		// pressed twice: once
		expect(await Promise.all([press(), press()])).toEqual(['ok', 'ok']);
		expect(await row(id)).toMatchObject({
			transcript: 'ola, corrected',
			heardBy: 'parakeet',
			previousTranscript: 'hola, corrected twice',
			previousBy: 'whisper'
		});
		// a page left open, with other changes: neither text is touched
		expect(await repo.swapTexts(t.db, ana, id, { ...page, text: 'other' })).toBe('state');
		expect(await row(id)).toMatchObject({ transcript: 'ola, corrected' });
		expect(whisper.models).toEqual(['parakeet']);
	});

	it('gives the earlier text back when asked to stop, and ignores a late result', async () => {
		const id = await first();
		expect(await repo.stopAgain(t.db, ana, id)).toBe('ok');
		await again(id, 'hola, corrected');
		const job = (await queue.claim(t.db))!;
		expect(await repo.stopAgain(t.db, bea, id)).toBe('missing');
		expect(await repo.stopAgain(t.db, ana, id)).toBe('ok');
		expect(await queue.complete(t.db, job, { text: 'late', language: null, seconds: 1 })).toBe(
			false
		);
		expect(await row(id)).toMatchObject({ ...restored, errorCode: null });
		// one that has no earlier text goes on
		const plain = await upload(ana);
		expect(await repo.stopAgain(t.db, ana, plain)).toBe('state');
		expect((await row(plain)).state).toBe('uploaded');
	});

	it('leaves only the approved text, and nothing of a discarded one', async () => {
		const gone = { previousTranscript: null, previousBy: null };
		const id = await both();
		await repo.approve(t.db, dir, ana, id, 'final');
		expect(await row(id)).toMatchObject({ ...gone, transcript: 'final', heardBy: 'parakeet' });
		const other = await both();
		await repo.discard(t.db, dir, ana, other);
		expect(await row(other)).toMatchObject({ ...gone, transcript: null });
		// while the other model is at it
		const busy = await first();
		await again(busy);
		await queue.claim(t.db);
		await repo.discard(t.db, dir, ana, busy);
		expect(await row(busy)).toMatchObject({ ...gone, state: 'discarded', transcript: null });
		const asked = await both();
		await askInstead(t.db, ana, asked, 'a question', null);
		expect(await row(asked)).toMatchObject({ ...gone, state: 'discarded', transcript: null });
	});

	it('stays in the list under its text while it is transcribed again', async () => {
		const id = await first();
		await again(id, 'hola, corrected');
		expect(await repo.list(t.db, ana)).toMatchObject([
			{ id, state: 'uploaded', title: 'hola, corrected' }
		]);
	});
});

describe('limits of one person', () => {
	const backlog = async (userId: number, n: number, state: 'uploaded' | 'failed' | 'review') =>
		t.db.insert(recordings).values(
			Array.from({ length: n }, () => ({
				id: randomUUID(),
				userId,
				clientId: randomUUID(),
				state,
				recordedAt: new Date(),
				createdAt: new Date(),
				updatedAt: new Date()
			}))
		);

	it('takes no more than 50 that are not text yet, also when sent at once', async () => {
		await backlog(ana, 25, 'uploaded');
		await backlog(ana, MAX_PENDING - 26, 'failed');
		await backlog(ana, 5, 'review');
		const results = await Promise.allSettled([upload(ana), upload(ana), upload(ana)]);
		expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
		for (const r of results) {
			if (r.status === 'rejected') expect(r.reason).toMatchObject({ reason: 'too-many' });
		}
		expect(await files(ana)).toHaveLength(1);
		await expect(upload(bea)).resolves.toBeTruthy();
	});

	it('still answers for an upload it already has when the limit is reached', async () => {
		const clientId = randomUUID();
		const slow = held();
		const second = send(ana, clientId, slow.body);
		await arriving(ana);
		const id = await upload(ana, clientId);
		await backlog(ana, MAX_PENDING - 1, 'uploaded');
		slow.finish();
		expect(await second).toBe(id);
		expect(await upload(ana, clientId)).toBe(id);
	});

	it('takes nothing from someone blocked while the upload was on its way', async () => {
		const slow = held();
		const sent = send(ana, randomUUID(), slow.body);
		await arriving(ana);
		await t.db.update(users).set({ status: 'blocked' }).where(eq(users.id, ana));
		slow.finish();
		await expect(sent).rejects.toMatchObject({ reason: 'not-approved' });
		expect(await files(ana)).toEqual([]);
		expect(await t.db.select().from(recordings)).toEqual([]);
	});

	it('takes turns between people, oldest first for each', async () => {
		const ids: string[] = [];
		for (const userId of [ana, ana, ana, bea]) {
			ids.push(await upload(userId));
			await sleep(5);
		}
		const next = async () => {
			const job = (await queue.claim(t.db))!;
			await sleep(5);
			return job.id;
		};
		expect([await next(), await next(), await next()]).toEqual([ids[0], ids[3], ids[1]]);
		// served longest ago: bea, even with something newer than ana's last one
		const later = await upload(bea);
		expect([await next(), await next()]).toEqual([later, ids[2]]);
	});
});
