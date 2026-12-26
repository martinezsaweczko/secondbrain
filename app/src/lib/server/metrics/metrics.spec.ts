import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { noteJobs, noteRuns, notes, recordings, users } from '../db/schema.ts';
import { createTestDb, type TestDb } from '../db/test-db.ts';
import type { SyncStatus } from '../sync/client.ts';
import { databaseMetrics, syncMetrics } from './collect.ts';
import { createMetricsServer, type Sources } from './server.ts';

let t: TestDb;
let userId: number;
const ago = (hours: number) => new Date(Date.now() - hours * 3600_000);

beforeAll(async () => {
	t = await createTestDb();
}, 60_000);
afterAll(() => t.drop());
beforeEach(async () => {
	await t.db.delete(users);
	const [{ insertId }] = await t.db.insert(users).values({
		email: 'ana@example.com',
		googleSub: 'ana',
		status: 'approved',
		createdAt: new Date()
	});
	userId = insertId;
});

async function recording(values: Partial<typeof recordings.$inferInsert>) {
	const id = randomUUID();
	await t.db.insert(recordings).values({
		id,
		userId,
		clientId: randomUUID(),
		transcript: 'SECRET words',
		recordedAt: ago(0),
		createdAt: ago(0),
		updatedAt: ago(0),
		...values
	});
	return id;
}

