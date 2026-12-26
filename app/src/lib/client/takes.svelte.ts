/**
 * The takes on this device that the server does not have yet, for the person signed in, and
 * their upload. Module state: an upload goes on while the person moves between screens.
 */
import { invalidate } from '$app/navigation';
import { resolve } from '$app/paths';
import { thinLevels, UUID } from '#lib/recording.ts';
import { strings } from '#lib/strings.ts';
import {
	audioOf,
	isQuestion,
	putTake,
	removeStrayPieces,
	removeTake,
	takesOf,
	type Take
} from './device.ts';

export interface LocalTake extends Take {
	progress: number | null;
	problem: string | null;
}

export const local = $state({
	userId: null as number | null,
	takes: [] as LocalTake[],
	/** Read out and shown briefly. */
	notice: { text: '', n: 0 }
});

/** The audio of this visit's takes, in case the device refused to store it. */
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- nothing on screen reads it
const memory = new Map<string, Blob>();

export const say = (text: string) => (local.notice = { text, n: local.notice.n + 1 });

export const lockName = (kind: 'take' | 'upload', id: string) => `secondbrain-${kind}-${id}`;

async function busyElsewhere(): Promise<Set<string>> {
	const { held = [] } = (await navigator.locks?.query()) ?? {};
	return new Set(held.map((lock) => lock.name!));
}

const find = (id: string) => local.takes.find((t) => t.id === id);
const drop = (id: string) => (local.takes = local.takes.filter((t) => t.id !== id));

async function dropStrayAudio() {
	// without locks there is no telling what another tab is recording
	if (!navigator.locks) return;
	await removeStrayPieces(async () => {
		const busy = await busyElsewhere();
		return (id) => busy.has(lockName('take', id));
	});
}

/** Shows this person's takes, and nobody else's. */
export async function openTakes(userId: number | null) {
	if (local.userId === userId) return;
	local.userId = userId;
	local.takes = [];
	if (userId === null) return;
	await dropStrayAudio().catch(() => {});
	try {
		const [stored, busy] = [await takesOf(userId), await busyElsewhere()];
		if (local.userId !== userId) return;
		for (const take of stored) {
			if (busy.has(lockName('take', take.id)) || busy.has(lockName('upload', take.id))) continue;
			if (find(take.id)) continue;
			// left as `recording` by a tab that is gone
			const state = take.state === 'recording' ? 'interrupted' : take.state;
			local.takes.push({ ...take, state, progress: null, problem: null });
		}
	} catch {
		// no storage (a private window): nothing was kept
	}
}

/**
 * Notes the server turns out to have: the answer to an upload was lost on the way. A question
 * stays: sending it again is how the phone learns where its answer is.
 */
export async function forget(known: string[]) {
	const there = (t: LocalTake) => t.progress === null && !isQuestion(t) && known.includes(t.id);
	for (const take of local.takes.filter(there)) {
		drop(take.id);
		await removeTake(take.id).catch(() => {});
	}
}

/** False when the device would not delete it. */
export async function discardTake(id: string): Promise<boolean> {
	drop(id);
	memory.delete(id);
	return removeTake(id).then(
		() => true,
		() => false
	);
}

/** A finished take from the recorder. */
export async function addTake(take: Take, audio: Blob) {
	memory.set(take.id, audio);
	await putTake(take).catch(() => {});
	if (take.userId !== local.userId) return;
	drop(take.id);
	local.takes.unshift({ ...take, progress: null, problem: null });
}

/** This person's recordings that only this device has, except one another tab is making. */
export async function unsentTakes(userId: number): Promise<Take[]> {
	const stored = await takesOf(userId).catch(() => []);
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local to this call
	const all = new Map(stored.map((take) => [take.id, take]));
	// one the device refused to store is in memory only
	for (const take of local.takes) if (take.userId === userId) all.set(take.id, take);
	const busy = await busyElsewhere();
	return [...all.values()].filter((take) => !busy.has(lockName('take', take.id)));
}

/** Tries to upload them all. Returns how many are still only here. */
export async function sendAll(userId: number): Promise<number> {
	for (const take of await unsentTakes(userId)) {
		if (local.userId !== userId) break;
		if (!find(take.id)) local.takes.push({ ...take, progress: null, problem: null });
		await upload(take.id);
	}
	return (await unsentTakes(userId)).length;
}

