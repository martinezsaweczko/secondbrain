/** What the pages and the server both know about History. */

/** In months; 0 is forever. */
export const PERIODS = [1, 3, 6, 12, 0] as const;
export type Period = (typeof PERIODS)[number];
export const isPeriod = (value: number): value is Period =>
	(PERIODS as readonly number[]).includes(value);

/** What is older than this goes. Null: nothing does. A day that month lacks becomes its last. */
export function cutoff(months: Period, from = new Date()): Date | null {
	if (!months) return null;
	const date = new Date(from);
	date.setUTCDate(1);
	date.setUTCMonth(date.getUTCMonth() - months);
	const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
	date.setUTCDate(Math.min(from.getUTCDate(), last));
	return date;
}
