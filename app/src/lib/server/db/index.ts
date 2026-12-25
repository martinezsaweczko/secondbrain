/** The MySQL pool and its Drizzle handle. Pure: the URL is passed in. */
import { drizzle, type MySql2Database } from 'drizzle-orm/mysql2';
import { createPool, type Pool, type PoolConnection } from 'mysql2/promise';
import { DbTimeoutError, kill, within } from './limits.ts';
import * as schema from './schema.ts';

export type Db = MySql2Database<typeof schema>;

export interface DbHandle {
	db: Db;
	pool: Pool;
}

export interface DbLimits {
	connectionLimit: number;
	/** Requests that may wait for a connection; more are refused at once. */
	queueLimit: number;
	connectMs: number;
	/** Waiting for a free connection. */
	acquireMs: number;
	queryMs: number;
}

const DEFAULTS: DbLimits = {
	connectionLimit: 10,
	queueLimit: 50,
	connectMs: 5000,
	acquireMs: 5000,
	queryMs: 5000
};

/**
 * The part of a pool Drizzle uses, with time limits: mysql2 has none for a server that stops
 * answering. A connection that times out is destroyed, so the pool opens a fresh one.
 */
function limited(pool: Pool, { acquireMs, queryMs }: DbLimits) {
	async function acquire() {
		const pending = pool.getConnection();
		let connection: PoolConnection;
		try {
			connection = await within(pending, acquireMs);
		} catch (err) {
			// if it still arrives, hand it straight back
			pending.then(
				(late) => late.release(),
				() => {}
			);
			throw err;
		}

		let dead: unknown;
		const run = async (method: 'query' | 'execute', args: unknown[]) => {
			// the rollback after a timeout reports the timeout, not the closed connection
			if (dead) throw dead;
			const call = connection[method] as (...a: unknown[]) => Promise<unknown>;
			try {
				return await within(call.apply(connection, args), queryMs);
			} catch (err) {
				if (err instanceof DbTimeoutError) {
					dead = err;
					kill(connection);
				}
				throw err;
			}
		};
		return {
			query: (...args: unknown[]) => run('query', args),
			execute: (...args: unknown[]) => run('execute', args),
			release: () => connection.release()
		};
	}

	const once = async (method: 'query' | 'execute', args: unknown[]) => {
		const connection = await acquire();
		try {
			return await connection[method](...args);
		} finally {
			connection.release();
		}
	};

	return {
		query: (...args: unknown[]) => once('query', args),
		execute: (...args: unknown[]) => once('execute', args),
		getConnection: acquire
	};
}

export function createDb(url: string, limits: Partial<DbLimits> = {}): DbHandle {
	const all = { ...DEFAULTS, ...limits };
	const pool = createPool({
		uri: url,
		connectionLimit: all.connectionLimit,
		queueLimit: all.queueLimit,
		connectTimeout: all.connectMs,
		// JS Dates are written and read as UTC, whatever the server's zone
		timezone: 'Z'
	});
	const client = limited(pool, all) as unknown as Pool;
	return { db: drizzle(client, { schema, mode: 'default' }), pool };
}
