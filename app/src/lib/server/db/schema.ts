/**
 * Database schema (MySQL 8.4, Drizzle). Change it here, then `pnpm db:generate` writes the
 * migration into /drizzle; the server applies pending migrations at startup.
 * Times are DATETIME in UTC: the pool runs with `timezone: 'Z'` and the app always sets them.
 */
import { char, datetime, index, int, mysqlEnum, mysqlTable, varchar } from 'drizzle-orm/mysql-core';
import type { AnyMySqlColumn } from 'drizzle-orm/mysql-core';

export const USER_STATUSES = ['pending', 'approved', 'blocked'] as const;
export const USER_ROLES = ['user', 'admin'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];
export type UserRole = (typeof USER_ROLES)[number];

export const users = mysqlTable('users', {
	id: int('id').autoincrement().primaryKey(),
	/** Lowercase. `email` and `google_sub` are utf8mb4_bin (migrations 0003, 0004). */
	email: varchar('email', { length: 254 }).notNull().unique('users_email_uq'),
	/** Google's stable account id (`sub`). */
	googleSub: varchar('google_sub', { length: 255 }).notNull().unique('users_google_sub_uq'),
	name: varchar('name', { length: 200 }).notNull().default(''),
	pictureUrl: varchar('picture_url', { length: 2048 }),
	status: mysqlEnum('status', USER_STATUSES).notNull().default('pending'),
	role: mysqlEnum('role', USER_ROLES).notNull().default('user'),
	createdAt: datetime('created_at').notNull(),
	approvedAt: datetime('approved_at'),
	/** The approving admin; null when ADMIN_EMAILS approved. */
	approvedBy: int('approved_by').references((): AnyMySqlColumn => users.id, {
		onDelete: 'set null'
	}),
	blockedAt: datetime('blocked_at'),
	lastLoginAt: datetime('last_login_at')
});

export type UserRow = typeof users.$inferSelect;

/** One row per signed-in device. Deleting the row ends the session. */
export const sessions = mysqlTable(
	'sessions',
	{
		/** SHA-256 of the cookie's token, hex. The token itself is never stored. */
		tokenHash: char('token_hash', { length: 64 }).primaryKey(),
		userId: int('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		createdAt: datetime('created_at').notNull(),
		lastRenewedAt: datetime('last_renewed_at').notNull(),
		expiresAt: datetime('expires_at').notNull()
	},
	(table) => [index('sessions_expires_at_idx').on(table.expiresAt)]
);
