/**
 * A short-lived cache of database rows by key, so a page with many requests costs one query.
 * Whatever changes a row calls `invalidate` so it applies at once in this process; elsewhere it
 * applies within `ttlMs`. Concurrent misses share one load.
 */
export function createTtlCache<K, T>({
	load,
	ttlMs = 5000,
	maxEntries = 1000,
	now = () => Date.now()
}: {
	load: (key: K) => Promise<T | null>;
	ttlMs?: number;
	maxEntries?: number;
	now?: () => number;
}) {
	const entries = new Map<K, { value: Promise<T | null>; expires: number }>();

	return {
		get(id: K): Promise<T | null> {
			const t = now();
			const hit = entries.get(id);
			if (hit && hit.expires > t) return hit.value;
			if (entries.size >= maxEntries) {
				for (const [key, entry] of entries) if (entry.expires <= t) entries.delete(key);
				if (entries.size >= maxEntries) entries.delete(entries.keys().next().value as K);
			}
			const value = load(id);
			const entry = { value, expires: t + ttlMs };
			entries.set(id, entry);
			// neither a failed load nor "not found" is cached: they must not push out real entries
			const forget = () => {
				if (entries.get(id) === entry) entries.delete(id);
			};
			value.then((found) => found === null && forget(), forget);
			return value;
		},
		/** Forget one entry, or all of them. */
		invalidate(id?: K): void {
			if (id === undefined) entries.clear();
			else entries.delete(id);
		},
		size: () => entries.size
	};
}
