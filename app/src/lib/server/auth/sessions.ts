/** The `sessions` table. Pure over a Drizzle handle or transaction. */
import { and, desc, eq, gt, inArray, lt, ne } from 'drizzle-orm';
import type { Db } from '../db/index.ts';
import { sessions, users, type UserRow } from '../db/schema.ts';
import {
	hashToken,
	newSessionToken,
	SESSION_RENEW_AFTER_SECONDS,
	SESSION_TTL_SECONDS
} from './session.ts';

export interface SessionRow {
	user: UserRow;
	createdAt: Date;
	lastRenewedAt: Date;
	expiresAt: Date;
}

/** A person keeps the newest this many; an older device has to sign in again. */
export const MAX_SESSIONS = 20;

const later = (from: Date, seconds: number) => new Date(from.getTime() + seconds * 1000);

export async function deleteSession(db: Db, hash: string): Promise<void> {
	await db.delete(sessions).where(eq(sessions.tokenHash, hash));
}

/** Sign out everywhere, block and demote. Pass the transaction of the change itself. */
export async function deleteUserSessions(db: Pick<Db, 'delete'>, userId: number): Promise<void> {
	await db.delete(sessions).where(eq(sessions.userId, userId));
}

/**
 * A new session, returning the token for the cookie. It replaces the one this device had, and
 * sweeps expired rows, which only needs doing as often as people sign in.
 */
export async function createSession(
	db: Db,
	userId: number,
	replacing?: string,
	now = new Date()
): Promise<string> {
	await db.delete(sessions).where(lt(sessions.expiresAt, now));
	if (replacing) await deleteSession(db, hashToken(replacing));
	const token = newSessionToken();
	await db.insert(sessions).values({
		tokenHash: hashToken(token),
		userId,
		createdAt: now,
		lastRenewedAt: now,
		expiresAt: later(now, SESSION_TTL_SECONDS)
	});
	const others = await db
		.select({ hash: sessions.tokenHash })
		.from(sessions)
		.where(and(eq(sessions.userId, userId), ne(sessions.tokenHash, hashToken(token))))
		.orderBy(desc(sessions.createdAt), desc(sessions.lastRenewedAt));
	const excess = others.slice(MAX_SESSIONS - 1).map((row) => row.hash);
	if (excess.length) await db.delete(sessions).where(inArray(sessions.tokenHash, excess));
	return token;
}

export async function findSession(db: Db, hash: string): Promise<SessionRow | null> {
	const [row] = await db
		.select({
			user: users,
			createdAt: sessions.createdAt,
			lastRenewedAt: sessions.lastRenewedAt,
			expiresAt: sessions.expiresAt
		})
		.from(sessions)
		.innerJoin(users, eq(users.id, sessions.userId))
		.where(eq(sessions.tokenHash, hash))
		.limit(1);
	return row ?? null;
}

/**
 * Extend a session that is due. An UPDATE only: a row that has been deleted stays deleted.
 * False when nothing changed (deleted, expired, or another request got there first).
 */
export async function renewSession(db: Db, hash: string, now = new Date()): Promise<boolean> {
	const [result] = await db
		.update(sessions)
		.set({ lastRenewedAt: now, expiresAt: later(now, SESSION_TTL_SECONDS) })
		.where(
			and(
				eq(sessions.tokenHash, hash),
				gt(sessions.expiresAt, now),
				lt(sessions.lastRenewedAt, later(now, -SESSION_RENEW_AFTER_SECONDS))
			)
		);
	return result.affectedRows === 1;
}