describe('from the database', () => {
	it('all lines are there, with 0, when it is empty', async () => {
		const text = await databaseMetrics(t.db);
		expect(text).toContain('secondbrain_recordings{state="uploaded"} 0\n');
		expect(text).toContain('secondbrain_oldest_waiting_seconds{step="transcribe"} 0\n');
		expect(text).toContain('secondbrain_claude_cost_usd_24h 0\n');
		expect(text).not.toContain('last_transcription');
	});

	it('do not call an old recording late when it is transcribed again', async () => {
		const waiting = async () =>
			Number(
				/oldest_waiting_seconds\{step="transcribe"\} (\d+)/.exec(await databaseMetrics(t.db))![1]
			);
		await recording({ state: 'uploaded', createdAt: ago(72), previousTranscript: 'SECRET' });
		expect(await waiting()).toBeLessThan(60);
		await recording({ state: 'uploaded', createdAt: ago(2) });
		expect(await waiting()).toBeGreaterThan(7000);
	});

	it('counts, adds up the last day, and says nothing about anybody', async () => {
		const heard = { state: 'approved', seconds: 20, transcribeMs: 12_500 } as const;
		const first = await recording({ ...heard, startedAt: ago(2) });
		await recording({ ...heard, seconds: 40, transcribeMs: 20_000, startedAt: ago(1) });
		await recording({ ...heard, seconds: 999, startedAt: ago(30) });
		await recording({ state: 'uploaded', createdAt: ago(1) });
		await recording({ state: 'failed', errorCode: 'too-long' });
		await t.db.insert(noteJobs).values({
			recordingId: first,
			state: 'failed',
			errorCode: 'claude',
			requestedAt: ago(1),
			updatedAt: ago(1)
		});
		await t.db.insert(notes).values({
			id: randomUUID(),
			recordingId: first,
			position: 0,
			folder: 'SECRET folder',
			file: 'SECRET.md',
			title: 'SECRET title',
			content: 'SECRET',
			sha256: 'x'.repeat(64),
			status: 'published',
			createdAt: ago(1)
		});
		const run = { recordingId: first, model: 'm', durationMs: 30_500, inputTokens: 100 };
		await t.db.insert(noteRuns).values([
			{ ...run, outcome: 'ok', costUsd: '0.03', createdAt: ago(1) },
			{ ...run, outcome: 'timeout', costUsd: null, createdAt: ago(1) },
			{ ...run, outcome: 'ok', costUsd: '4', createdAt: ago(25) },
			{ ...run, kind: 'ask', outcome: 'ok', costUsd: '0.5', createdAt: ago(1) }
		]);

		const text = await databaseMetrics(t.db);
		for (const line of [
			'recordings{state="approved"} 3',
			'recordings{state="uploaded"} 1',
			'failed{step="transcribe",reason="too-long"} 1',
			'failed{step="notes",reason="claude"} 1',
			'notes{status="published"} 1',
			'transcriptions_24h 2',
			'transcribed_audio_seconds_24h 60',
			'transcribe_seconds_24h 32.5',
			'last_transcription_audio_seconds 40',
			'last_transcription_seconds 20',
			'claude_runs_24h{outcome="ok"} 1',
			'claude_runs_24h{outcome="timeout"} 1',
			'claude_cost_usd_24h 0.03',
			'claude_tokens_24h{kind="input"} 200',
			'last_claude_run_seconds 30.5',
			'ask_runs_24h 1',
			'ask_cost_usd_24h 0.5'
		]) {
			expect(text).toContain(`\nsecondbrain_${line}\n`);
		}
		const waited = /oldest_waiting_seconds\{step="transcribe"\} (\d+)/.exec(text)!;
		expect(Number(waited[1])).toBeGreaterThanOrEqual(3600);
		expect(Number(waited[1])).toBeLessThan(3700);
		expect(text).not.toMatch(/SECRET|ana|[0-9a-f]{8}-/);
		// the format: every line is a comment or a sample, and no metric is described twice
		expect(text).toMatch(/^(# (HELP|TYPE) .+\n|secondbrain_\w+(\{[^{}]*\})? -?[\d.e+-]+\n)+$/);
		const described = text.match(/^# TYPE \S+/gm)!;
		expect(new Set(described).size).toBe(described.length);
	});
});

describe('from the sync', () => {
	it('shows its state, its problem, or that it does not answer', () => {
		const on: SyncStatus = {
			state: 'on',
			problem: null,
			syncedAt: '2026-12-26T10:00:00.000Z',
			installed: true
		};
		expect(syncMetrics(on)).toContain('secondbrain_sync_state{state="on"} 1\n');
		expect(syncMetrics(on)).toContain(
			'secondbrain_sync_last_success_timestamp_seconds 1798279200\n'
		);
		const stuck = syncMetrics({ ...on, state: 'waiting', problem: 'login', syncedAt: null });
		expect(stuck).toContain('secondbrain_sync_problem{problem="login"} 1\n');
		expect(stuck).toContain('secondbrain_sync_state{state="on"} 0\n');
		expect(stuck).not.toContain('last_success');
		expect(syncMetrics(null)).toContain('secondbrain_sync_reachable 0\n');
	});
});

describe('the port', () => {
	let server: Server;
	afterEach(() => server.close());
	const listen = async (sources: Sources, freshMs?: number) => {
		server = createMetricsServer(sources, freshMs);
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	};

	it('answers only GET /metrics', async () => {
		const url = await listen({ database: async () => t.db, sync: null });
		const res = await fetch(`${url}/metrics`);
		expect(res.headers.get('content-type')).toContain('text/plain; version=0.0.4');
		const text = await res.text();
		expect(text).toContain('secondbrain_database_up 1\n');
		expect(text).not.toContain('secondbrain_sync');
		expect((await fetch(url)).status).toBe(404);
		expect((await fetch(`${url}/metrics`, { method: 'POST' })).status).toBe(405);
	});

	it('still answers when the database and the sync fail', async () => {
		const url = await listen({
			database: () => Promise.reject(new Error('SECRET')),
			sync: () => Promise.reject(new Error('SECRET'))
		});
		const text = await (await fetch(`${url}/metrics`)).text();
		expect(text).toContain('secondbrain_database_up 0\n');
		expect(text).toContain('secondbrain_sync_reachable 0\n');
		expect(text).not.toContain('SECRET');
	});

	it('looks once for many who ask, and again later', async () => {
		let asked = 0;
		const database = async () => {
			asked++;
			return t.db;
		};
		const url = await listen({ database, sync: null }, 100);
		const ask = () => fetch(`${url}/metrics`).then((res) => res.text());
		await Promise.all([ask(), ask(), ask()]);
		await ask();
		expect(asked).toBe(1);
		await new Promise((resolve) => setTimeout(resolve, 150));
		await ask();
		expect(asked).toBe(2);
	});
});
