/**
 * Google accounts in the `users` table: registration and lookups.
 * Pure over a Drizzle handle (tests pass a throwaway database).
 */
import { eq } from 'drizzle-orm';
import type { Db } from '../db/index.ts';
import { users, type UserRow } from '../db/schema.ts';
import type { VerifiedIdentity } from './google.ts';
import { OidcError, PLAIN_ADDRESS } from './oidc.ts';

/** `ADMIN_EMAILS` as a set of lowercase addresses; anything but plain ASCII is ignored. */
export function parseAdminEmails(raw: string | undefined): Set<string> {
	return new Set(
		(raw ?? '')
			.split(/[,\s;]+/)
			// before lowercasing, which turns some non-ASCII letters into ASCII ones
			.filter((e) => PLAIN_ADDRESS.test(e) && e.includes('@'))
			.map((e) => e.toLowerCase())
	);
}

export async function findUserById(db: Db, id: number): Promise<UserRow | null> {
	const [row] = await db.select().from(users).where(eq(users.id, id)).limit(1);
	return row ?? null;
}

export async function findUserByEmail(db: Db, email: string): Promise<UserRow | null> {
	const [row] = await db.select().from(users).where(eq(users.email, email)).limit(1);
	return row ?? null;
}

const findUserBySub = async (db: Db, sub: string): Promise<UserRow | null> => {
	const [row] = await db.select().from(users).where(eq(users.googleSub, sub)).limit(1);
	return row ?? null;
};

const isDuplicate = (err: unknown) =>
	(err as { code?: string })?.code === 'ER_DUP_ENTRY' ||
	(err as { cause?: { code?: string } })?.cause?.code === 'ER_DUP_ENTRY';

/**
 * Record a verified Google sign-in and return the user's row.
 * - Known `sub`: refresh name, picture and last login (and the email, unless another row has it).
 * - Unknown `sub`: register as `pending` / `user`.
 * - At every sign-in, a verified email listed in ADMIN_EMAILS is made an approved admin, whatever
 *   the row said before. Emails that are not listed are never demoted by this.
 * Throws OidcError('conflict') when the email already belongs to another Google account.
 */
export async function signInGoogleUser(
	db: Db,
	identity: VerifiedIdentity,
	adminEmails: Set<string>,
	now = new Date(),
	retry = true
): Promise<UserRow> {
	const profile = { name: identity.name, pictureUrl: identity.picture, lastLoginAt: now };
	const listed = adminEmails.has(identity.email);
	const adminFields = { status: 'approved', role: 'admin', blockedAt: null } as const;
	try {
		const known = await findUserBySub(db, identity.sub);
		if (known) {
			const changes: Partial<typeof users.$inferInsert> = { ...profile };
			if (known.email !== identity.email && !(await findUserByEmail(db, identity.email))) {
				changes.email = identity.email;
			}
			if (listed) Object.assign(changes, adminFields, { approvedAt: known.approvedAt ?? now });
			await db.update(users).set(changes).where(eq(users.id, known.id));
			return (await findUserById(db, known.id))!;
		}

		const [created] = await db
			.insert(users)
			.values({
				email: identity.email,
				googleSub: identity.sub,
				...profile,
				...(listed ? { ...adminFields, approvedAt: now } : {}),
				createdAt: now
			})
			.$returningId();
		return (await findUserById(db, created.id))!;
	} catch (err) {
		if (!isDuplicate(err)) throw err;
		// either two first sign-ins of this account racing (read the winner's row), or the email
		// belongs to another Google account
		if (retry && (await findUserBySub(db, identity.sub))) {
			return signInGoogleUser(db, identity, adminEmails, now, false);
		}
		throw new OidcError('conflict', 'email already linked to another Google account');
	}
}
