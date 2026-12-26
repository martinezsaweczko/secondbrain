/**
 * GET /metrics for Prometheus, on a port of its own, so that the public address never leads here.
 */
import { createServer, type Server } from 'node:http';
import type { Db } from '../db/index.ts';
import { within } from '../db/limits.ts';
import { syncStatus, type SyncStatus } from '../sync/client.ts';
import type { Settings } from '../settings.ts';
import { databaseMetrics, databaseUp, syncMetrics } from './collect.ts';

/** Less than Prometheus waits, and less than it takes between two visits. */
const DATABASE_MS = 5000;
const FRESH_MS = 10_000;

export interface Sources {
	/** Resolves once the schema is there. */
	database: () => Promise<Db>;
	/** Null: Obsidian is not connected from this app. */
	sync: (() => Promise<SyncStatus | null>) | null;
}

async function collect({ database, sync }: Sources): Promise<string> {
	const [fromDatabase, fromSync] = await Promise.all([
		within(
			database().then((db) => databaseMetrics(db)),
			DATABASE_MS
		).then(
			(text) => databaseUp(true) + text,
			() => databaseUp(false)
		),
		sync ? sync().then(syncMetrics, () => syncMetrics(null)) : ''
	]);
	return fromDatabase + fromSync;
}

export function createMetricsServer(sources: Sources, freshMs = FRESH_MS): Server {
	let answer: Promise<string> | null = null;
	let until = 0;
	return createServer(async (req, res) => {
		const reply = (status: number, body: string) => {
			res.writeHead(status, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' });
			res.end(body);
		};
		if (req.url !== '/metrics') return reply(404, 'Not found\n');
		if (req.method !== 'GET') return reply(405, 'Method not allowed\n');
		// asking often must cost the database nothing
		if (!answer || Date.now() >= until) {
			until = Infinity;
			answer = collect(sources).finally(() => {
				until = Date.now() + freshMs;
			});
		}
		reply(200, await answer);
	});
}

/** A port that cannot be used costs the metrics, never the app. */
export async function startMetrics(port: number, sync: Settings['sync']) {
	const { db, migrated } = await import('../db/app.ts');
	const server = createMetricsServer({
		database: () => migrated().then(db),
		sync: sync && (() => syncStatus(sync))
	});
	server.on('error', (err: NodeJS.ErrnoException) => console.warn(`[metrics] off (${err.code})`));
	server.listen(port, () => console.log(`[metrics] on port ${port}`));
	// it must not keep the app from stopping
	server.unref();
}
