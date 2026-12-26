import { expect, it } from 'vitest';
import { keepShelf, takeShelf } from './shelf.ts';

it('gives the list back once, and only to the person who left it', () => {
	const shelf = { userId: 1, find: 'x', shown: 'x', entries: [], next: null, top: 40 };
	keepShelf(shelf);
	expect(takeShelf(1)).toBe(shelf);
	expect(takeShelf(1)).toBeNull();
	for (const other of [2, null]) {
		keepShelf(shelf);
		expect(takeShelf(other)).toBeNull();
		expect(takeShelf(1)).toBeNull();
	}
});
