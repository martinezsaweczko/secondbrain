import { describe, expect, it } from 'vitest';
import {
	DEFAULT_MAX_MINUTES,
	fitTranscript,
	lengthLimit,
	MAX_TRANSCRIPT,
	maxMinutes
} from './recording.ts';

describe('the longest a recording may be', () => {
	it('warns near it and stops a little before it', () => {
		expect([0, 3289, 3290, 3589, 3590, 4000].map((s) => lengthLimit(s, 60))).toEqual([
			null,
			null,
			'soon',
			'soon',
			'stop',
			'stop'
		]);
		expect([lengthLimit(37, 1), lengthLimit(38, 1), lengthLimit(50, 1)]).toEqual([
			null,
			'soon',
			'stop'
		]);
	});

	it('is a whole number of minutes, 60 unless set', () => {
		expect([maxMinutes(undefined), maxMinutes(''), maxMinutes('15')]).toEqual([
			DEFAULT_MAX_MINUTES,
			60,
			15
		]);
		for (const bad of ['0', '-1', '1.5', 'sixty']) expect(() => maxMinutes(bad)).toThrow();
	});
});

it('cuts a transcript only when it could not be saved, and never through a letter', () => {
	expect(fitTranscript('hola')).toEqual({ text: 'hola', cut: false });
	const long = fitTranscript('a'.repeat(MAX_TRANSCRIPT - 1) + '😀');
	expect([long.cut, long.text.length, long.text.isWellFormed()]).toEqual([
		true,
		MAX_TRANSCRIPT,
		true
	]);
});
