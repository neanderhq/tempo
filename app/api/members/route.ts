import { and, asc, count, eq, sql } from 'drizzle-orm';
import { authUser, companies, members } from '../../db/schema';
import { canManageMember, jsonError, jsonOk, pagination, readJson, requireActor, runRoute } from '../../lib/api';
import { audit } from '../../lib/timesheet';
import { isValidTimezone } from '../../lib/validation';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const { page, pageSize, offset } = pagination(request, { pageSize: 50, maxPageSize: 1000 });
    const conditions = actor.role === 'admin' ? eq(members.companyId, actor.companyId) : actor.role === 'manager' ? and(eq(members.companyId, actor.companyId), eq(members.managerId, actor.memberId)) : and(eq(members.companyId, actor.companyId), eq(members.id, actor.memberId));
    const [{ total }] = await db.select({ total: count() }).from(members).where(conditions);
    // Name and email come from the sign-in account so screens can show people rather than ids.
    const rows = await db.select({ member: members, name: authUser.name, email: authUser.email }).from(members).leftJoin(authUser, eq(authUser.id, members.userId)).where(conditions).orderBy(asc(sql`lower(coalesce(${authUser.name}, ${authUser.email}))`), asc(members.id)).limit(pageSize).offset(offset);
    return jsonOk({ items: rows.map(({ member, name, email }) => ({ ...member, name, email })), page, pageSize, total });
  });
}

export async function PATCH(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const body = await readJson<Record<string, unknown> | null>(request);
    if (!body || typeof body.id !== 'string' || !body.id) return jsonError('Member id is required.');
    const { id, role, managerId, teamId, timezone, active } = body;
    return db.transaction(async (tx) => {
      await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, actor.companyId)).for('update');
      const [requester] = await tx.select({
        companyId: members.companyId,
        memberId: members.id,
        role: members.role,
      }).from(members).where(and(
        eq(members.companyId, actor.companyId),
        eq(members.id, actor.memberId),
        eq(members.userId, actor.userId),
        eq(members.active, true),
      ));
      if (!requester) throw new Response('You are not in a company of this app.', { status: 403 });
      const targetScope = and(eq(members.companyId, actor.companyId), eq(members.id, id));
      const [target] = await tx.select().from(members).where(targetScope);
      if (!target) return jsonError('This person no longer exists.', 404);
      if (!canManageMember(requester, target) && target.id !== requester.memberId) return jsonError('You cannot change this person.', 403);
      if (requester.role !== 'admin' && Object.keys(body).some((field) => field !== 'id' && field !== 'timezone')) {
        return jsonError(requester.role === 'member' ? 'Members may only update their own timezone.' : 'Managers may only update member timezone.', 403);
      }
      if (role !== undefined && role !== 'admin' && role !== 'manager' && role !== 'member') return jsonError('Invalid member role.');
      if (managerId != null && (typeof managerId !== 'string' || !uuidPattern.test(managerId))) return jsonError('Invalid manager id.');
      if (teamId != null && (typeof teamId !== 'string' || !uuidPattern.test(teamId))) return jsonError('Invalid team id.');
      if (timezone != null && typeof timezone !== 'string') return jsonError('Timezone must be a string or null.');
      if (timezone && !isValidTimezone(timezone)) return jsonError('Choose a time zone from the list, for example Europe/Rome.');
      if (active !== undefined && typeof active !== 'boolean') return jsonError('Active must be a boolean.');
      const values: Partial<typeof members.$inferInsert> = {};
      if (role !== undefined) values.role = role;
      if (managerId !== undefined) values.managerId = managerId;
      if (teamId !== undefined) values.teamId = teamId;
      if (timezone !== undefined) values.timezone = timezone || null;
      if (active !== undefined) { values.active = active; values.deactivatedAt = active ? null : new Date(); }
      if (target.role === 'admin' && target.active && (active === false || (role !== undefined && role !== 'admin'))) {
        const [{ adminCount }] = await tx.select({ adminCount: count() }).from(members).where(and(eq(members.companyId, actor.companyId), eq(members.role, 'admin'), eq(members.active, true)));
        if (adminCount <= 1) return jsonError('The company needs at least one active admin. Make somebody else an admin first.', 409);
      }
      const [updated] = await tx.update(members).set(values).where(targetScope).returning();
      await audit(tx, actor.companyId, actor.memberId, 'member_updated', target.id, { changes: values });
      return jsonOk(updated);
    }, { isolationLevel: 'read committed' });
  });
}
