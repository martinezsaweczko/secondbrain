/** What the phone, the server and the transcriber agree on about a recording. */

/** Whisper's own limit (MAX_UPLOAD_MB, default 25). */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
/** The phone stops here: the last pieces still have to fit under the limit. */
export const STOP_AT_BYTES = 24 * 1024 * 1024;
/** Loudness digits kept with a recording: ten a second, thinned beyond ten minutes. */
export const MAX_LEVELS = 6000;
export const MAX_TRANSCRIPT = 200_000;

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Evenly thinned to at most `max` digits, so that a long recording still fits. */
export function thinLevels(levels: string, max = MAX_LEVELS): string {
	if (levels.length <= max) return levels;
	return Array.from({ length: max }, (_, i) => levels[Math.floor((i * levels.length) / max)]).join(
		''
	);
}

export const duration = (seconds: number) =>
	`${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

/** Changes when anything a list shows about a recording's progress changes. */
export const stamp = (rows: { id: string; state: string; errorCode: string | null }[]) =>
	rows.map((r) => `${r.id}:${r.state}:${r.errorCode ?? ''}`).join();
