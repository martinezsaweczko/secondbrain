import { expect, it } from 'vitest';
import { forgetTyped, startWith, typed } from './typed.ts';

it('starts from an earlier question, and keeps what was typed since', () => {
	const earlier = { id: 'a', text: 'blue?' };
	expect(startWith(null)).toBe('');
	expect(startWith(earlier)).toBe('blue?');
	typed.text = 'green?';
	expect(startWith(earlier)).toBe('green?');
	expect(startWith({ id: 'b', text: 'red?' })).toBe('red?');
	forgetTyped();
	expect(startWith(null)).toBe('');
});
