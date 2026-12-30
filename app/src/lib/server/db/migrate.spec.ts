import { randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { createConnection } from 'mysql2/promise';
import { describe, expect, it } from 'vitest';
import { migrationsFolder, runMigrations } from './migrate.ts';
import { createReadiness } from './ready.ts';
import { createTestDb, TEST_ADMIN_URL, type TestDb } from './test-db.ts';

const journal = JSON.parse(
	readFileSync(path.join(migrationsFolder(), 'meta/_journal.json'), 'utf8')
);
const ALL = journal.entries.length as number;

async function withDb(run: (t: TestDb) => Promise<void>) {
	const t = await createTestDb({ migrate: false });
	try {
		await run(t);
	} finally {
		await t.drop();
	}
}

async function query<T = Record<string, unknown>>(t: TestDb, sql: string, params: unknown[] = []) {
	const [rows] = await t.pool.query(sql, params);
	return rows as T[];
}

const recorded = async (t: TestDb) =>
	Number((await query<{ n: number }>(t, 'SELECT COUNT(*) AS n FROM __drizzle_migrations'))[0].n);

/** The notes a run leaves when it dies after these migrations' statements started. */
async function markBegun(t: TestDb, from: number) {
	const files = readMigrationFiles({ migrationsFolder: migrationsFolder() });
	for (const { hash, sql } of files.slice(from)) {
		for (const n of sql.keys()) {
			await query(t, 'INSERT IGNORE INTO __migration_progress VALUES (?, ?)', [hash, n]);
		}
	}
}

/** A migrations folder holding the given statements, or the first `keep` real migrations. */
function folderWith(statements: string[] | number, whens?: number[]) {
	const folder = mkdtempSync(path.join(tmpdir(), 'sb-migrations-'));
	mkdirSync(path.join(folder, 'meta'));
	let entries = journal.entries;
	if (typeof statements === 'number') {
		cpSync(migrationsFolder(), folder, { recursive: true });
		entries = entries.slice(0, statements);
	} else {
		entries = statements.map((statement, i) => {
			writeFileSync(path.join(folder, `${i}.sql`), statement);
			return { idx: i, when: whens?.[i] ?? i + 1, tag: String(i), breakpoints: true };
		});
	}
	writeFileSync(path.join(folder, 'meta/_journal.json'), JSON.stringify({ entries }));
	return { folder, remove: () => rmSync(folder, { recursive: true, force: true }) };
}

async function schema(t: TestDb) {
	const rows = await query<{ name: string }>(
		t,
		`SELECT CONCAT(table_name, '.', column_name, ' ', IFNULL(collation_name, '')) AS name
		 FROM information_schema.columns WHERE table_schema = ? ORDER BY 1`,
		[t.name]
	);
	return rows.map((r) => r.name);
}

describe('migrations', () => {
	it('create the tables with binary identity columns, and re-run as a no-op', async () => {
		await withDb(async (t) => {
			await runMigrations(t.url);
			await runMigrations(t.url);
			const columns = await schema(t);
			expect(columns).toContain('users.email utf8mb4_bin');
			expect(columns).toContain('users.google_sub utf8mb4_bin');
			expect(columns).toContain('sessions.token_hash ascii_bin');
			expect(columns.join()).not.toContain('session_version');
			expect(await recorded(t)).toBe(ALL);
		});
	}, 60_000);

	it('hold one statement each after the first', () => {
		for (const { tag } of journal.entries.slice(1)) {
			const text = readFileSync(path.join(migrationsFolder(), `${tag}.sql`), 'utf8');
			expect(text.trim().split(';').filter(Boolean), tag).toHaveLength(1);
		}
	});

	it('upgrade a database that has only 0000 and an admin, keeping the row', async () => {
		const first = folderWith(1);
		try {
			await withDb(async (t) => {
				await runMigrations(t.url, first.folder);
				await query(
					t,
					`INSERT INTO users (email, google_sub, name, status, role, session_version, created_at,
					 approved_at) VALUES ('boss@example.com', 'sub-Boss', 'Boss', 'approved', 'admin', 4,
					 '2026-12-01 10:00:00', '2026-12-01 10:00:00')`
				);
				const [before] = await query(t, 'SELECT * FROM users');
				await runMigrations(t.url);
				const { session_version, ...kept } = before;
				expect(session_version).toBe(4);
				expect(await query(t, 'SELECT * FROM users')).toEqual([
					{ ...kept, history_months: 6, speech_model: 'whisper', editable_folders: null }
				]);
				expect(await recorded(t)).toBe(ALL);
			});
		} finally {
			first.remove();
		}
	}, 60_000);

	it('finish after an interruption between a change and its record, at every step', async () => {
		await withDb(async (t) => {
			await runMigrations(t.url);
			const columns = await schema(t);
			for (let kept = ALL - 1; kept >= 0; kept--) {
				// everything is applied, the records from `kept` on are missing
				await query(t, 'DELETE FROM __drizzle_migrations WHERE created_at >= ?', [
					journal.entries[kept].when
				]);
				await markBegun(t, kept);
				await runMigrations(t.url);
				expect(await query(t, 'SELECT * FROM __migration_progress')).toEqual([]);
				expect(await recorded(t)).toBe(ALL);
				expect(await schema(t)).toEqual(columns);
			}
		});
	}, 60_000);

	it('finish a run that died between a statement and its record', async () => {
		const two = folderWith(['CREATE TABLE a (id int)', 'ALTER TABLE a ADD COLUMN b int']);
		try {
			await withDb(async (t) => {
				const first = folderWith(['CREATE TABLE a (id int)']);
				await runMigrations(t.url, first.folder);
				first.remove();
				// the statement happens, writing its record does not
				await query(
					t,
					`CREATE TRIGGER dies BEFORE INSERT ON __drizzle_migrations FOR EACH ROW
					 SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'dies'`
				);
				await expect(runMigrations(t.url, two.folder)).rejects.toThrow('dies');
				expect(await recorded(t)).toBe(1);
				await query(t, 'DROP TRIGGER dies');
				await runMigrations(t.url, two.folder);
				expect(await recorded(t)).toBe(2);
			});
		} finally {
			two.remove();
		}
	}, 60_000);

	it.each([
		['a table that exists with other columns', 'CREATE TABLE a (other int)'],
		['an index of that name on another column', 'CREATE UNIQUE INDEX a_idx ON a (y)'],
		['a misspelt column to drop', 'ALTER TABLE a DROP COLUMN yy'],
		['two new columns of which one exists', 'ALTER TABLE a ADD COLUMN y int, ADD COLUMN z int']
	])(
		'do not record %s as applied, however often they run',
		async (_, statement) => {
			const setup = ['CREATE TABLE a (x int, y int)', 'CREATE INDEX a_idx ON a (x)'];
			const before = folderWith(setup);
			const after = folderWith([...setup, statement]);
			try {
				await withDb(async (t) => {
					await runMigrations(t.url, before.folder);
					const columns = await schema(t);
					for (let i = 0; i < 2; i++) {
						await expect(runMigrations(t.url, after.folder)).rejects.toMatchObject({
							code: expect.stringMatching(/^ER_/)
						});
					}
					expect(await recorded(t)).toBe(2);
					expect(await schema(t)).toEqual(columns);
				});
			} finally {
				before.remove();
				after.remove();
			}
		},
		60_000
	);

	it('stop when one in the middle is missing', async () => {
		await withDb(async (t) => {
			await runMigrations(t.url);
			await query(t, 'DELETE FROM __drizzle_migrations WHERE created_at = ?', [
				journal.entries[2].when
			]);
			await expect(runMigrations(t.url)).rejects.toMatchObject({
				code: 'MIGRATION_MISSING',
				message: expect.stringContaining('number 2')
			});
			expect(await recorded(t)).toBe(ALL - 1);
		});
	}, 60_000);

	it('do not skip a new one that carries an older time', async () => {
		const statements = ['CREATE TABLE a (id int)', 'CREATE TABLE b (id int)'];
		const first = folderWith(statements.slice(0, 1), [1000]);
		const merged = folderWith(statements, [1000, 500]);
		try {
			await withDb(async (t) => {
				await runMigrations(t.url, first.folder);
				await runMigrations(t.url, merged.folder);
				expect((await schema(t)).some((c) => c.startsWith('b.'))).toBe(true);
				expect(await recorded(t)).toBe(2);
			});
		} finally {
			first.remove();
			merged.remove();
		}
	}, 60_000);

	it('refuse while someone else holds the lock', async () => {
		const holder = await createConnection(TEST_ADMIN_URL);
		try {
			await withDb(async (t) => {
				await holder.query(`SELECT GET_LOCK(CONCAT('migrate:', LEFT(SHA2(?, 256), 32)), 0)`, [
					t.name
				]);
				await expect(runMigrations(t.url, undefined, { lockWaitSeconds: 1 })).rejects.toMatchObject(
					{ code: 'MIGRATION_LOCKED' }
				);
				expect(await schema(t)).toEqual([]);
			});
		} finally {
			await holder.end();
		}
	}, 60_000);

	it('give a silent statement a short time, unless its file asks for more', async () => {
		const limits = { statementMs: 1000 };
		const plain = folderWith(['SELECT SLEEP(3)']);
		const slow = folderWith(['-- migrate:timeout=10s\nSELECT SLEEP(3)']);
		try {
			await withDb(async (t) => {
				await expect(runMigrations(t.url, plain.folder, limits)).rejects.toMatchObject({
					code: 'DB_TIMEOUT'
				});
			});
			// a database of its own: the abandoned statement still holds the first one's lock
			await withDb(async (t) => {
				await runMigrations(t.url, slow.folder, { ...limits, attemptMs: 2000 });
				expect(await recorded(t)).toBe(1);
			});
		} finally {
			plain.remove();
			slow.remove();
		}
	}, 60_000);

	it('let only one process work at a time', async () => {
		await withDb(async (t) => {
			await Promise.all(Array.from({ length: 6 }, () => runMigrations(t.url)));
			expect(await recorded(t)).toBe(ALL);
		});
	}, 60_000);

	it('release the lock when one fails', async () => {
		const bad = folderWith(['CREATE TABLE a (id int)', 'THIS IS NOT SQL']);
		const observer = await createConnection(TEST_ADMIN_URL);
		try {
			await withDb(async (t) => {
				await expect(runMigrations(t.url, bad.folder)).rejects.toMatchObject({
					code: 'ER_PARSE_ERROR'
				});
				const free = async () => {
					const [rows] = await observer.query(
						`SELECT IS_FREE_LOCK(CONCAT('migrate:', LEFT(SHA2(?, 256), 32))) AS free`,
						[t.name]
					);
					return (rows as { free: number }[])[0].free;
				};
				// the server frees it when it notices that the connection has closed
				await expect.poll(free, { timeout: 5000 }).toBe(1);
				expect(await recorded(t)).toBe(1);
			});
		} finally {
			await observer.end();
			bad.remove();
		}
	}, 60_000);

	it('may take longer than a query is allowed to', async () => {
		const slow = folderWith([`SELECT SLEEP(6) /* ${randomBytes(4).toString('hex')} */`]);
		try {
			await withDb(async (t) => {
				await runMigrations(t.url, slow.folder);
				expect(await recorded(t)).toBe(1);
			});
		} finally {
			slow.remove();
		}
	}, 60_000);

	it('give up after the time allowed for an attempt', async () => {
		// each statement is within the limit, the three together are not
		const slow = folderWith(['SELECT SLEEP(1.5)', 'SELECT SLEEP(1.5) ', 'SELECT SLEEP(1.5)  ']);
		try {
			await withDb(async (t) => {
				await expect(runMigrations(t.url, slow.folder, { attemptMs: 2000 })).rejects.toMatchObject({
					code: 'DB_TIMEOUT'
				});
			});
		} finally {
			slow.remove();
		}
	}, 60_000);

	it('are tried again after a failure and not run twice at once', async () => {
		let calls = 0;
		const readiness = createReadiness(async () => {
			if (++calls === 1) throw new Error('down');
		});
		await expect(readiness.ensure()).rejects.toThrow('down');
		await Promise.all([readiness.ensure(), readiness.ensure()]);
		await readiness.ensure();
		expect(calls).toBe(2);
	});
});
