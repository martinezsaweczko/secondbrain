import type { CurrentUser } from '#lib/types.ts';

declare global {
	namespace App {
		interface Locals {
			/** The signed-in person, or null. */
			user: CurrentUser | null;
		}
	}
}

export {};
