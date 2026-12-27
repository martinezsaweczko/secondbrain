/**
 * Loaded into Obsidian Headless (`node --import`). Looks at every message just before it leaves
 * for Obsidian Sync and ends the program if it could harm notes on the user's other devices.
 *
 *   SYNC_GATE=inbox   changes inside inbox/ may leave, and elsewhere only new notes that the worker
 *                     wrote, and their deletion by Undo; with a limit on deletions per hour. And
 *                     daily notes that are what Obsidian Sync has, plus or minus text of the worker
 *   anything else     nothing may leave
 *
 * Paths are encrypted in the messages, but the program logs the path right before each one. If a
 * message has no matching log line, as after an update of the program, it does not leave either.
 */
import { writeSync } from 'node:fs';
import nodePath from 'node:path';
import { countDeletion } from './deletions.mjs';
import { maxDeletes, mayChange } from './rules.mjs';
import { createdHere, grewHere, onServer, sha256, undoneHere, VAULT } from './state.mjs';

const HARMLESS = new Set(['ping', 'init', 'pull']);
const open = process.env.SYNC_GATE === 'inbox';
const limit = maxDeletes();

let announced = null;

const log = console.log;
console.log = (...args) => {
	if (/^(Uploading|Deleting remote)/.test(args[0])) announced = { action: args[0], path: args[1] };
	log(...args);
};

/** Outside inbox/: is this a note that the worker made, new there? */
function isOwnNew(path) {
	try {
		if (!path.endsWith('.md') || onServer(path)) return false;
		return createdHere().has(sha256(nodePath.join(VAULT, path)));
	} catch {
		return false;
	}
}

/** Is this daily note what Obsidian Sync has now, with text that the worker added or took out? */
function isOwnChange(path) {
	try {
		const there = onServer(path);
		if (!there || there.folder) return false;
		return grewHere()(path, sha256(nodePath.join(VAULT, path)), there.hash);
	} catch {
		return false;
	}
}

/** Did the user mean to delete what Obsidian Sync has now? */
function mayDelete(path, folder) {
	if (folder) return mayChange(path);
	try {
		const there = onServer(path);
		return mayChange(path) || (!!there && !there.folder && undoneHere()(path, there.hash));
	} catch {
		return false;
	}
}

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
		if (!mayDelete(path, message.folder)) return `the deletion of ${path}`;
		let count;
		try {
			count = countDeletion();
		} catch (err) {
			return `the deletion of ${path}, because the count of deletions cannot be kept (${err.message})`;
		}
		return count > limit ? `more than ${limit} deletions in an hour (${path})` : null;
	}
	// an empty folder does no harm, and one can stay behind after a rename on another device
	return message.folder || mayChange(path) || isOwnNew(path) || isOwnChange(path)
		? null
		: `a change to ${path}`;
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
