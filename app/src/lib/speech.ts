/** What the pages, the server and the transcriber know about the speech models. */

/** The ids the speech service knows them by. */
export const SPEECH_MODELS = ['parakeet', 'whisper'] as const;
export type SpeechModel = (typeof SPEECH_MODELS)[number];
export const DEFAULT_MODEL: SpeechModel = 'whisper';

export const isModel = (value: unknown): value is SpeechModel =>
	(SPEECH_MODELS as readonly unknown[]).includes(value);

/** What is stored, or the default when a newer or older version stored something else. */
export const knownModel = (value: string | null | undefined): SpeechModel =>
	isModel(value) ? value : DEFAULT_MODEL;

/** The one to compare with. A text from before the models were recorded is Whisper's. */
export const otherModel = (value: string | null): SpeechModel =>
	value === 'parakeet' ? 'whisper' : 'parakeet';
