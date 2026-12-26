import type { Row } from '#lib/server/history/view.ts';

/** The history list as somebody left it. */
export interface Shelf {
	userId: number;
	find: string;
	shown: string;
	entries: Row[];
	next: string | null;
	top: number;
}

/** Module state: a full page load, and so signing out, forgets it. Never on the device's disk. */
let shelf: Shelf | null = null;

export const keepShelf = (now: Shelf) => void (shelf = now);

/** For going back to it, once, and only for the person who left it. */
export function takeShelf(userId: number | null): Shelf | null {
	const kept = shelf?.userId === userId ? shelf : null;
	shelf = null;
	return kept;
}
