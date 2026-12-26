/**
 * The call to the Whisper service. Plain node:http: it answers only when it is done, which can
 * take far longer than fetch is willing to wait for a response.
 */
import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { DEFAULT_MAX_MINUTES } from '../../recording.ts';
import { isModel, type SpeechModel } from '../../speech.ts';

export type WhisperFailure =
	/** Not there or too busy: not the recording's fault. */
	| 'unavailable'
	/** It will never accept this file. */
	| 'rejected'
	/** Longer than its MAX_AUDIO_MINUTES. */
	| 'too-long'
	| 'error'
	| 'timeout';

export class WhisperError extends Error {
	readonly kind: WhisperFailure;
	constructor(kind: WhisperFailure) {
		super(kind);
		this.kind = kind;
	}
}

const endpoint = (base: string, route: string) => new URL(`${base.replace(/\/+$/, '')}${route}`);

/** Is it up? Asked before a job is taken, so that an outage costs no attempt. */
export async function healthy(base: string): Promise<boolean> {
	try {
		const response = await fetch(endpoint(base, '/healthz'), {
			signal: AbortSignal.timeout(3000)
		});
		await response.body?.cancel();
		return response.ok;
	} catch {
		return false;
	}
}

/** A reply larger than this is not a transcript. */
export const MAX_REPLY_BYTES = 5 * 1024 * 1024;

/**
 * Slow machines need about half a second per second of audio; this allows many times that. The
 * duration the phone reported is not trusted: the size sets a floor (16 kbit/s, the least a
 * phone records speech at), and the longest recording Whisper accepts sets the ceiling.
 */
export const timeoutMs = (seconds: number, bytes: number, maxSeconds: number) =>
	// whole milliseconds: AbortSignal.timeout refuses anything else
	Math.min(
		4 * 3600_000,
		300_000 + Math.ceil(6000 * Math.min(maxSeconds, Math.max(seconds, bytes / 2000)))
	);

/** Errors that mean the request never reached a working service. */
const NEVER_REACHED = new Set([
	'ECONNREFUSED',
	'ENOTFOUND',
	'EAI_AGAIN',
	'EHOSTUNREACH',
	'ENETUNREACH'
]);

export interface Heard {
	text: string;
	language: string | null;
	seconds: number;
	/** Null: a service from before there was a choice. It ignored what was asked for. */
	model: SpeechModel | null;
}

function tooLong(chunks: Buffer[]) {
	try {
		return JSON.parse(Buffer.concat(chunks).toString('utf8')).detail?.code === 'too_long';
	} catch {
		return false;
	}
}

export async function transcribe(
	base: string,
	file: string,
	model: SpeechModel,
	seconds: number,
	signal: AbortSignal,
	maxSeconds = DEFAULT_MAX_MINUTES * 60
): Promise<Heard> {
	const { size } = await stat(file);
	const url = endpoint(base, '/v1/audio/transcriptions');
	const boundary = randomBytes(16).toString('hex');
	const head = Buffer.from(
		// before the file: the service then knows the model when the audio arrives
		`--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${model}\r\n` +
			`--${boundary}\r\nContent-Disposition: form-data; name="file"; ` +
			`filename="audio${path.extname(file)}"\r\nContent-Type: application/octet-stream\r\n\r\n`
	);
	const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
	const limit = AbortSignal.timeout(timeoutMs(seconds, size, maxSeconds));

	return new Promise((resolve, reject) => {
		const failed = (err: NodeJS.ErrnoException) => {
			if (signal.aborted) reject(signal.reason);
			else if (limit.aborted) reject(new WhisperError('timeout'));
			else reject(new WhisperError(NEVER_REACHED.has(err.code ?? '') ? 'unavailable' : 'error'));
		};
		const request = (url.protocol === 'https:' ? https : http).request(
			url,
			{
				method: 'POST',
				signal: AbortSignal.any([signal, limit]),
				headers: {
					'content-type': `multipart/form-data; boundary=${boundary}`,
					'content-length': head.length + size + tail.length
				}
			},
			(response) => {
				const chunks: Buffer[] = [];
				let received = 0;
				response.on('data', (chunk: Buffer) => {
					received += chunk.length;
					if (received <= MAX_REPLY_BYTES) return void chunks.push(chunk);
					reject(new WhisperError('error'));
					request.destroy();
				});
				response.on('error', failed);
				response.on('end', () => {
					const status = response.statusCode ?? 0;
					if (status === 429 || status === 502 || status === 503) {
						return reject(new WhisperError('unavailable'));
					}
					if (status === 400 && tooLong(chunks)) return reject(new WhisperError('too-long'));
					if (status === 400 || status === 413 || status === 415 || status === 422) {
						return reject(new WhisperError('rejected'));
					}
					try {
						if (status !== 200) throw new Error('status');
						const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
						if (typeof body.text !== 'string') throw new Error('shape');
						resolve({
							text: body.text.trim(),
							language: typeof body.language === 'string' ? body.language.slice(0, 8) : null,
							seconds: Math.round(Number(body.duration)) || 0,
							model: isModel(body.model) ? body.model : null
						});
					} catch {
						reject(new WhisperError('error'));
					}
				});
			}
		);
		request.on('error', failed);
		const audio = createReadStream(file);
		audio.on('error', (err) => request.destroy(err));
		request.write(head);
		audio.on('end', () => request.end(tail));
		audio.pipe(request, { end: false });
	});
}
