/** What the phone, the server and the transcriber agree on about a recording. */

/** Whisper's own limit (MAX_UPLOAD_MB, default 25). */
export const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
/** The phone stops here: the last pieces still have to fit under the limit. */
export const STOP_AT_BYTES = 24 * 1024 * 1024;
/** Loudness digits kept with a recording: ten a second, thinned beyond ten minutes. */
export const MAX_LEVELS = 6000;
export const MAX_TRANSCRIPT = 200_000;
/** Recordings of one person that are not text yet: waiting, being transcribed or failed. */
export const MAX_PENDING = 50;
/** The longest recording, unless MAX_AUDIO_MINUTES says otherwise. Whisper refuses longer. */
export const DEFAULT_MAX_MINUTES = 60;

export function maxMinutes(value: string | undefined): number {
	if (!value) return DEFAULT_MAX_MINUTES;
	const minutes = Number(value);
	if (!Number.isInteger(minutes) || minutes < 1) {
		throw new Error('MAX_AUDIO_MINUTES must be a whole number of minutes, 1 or more.');
	}
	return minutes;
}

/**
 * Where a recording stands against the longest it may be. The phone stops a little early: what
 * Whisper counts after decoding can run slightly over what the clock said.
 */
export function lengthLimit(seconds: number, maxMinutes: number): 'stop' | 'soon' | null {
	const left = maxMinutes * 60 - 10 - seconds;
	if (left <= 0) return 'stop';
	return left <= Math.min(300, maxMinutes * 12) ? 'soon' : null;
}

/** Cut to what can be saved. */
export const fitTranscript = (text: string) =>
	text.length <= MAX_TRANSCRIPT
		? { text, cut: false }
		: { text: text.slice(0, MAX_TRANSCRIPT).toWellFormed(), cut: true };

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
export const stamp = (
	rows: {
		id: string;
		state: string;
		errorCode: string | null;
		notesState: string | null;
		notesError: string | null;
	}[]
) =>
	rows
		.map((r) =>
			[r.id, r.state, r.errorCode, r.notesState, r.notesError].map((part) => part ?? '').join(':')
		)
		.join();
