import type { Purpose } from '#lib/server/db/schema.ts';

/**
 * Recordings kept on this device until the server has them: a row per take and its audio in
 * pieces, written while recording. Each take carries whose it is.
 */
export interface Take {
	/** Also the id the upload is known by, so sending it twice makes one recording. */
	id: string;
	userId: number;
	recordedAt: string;
	mime: string;
	seconds: number;
	/** One digit of loudness per tenth of a second. */
	levels: string;
	/** `recording` with no tab holding its lock means the tab died mid-way. */
	state: 'recording' | 'interrupted' | 'ready';
	/** Chosen before recording and never changed. Takes kept by an older version have none: notes. */
	purpose?: Purpose;
	/** The person's when they spoke, for a question. */
	timezone?: string;
}

export const isQuestion = (take: Pick<Take, 'purpose'>) => take.purpose === 'question';

interface Piece {
	take: string;
	seq: number;
	data: ArrayBuffer;
}

let opening: Promise<IDBDatabase> | null = null;

const request = <T>(req: IDBRequest<T>) =>
	new Promise<T>((resolve, reject) => {
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});

function open(): Promise<IDBDatabase> {
	opening ??= new Promise<IDBDatabase>((resolve, reject) => {
		const req = indexedDB.open('secondbrain', 1);
		req.onupgradeneeded = () => {
			req.result.createObjectStore('takes', { keyPath: 'id' }).createIndex('userId', 'userId');
			req.result.createObjectStore('pieces', { keyPath: ['take', 'seq'] });
		};
		req.onsuccess = () => {
			req.result.onclose = () => (opening = null);
			resolve(req.result);
		};
		req.onerror = () => reject(req.error);
	}).catch((err) => {
		opening = null;
		throw err;
	});
	return opening;
}

type Store = 'takes' | 'pieces';

/** Resolves when the change is on disk, not just asked for. All of it happens, or none. */
async function write(
	stores: Store | Store[],
	change: (first: IDBObjectStore, second: IDBObjectStore) => void
) {
	const names = [stores].flat();
	const tx = (await open()).transaction(names, 'readwrite');
	const done = new Promise<void>((resolve, reject) => {
		tx.oncomplete = () => resolve();
		tx.onabort = tx.onerror = () => reject(tx.error);
	});
	try {
		change(tx.objectStore(names[0]), tx.objectStore(names[1] ?? names[0]));
	} catch (err) {
		tx.abort();
		done.catch(() => {});
		throw err;
	}
	await done;
}

const piecesOf = (take: string) => IDBKeyRange.bound([take, 0], [take, Number.MAX_SAFE_INTEGER]);

export const putTake = (take: Take) => write('takes', (s) => s.put(take));

export const putPiece = (piece: Piece) => write('pieces', (s) => s.put(piece));

export async function takesOf(userId: number): Promise<Take[]> {
	const store = (await open()).transaction('takes').objectStore('takes');
	return request(store.index('userId').getAll(userId) as IDBRequest<Take[]>);
}

export async function audioOf(take: Take): Promise<Blob> {
	const store = (await open()).transaction('pieces').objectStore('pieces');
	const pieces = await request(store.getAll(piecesOf(take.id)) as IDBRequest<Piece[]>);
	return new Blob(
		pieces.map((p) => p.data),
		{ type: take.mime }
	);
}

export async function removeTake(id: string) {
	await write(['takes', 'pieces'], (takes, pieces) => {
		takes.delete(id);
		pieces.delete(piecesOf(id));
	});
}

/**
 * Removes audio that has no take: nothing lists it or would ever delete it. `inUse` is asked
 * after looking, and names the takes a tab is still recording: theirs stays.
 */
export async function removeStrayPieces(inUse: () => Promise<(take: string) => boolean>) {
	const tx = (await open()).transaction(['takes', 'pieces']);
	const [takes, pieces] = await Promise.all([
		request(tx.objectStore('takes').getAllKeys()),
		request(tx.objectStore('pieces').getAllKeys())
	]);
	const stray = new Set(
		pieces.map((key) => (key as [string, number])[0]).filter((take) => !takes.includes(take))
	);
	if (!stray.size) return;
	const busy = await inUse();
	await write(['takes', 'pieces'], (takes, pieces) => {
		for (const id of stray) {
			if (busy(id)) continue;
			// again: a recording may have just been finished
			const found = takes.count(id);
			found.onsuccess = () => {
				if (!found.result) pieces.delete(piecesOf(id));
			};
		}
	});
}
