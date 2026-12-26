import { describe, expect, it } from 'vitest';
import { calendar } from './calendar.ts';

const place = (now: string, at: string, zone = 'Europe/Madrid') =>
	calendar(new Date(now), zone)(new Date(at));

describe('the days of a list', () => {
	it('are those of the person’s own time zone', () => {
		const [now, at] = ['2026-12-26T12:00:00Z', '2026-12-25T23:30:00Z'];
		expect(place(now, at)).toEqual({ group: 'Today', when: '00:30' });
		expect(place(now, at, 'UTC')).toEqual({ group: 'Yesterday', when: '23:30' });
	});

	it('go on by month, with the year when it is another', () => {
		const now = '2026-12-26T12:00:00Z';
		expect(place(now, '2026-12-14T20:26:00Z')).toEqual({
			group: 'Earlier in December',
			when: '14 Dec'
		});
		expect(place(now, '2026-11-30T12:00:00Z').group).toBe('November');
		expect(place(now, '2025-12-20T12:00:00Z').group).toBe('December 2025');
		// yesterday wins over the month and the year
		expect(place('2027-01-01T12:00:00Z', '2026-12-31T12:00:00Z').group).toBe('Yesterday');
		expect(place('2027-01-02T12:00:00Z', '2026-12-31T12:00:00Z').group).toBe('December 2026');
	});

	it('are counted right over a change of the clocks', () => {
		// Madrid had a day of 23 hours on 29 March 2026
		expect(place('2026-03-30T00:30:00+02:00', '2026-03-29T00:10:00+01:00').group).toBe('Yesterday');
		expect(place('2026-03-30T00:30:00+02:00', '2026-03-28T23:50:00+01:00').group).toBe(
			'Earlier in March'
		);
	});

	it('take a clock that ran ahead as today', () => {
		expect(place('2026-12-26T12:00:00Z', '2026-12-27T12:00:00Z').group).toBe('Today');
	});
});
