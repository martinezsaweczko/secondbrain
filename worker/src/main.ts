/** The worker's process: it writes notes and answers questions. With PORT set (the image sets it) it answers /healthz and /readyz. */
import { createServer } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { createDb } from '../../app/src/lib/server/db/index.ts';
import { createLoops } from './loops.ts';
import { ensureProgram } from './program.ts';
import { answerQuestions } from './questions.ts';
import { readSettings } from './settings.ts';
import { reason, work } from './worker.ts';

const settings = readSettings(process.env);
const { db, pool } = createDb(settings.databaseUrl, { connectionLimit: 6 });
const stop = new AbortController();
for (const name of ['SIGTERM', 'SIGINT']) {
	process.once(name, () => {
		console.log('[worker] stopping');
		stop.abort();
		// a job that cannot be given back now is taken over when its lease runs out
		setTimeout(() => process.exit(0), 8000).unref();
	});
}

const { signal } = stop;
const loops = createLoops({
	notes: (beat) => work({ db, settings, signal, beat }),
	questions: (beat) => answerQuestions({ db, settings, signal, beat })
});
/** Or waiting for the database. Installing has its own time limits, and may take long. */
let installing = false;
// /healthz: both loops are alive (the database may be down).
// /readyz: Claude Code is installed and the database answers too.
const health = settings.port
	? createServer(async (req, res) => {
			let ok = installing || loops.alive();
			if (req.url === '/readyz') {
				ok &&= !installing;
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
	// without an owner there is nothing to do, so nothing to install
	if (settings.programDir && settings.owner) {
		installing = true;
		settings.program = await ensureProgram({
			programDir: settings.programDir,
			source: settings.pluginDir,
			signal
		});
	}
	// the web app brings the database up to date: a job taken before that would be a try for nothing
	installing = true;
	for (let told = false; !signal.aborted;) {
		const problem = await db.execute('SELECT kind FROM note_runs LIMIT 1').then(() => '', reason);
		if (!problem) break;
		if (!told) console.log(`[worker] waiting for the database (${problem})`);
		told = true;
		await sleep(2000, undefined, { signal }).catch(() => {});
	}
	const running = loops.run(signal);
	installing = false;
	await running;
} catch (err) {
	console.error(`[worker] stopped by ${reason(err)}`);
	process.exitCode = 1;
}
health?.close();
await pool.end().catch(() => {});
