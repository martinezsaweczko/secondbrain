import { describe, expect, it } from 'vitest';
import { createTtlCache } from './ttl-cache.ts';

describe('ttl cache', () => {
	it('serves repeats from memory for the TTL, then reloads', async () => {
		let t = 0;
		let loads = 0;
		const cache = createTtlCache({
			load: async (id: number) => ({ id, n: ++loads }),
			ttlMs: 5000,
			now: () => t
		});
		const results = await Promise.all(Array.from({ length: 40 }, () => cache.get(1)));
		expect(new Set(results.map((r) => r?.n))).toEqual(new Set([1])); // one load for 40 requests
		t = 4999;
		expect((await cache.get(1))?.n).toBe(1);
		t = 5000;
		expect((await cache.get(1))?.n).toBe(2);
	});

	it('invalidates one user or everyone', async () => {
		let loads = 0;
		const cache = createTtlCache({ load: async (id: number) => ({ id, n: ++loads }) });
		await cache.get(1);
		await cache.get(2);
		cache.invalidate(1);
		expect((await cache.get(1))?.n).toBe(3);
		expect((await cache.get(2))?.n).toBe(2);
		cache.invalidate();
		expect(cache.size()).toBe(0);
	});

	it('does not cache a failed load and stays bounded', async () => {
		let fail = true;
		const cache = createTtlCache({
			load: async (id: number) => {
				if (fail) throw new Error('db down');
				return { id };
			},
			maxEntries: 3
		});
		await expect(cache.get(1)).rejects.toThrow('db down');
		fail = false;
		expect(await cache.get(1)).toEqual({ id: 1 });
		for (let id = 2; id <= 10; id++) await cache.get(id);
		expect(cache.size()).toBeLessThanOrEqual(3);
	});

	it('remembers "not found" for a while, apart from what was found', async () => {
		let t = 0;
		const loads: number[] = [];
		const cache = createTtlCache({
			load: async (id: number) => (loads.push(id), id < 0 ? null : { id }),
			maxEntries: 3,
			maxMissing: 5,
			ttlMs: 5000,
			now: () => t
		});
		await cache.get(1);
		for (let id = -1; id >= -5; id--) expect(await cache.get(id)).toBeNull();
		for (let id = -1; id >= -5; id--) expect(await cache.get(id)).toBeNull();
		expect(loads).toHaveLength(6); // each asked once
		expect(cache.size()).toBe(1); // and none took the place of a real one
		await cache.get(1);
		expect(loads).toHaveLength(6);

		await cache.get(-6); // over its own limit, the oldest is forgotten
		await cache.get(-1);
		expect(loads.slice(6)).toEqual([-6, -1]);
		t = 5000;
		await cache.get(-5);
		expect(loads.at(-1)).toBe(-5);
	});

	it('forgets "not found" when the key is invalidated', async () => {
		let there = false;
		const cache = createTtlCache({ load: async (id: number) => (there ? { id } : null) });
		expect(await cache.get(1)).toBeNull();
		there = true;
		expect(await cache.get(1)).toBeNull();
		cache.invalidate(1);
		expect(await cache.get(1)).toEqual({ id: 1 });
	});

	it('lets only a few unknown keys load at once, and known ones past them', async () => {
		let t = 0;
		let running = 0;
		let most = 0;
		const gates: (() => void)[] = [];
		const cache = createTtlCache({
			load: async (id: number) => {
				if (id === 1) return { id };
				most = Math.max(most, ++running);
				await new Promise<void>((open) => gates.push(open));
				running--;
				return null;
			},
			strangers: 2,
			now: () => t
		});
		await cache.get(1);
		const flood = Array.from({ length: 20 }, (_, i) => cache.get(100 + i));
		t = 6000; // the known one has to be read again
		expect(await cache.get(1)).toEqual({ id: 1 });
		for (let i = 0; i < 20; i++) {
			await expect.poll(() => gates.length).toBeGreaterThan(0);
			gates.shift()!();
		}
		expect(await Promise.all(flood)).toEqual(Array(20).fill(null));
		expect(most).toBe(2);
	});
});
