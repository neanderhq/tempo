import { and, asc, count, eq } from 'drizzle-orm';
import { members } from '../../db/schema';
import { canManageMember, jsonError, jsonOk, pagination, readJson, requireActor, runRoute } from '../../lib/api';
import { audit } from '../../lib/timesheet';

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const { page, pageSize, offset } = pagination(request, { pageSize: 50, maxPageSize: 100 });
    const conditions = actor.role === 'admin' ? eq(members.companyId, actor.companyId) : actor.role === 'manager' ? and(eq(members.companyId, actor.companyId), eq(members.managerId, actor.memberId)) : and(eq(members.companyId, actor.companyId), eq(members.id, actor.memberId));
    const [{ total }] = await db.select({ total: count() }).from(members).where(conditions);
    const rows = await db.select().from(members).where(conditions).orderBy(asc(members.id)).limit(pageSize).offset(offset); return jsonOk({ items: rows, page, pageSize, total });
  });
}

export async function PATCH(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const body = await readJson<{ id?: string; role?: 'admin' | 'manager' | 'member'; managerId?: string | null; teamId?: string | null; timezone?: string | null; active?: boolean }>(request);
    if (!body.id) return jsonError('Member id is required.');
    const [target] = await db.select().from(members).where(and(eq(members.companyId, actor.companyId), eq(members.id, body.id))).limit(1);
    if (!target) return jsonError('Member not found.', 404);
    if (!canManageMember(actor, target) && target.id !== actor.memberId) return jsonError('You cannot manage this member.', 403);
    if (actor.memberId === target.id && body.active === false) {
      const [{ adminCount }] = await db.select({ adminCount: count() }).from(members).where(and(eq(members.companyId, actor.companyId), eq(members.role, 'admin'), eq(members.active, true)));
      if (adminCount <= 1) return jsonError('The sole-admin guard prevents self-deactivation.', 409);
    }
    if (actor.memberId === target.id && body.role && body.role !== 'admin') {
      const [{ adminCount }] = await db.select({ adminCount: count() }).from(members).where(and(eq(members.companyId, actor.companyId), eq(members.role, 'admin'), eq(members.active, true)));
      if (adminCount <= 1) return jsonError('The company must keep one active admin.', 409);
    }
    if (actor.role === 'member' && (body.role || body.managerId || body.teamId || body.active !== undefined)) return jsonError('Members may only update their own timezone.', 403);
    if (actor.role === 'manager' && (body.role || body.managerId || body.teamId || body.active === false)) return jsonError('Managers may only update member timezone.', 403);
    const values: Partial<typeof members.$inferInsert> = {};
    if (body.role !== undefined) values.role = body.role;
    if (body.managerId !== undefined) values.managerId = body.managerId;
    if (body.teamId !== undefined) values.teamId = body.teamId;
    if (body.timezone !== undefined) values.timezone = body.timezone;
    if (body.active !== undefined) { values.active = body.active; values.deactivatedAt = body.active ? null : new Date(); }
    const [updated] = await db.update(members).set(values).where(and(eq(members.companyId, actor.companyId), eq(members.id, target.id))).returning();
    await db.transaction(async (tx) => audit(tx, actor.companyId, actor.memberId, 'member_updated', target.id, { changes: values }));
    return jsonOk(updated);
  });
}
