/**
 * Database schema (MySQL 8.4, Drizzle). Change it here, then `pnpm db:generate` writes the
 * migration into /drizzle; the server applies pending migrations at startup.
 * Times are DATETIME in UTC: the pool runs with `timezone: 'Z'` and the app always sets them.
 */
import {
	boolean,
	char,
	datetime,
	decimal,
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
	lastLoginAt: datetime('last_login_at'),
	/** How long finished recordings and questions are kept. 0: forever. */
	historyMonths: int('history_months').notNull().default(6),
	/** One of SPEECH_MODELS. Text, not an enum: a new model then needs no migration. */
	speechModel: varchar('speech_model', { length: 16 }).notNull().default('whisper'),
	/** The folders Claude may change notes in: a JSON array (see notes/folders.ts). Null: none. */
	editableFolders: text('editable_folders')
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
 * After `approved` the notes have a queue of their own (`note_jobs`). `discarded` is what is left
 * of a discarded recording: no text and no audio, only its ids, so that a repeated upload cannot
 * bring it back.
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

/** A spoken question becomes a row in `questions` once it is text, and is `discarded` here. */
export const PURPOSES = ['note', 'question'] as const;
export type Purpose = (typeof PURPOSES)[number];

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
		purpose: mysqlEnum('purpose', PURPOSES).notNull().default('note'),
		/** Of the person, for a question: so that "yesterday" is their yesterday. */
		timezone: varchar('timezone', { length: 64 }),
		/** Relative to RECORDINGS_DIR; null once the file is gone. */
		audioFile: varchar('audio_file', { length: 100 }),
		/** One digit of loudness per tenth of a second, for the voice page. Goes with the audio. */
		levels: text('levels'),
		seconds: int('seconds').notNull().default(0),
		/** How long Whisper took for it, for the metrics. */
		transcribeMs: int('transcribe_ms'),
		transcript: mediumtext('transcript'),
		language: varchar('language', { length: 8 }),
		/** Asked for with "Transcribe again". Null: whatever the person's setting says. */
		wantedModel: varchar('wanted_model', { length: 16 }),
		/** The model `transcript` came from, as the service said. Null: it did not say. */
		heardBy: varchar('heard_by', { length: 16 }),
		/**
		 * The text before "Transcribe again", with the person's edits. While the new one is on its
		 * way it is what to go back to; at the review it is the other of two to choose from.
		 */
		previousTranscript: mediumtext('previous_transcript'),
		previousBy: varchar('previous_by', { length: 16 }),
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

/**
 * `queued` and `writing` are the way to `done`; `undoing` is the way from `done` to `undone`.
 * Undo that could not remove everything goes back to `done`.
 */
export const NOTE_JOB_STATES = [
	'queued',
	'writing',
	'done',
	'failed',
	'undoing',
	'undone'
] as const;
export type NoteJobState = (typeof NOTE_JOB_STATES)[number];

/**
 * Turning one approved text into notes. A row exists only once someone asked for it, so texts
 * approved before this feature, and those of people without a vault, are never picked up.
 */
export const noteJobs = mysqlTable(
	'note_jobs',
	{
		recordingId: char('recording_id', { length: 36 })
			.primaryKey()
			.references(() => recordings.id, { onDelete: 'cascade' }),
		state: mysqlEnum('state', NOTE_JOB_STATES).notNull().default('queued'),
		attempts: int('attempts').notNull().default(0),
		/** Who holds the lease. Every write of the worker is guarded by it. */
		token: char('token', { length: 36 }),
		/** While held: the end of the lease. While waiting: not before this time. */
		leaseUntil: datetime('lease_until', { fsp: 3 }),
		errorCode: varchar('error_code', { length: 32 }),
		/** The person's time zone, so that "tomorrow" is their tomorrow. */
		timezone: varchar('timezone', { length: 64 }),
		/** Claude's suggestions, a JSON array of texts. */
		suggestions: text('suggestions'),
		requestedAt: datetime('requested_at', { fsp: 3 }).notNull(),
		startedAt: datetime('started_at', { fsp: 3 }),
		updatedAt: datetime('updated_at', { fsp: 3 }).notNull()
	},
	(table) => [index('note_jobs_state_lease_idx').on(table.state, table.leaseUntil)]
);

/**
 * `planned`: decided, and perhaps in the vault already. `published`: in the vault. After Undo:
 * `removed`, or for an edit put back as it was; `changed`, edited since and so kept; `missing`, no
 * longer where it was put. `skipped`: an edit not made, as the note changed while Claude worked.
 */
export const NOTE_STATUSES = [
	'planned',
	'published',
	'removed',
	'changed',
	'missing',
	'skipped'
] as const;
export type NoteStatus = (typeof NOTE_STATUSES)[number];

/** A new note (or text added to a daily note), or a change to a note that was there. */
export const NOTE_ACTIONS = ['create', 'edit'] as const;
export type NoteAction = (typeof NOTE_ACTIONS)[number];

/** The notes of a job, stored before any reaches the vault: a crash resumes from here. */
export const notes = mysqlTable(
	'notes',
	{
		id: char('id', { length: 36 }).primaryKey(),
		recordingId: char('recording_id', { length: 36 })
			.notNull()
			.references(() => noteJobs.recordingId, { onDelete: 'cascade' }),
		position: int('position').notNull(),
		/** Where in the vault it was put. */
		folder: varchar('folder', { length: 500 }).notNull().default('inbox'),
		/** Its name there. */
		file: varchar('file', { length: 120 }).notNull(),
		title: varchar('title', { length: 200 }).notNull(),
		content: mediumtext('content').notNull(),
		/** Of the content as created: Undo removes only a file that still has it. */
		sha256: char('sha256', { length: 64 }).notNull(),
		status: mysqlEnum('status', NOTE_STATUSES).notNull().default('planned'),
		action: mysqlEnum('action', NOTE_ACTIONS).notNull().default('create'),
		/** Of an edit: the note as it was, for Undo, and its hash. */
		beforeContent: mediumtext('before_content'),
		beforeSha256: char('before_sha256', { length: 64 }),
		createdAt: datetime('created_at', { fsp: 3 }).notNull()
	},
	(table) => [uniqueIndex('notes_recording_position_uq').on(table.recordingId, table.position)]
);

export type NoteRow = typeof notes.$inferSelect;

/**
 * Every name a note ever had in the vault, also after its recording was undone or discarded. The
 * worker never uses a name twice: Obsidian Sync may still know the old note, and a new one in its
 * place looks like a restored backup, which stops the sync. Only a hash, so that nothing readable
 * stays of a discarded text.
 */
export const noteNames = mysqlTable('note_names', {
	/** SHA-256 of the name in lower case. */
	name: char('name', { length: 64 }).primaryKey(),
	/** The note that has it, so that a retry gets the same name. No foreign key: this outlives it. */
	noteId: char('note_id', { length: 36 }).notNull()
});

export const QUESTION_STATES = ['queued', 'answering', 'done', 'failed'] as const;
export type QuestionState = (typeof QUESTION_STATES)[number];

/** A note the answer rests on, as it was then. `[1]` in the answer is the first of them. */
export interface Source {
	/** Relative to the vault; empty for its top. */
	folder: string;
	file: string;
	title: string;
	/** From the note itself, when it has one: YYYY-MM-DD. */
	date: string | null;
	/** A few words of it, as plain text. */
	excerpt: string;
}

/** A question about the vault and its answer. A spoken one has the id of its recording. */
export const questions = mysqlTable(
	'questions',
	{
		id: char('id', { length: 36 }).primaryKey(),
		userId: int('user_id')
			.notNull()
			.references(() => users.id, { onDelete: 'cascade' }),
		text: text('text').notNull(),
		state: mysqlEnum('state', QUESTION_STATES).notNull().default('queued'),
		/** Grows while Claude writes it; whole once `done`. */
		answer: mediumtext('answer'),
		/** False: the vault has no answer. Null until `done`. */
		found: boolean('found'),
		/** JSON, `Source[]`. */
		sources: mediumtext('sources'),
		attempts: int('attempts').notNull().default(0),
		/** Who holds the lease. Every write of the worker is guarded by it. */
		token: char('token', { length: 36 }),
		leaseUntil: datetime('lease_until', { fsp: 3 }),
		errorCode: varchar('error_code', { length: 32 }),
		timezone: varchar('timezone', { length: 64 }),
		askedAt: datetime('asked_at', { fsp: 3 }).notNull(),
		startedAt: datetime('started_at', { fsp: 3 }),
		answeredAt: datetime('answered_at', { fsp: 3 }),
		updatedAt: datetime('updated_at', { fsp: 3 }).notNull()
	},
	(table) => [
		index('questions_user_asked_idx').on(table.userId, table.askedAt),
		index('questions_state_lease_idx').on(table.state, table.leaseUntil)
	]
);

export type QuestionRow = typeof questions.$inferSelect;

export const RUN_KINDS = ['notes', 'ask'] as const;

/**
 * What each run of Claude took, recorded before it starts. It holds no text, and outlives what it
 * was for: deleting history must not make room under the daily limits.
 */
export const noteRuns = mysqlTable(
	'note_runs',
	{
		id: int('id').autoincrement().primaryKey(),
		kind: mysqlEnum('kind', RUN_KINDS).notNull().default('notes'),
		recordingId: char('recording_id', { length: 36 }).references(() => recordings.id, {
			onDelete: 'set null'
		}),
		questionId: char('question_id', { length: 36 }).references(() => questions.id, {
			onDelete: 'set null'
		}),
		model: varchar('model', { length: 100 }).notNull(),
		/** `started` until it ends, so for good if the worker died. Then `ok` or an error code. */
		outcome: varchar('outcome', { length: 32 }).notNull(),
		durationMs: int('duration_ms').notNull(),
		/** Null when the run was cut off before Claude Code reported it. */
		costUsd: decimal('cost_usd', { precision: 10, scale: 6 }),
		turns: int('turns'),
		inputTokens: int('input_tokens'),
		outputTokens: int('output_tokens'),
		cacheReadTokens: int('cache_read_tokens'),
		cacheWriteTokens: int('cache_write_tokens'),
		createdAt: datetime('created_at', { fsp: 3 }).notNull()
	},
	(table) => [index('note_runs_recording_idx').on(table.recordingId)]
);
