/** A time limit for database work. */
export class DbTimeoutError extends Error {
	readonly code = 'DB_TIMEOUT';
}

/** `work`, or DbTimeoutError after `ms`. The work itself is not stopped: the caller does that. */
export async function within<T>(work: Promise<T>, ms: number): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new DbTimeoutError(`no answer within ${ms} ms`)), ms);
	});
	try {
		return await Promise.race([work, late]);
	} finally {
		clearTimeout(timer);
	}
}

/** Drop a connection that stopped answering: a polite close could itself wait for ever. */
export function kill(connection: { destroy(): void; connection?: unknown }): void {
	connection.destroy();
	(connection.connection as { stream?: { destroy(): void } } | undefined)?.stream?.destroy();
}
