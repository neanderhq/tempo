import { and, eq, count } from 'drizzle-orm';
import { members } from '../../db/schema';
import { canManageMember, jsonError, jsonOk, readJson, requireActor, runRoute } from '../../lib/api';

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const url = new URL(request.url); const page = Math.max(1, Number(url.searchParams.get('page') ?? 1)); const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') ?? 50)));
    const conditions = actor.role === 'admin' ? eq(members.companyId, actor.companyId) : actor.role === 'manager' ? and(eq(members.companyId, actor.companyId), eq(members.managerId, actor.memberId)) : and(eq(members.companyId, actor.companyId), eq(members.id, actor.memberId));
    const rows = await db.select().from(members).where(conditions); return jsonOk({ items: rows.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total: rows.length });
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
    return jsonOk(updated);
  });
}
