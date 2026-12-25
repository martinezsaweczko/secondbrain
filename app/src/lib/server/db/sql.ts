/** Pieces of SQL shared by the queues. The database's clock decides, never a worker's. */
import { sql } from 'drizzle-orm';

export const now = sql`UTC_TIMESTAMP(3)`;
export const fromNow = (seconds: number) => sql`TIMESTAMPADD(SECOND, ${seconds}, UTC_TIMESTAMP(3))`;
export const affected = (result: unknown) => (result as [{ affectedRows: number }])[0].affectedRows;
