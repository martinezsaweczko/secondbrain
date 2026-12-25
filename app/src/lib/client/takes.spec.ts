/**
 * What the device keeps and what happens to it at sign-out, against an in-memory IndexedDB. The
 * upload request itself is replaced.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { putPiece, putTake, removeTake, takesOf, type Take } from './device.ts';
import { deleteAll, local, openTakes, sendAll, unsentTakes } from './takes.svelte.ts';

vi.mock('$app/navigation', () => ({ invalidate: async () => {} }));
vi.mock('$app/paths', () => ({ resolve: (path: string) => path }));

/** The server's answer to each upload, and whose recording was sent. */
let answer = 200;
let sent: string[] = [];
class FakeRequest {
	status = 0;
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
		setTimeout(() => {
			this.status = answer;
			this.onloadend();
		});
	}
}
vi.stubGlobal('XMLHttpRequest', FakeRequest);

const take = (id: string, userId: number): Take => ({
	id,
	userId,
	recordedAt: new Date().toISOString(),
	mime: 'audio/webm',
	seconds: 3,
	levels: '123',
	state: 'ready'
});
async function keep(id: string, userId: number) {
	await putTake(take(id, userId));
	await putPiece({ take: id, seq: 0, data: new Uint8Array([1, 2, 3]).buffer });
}
const ids = async (userId: number) => (await takesOf(userId)).map((t) => t.id).sort();

beforeEach(async () => {
	for (const t of [...(await takesOf(1)), ...(await takesOf(2))]) await removeTake(t.id);
	await openTakes(null);
	answer = 200;
	sent = [];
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
});
