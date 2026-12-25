/** A recording's audio, to its owner only. With ranges: iPhones will not play without them. */
import { config } from '#lib/server/config.ts';
import { db } from '#lib/server/db/app.ts';
import { audioPath, MIME, type AudioType } from '#lib/server/recordings/files.ts';
import { requireUser } from '#lib/server/recordings/guard.ts';
import { get } from '#lib/server/recordings/repo.ts';
import { error } from '@sveltejs/kit';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import type { RequestHandler } from './$types';

/** `bytes=a-b`, `bytes=a-` or `bytes=-n`, within a file of `size` bytes. */
function range(header: string, size: number): [number, number] | null {
	const match = /^bytes=(\d*)-(\d*)$/.exec(header);
	if (!match || (!match[1] && !match[2])) return null;
	const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
	const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
	return start <= end ? [start, end] : null;
}

export const GET: RequestHandler = async ({ params, locals, request }) => {
	const user = requireUser(locals);
	const row = await get(db(), user.id, params.id);
	if (!row?.audioFile) error(404, 'Not found');
	const file = audioPath(config().recordingsDir, row.audioFile);
	const info = await stat(file).catch(() => null);
	if (!info) error(404, 'Not found');

	const headers: Record<string, string> = {
		'content-type': MIME[path.extname(file).slice(1) as AudioType],
		'accept-ranges': 'bytes'
	};
	const asked = request.headers.get('range');
	const part = asked ? range(asked, info.size) : null;
	if (asked && !part) {
		return new Response(null, {
			status: 416,
			headers: { 'content-range': `bytes */${info.size}` }
		});
	}
	const [start, end] = part ?? [0, info.size - 1];
	headers['content-length'] = String(end - start + 1);
	if (part) headers['content-range'] = `bytes ${start}-${end}/${info.size}`;
	const body = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream;
	return new Response(body, { status: part ? 206 : 200, headers });
};
