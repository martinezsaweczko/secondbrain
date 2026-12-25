/**
 * The admin side of accounts: list, approve, block, unblock, promote, demote, delete. Pure over a
 * Drizzle handle; the route only parses forms and invalidates the session cache. Blocking and
 * demoting delete the account's sessions in the same transaction; deleting cascades to them.
 */
import { asc, eq } from 'drizzle-orm';
import { deleteUserSessions } from '../auth/sessions.ts';
import type { CurrentUser } from '../../types.ts';
import type { Db } from '../db/index.ts';
import { users, type UserRole, type UserRow, type UserStatus } from '../db/schema.ts';

export type AdminError = 'not-admin' | 'not-found' | 'self' | 'last-admin' | 'invalid-state';
export type AdminResult = { ok: true } | { ok: false; error: AdminError };
export type AdminAction = 'approve' | 'block' | 'unblock' | 'promote' | 'demote';

const OK: AdminResult = { ok: true };
const fail = (error: AdminError): AdminResult => ({ ok: false, error });

export async function listUsers(db: Db): Promise<UserRow[]> {
	return db.select().from(users).orderBy(asc(users.createdAt), asc(users.id));
}

export function groupByStatus(rows: UserRow[]): Record<UserStatus, UserRow[]> {
	const groups: Record<UserStatus, UserRow[]> = { pending: [], approved: [], blocked: [] };
	for (const row of rows) groups[row.status].push(row);
	return groups;
}

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const isAdmin = (row: UserRow) => row.role === 'admin' && row.status === 'approved';

/**
 * Locks the (small) table in key order, so admin changes run one at a time and the rules are
 * checked against what is stored now, not against a cached actor: two admins cannot block each
 * other at once and leave none.
 */
async function lock(tx: Tx, actor: CurrentUser, id: number) {
	const rows = await tx.select().from(users).orderBy(asc(users.id)).for('update');
	const me = rows.find((r) => r.id === actor.id);
	const row = rows.find((r) => r.id === id);
	const lastAdmin = !!row && isAdmin(row) && rows.filter(isAdmin).length === 1;
	return { allowed: !!me && isAdmin(me), row, lastAdmin };
}

export async function applyAdminAction(
	db: Db,
	actor: CurrentUser,
	action: AdminAction,
	id: number,
	now = new Date()
): Promise<AdminResult> {
	return db.transaction(async (tx) => {
		const { allowed, row, lastAdmin } = await lock(tx, actor, id);
		if (!allowed) return fail('not-admin');
		if (!row) return fail('not-found');
		const self = id === actor.id;
		const update = async (changes: Record<string, unknown>) => {
			await tx.update(users).set(changes).where(eq(users.id, id));
			return OK;
		};
		const updateAndSignOut = async (changes: Record<string, unknown>) => {
			await deleteUserSessions(tx, id);
			return update(changes);
		};
		const approval = { status: 'approved', approvedAt: now, approvedBy: actor.id };

		switch (action) {
			case 'approve':
				if (row.status !== 'pending') return fail('invalid-state');
				return update(approval);
			case 'unblock':
				if (row.status !== 'blocked') return fail('invalid-state');
				return update({ ...approval, blockedAt: null });
			case 'block':
				if (row.status === 'blocked') return fail('invalid-state');
				if (self) return fail('self');
				if (lastAdmin) return fail('last-admin');
				return updateAndSignOut({ status: 'blocked', blockedAt: now });
			case 'promote':
			case 'demote': {
				const role: UserRole = action === 'promote' ? 'admin' : 'user';
				if (row.role === role || row.status !== 'approved') return fail('invalid-state');
				if (role === 'user' && self) return fail('self');
				if (role === 'user' && lastAdmin) return fail('last-admin');
				return role === 'user' ? updateAndSignOut({ role }) : update({ role });
			}
			default:
				return fail('invalid-state');
		}
	});
}

/** Deletes an account. Its sessions end on the next request: the user is no longer found. */
export async function deleteUser(db: Db, actor: CurrentUser, id: number): Promise<AdminResult> {
	return db.transaction(async (tx) => {
		const { allowed, row, lastAdmin } = await lock(tx, actor, id);
		if (!allowed) return fail('not-admin');
		if (!row) return fail('not-found');
		if (id === actor.id) return fail('self');
		if (lastAdmin) return fail('last-admin');
		await tx.delete(users).where(eq(users.id, id));
		return OK;
	});
}
