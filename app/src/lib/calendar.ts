/** Days as a person sees them in a list: today, yesterday, this month, then by month. */
import { strings } from './strings.ts';

/** `zone` undefined is the device's own. */
export function calendar(now: Date, zone?: string) {
	const format = (options: Intl.DateTimeFormatOptions) =>
		new Intl.DateTimeFormat(strings.locale, { ...options, timeZone: zone });
	const parts = format({ year: 'numeric', month: 'numeric', day: 'numeric' });
	const clock = format({ hour: '2-digit', minute: '2-digit' });
	const date = format({ day: 'numeric', month: 'short' });
	const month = format({ month: 'long' });
	const t = strings.history;

	function day(at: Date) {
		const of = Object.fromEntries(parts.formatToParts(at).map((p) => [p.type, Number(p.value)]));
		// in UTC every day has 24 hours, so that days can be counted
		return { year: of.year, month: of.month, n: Date.UTC(of.year, of.month - 1, of.day) / 864e5 };
	}
	const today = day(now);

	/** Under which heading it goes, and its time or its date. */
	return (at: Date): { group: string; when: string } => {
		const its = day(at);
		// a clock that ran ahead must not make a day of its own
		if (its.n >= today.n) return { group: t.today, when: clock.format(at) };
		if (its.n === today.n - 1) return { group: t.yesterday, when: clock.format(at) };
		const name = month.format(at);
		const group =
			its.year !== today.year
				? `${name} ${its.year}`
				: its.month === today.month
					? t.earlierIn(name)
					: name;
		return { group, when: date.format(at) };
	};
}
