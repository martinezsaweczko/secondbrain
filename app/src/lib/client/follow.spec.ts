import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EVERY_MS, follow, SLOW_MS } from './follow.ts';

let visibility = 'visible';
let page: EventTarget;
const fetched = vi.fn<() => Promise<unknown>>();
const told = { show: vi.fn(), gone: vi.fn(), out: vi.fn() };
const answer = (status: number, more = {}) => ({
	ok: status === 200,
	status,
	json: async () => ({ id: 'q' }),
	...more
});

beforeEach(() => {
	vi.useFakeTimers();
	vi.resetAllMocks();
	visibility = 'visible';
	page = new EventTarget();
	Object.defineProperty(page, 'visibilityState', { get: () => visibility });
	vi.stubGlobal('document', page);
	vi.stubGlobal('fetch', fetched);
	fetched.mockImplementation(async () => answer(200));
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('following a question', () => {
	it('looks often while it is on screen, until told to stop', async () => {
		const stop = follow('/q', told);
		await vi.advanceTimersByTimeAsync(EVERY_MS * 3 + 10);
		expect(told.show).toHaveBeenCalledTimes(3);
		stop();
		await vi.advanceTimersByTimeAsync(SLOW_MS * 3);
		expect(fetched).toHaveBeenCalledTimes(3);
	});

	it('looks gently while hidden, and at once when seen again', async () => {
		visibility = 'hidden';
		const stop = follow('/q', told);
		await vi.advanceTimersByTimeAsync(SLOW_MS + 10);
		expect(fetched).toHaveBeenCalledTimes(1);
		visibility = 'visible';
		page.dispatchEvent(new Event('visibilitychange'));
		await vi.advanceTimersByTimeAsync(0);
		expect(fetched).toHaveBeenCalledTimes(2);
		stop();
	});

	it('leaves the page alone when a look fails, slows down, and goes on', async () => {
		fetched.mockRejectedValueOnce(new TypeError('offline'));
		fetched.mockResolvedValueOnce(answer(503));
		const stop = follow('/q', told);
		await vi.advanceTimersByTimeAsync(EVERY_MS * (1 + 2) + 10);
		expect(fetched).toHaveBeenCalledTimes(2);
		expect([told.show, told.gone, told.out].map((f) => f.mock.calls.length)).toEqual([0, 0, 0]);
		await vi.advanceTimersByTimeAsync(EVERY_MS * 4);
		expect(told.show).toHaveBeenCalledTimes(1);
		stop();
	});

	it.each([
		['gone', answer(404)],
		['out', answer(401)],
		['out', answer(403)],
		['out', answer(200, { redirected: true })]
	] as const)('ends when it is %s', async (end, response) => {
		fetched.mockResolvedValue(response);
		follow('/q', told);
		await vi.advanceTimersByTimeAsync(SLOW_MS * 3);
		expect(told[end]).toHaveBeenCalledTimes(1);
		expect(fetched).toHaveBeenCalledTimes(1);
		expect(told.show).not.toHaveBeenCalled();
	});
});
