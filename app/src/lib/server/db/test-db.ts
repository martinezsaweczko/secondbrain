/**
 * Test only: throwaway databases (`secondbrain_test_<random>`) on a local MySQL 8.4, migrated
 * and removed again by `drop()`. An unreachable MySQL fails the tests; nothing is skipped.
 */
import { randomBytes } from 'node:crypto';
import { createPool, type Pool } from 'mysql2/promise';
import { createDb, type DbHandle } from './index.ts';
import { runMigrations } from './migrate.ts';

/** Root on the compose `mysql` service. */
export const TEST_ADMIN_URL =
	process.env.TEST_DATABASE_ADMIN_URL ??
	'mysql://root:local-dev-only-root@127.0.0.1:3308?allowPublicKeyRetrieval=true';

const PREFIX = 'secondbrain_test_';

export interface TestDb extends DbHandle {
	name: string;
	url: string;
	drop(): Promise<void>;
}

async function withAdmin<T>(run: (admin: Pool) => Promise<T>): Promise<T> {
	const admin = createPool({ uri: TEST_ADMIN_URL, connectionLimit: 1, connectTimeout: 3000 });
	try {
		return await run(admin);
	} finally {
		await admin.end().catch(() => {});
	}
}

export async function createTestDb({ migrate = true } = {}): Promise<TestDb> {
	const name = `${PREFIX}${randomBytes(6).toString('hex')}`;
	await withAdmin((admin) => admin.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4`));
	const url = new URL(TEST_ADMIN_URL);
	url.pathname = `/${name}`;
	const handle = createDb(url.toString(), { connectionLimit: 4 });
	if (migrate) await runMigrations(url.toString());
	return {
		...handle,
		name,
		url: url.toString(),
		async drop() {
			await handle.pool.end().catch(() => {});
			await withAdmin((admin) => admin.query(`DROP DATABASE IF EXISTS \`${name}\``));
		}
	};
}