/** Deletes them, after the person chose to. Returns how many the device would not delete. */
export async function deleteAll(userId: number): Promise<number> {
	let failed = 0;
	for (const take of await unsentTakes(userId)) if (!(await discardTake(take.id))) failed++;
	// counted as well as looked up: a device that will not delete may not read either
	return Math.max(failed, (await unsentTakes(userId)).length);
}

/** Uploads under way, so that asking again waits for the same one. */
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- nothing on screen reads it
const sending = new Map<string, Promise<string | null>>();

/**
 * Sends a take; also how an interrupted one is kept. Returns the server's id for it, or null when
 * it did not get through.
 */
export function upload(id: string): Promise<string | null> {
	let going = sending.get(id);
	if (!going) {
		going = start(id).finally(() => sending.delete(id));
		sending.set(id, going);
	}
	return going;
}

async function start(id: string): Promise<string | null> {
	const take = find(id);
	if (!take || take.progress !== null) return null;
	take.progress = 0;
	take.problem = null;
	take.state = 'ready';
	const run = () => send(take);
	// one tab at a time; the server would still store it once
	return navigator.locks ? navigator.locks.request(lockName('upload', id), run) : run();
}

async function send(take: LocalTake): Promise<string | null> {
	const { id, userId, recordedAt, mime, seconds, levels, state, purpose, timezone } = take;
	const stored = { id, userId, recordedAt, mime, seconds, levels, state, purpose, timezone };
	try {
		await putTake(stored).catch(() => {});
		const audio = memory.get(take.id) ?? (await audioOf(take));
		if (!audio.size) throw new Error('empty');
		const sent = await post(take, audio);
		// without an id something in between answered, not the server
		if (sent.status !== 200 || !sent.id) {
			take.problem = problem(sent.status, isQuestion(take));
			return null;
		}
		// show the server's copy before removing this one
		if (!isQuestion(take)) await invalidate('app:recordings');
		await discardTake(take.id);
		if (!isQuestion(take)) say(strings.list.uploaded);
		return sent.id;
	} catch {
		take.problem = strings.list.problems.device;
		return null;
	} finally {
		take.progress = null;
	}
}

function problem(status: number, question: boolean) {
	const t = strings.list.problems;
	if (status === 0) return t.network;
	if (status === 401) return t.signedOut;
	if (status === 403 && question) return t.noVault;
	if (status === 403 || status === 409) return t.otherAccount;
	if (status === 413) return t.tooLarge;
	if (status === 415) return t.notAudio;
	if (status === 429) return t.tooMany;
	return t.server;
}

function idIn(answer: string): string | null {
	try {
		const { id } = JSON.parse(answer) as { id?: unknown };
		return typeof id === 'string' && UUID.test(id) ? id : null;
	} catch {
		return null;
	}
}

/** XMLHttpRequest, because fetch cannot say how much of a body has gone. */
function post(take: LocalTake, audio: Blob) {
	return new Promise<{ status: number; id: string | null }>((done) => {
		const xhr = new XMLHttpRequest();
		xhr.open('POST', resolve('/api/recordings'));
		xhr.setRequestHeader('content-type', take.mime.split(';')[0]);
		xhr.setRequestHeader('x-owner', String(take.userId));
		xhr.setRequestHeader('x-client-id', take.id);
		xhr.setRequestHeader('x-seconds', String(Math.round(take.seconds)));
		xhr.setRequestHeader('x-recorded-at', take.recordedAt);
		xhr.setRequestHeader('x-levels', thinLevels(take.levels));
		xhr.setRequestHeader('x-purpose', isQuestion(take) ? 'question' : 'note');
		if (take.timezone) xhr.setRequestHeader('x-timezone', take.timezone);
		xhr.upload.onprogress = (e) => {
			if (e.lengthComputable) take.progress = Math.round((e.loaded / e.total) * 100);
		};
		// a connection that stops moving: give up and offer to try again
		let stall: ReturnType<typeof setTimeout>;
		const watch = () => {
			clearTimeout(stall);
			stall = setTimeout(() => xhr.abort(), 60_000);
		};
		xhr.upload.addEventListener('progress', watch);
		xhr.onloadend = () => {
			clearTimeout(stall);
			done({ status: xhr.status, id: idIn(xhr.responseText) });
		};
		watch();
		xhr.send(audio);
	});
}
