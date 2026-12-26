import { describe, expect, it } from 'vitest';
import { isModel, knownModel, otherModel, SPEECH_MODELS } from './speech.ts';

describe('speech models', () => {
	it('are these two and nothing that looks like them', () => {
		expect(SPEECH_MODELS.every(isModel)).toBe(true);
		for (const value of ['', 'Whisper', ' whisper', 'toString', 0, null, undefined, ['whisper']]) {
			expect(isModel(value)).toBe(false);
		}
	});

	it('fall back to Whisper, and are compared with the other one', () => {
		expect([knownModel('parakeet'), knownModel('next'), knownModel(null)]).toEqual([
			'parakeet',
			'whisper',
			'whisper'
		]);
		expect([otherModel('parakeet'), otherModel('whisper'), otherModel(null)]).toEqual([
			'whisper',
			'parakeet',
			'parakeet'
		]);
	});
});
