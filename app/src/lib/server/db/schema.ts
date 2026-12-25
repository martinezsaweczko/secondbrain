/**
 * Database schema (MySQL 8.4, Drizzle). Change it here, then `pnpm db:generate` writes the
 * migration into /drizzle; the server applies pending migrations at startup.
 * Times are DATETIME in UTC: the pool runs with `timezone: 'Z'` and the app always sets them.
 */
import {
	char,
	datetime,
	index,
	int,
	mediumtext,
	mysqlEnum,
	mysqlTable,
	text,
	uniqueIndex,
	varchar
} from 'drizzle-orm/mysql-core';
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

/**
 * `writing` and `done` come with the notes. `discarded` is what is left of a discarded recording:
 * no text and no audio, only its ids, so that a repeated upload cannot bring it back.
 */
export const RECORDING_STATES = [
	'uploaded',
	'transcribing',
	'review',
	'approved',
	'failed',
	'discarded'
] as const;
export type RecordingState = (typeof RECORDING_STATES)[number];

/** One recording and its place in the queue. The audio is a file; only its path is here. */
export const recordings = mysqlTable(
	'recordings',
	{
		id: char('id', { length: 36 }).primaryKey(),
		userId: int('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		/** Chosen by the phone: the same upload sent twice is one recording. */
		clientId: char('client_id', { length: 36 }).notNull(),
		state: mysqlEnum('state', RECORDING_STATES).notNull().default('uploaded'),
		/** Relative to RECORDINGS_DIR; null once the file is gone. */
		audioFile: varchar('audio_file', { length: 100 }),
		/** One digit of loudness per tenth of a second, for the voice page. Goes with the audio. */
		levels: text('levels'),
		seconds: int('seconds').notNull().default(0),
		transcript: mediumtext('transcript'),
		language: varchar('language', { length: 8 }),
		attempts: int('attempts').notNull().default(0),
		/** Who holds the lease. Every write of a worker is guarded by it. */
		token: char('token', { length: 36 }),
		/** While transcribing: the end of the lease. While uploaded: not before this time. */
		leaseUntil: datetime('lease_until', { fsp: 3 }),
		errorCode: varchar('error_code', { length: 32 }),
		recordedAt: datetime('recorded_at', { fsp: 3 }).notNull(),
		createdAt: datetime('created_at', { fsp: 3 }).notNull(),
		updatedAt: datetime('updated_at', { fsp: 3 }).notNull(),
		startedAt: datetime('started_at', { fsp: 3 }),
		approvedAt: datetime('approved_at', { fsp: 3 })
	},
	(table) => [
		uniqueIndex('recordings_user_client_uq').on(table.userId, table.clientId),
		index('recordings_user_state_idx').on(table.userId, table.state, table.createdAt),
		index('recordings_state_lease_idx').on(table.state, table.leaseUntil)
	]
);

export type RecordingRow = typeof recordings.$inferSelect;
