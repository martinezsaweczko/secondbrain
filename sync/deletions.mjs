/**
 * Counts deletions sent to Obsidian Sync in the last hour. The count is on disk before a deletion
 * leaves, so that restarting the container does not give it another full allowance.
 */
import {
	closeSync,
	existsSync,
	fsyncSync,
	openSync,
	readFileSync,
	renameSync,
	writeSync
} from 'node:fs';
import path from 'node:path';

const HOUR = 60 * 60 * 1000;

/** Adds one and returns how many there are. Throws if the count cannot be read or kept. */
export function countDeletion(now = Date.now()) {
	const file = path.join(process.env.STATE_DIR || '/state', 'deletions.json');
	const times = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
	// never guess: an unreadable count could hide that the limit was reached
	if (!Array.isArray(times) || !times.every(Number.isFinite)) {
		throw new Error(`${file} is damaged`);
	}
	// a time in the future, after the clock was set back, still counts
	const recent = times.filter((time) => time > now - HOUR);
	recent.push(now);
	const unfinished = `${file}.new`;
	const handle = openSync(unfinished, 'w', 0o600);
	try {
		writeSync(handle, JSON.stringify(recent));
		fsyncSync(handle);
	} finally {
		closeSync(handle);
	}
	renameSync(unfinished, file);
	return recent.length;
}
