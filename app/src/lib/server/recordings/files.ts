/**
 * The audio files: RECORDINGS_DIR/<user id>/<random id>.<type>. Plain Node, shared by the web
 * app and the transcriber. Nothing a person typed or named ever becomes part of a path.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, open, readdir, rename, stat, unlink, utimes } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export type AudioType = 'webm' | 'm4a' | 'ogg';
export const MIME: Record<AudioType, string> = {
	webm: 'audio/webm',
	m4a: 'audio/mp4',
	ogg: 'audio/ogg'
};

const RELATIVE = /^[1-9]\d*\/[0-9a-f-]{36}\.(webm|m4a|ogg)$/;

export function audioPath(dir: string, file: string): string {
	if (!RELATIVE.test(file)) throw new Error('not a recording path');
	return path.resolve(dir, file);
}

/** By the first bytes: the header a browser sends says nothing about the content. */
export function sniff(head: Uint8Array): AudioType | null {
	const bytes = Buffer.from(head.subarray(0, 12));
	if (bytes.length < 12) return null;
	if (bytes.readUInt32BE(0) === 0x1a45dfa3) return 'webm';
	if (bytes.toString('latin1', 4, 8) === 'ftyp') return 'm4a';
	if (bytes.toString('latin1', 0, 4) === 'OggS') return 'ogg';
	return null;
}

export class UploadError extends Error {
	readonly reason: 'too-large' | 'empty' | 'type';
	constructor(reason: 'too-large' | 'empty' | 'type') {
		super(reason);
		this.reason = reason;
	}
}

export interface Pending {
	/** Where it will live, relative to the recordings folder. */
	file: string;
	/** Moves it to that name. */
	keep(): Promise<void>;
	/** Removes the temporary file. */
	drop(): Promise<void>;
}

/**
 * Streams a body to a temporary file, checking size and content. Every call gets a file name of
 * its own, so an upload sent twice can always remove its copy without touching the other's.
 */
export async function receive(
	dir: string,
	userId: number,
	body: ReadableStream<Uint8Array>,
	max: number
): Promise<Pending> {
	const folder = path.resolve(dir, String(userId));
	await mkdir(folder, { recursive: true, mode: 0o700 });
	const part = path.join(folder, `${randomBytes(16).toString('hex')}.part`);
	const drop = () => unlink(part).catch(() => {});

	let size = 0;
	const limit = new Transform({
		transform(chunk: Buffer, _encoding, done) {
			size += chunk.length;
			if (size > max) done(new UploadError('too-large'));
			else done(null, chunk);
		}
	});

	try {
		await pipeline(
			Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]),
			limit,
			// flush: on disk before it is renamed and reported as received
			createWriteStream(part, { flags: 'wx', mode: 0o600, flush: true })
		);
		if (size === 0) throw new UploadError('empty');
		const head = Buffer.alloc(12);
		const handle = await open(part, 'r');
		try {
			await handle.read(head, 0, 12, 0);
		} finally {
			await handle.close();
		}
		const type = sniff(head);
		if (!type) throw new UploadError('type');
		const file = `${userId}/${randomUUID()}.${type}`;
		const keep = async () => {
			// its age counts from now: the sweep must not take it before its row is written
			const now = new Date();
			await utimes(part, now, now);
			await rename(part, audioPath(dir, file));
		};
		return { file, keep, drop };
	} catch (err) {
		await drop();
		throw err;
	}
}

/** Removes a recording's audio. Already gone is fine. */
export async function removeAudio(dir: string, file: string): Promise<void> {
	await unlink(audioPath(dir, file)).catch((err: NodeJS.ErrnoException) => {
		if (err.code !== 'ENOENT') throw err;
	});
}

/** Files in the people's folders last written more than `olderThanMs` ago, as `user/name`. */
async function oldFiles(dir: string, olderThanMs: number): Promise<string[]> {
	const found: string[] = [];
	const folders = await readdir(dir, { withFileTypes: true }).catch(() => []);
	for (const folder of folders) {
		if (!folder.isDirectory() || !/^[1-9]\d*$/.test(folder.name)) continue;
		for (const name of await readdir(path.join(dir, folder.name))) {
			const info = await stat(path.join(dir, folder.name, name)).catch(() => null);
			if (info && Date.now() - info.mtimeMs > olderThanMs) found.push(`${folder.name}/${name}`);
		}
	}
	return found;
}

/** Removes temporary files of uploads that died with the process. */
export async function sweepParts(dir: string, olderThanMs: number): Promise<void> {
	for (const file of await oldFiles(dir, olderThanMs)) {
		if (file.endsWith('.part')) await unlink(path.resolve(dir, file)).catch(() => {});
	}
}

/**
 * Removes finished audio that no recording points to: left by a crash or a lost database answer
 * between writing the file and writing its row. `referenced` says which of the files it is given
 * are in use; if it throws, nothing is removed.
 */
export async function sweepOrphans(
	dir: string,
	olderThanMs: number,
	referenced: (files: string[]) => Promise<string[]>
): Promise<void> {
	const files = (await oldFiles(dir, olderThanMs)).filter((file) => RELATIVE.test(file));
	for (let i = 0; i < files.length; i += 500) {
		const batch = files.slice(i, i + 500);
		const used = new Set(await referenced(batch));
		for (const file of batch) if (!used.has(file)) await removeAudio(dir, file);
	}
}
