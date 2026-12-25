/**
 * Applies /drizzle on one dedicated connection, under a MySQL named lock so that replicas take
 * turns. It reads Drizzle's journal and writes Drizzle's bookkeeping table.
 *
 * MySQL cannot roll back DDL, so a run can be interrupted between a statement and its record.
 * Before each statement it notes, in a progress table, that this statement of this migration is
 * starting. "It is there already" is accepted only for a statement with such a note; a note is
 * removed when the server refuses the statement.
 *
 * Writing a migration: one statement each. A statement that changes data may run again after an
 * interruption, so it must be safe to repeat. A statement that is known to be slow says so with
 * a comment line, `-- migrate:timeout=900s`.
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
	/** One migration statement, unless its file asks for more. */
	statementMs: number;
	/** The whole attempt, not counting statements that asked for their own time. */
	attemptMs: number;
}

const DEFAULTS: MigrationLimits = {
	connectMs: 5000,
	controlMs: 5000,
	lockWaitSeconds: 10,
	statementMs: 30_000,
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
const PROGRESS = '__migration_progress';
const OWN_TIME = /^\s*--\s*migrate:timeout=(\d+)s\s*$/m;

type SqlError = { code?: string; sqlState?: string; fatal?: boolean };
const failure = (code: string, message: string) => Object.assign(new Error(message), { code });

/** Apply every pending migration (idempotent). */
export async function runMigrations(
	url: string,
	folder = migrationsFolder(),
	limits: Partial<MigrationLimits> = {}
): Promise<void> {
	const { connectMs, controlMs, lockWaitSeconds, statementMs, attemptMs } = {
		...DEFAULTS,
		...limits
	};
	const migrations = readMigrationFiles({ migrationsFolder: folder });
	let deadline = Date.now() + attemptMs;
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
			throw failure('MIGRATION_LOCKED', 'another process is migrating');
		}
		await run(
			`CREATE TABLE IF NOT EXISTS ${TABLE} (id serial primary key, hash text not null, created_at bigint)`
		);
		await run(
			`CREATE TABLE IF NOT EXISTS ${PROGRESS} (hash char(64) not null, statement int not null,
			 primary key (hash, statement))`
		);
		// the whole list, not just the newest: a migration merged late must not be skipped
		const rows = await run(`SELECT created_at FROM ${TABLE}`);
		const done = new Set(rows.map((row) => Number(row.created_at)));
		const applied = migrations.map((m) => done.has(m.folderMillis));
		const gap = applied.indexOf(false);
		if (gap !== -1 && applied.indexOf(true, gap) !== -1) {
			throw failure(
				'MIGRATION_MISSING',
				`migration number ${gap} of the journal was never applied, but a later one was. ` +
					'Generate it again so that it comes last.'
			);
		}

		for (const [index, migration] of migrations.entries()) {
			if (applied[index]) continue;
			for (const [n, statement] of migration.sql.entries()) {
				const key = [migration.hash, n];
				const [begun] = await run(
					`SELECT 1 FROM ${PROGRESS} WHERE hash = ? AND statement = ?`,
					key
				);
				if (!begun) await run(`INSERT INTO ${PROGRESS} (hash, statement) VALUES (?, ?)`, key);
				const own = Number(OWN_TIME.exec(statement)?.[1] ?? 0) * 1000;
				deadline += own;
				try {
					await run(statement, [], own || statementMs);
				} catch (err) {
					const { code = '', sqlState, fatal } = err as SqlError;
					if (begun && ALREADY_APPLIED.has(code)) continue;
					// the server refused it, so it did not happen; after anything else it may have
					if (!begun && sqlState && !fatal) {
						await run(`DELETE FROM ${PROGRESS} WHERE hash = ? AND statement = ?`, key);
					}
					throw err;
				}
			}
			await run(`INSERT INTO ${TABLE} (hash, created_at) VALUES (?, ?)`, [
				migration.hash,
				migration.folderMillis
			]);
			await run(`DELETE FROM ${PROGRESS} WHERE hash = ?`, [migration.hash]);
		}
		await run(`SELECT RELEASE_LOCK(${LOCK})`);
		await within(connection.end(), controlMs);
	} finally {
		// on failure this is what releases the lock
		kill(connection);
	}
}
