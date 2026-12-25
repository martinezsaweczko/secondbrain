/** The app's one pool, created on first use, and the state of its schema. */
import { sql } from 'drizzle-orm';
import { config } from '../config.ts';
import { createDb, type Db, type DbHandle } from './index.ts';
import { runMigrations } from './migrate.ts';
import { createReadiness } from './ready.ts';

// kept on globalThis so that Vite's module reloads do not leak a pool per edit
const KEY = Symbol.for('secondbrain.db');
const store = globalThis as { [KEY]?: DbHandle };

export function db(): Db {
	store[KEY] ??= createDb(config().databaseUrl);
	return store[KEY].db;
}

const readiness = createReadiness(async () => {
	await runMigrations(config().databaseUrl);
	console.log('[db] migrations applied');
});

/** Resolves once the migrations have run; a failure is tried again on the next call. */
export const migrated = () => readiness.ensure();

let checking: Promise<unknown> | null = null;
/** Can the database be used now? Callers share one check, so asking often costs little. */
export function checkDatabase(): Promise<unknown> {
	checking ??= migrated()
		.then(() => db().execute(sql`select 1`))
		.finally(() => {
			checking = null;
		});
	return checking;
}

export async function closeDb(): Promise<void> {
	const handle = store[KEY];
	delete store[KEY];
	await handle?.pool.end().catch(() => {});
}
