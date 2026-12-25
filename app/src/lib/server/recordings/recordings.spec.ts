/** The queue, the files and what a person may do with a recording, against a real MySQL. */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { eq, sql } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { recordings, users } from '../db/schema.ts';
import { createTestDb, type TestDb } from '../db/test-db.ts';
import { heard, startFakeWhisper, type FakeWhisper } from './fake-whisper.ts';
import { audioPath, removeAudio, sniff } from './files.ts';
import * as queue from './queue.ts';
import * as repo from './repo.ts';
import { healthy, timeoutMs } from './whisper.ts';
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
			audioFile: `${ana}/${clientId}.m4a`,
			levels: '0123',
			seconds: 12
		});
		expect(await files(ana)).toEqual([`${clientId}.m4a`]);
	});

	it('makes one recording of the same upload sent again, or twice at once', async () => {
		const clientId = randomUUID();
		const ids = await Promise.all([upload(ana, clientId), upload(ana, clientId)]);
		ids.push(await upload(ana, clientId));
		expect(new Set(ids).size).toBe(1);
		expect(await t.db.select().from(recordings)).toHaveLength(1);
		expect(await files(ana)).toEqual([`${clientId}.webm`]);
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
		await sleep(300);
		expect(await row(id)).toMatchObject({
			state: 'uploaded',
			attempts: 0,
			errorCode: 'waiting'
		});
		whisper.up = true;
		await expect.poll(async () => (await row(id)).state, { timeout: 10_000 }).toBe('review');
		stop.abort();
		await working;
		expect(await healthy('http://127.0.0.1:9')).toBe(false);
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
		const job = (await queue.claim(t.db, 3))!;
		const running = run(job, options({ leaseSeconds: 3 }));
		await sleep(4000);
		expect(await queue.claim(t.db)).toBeNull();
		await repo.discard(t.db, dir, ana, id);
		await running;
		expect(await row(id)).toMatchObject({ state: 'discarded', transcript: null });
	});

	it('allows a long recording a long time, whatever the phone said', () => {
		expect(timeoutMs(60, 0)).toBeGreaterThanOrEqual(10 * 60_000);
		expect(timeoutMs(3600, 0)).toBeGreaterThanOrEqual(3600 * 2 * 1000);
		expect(timeoutMs(0, 25 * 1024 * 1024)).toBeGreaterThan(2 * 3600_000);
		expect(Number.isInteger(timeoutMs(0, 3_000_001))).toBe(true);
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
