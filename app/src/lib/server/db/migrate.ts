/**
 * Applies /drizzle on one dedicated connection, under a MySQL named lock so that replicas take
 * turns. It reads Drizzle's journal and writes Drizzle's bookkeeping table. MySQL cannot roll
 * back DDL, so a statement that was applied but not recorded (an interrupted run) is accepted
 * the next time; that is why each migration after 0000 holds a single statement.
 */
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { createConnection, type RowDataPacket } from 'mysql2/promise';
import path from 'node:path';
import { kill, within } from './limits.ts';

/**
 * Migrations live in <cwd>/drizzle: the repo root in dev and tests, /app in the container (the
 * Containerfile copies ./drizzle next to ./build). MIGRATIONS_DIR overrides it.
 */
export function migrationsFolder(): string {
	return process.env.MIGRATIONS_DIR ?? path.resolve(process.cwd(), 'drizzle');
}

export interface MigrationLimits {
	connectMs: number;
	/** Bookkeeping statements. */
	controlMs: number;
	lockWaitSeconds: number;
	/** The whole attempt. A migration may rightly take far longer than a query. */
	attemptMs: number;
}

const DEFAULTS: MigrationLimits = {
	connectMs: 5000,
	controlMs: 5000,
	lockWaitSeconds: 10,
	attemptMs: 10 * 60_000
};

const ALREADY_APPLIED = new Set([
	'ER_TABLE_EXISTS_ERROR',
	'ER_DUP_FIELDNAME',
	'ER_DUP_KEYNAME',
	'ER_FK_DUP_NAME',
	'ER_CANT_DROP_FIELD_OR_KEY'
]);

/** Lock names are server-wide, so this one carries the database. */
const LOCK = `CONCAT('migrate:', LEFT(SHA2(DATABASE(), 256), 32))`;
const TABLE = '__drizzle_migrations';

/** Apply every pending migration (idempotent). */
export async function runMigrations(
	url: string,
	folder = migrationsFolder(),
	limits: Partial<MigrationLimits> = {}
): Promise<void> {
	const { connectMs, controlMs, lockWaitSeconds, attemptMs } = { ...DEFAULTS, ...limits };
	const migrations = readMigrationFiles({ migrationsFolder: folder });
	const deadline = Date.now() + attemptMs;
	const connection = await createConnection({ uri: url, connectTimeout: connectMs });

	const run = async (sql: string, params: unknown[] = [], ms = controlMs) => {
		const [rows] = await within(
			connection.query(sql, params),
			Math.max(1, Math.min(ms, deadline - Date.now()))
		);
		return rows as RowDataPacket[];
	};

	try {
		// should the network drop us, the server frees the lock soon after it goes idle
		await run('SET SESSION wait_timeout = 30');
		const [lock] = await run(
			`SELECT GET_LOCK(${LOCK}, ?) AS held`,
			[lockWaitSeconds],
			lockWaitSeconds * 1000 + controlMs
		);
		if (lock.held !== 1) {
			throw Object.assign(new Error('another process is migrating'), { code: 'MIGRATION_LOCKED' });
		}
		await run(
			`CREATE TABLE IF NOT EXISTS ${TABLE} (id serial primary key, hash text not null, created_at bigint)`
		);
		const [last] = await run(`SELECT created_at FROM ${TABLE} ORDER BY created_at DESC LIMIT 1`);
		for (const migration of migrations) {
			if (last && Number(last.created_at) >= migration.folderMillis) continue;
			for (const statement of migration.sql) {
				try {
					await run(statement, [], attemptMs);
				} catch (err) {
					if (!ALREADY_APPLIED.has((err as { code?: string }).code ?? '')) throw err;
				}
			}
			await run(`INSERT INTO ${TABLE} (hash, created_at) VALUES (?, ?)`, [
				migration.hash,
				migration.folderMillis
			]);
		}
		await run(`SELECT RELEASE_LOCK(${LOCK})`);
		await within(connection.end(), controlMs);
	} finally {
		// on failure this is what releases the lock
		kill(connection);
	}
}
