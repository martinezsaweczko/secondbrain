/** The upload: the audio is the body, streamed to disk. What describes it travels in headers. */
import { MAX_AUDIO_BYTES, MAX_LEVELS, stamp, UUID } from '#lib/recording.ts';
import { config } from '#lib/server/config.ts';
import { db } from '#lib/server/db/app.ts';
import { validTimezone } from '#lib/server/notes/owner.ts';
import { ownsVault } from '#lib/server/notes/view.ts';
import { UploadError } from '#lib/server/recordings/files.ts';
import { requireUser } from '#lib/server/recordings/guard.ts';
import { list, Refused, store } from '#lib/server/recordings/repo.ts';
import { error, json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

const STATUS = { 'too-large': 413, empty: 400, type: 415 } as const;
const LEVELS = new RegExp(`^[0-9]{0,${MAX_LEVELS}}$`);

export const POST: RequestHandler = async ({ request, locals }) => {
	const user = requireUser(locals);
	const { headers } = request;
	// The phone says whose audio this is: the cookie may by now be someone else's.
	if (headers.get('x-owner') !== String(user.id)) error(409, 'Signed in as someone else');

	// a phone that still has an older version of the page does not say
	const purpose = headers.get('x-purpose') ?? 'note';
	if (purpose !== 'note' && purpose !== 'question') error(400, 'Bad request');
	if (purpose === 'question' && !ownsVault(user)) error(403, 'No vault');

	const clientId = headers.get('x-client-id') ?? '';
	const seconds = Number(headers.get('x-seconds'));
	const levels = headers.get('x-levels') ?? '';
	if (!UUID.test(clientId) || !LEVELS.test(levels)) error(400, 'Bad request');
	if (!Number.isInteger(seconds) || seconds < 0 || seconds > 86_400) error(400, 'Bad request');
	if (Number(headers.get('content-length')) > MAX_AUDIO_BYTES) error(413, 'Too large');
	if (!request.body) error(400, 'Empty');

	const now = Date.now();
	const at = Date.parse(headers.get('x-recorded-at') ?? '');
	try {
		const id = await store(db(), config().recordingsDir, user.id, {
			clientId,
			seconds,
			levels,
			purpose,
			timezone: purpose === 'question' ? validTimezone(headers.get('x-timezone')) : null,
			recordedAt: new Date(at > 0 && at < now ? at : now),
			body: request.body
		});
		return json({ id });
	} catch (err) {
		if (err instanceof UploadError) error(STATUS[err.reason], 'Not accepted');
		if (err instanceof Refused) {
			if (err.reason === 'too-many') error(429, 'Too many recordings waiting');
			error(403, 'Forbidden');
		}
		// code only: a database error quotes its values
		const e = err as { code?: string; cause?: { code?: string }; status?: number; name?: string };
		if (e.status === 413) error(413, 'Too large');
		console.warn(`[recordings] upload failed (${e.cause?.code ?? e.code ?? e.name ?? '?'})`);
		error(500, 'Upload failed');
	}
};

/**
 * Where this person's recordings stand. The pages ask this while something is in progress, and
 * load again only when it changed: a request that fails here leaves the screen as it is.
 */
export const GET: RequestHandler = async ({ locals }) => {
	const user = requireUser(locals);
	const rows = await list(db(), user.id, ownsVault(user));
	return json({ userId: user.id, stamp: stamp(rows) });
};
