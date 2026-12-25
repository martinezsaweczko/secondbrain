/**
 * Loaded into Obsidian Headless (`node --import`). Looks at every message just before it leaves
 * for Obsidian Sync and ends the program if it could harm notes on the user's other devices.
 *
 *   SYNC_GATE=inbox   changes inside inbox/ may leave, with a limit on deletions per hour
 *   anything else     nothing may leave
 *
 * Paths are encrypted in the messages, but the program logs the path right before each one. If a
 * message has no matching log line, as after an update of the program, it does not leave either.
 */
import { writeSync } from 'node:fs';
import { countDeletion } from './deletions.mjs';
import { maxDeletes, mayChange } from './rules.mjs';

const HARMLESS = new Set(['ping', 'init', 'pull']);
const open = process.env.SYNC_GATE === 'inbox';
const limit = maxDeletes();

let announced = null;

const log = console.log;
console.log = (...args) => {
	if (/^(Uploading|Deleting remote)/.test(args[0])) announced = { action: args[0], path: args[1] };
	log(...args);
};

function reasonToStop(message) {
	if (HARMLESS.has(message.op)) return null;
	if (message.op !== 'push') return `an unknown request (${message.op})`;
	if (!open) return 'a change, but this mode only downloads';

	const { action, path } = announced ?? {};
	announced = null;
	const expected = message.deleted
		? `Deleting remote ${message.folder ? 'folder' : 'file'}`
		: `Uploading${message.folder ? '' : ' file'}`;
	if (action !== expected || typeof path !== 'string') return 'a change without a known path';

	if (message.deleted) {
		if (!mayChange(path)) return `the deletion of ${path}`;
		let count;
		try {
			count = countDeletion();
		} catch (err) {
			return `the deletion of ${path}, because the count of deletions cannot be kept (${err.message})`;
		}
		return count > limit ? `more than ${limit} deletions in an hour (${path})` : null;
	}
	// an empty folder does no harm, and one can stay behind after a rename on another device
	return message.folder || mayChange(path) ? null : `a change to ${path}`;
}

const send = WebSocket.prototype.send;
WebSocket.prototype.send = function (data) {
	if (typeof data === 'string') {
		const reason = reasonToStop(JSON.parse(data));
		if (reason) {
			writeSync(2, `STOPPED before sending to Obsidian Sync: ${reason}.\n`);
			process.exit(1);
		}
	}
	return send.call(this, data);
};
