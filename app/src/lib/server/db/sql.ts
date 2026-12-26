/** Pieces of SQL shared by the queues. The database's clock decides, never a worker's. */
import { setTimeout as sleep } from 'node:timers/promises';
import { sql } from 'drizzle-orm';

export const now = sql`UTC_TIMESTAMP(3)`;
export const fromNow = (seconds: number) => sql`TIMESTAMPADD(SECOND, ${seconds}, UTC_TIMESTAMP(3))`;
export const affected = (result: unknown) => (result as [{ affectedRows: number }])[0].affectedRows;

/** For every update that lets a recording's text go: both texts, or one would stay behind. */
export const noText = { transcript: null, previousTranscript: null, previousBy: null };

/**
 * Runs it again when MySQL chose it to give way to another transaction. It was undone as a whole,
 * so `run` must be one statement or one transaction.
 */
export async function retried<T>(run: () => Promise<T>): Promise<T> {
	for (let tries = 1; ; tries++) {
		try {
			return await run();
		} catch (err) {
			const { code, cause } = err as { code?: string; cause?: { code?: string } };
			if ((cause?.code ?? code) !== 'ER_LOCK_DEADLOCK' || tries >= 8) throw err;
			await sleep(Math.random() * 20 * tries);
		}
	}
}
