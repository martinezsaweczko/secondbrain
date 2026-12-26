/**
 * What the device keeps and what happens to it at sign-out, against an in-memory IndexedDB. The
 * upload request itself is replaced.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { audioOf, putPiece, putTake, removeTake, takesOf, type Take } from './device.ts';
import {
	deleteAll,
	forget,
	local,
	openTakes,
	sendAll,
	unsentTakes,
	upload
} from './takes.svelte.ts';

vi.mock('$app/navigation', () => ({ invalidate: async () => {} }));
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));

/** The server's answer to each upload, and whose recording was sent. */
let answer = 200;
let sent: string[] = [];
let headers: Record<string, string>[] = [];
const SERVER_ID = '0a1b2c3d-0000-4000-8000-000000000001';
let body = JSON.stringify({ id: SERVER_ID });
class FakeRequest {
	status = 0;
	responseText = '';
	upload = { addEventListener() {}, onprogress: null };
	headers: Record<string, string> = {};
	onloadend: () => void = () => {};
	open() {}
	abort() {}
	setRequestHeader(name: string, value: string) {
		this.headers[name] = value;
	}
	send() {
		sent.push(this.headers['x-owner']);
		headers.push(this.headers);
		setTimeout(() => {
			this.status = answer;
			this.responseText = body;
			this.onloadend();
		});
	}
}
vi.stubGlobal('XMLHttpRequest', FakeRequest);

const take = (id: string, userId: number, more: Partial<Take> = {}): Take => ({
	id,
	userId,
	recordedAt: new Date().toISOString(),
	mime: 'audio/webm',
	seconds: 3,
	levels: '123',
	state: 'ready',
	...more
});
async function keep(id: string, userId: number, more: Partial<Take> = {}) {
	await putTake(take(id, userId, more));
	await putPiece({ take: id, seq: 0, data: new Uint8Array([1, 2, 3]).buffer });
}
const bytes = async (id: string) => (await audioOf(take(id, 1))).size;
/** The device refuses to delete audio. */
const piecesStay = () => {
	const real = IDBObjectStore.prototype.delete;
	return vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementation(function (
		this: IDBObjectStore,
		key
	) {
		if (this.name === 'pieces') throw new DOMException('refused', 'UnknownError');
		return real.call(this, key);
	});
};
/** Which locks some tab holds. */
const held = (...names: string[]) =>
	vi.stubGlobal('navigator', {
		locks: {
			query: async () => ({ held: names.map((name) => ({ name })) }),
			request: (_: string, run: () => unknown) => run()
		}
	});
const ids = async (userId: number) => (await takesOf(userId)).map((t) => t.id).sort();

beforeEach(async () => {
	for (const t of [...(await takesOf(1)), ...(await takesOf(2))]) await removeTake(t.id);
	await openTakes(null);
	answer = 200;
	sent = [];
	headers = [];
	body = JSON.stringify({ id: SERVER_ID });
	await keep('mine-a', 1);
	await keep('mine-b', 1);
	await keep('theirs', 2);
});

describe('recordings on a shared device', () => {
	it('lists only the signed-in person’s', async () => {
		expect(await ids(1)).toEqual(['mine-a', 'mine-b']);
		expect(await ids(2)).toEqual(['theirs']);
		await openTakes(1);
		expect(local.takes.map((t) => t.userId)).toEqual([1, 1]);
		expect(await unsentTakes(2)).toHaveLength(1);
	});

	it('sends all of one person’s at sign-out, and nobody else’s', async () => {
		await openTakes(1);
		expect(await sendAll(1)).toBe(0);
		expect(sent).toEqual(['1', '1']);
		expect(await ids(1)).toEqual([]);
		expect(await ids(2)).toEqual(['theirs']);
	});

	it('keeps what could not be sent and says how many', async () => {
		answer = 500;
		await openTakes(1);
		expect(await sendAll(1)).toBe(2);
		expect(await ids(1)).toEqual(['mine-a', 'mine-b']);
	});

	it('deletes one person’s when asked to', async () => {
		expect(await deleteAll(1)).toBe(0);
		expect(await ids(1)).toEqual([]);
		expect(await ids(2)).toEqual(['theirs']);
	});

	it('deletes a take and its audio together or not at all, and says it failed', async () => {
		const refusing = piecesStay();
		try {
			await expect(removeTake('mine-a')).rejects.toThrow();
			expect(await deleteAll(1)).toBe(2);
		} finally {
			refusing.mockRestore();
		}
		expect(await ids(1)).toEqual(['mine-a', 'mine-b']);
		expect(await bytes('mine-a')).toBe(3);
	});

	it('clears audio without a take at start-up, but not while a tab records it', async () => {
		for (const id of ['left-over', 'recording']) {
			await putPiece({ take: id, seq: 0, data: new Uint8Array([1]).buffer });
		}
		held('secondbrain-take-recording');
		try {
			await openTakes(1);
		} finally {
			vi.unstubAllGlobals();
			vi.stubGlobal('XMLHttpRequest', FakeRequest);
		}
		expect(await bytes('left-over')).toBe(0);
		expect(await bytes('recording')).toBe(1);
		expect(await bytes('mine-a')).toBe(3);
		expect(await bytes('theirs')).toBe(3);
	});
});

describe('what a recording was made for', () => {
	const question = { purpose: 'question', timezone: 'Europe/Madrid' } as const;
	const purposes = () => headers.map((h) => [h['x-purpose'], h['x-timezone']]);

	it('goes with it, also after a reload in the middle of recording', async () => {
		await keep('asked', 1, { ...question, state: 'recording' });
		await openTakes(1);
		expect(local.takes.find((t) => t.id === 'asked')).toMatchObject({
			...question,
			state: 'interrupted'
		});
		expect(await upload('asked')).toBe(SERVER_ID);
		// kept by a version that knew only notes
		expect(await upload('mine-a')).toBe(SERVER_ID);
		expect(purposes()).toEqual([
			['question', 'Europe/Madrid'],
			['note', undefined]
		]);
		expect(await ids(1)).toEqual(['mine-b']);
	});

	it('stays with it when the upload fails, and is sent the next time', async () => {
		await keep('asked', 1, question);
		await openTakes(1);
		answer = 0;
		expect(await upload('asked')).toBeNull();
		await openTakes(null);
		await openTakes(1);
		expect(local.takes.find((t) => t.id === 'asked')).toMatchObject(question);
		expect(await bytes('asked')).toBe(3);
		answer = 200;
		expect(await upload('asked')).toBe(SERVER_ID);
		expect(purposes()).toEqual(Array(2).fill(['question', 'Europe/Madrid']));
	});

	it('keeps a question the server already has until its answer can be found', async () => {
		await keep('asked', 1, question);
		await openTakes(1);
		await forget(['asked', 'mine-a']);
		expect(await ids(1)).toEqual(['asked', 'mine-b']);
	});

	it('does not matter to a page in between that answers for the server: the audio stays', async () => {
		body = '<html>Sign in to the Wi-Fi</html>';
		await openTakes(1);
		expect(await upload('mine-a')).toBeNull();
		expect(await ids(1)).toEqual(['mine-a', 'mine-b']);
	});
});
