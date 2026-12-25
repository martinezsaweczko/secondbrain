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
}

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

/** Resolves when the change is on disk, not just asked for. */
async function write(store: 'takes' | 'pieces', change: (s: IDBObjectStore) => void) {
	const tx = (await open()).transaction(store, 'readwrite');
	change(tx.objectStore(store));
	await new Promise<void>((resolve, reject) => {
		tx.oncomplete = () => resolve();
		tx.onabort = tx.onerror = () => reject(tx.error);
	});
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
	await write('takes', (s) => s.delete(id));
	await write('pieces', (s) => s.delete(piecesOf(id)));
}
