/** A MySQL that stops answering: everything must give up in time, and recover by itself. */
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type DbHandle } from './index.ts';
import { runMigrations } from './migrate.ts';
import { startProxy, type Proxy } from './tcp-proxy.ts';
import { createTestDb, type TestDb } from './test-db.ts';

let t: TestDb;
let proxy: Proxy;

beforeAll(async () => {
	t = await createTestDb({ migrate: false });
	const { hostname, port } = new URL(t.url);
	proxy = await startProxy({ host: hostname, port: Number(port || 3306) });
}, 60_000);
afterAll(async () => {
	await proxy.close();
	await t.drop();
});

const LIMITS = { connectMs: 1500, acquireMs: 1500, queryMs: 1000 };
const MIGRATION = { connectMs: 1500, controlMs: 1000, lockWaitSeconds: 2 };
const code = (work: Promise<unknown>) =>
	work.then(
		() => 'ok',
		(err: { code?: string; cause?: { code?: string } }) => err.cause?.code ?? err.code ?? 'error'
	);
const ask = (handle: DbHandle) => code(handle.db.execute(sql`select 1`));
const close = async (handle: DbHandle) => {
	proxy.resume();
	await handle.pool.end().catch(() => {});
};

describe('a stalled database', () => {
	it('at startup: the migration attempt gives up, and the next one succeeds', async () => {
		proxy.stall();
		expect(await code(runMigrations(proxy.url(t.url), undefined, MIGRATION))).not.toBe('ok');
		proxy.resume();
		proxy.stallOn('GET_LOCK'); // connected, then silence
		expect(await code(runMigrations(proxy.url(t.url), undefined, MIGRATION))).toBe('DB_TIMEOUT');
		proxy.resume();
		expect(await code(runMigrations(proxy.url(t.url), undefined, MIGRATION))).toBe('ok');
	}, 20_000);

	it('while running: queries time out, the connections are dropped, and it recovers', async () => {
		const handle = createDb(proxy.url(t.url), { ...LIMITS, connectionLimit: 2 });
		try {
			expect(await ask(handle)).toBe('ok');
			proxy.stall();
			const started = Date.now();
			const results = await Promise.all(Array.from({ length: 5 }, () => ask(handle)));
			expect(results).not.toContain('ok');
			expect(results).toContain('DB_TIMEOUT');
			expect(Date.now() - started).toBeLessThan(4000);
			proxy.resume();
			// more than the pool holds: none of the dead connections may still occupy it
			for (let i = 0; i < 4; i++) expect(await ask(handle)).toBe('ok');
		} finally {
			await close(handle);
		}
	}, 20_000);

	it('does not reuse a connection that never comes back', async () => {
		const handle = createDb(proxy.url(t.url), { ...LIMITS, connectionLimit: 2 });
		try {
			expect(await Promise.all([ask(handle), ask(handle)])).toEqual(['ok', 'ok']);
			proxy.stall();
			expect(await Promise.all([ask(handle), ask(handle)])).toEqual(['DB_TIMEOUT', 'DB_TIMEOUT']);
			proxy.abandon();
			for (let i = 0; i < 4; i++) expect(await ask(handle)).toBe('ok');
		} finally {
			await close(handle);
		}
	}, 20_000);

	it('inside a transaction: reports the timeout and recovers', async () => {
		const handle = createDb(proxy.url(t.url), { ...LIMITS, connectionLimit: 1 });
		try {
			const work = handle.db.transaction(async (tx) => {
				await tx.execute(sql`select 1`);
				proxy.stall();
				await tx.execute(sql`select 2`);
			});
			expect(await code(work)).toBe('DB_TIMEOUT');
			proxy.resume();
			expect(await ask(handle)).toBe('ok');
		} finally {
			await close(handle);
		}
	}, 20_000);

	it('refuses at once when too many are already waiting', async () => {
		const handle = createDb(proxy.url(t.url), { ...LIMITS, connectionLimit: 1, queueLimit: 1 });
		try {
			const slow = () => code(handle.db.execute(sql`select sleep(0.5)`));
			const results = await Promise.all([slow(), slow(), slow()]);
			expect(results.sort()).toEqual(['POOL_ENQUEUELIMIT', 'ok', 'ok']);
		} finally {
			await close(handle);
		}
	}, 20_000);
});
