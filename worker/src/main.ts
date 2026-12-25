/** The notes worker's process. With PORT set (the image sets it) it answers /healthz and /readyz. */
import { createServer } from 'node:http';
import { createDb } from '../../app/src/lib/server/db/index.ts';
import { readSettings } from './settings.ts';
import { reason, work } from './worker.ts';

const settings = readSettings(process.env);
const { db, pool } = createDb(settings.databaseUrl, { connectionLimit: 3 });
const stop = new AbortController();
for (const name of ['SIGTERM', 'SIGINT']) {
	process.once(name, () => {
		console.log('[worker] stopping');
		stop.abort();
		// a job that cannot be given back now is taken over when its lease runs out
		setTimeout(() => process.exit(0), 8000).unref();
	});
}

/** Silent for this long means stuck: the loop beats every few seconds, a job every lease/4. */
const STUCK_MS = 120_000;
let beat = Date.now();
// /healthz: the loop is alive (the database may be down). /readyz: the database answers too.
const health = settings.port
	? createServer(async (req, res) => {
			let ok = Date.now() - beat < STUCK_MS;
			if (req.url === '/readyz') {
				ok &&= await db.execute('select 1').then(
					() => true,
					() => false
				);
			} else if (req.url !== '/healthz') {
				return res.writeHead(404).end();
			}
			res.writeHead(ok ? 200 : 503).end(ok ? 'ok' : 'unavailable');
		}).listen(settings.port)
	: null;

console.log('[worker] started');
try {
	await work({ db, settings, signal: stop.signal, beat: () => (beat = Date.now()) });
} catch (err) {
	console.error(`[worker] stopped by ${reason(err)}`);
	process.exitCode = 1;
}
health?.close();
await pool.end().catch(() => {});
