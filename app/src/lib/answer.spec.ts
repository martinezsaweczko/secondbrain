import { describe, expect, it } from 'vitest';
import { languageOf, parseAnswer, spoken, type Inline } from './answer.ts';

const text = (text: string): Inline => ({ kind: 'text', text });
const inline = (answer: string, sources = 3) => {
	const [block] = parseAnswer(answer, sources);
	return block.kind === 'p' ? block.parts : [];
};

describe('an answer', () => {
	it('has paragraphs and lists', () => {
		expect(parseAnswer('One\ntwo\r\n\r\nThree\n- a\n  more\n\n- b\n\n3. c\n4. d\nEnd', 0)).toEqual([
			{ kind: 'p', parts: [text('One\ntwo')] },
			{ kind: 'p', parts: [text('Three')] },
			{ kind: 'ul', items: [[text('a more')], [text('b')]] },
			{ kind: 'ol', start: 3, items: [[text('c')], [text('d')]] },
			{ kind: 'p', parts: [text('End')] }
		]);
		expect(parseAnswer(' \n\n', 0)).toEqual([]);
	});

	it('has bold words', () => {
		expect(inline('a **b c** d')).toEqual([
			text('a '),
			{ kind: 'bold', parts: [text('b c')] },
			text(' d')
		]);
		expect(inline('2 ** 3 and **')).toEqual([text('2 ** 3 and **')]);
	});

	it('keeps a marker with the word before it, and joins neighbours', () => {
		expect(inline('It is oak. [1] [2][2]')).toEqual([
			text('It is '),
			{ kind: 'cite', word: 'oak.', notes: [1, 2] }
		]);
		expect(inline(`${'x'.repeat(50)} [1]`)[1]).toMatchObject({ word: '' });
		expect(inline('[1] first')).toEqual([{ kind: 'cite', word: '', notes: [1] }, text(' first')]);
	});

	it('shows nothing for a marker without a source', () => {
		expect(inline('Oak [4] or pine [0].')).toEqual([text('Oak or pine.')]);
		expect(inline('Oak [1][9]', 1)).toEqual([{ kind: 'cite', word: 'Oak', notes: [1] }]);
		expect(inline('Oak [1]', 0)).toEqual([text('Oak')]);
	});

	it('leaves everything else as the text it is', () => {
		for (const hostile of [
			'<img src=x onerror=alert(1)>',
			'<script>alert(1)</script>',
			'[click](javascript:alert(1))',
			'![x](https://evil.example/?q=secret)',
			'# Heading',
			'`code` and [[note]] and [1234]',
			'* star',
			'&lt;b&gt; {@html x} {{x}}',
			'https://evil.example',
			'\u202Eabc\u0000'
		]) {
			expect(parseAnswer(hostile, 3)).toEqual([{ kind: 'p', parts: [text(hostile)] }]);
		}
	});

	it('is read quickly however it is made', () => {
		const long = 100_000;
		const started = performance.now();
		for (const piece of ['**a ', '*', '[1', '[1] ', ' ', '- ', '1. ', '\n', '** **', '- a\n']) {
			parseAnswer(piece.repeat(long / piece.length), 1, true);
		}
		expect(performance.now() - started).toBeLessThan(2000);
	});

	it('hides signs whose other half has not arrived yet', () => {
		const growing = (answer: string) => spoken(parseAnswer(answer, 0, true));
		expect(growing('It is **oa')).toEqual(['It is oa']);
		expect(parseAnswer('It is **oa', 0, true)).toEqual([
			{ kind: 'p', parts: [text('It is '), { kind: 'bold', parts: [text('oa')] }] }
		]);
		expect(growing('It is *')).toEqual(['It is']);
		expect(growing('Oak [1')).toEqual(['Oak']);
		expect(growing('Oak\n\n-')).toEqual(['Oak']);
		expect(growing('Oak\n\n- a\n2')).toEqual(['Oak', 'a']);
	});

	it('is read out by paragraph and item, without the markers', () => {
		expect(spoken(parseAnswer('One **two** [1].\n\n- a [1]\n- b', 1))).toEqual([
			'One two.',
			'a',
			'b'
		]);
	});
});

describe('the language of a text', () => {
	it('is told when it is clear', () => {
		expect(languageOf('¿Qué decidimos sobre el suelo de la cocina?')).toBe('es');
		expect(languageOf('What did we decide about the kitchen floor?')).toBe('en');
		expect(languageOf('Roble')).toBeUndefined();
		expect(languageOf('')).toBeUndefined();
		expect(languageOf('the timer for la terraza is on the wall de la casa')).toBeUndefined();
	});
});
