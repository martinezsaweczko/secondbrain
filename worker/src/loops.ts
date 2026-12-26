/** The loops of the process, side by side: what happens to one must not stop the others. */
import { setTimeout as sleep } from 'node:timers/promises';
import { reason } from './worker.ts';

/** Silent for this long means stuck: a loop beats every few seconds, also during a job. */
const STUCK_MS = 120_000;

export type Loop = (beat: () => void) => Promise<void>;

export function createLoops(
	loops: Record<string, Loop>,
	{ stuckMs = STUCK_MS, againMs = 5000 } = {}
) {
	const beats = new Map(Object.keys(loops).map((name) => [name, Date.now()]));
	return {
		/** False when any of them is silent. */
		alive: () => [...beats.values()].every((beat) => Date.now() - beat < stuckMs),
		/** Until the signal aborts. A loop that breaks starts again, and beats only if it gets going. */
		async run(signal: AbortSignal): Promise<void> {
			const keep = async ([name, loop]: [string, Loop]) => {
				const beat = () => void beats.set(name, Date.now());
				beat();
				while (!signal.aborted) {
					try {
						await loop(beat);
					} catch (err) {
						console.error(`[worker] ${name} stopped by ${reason(err)}, will start again`);
						await sleep(againMs, undefined, { signal }).catch(() => {});
					}
				}
			};
			await Promise.all(Object.entries(loops).map(keep));
		}
	};
}
