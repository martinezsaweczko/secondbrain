/** The hook against a database that is not migrated yet. Its own file: migrations run once. */
import type { RequestEvent } from '@sveltejs/kit';
import { createConnection } from 'mysql2/promise';
import { afterAll, expect, it, vi } from 'vitest';
import { closeDb } from '../lib/server/db/app.ts';
import { createTestDb, TEST_ADMIN_URL } from '../lib/server/db/test-db.ts';
import type { Settings } from '../lib/server/settings.ts';

const state = vi.hoisted(() => ({ settings: {} as Settings }));
vi.mock('#lib/server/config.ts', () => ({ config: () => state.settings }));
const { handle } = await import('../hooks.server.ts');

const t = await createTestDb({ migrate: false });
afterAll(async () => {
	await closeDb();
	await t.drop();
});

it('lets no request through before the migrations have run', async () => {
	state.settings = { databaseUrl: t.url, publicOrigin: 'http://localhost:3000' } as Settings;
	// hold the migration lock, as another replica would
	const other = await createConnection(TEST_ADMIN_URL);
	const lock = `CONCAT('migrate:', LEFT(SHA2(?, 256), 32))`;
	await other.query(`SELECT GET_LOCK(${lock}, 5)`, [t.name]);
	const url = new URL('http://localhost:3000/login');
	const resolve = vi.fn(async () => new Response('page'));
	const response = handle({
		event: {
			url,
			request: new Request(url),
			route: { id: '/login' },
			cookies: { get: () => undefined },
			locals: {}
		} as unknown as RequestEvent,
		resolve
	} as never);

	await new Promise((done) => setTimeout(done, 1500));
	expect(resolve).not.toHaveBeenCalled();
	await other.query(`SELECT RELEASE_LOCK(${lock})`, [t.name]);
	await other.end();
	expect((await response).status).toBe(200);
	const [rows] = await t.pool.query('SELECT COUNT(*) AS n FROM sessions');
	expect(rows).toEqual([{ n: 0 }]);
}, 30_000);
