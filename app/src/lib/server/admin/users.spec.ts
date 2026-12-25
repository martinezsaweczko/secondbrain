import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CurrentUser } from '../../types.ts';
import { findUserById } from '../auth/accounts.ts';
import { resolveSession } from '../auth/current.ts';
import { createSession, findSession } from '../auth/sessions.ts';
import { hashToken } from '../auth/session.ts';
import { users, type UserRole, type UserStatus } from '../db/schema.ts';
import { createTestDb, type TestDb } from '../db/test-db.ts';
import { applyAdminAction, deleteUser, groupByStatus, listUsers } from './users.ts';

let t: TestDb;
beforeAll(async () => {
	t = await createTestDb();
}, 60_000);
afterAll(async () => {
	await t.drop();
});

const at = new Date('2026-11-19T10:00:00Z');
let seq = 0;

async function make(status: UserStatus, role: UserRole = 'user') {
	seq += 1;
	const [{ id }] = await t.db
		.insert(users)
		.values({
			email: `u${seq}@example.com`,
			googleSub: `sub-${seq}`,
			name: `User ${seq}`,
			status,
			role,
			createdAt: new Date(at.getTime() + seq * 1000),
			approvedAt: status === 'approved' ? at : null
		})
		.$returningId();
	return id;
}

const asActor = (id: number): CurrentUser => ({
	id,
	email: 'admin@example.com',
	name: 'Admin',
	role: 'admin',
	status: 'approved'
});
const get = async (id: number) => (await findUserById(t.db, id))!;
const refused = (error: string) => ({ ok: false, error });

/** A device signed in as this account, and whether it still is. */
async function device(id: number) {
	const token = await createSession(t.db, id);
	return async () => (await resolveSession(token, (hash) => findSession(t.db, hash))) !== null;
}

let admin = 0;
beforeEach(async () => {
	await t.db.delete(users);
	admin = await make('approved', 'admin');
});

describe('admin actions', () => {
	it('approves a pending user and records who and when', async () => {
		const id = await make('pending');
		expect(await applyAdminAction(t.db, asActor(admin), 'approve', id, at)).toEqual({ ok: true });
		expect(await get(id)).toMatchObject({
			status: 'approved',
			approvedBy: admin
		});
		expect((await get(id)).approvedAt?.toISOString()).toBe(at.toISOString());
		expect(await applyAdminAction(t.db, asActor(admin), 'approve', id)).toEqual(
			refused('invalid-state')
		);
	});

	it('blocking ends every session of that account, and unblocking brings none back', async () => {
		const id = await make('approved');
		const other = await make('approved');
		const [phone, laptop, theirs] = [await device(id), await device(id), await device(other)];
		expect(await applyAdminAction(t.db, asActor(admin), 'block', id, at)).toEqual({ ok: true });
		expect(await get(id)).toMatchObject({ status: 'blocked' });
		expect((await get(id)).blockedAt?.toISOString()).toBe(at.toISOString());
		expect([await phone(), await laptop(), await theirs()]).toEqual([false, false, true]);
		expect(await applyAdminAction(t.db, asActor(admin), 'unblock', id)).toEqual({ ok: true });
		expect(await get(id)).toMatchObject({ status: 'approved', blockedAt: null });
		expect(await phone()).toBe(false);
	});

	it('demoting ends that account’s sessions; promoting does not', async () => {
		const id = await make('approved');
		const phone = await device(id);
		expect(await applyAdminAction(t.db, asActor(admin), 'promote', id)).toEqual({ ok: true });
		expect(await get(id)).toMatchObject({ role: 'admin' });
		expect(await phone()).toBe(true);
		expect(await applyAdminAction(t.db, asActor(admin), 'demote', id)).toEqual({ ok: true });
		expect(await get(id)).toMatchObject({ role: 'user' });
		expect(await phone()).toBe(false);
	});

	it('keeps the sessions when the change is refused', async () => {
		await make('approved', 'admin');
		const phone = await device(admin);
		expect(await applyAdminAction(t.db, asActor(admin), 'block', admin)).toEqual(refused('self'));
		expect(await phone()).toBe(true);
	});

	it('leaves only the hash of a token in the database', async () => {
		const token = await createSession(t.db, admin);
		const [rows] = await t.pool.query('SELECT * FROM sessions');
		expect(JSON.stringify(rows)).toContain(hashToken(token));
		expect(JSON.stringify(rows)).not.toContain(token);
	});

	it('refuses blocking, demoting or deleting yourself', async () => {
		await make('approved', 'admin'); // not the last admin, so only the self rule applies
		for (const action of ['block', 'demote'] as const) {
			expect(await applyAdminAction(t.db, asActor(admin), action, admin)).toEqual(refused('self'));
		}
		expect(await deleteUser(t.db, asActor(admin), admin)).toEqual(refused('self'));
		expect(await get(admin)).toMatchObject({ status: 'approved', role: 'admin' });
	});

	it('refuses an actor who is no longer an admin, whatever the cached user says', async () => {
		const id = await make('pending');
		for (const stale of [await make('approved'), await make('blocked', 'admin'), 999_999]) {
			expect(await applyAdminAction(t.db, asActor(stale), 'approve', id)).toEqual(
				refused('not-admin')
			);
			expect(await deleteUser(t.db, asActor(stale), id)).toEqual(refused('not-admin'));
		}
		expect((await get(id)).status).toBe('pending');
	});

	it('never removes the last admin, even when two admins act on each other at once', async () => {
		for (const action of ['block', 'demote'] as const) {
			await t.db.delete(users);
			const a = await make('approved', 'admin');
			const b = await make('approved', 'admin');
			const results = await Promise.all([
				applyAdminAction(t.db, asActor(a), action, b),
				applyAdminAction(t.db, asActor(b), action, a)
			]);
			expect(results.filter((r) => r.ok)).toHaveLength(1);
			const left = (await listUsers(t.db)).filter(
				(r) => r.role === 'admin' && r.status === 'approved'
			);
			expect(left).toHaveLength(1);
		}
	});

	it('refuses unknown ids', async () => {
		expect(await applyAdminAction(t.db, asActor(admin), 'approve', 999_999)).toEqual(
			refused('not-found')
		);
		expect(await deleteUser(t.db, asActor(admin), 999_999)).toEqual(refused('not-found'));
	});

	it('lists accounts oldest first and groups them by status', async () => {
		const p = await make('pending');
		const b = await make('blocked');
		const groups = groupByStatus(await listUsers(t.db));
		expect(groups.pending.map((r) => r.id)).toEqual([p]);
		expect(groups.blocked.map((r) => r.id)).toEqual([b]);
		expect(groups.approved.map((r) => r.id)).toEqual([admin]);
	});

	it('deletes an account, keeps the people it approved and ends its sessions', async () => {
		const reader = await make('approved');
		const other = await make('approved');
		await t.db.update(users).set({ approvedBy: reader }).where(eq(users.id, other));
		const phone = await device(reader);
		expect(await phone()).toBe(true);

		expect(await deleteUser(t.db, asActor(admin), reader)).toEqual({ ok: true });
		expect(await phone()).toBe(false);
		const [rows] = await t.pool.query('SELECT * FROM sessions WHERE user_id = ?', [reader]);
		expect(rows).toEqual([]);
		expect((await get(other)).approvedBy).toBeNull();
	});
});
