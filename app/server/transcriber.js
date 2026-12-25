/**
 * The transcriber process: same image as the web app, started with `node server/transcriber.js`.
 * With PORT set (the image sets it) it answers /healthz while its loop is alive.
 */
import { createServer } from 'node:http';
import path from 'node:path';

// variables keep these out of type checking of the web app's build
const [{ maxMinutes }, { createDb }, { reason, work }] = await Promise.all([
	import('../src/lib/recording.ts'),
	import('../src/lib/server/db/index.ts'),
	import('../src/lib/server/recordings/worker.ts')
]);

const env = process.env;
if (!env.DATABASE_URL) throw new Error('DATABASE_URL is required.');

const { db, pool } = createDb(env.DATABASE_URL, { connectionLimit: 3 });
const stop = new AbortController();
for (const name of ['SIGTERM', 'SIGINT']) {
	process.once(name, () => {
		console.log('[transcriber] stopping');
		stop.abort();
		// a job that cannot be given back now is taken over when its lease runs out
		setTimeout(() => process.exit(0), 8000).unref();
	});
}

/** Silent for this long means stuck: the loop beats every few seconds, a job every lease/4. */
const STUCK_MS = 120_000;
let beat = Date.now();
// /healthz: the loop is alive (the database may be down). /readyz: the database answers too.
const health = env.PORT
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
		}).listen(Number(env.PORT))
	: null;

console.log('[transcriber] started');
try {
	await work({
		db,
		recordingsDir: path.resolve(env.RECORDINGS_DIR || '.recordings'),
		whisperUrl: env.WHISPER_URL || 'http://127.0.0.1:8000',
		maxMinutes: maxMinutes(env.MAX_AUDIO_MINUTES),
		signal: stop.signal,
		beat: () => (beat = Date.now())
	});
} catch (err) {
	console.error(`[transcriber] stopped by ${reason(err)}`);
	process.exitCode = 1;
}
health?.close();
await pool.end().catch(() => {});
