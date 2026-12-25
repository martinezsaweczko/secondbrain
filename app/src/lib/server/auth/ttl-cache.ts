/** Lookups of unknown keys that may queue for their turn; more are refused at once. */
const MAX_WAITING = 2000;

/**
 * A short-lived cache of database rows by key, so a page with many requests costs one query.
 * Whatever changes a row calls `invalidate` so it applies at once in this process; elsewhere it
 * applies within `ttlMs`. Concurrent misses share one load.
 *
 * "Not found" is remembered too, in a list of its own with its own limit, so that a flood of dead
 * keys neither pushes out what was found nor asks the database each time. Keys that have never
 * been found also load only a few at a time: the rest of the pool stays free for those that have.
 */
export function createTtlCache<K, T>({
	load,
	ttlMs = 5000,
	maxEntries = 1000,
	maxMissing = 10_000,
	strangers = 4,
	now = () => Date.now()
}: {
	load: (key: K) => Promise<T | null>;
	ttlMs?: number;
	maxEntries?: number;
	maxMissing?: number;
	/** Loads of never-found keys that may run at once. */
	strangers?: number;
	now?: () => number;
}) {
	type Value = Promise<T | null>;
	/** What was found, and reloads of it. */
	const entries = new Map<K, { value: Value; expires: number }>();
	/** Loads of keys not (yet) known to exist. Only an answer that finds one moves it up. */
	const unknown = new Map<K, Value>();
	/** Keys that were not found, with when to ask again. */
	const missing = new Map<K, number>();
	let free = strangers;
	const waiting: (() => void)[] = [];

	/** One of the few places for a key never seen before. */
	async function inTurn(id: K) {
		if (free > 0) free--;
		else if (waiting.length >= MAX_WAITING) throw new Error('too many lookups waiting');
		else await new Promise<void>((turn) => waiting.push(turn));
		try {
			return await load(id);
		} finally {
			const next = waiting.shift();
			if (next) next();
			else free++;
		}
	}

	function keep(id: K, entry: { value: Value; expires: number }) {
		if (!entries.has(id) && entries.size >= maxEntries) {
			const t = now();
			for (const [key, old] of entries) if (old.expires <= t) entries.delete(key);
			if (entries.size >= maxEntries) entries.delete(entries.keys().next().value as K);
		}
		entries.set(id, entry);
	}

	function notFound(id: K) {
		entries.delete(id);
		if (missing.size >= maxMissing) missing.delete(missing.keys().next().value as K);
		missing.set(id, now() + ttlMs);
	}

	return {
		get(id: K): Value {
			const t = now();
			const hit = entries.get(id);
			if (hit && hit.expires > t) return hit.value;
			if ((missing.get(id) ?? 0) > t) return Promise.resolve(null);
			missing.delete(id);

			if (!hit) {
				const shared = unknown.get(id);
				if (shared) return shared;
				const value: Value = inTurn(id).then(
					(found) => {
						// invalidated meanwhile: the answer may be out of date
						if (unknown.get(id) !== value) return found;
						unknown.delete(id);
						if (found === null) notFound(id);
						else keep(id, { value, expires: t + ttlMs });
						return found;
					},
					(err) => {
						// a failed load is not cached
						if (unknown.get(id) === value) unknown.delete(id);
						throw err;
					}
				);
				unknown.set(id, value);
				return value;
			}

			const value = load(id);
			const entry = { value, expires: t + ttlMs };
			keep(id, entry);
			value.then(
				(found) => found === null && entries.get(id) === entry && notFound(id),
				() => void (entries.get(id) === entry && entries.delete(id))
			);
			return value;
		},
		/** Forget one entry, or all of them. */
		invalidate(id?: K): void {
			if (id === undefined) {
				entries.clear();
				unknown.clear();
				missing.clear();
			} else {
				entries.delete(id);
				unknown.delete(id);
				missing.delete(id);
			}
		},
		size: () => entries.size
	};
}
