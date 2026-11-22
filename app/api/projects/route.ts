import { and, eq, inArray, isNull } from 'drizzle-orm';
import { clients, members, projectMembers, projects } from '../../db/schema';
import { jsonError, jsonOk, readJson, requireActor, requireProjectAccess, requireRole, runRoute } from '../../lib/api';

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const includeArchived = new URL(request.url).searchParams.get('archived') === 'true';
    if (actor.role === 'member') {
      const rows = await db.select({ project: projects, membership: projectMembers }).from(projectMembers).innerJoin(projects, and(eq(projects.id, projectMembers.projectId), eq(projects.companyId, actor.companyId))).where(and(eq(projectMembers.companyId, actor.companyId), eq(projectMembers.memberId, actor.memberId), includeArchived ? eq(projects.companyId, actor.companyId) : isNull(projects.archivedAt)));
      return jsonOk(rows.map((row) => row.project));
    }
    return jsonOk(await db.select().from(projects).where(includeArchived ? eq(projects.companyId, actor.companyId) : and(eq(projects.companyId, actor.companyId), isNull(projects.archivedAt))));
  });
}

export async function POST(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin', 'manager']);
    const body = await readJson<{ name?: string; code?: string; clientId?: string; billableDefault?: boolean; memberIds?: string[] }>(request);
    if (!body.name?.trim() || !body.code?.trim() || !body.clientId) return jsonError('Project name, code, and client are required.');
    const [client] = await db.select({ id: clients.id }).from(clients).where(and(eq(clients.companyId, actor.companyId), eq(clients.id, body.clientId), isNull(clients.archivedAt))).limit(1);
    if (!client) return jsonError('Client not found.', 404);
    const [project] = await db.insert(projects).values({ companyId: actor.companyId, clientId: body.clientId, name: body.name.trim(), code: body.code.trim(), billableDefault: body.billableDefault ?? true }).returning();
    if (body.memberIds?.length) {
      const valid = await db.select({ id: members.id }).from(members).where(and(eq(members.companyId, actor.companyId), inArray(members.id, body.memberIds), eq(members.active, true)));
      await db.insert(projectMembers).values(valid.map((member) => ({ companyId: actor.companyId, projectId: project.id, memberId: member.id }))).onConflictDoNothing();
    }
    return jsonOk(project, 201);
  });
}

export async function PATCH(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const body = await readJson<{ id?: string; name?: string; code?: string; clientId?: string; billableDefault?: boolean; archived?: boolean; restore?: boolean; memberIds?: string[] }>(request);
    if (!body.id) return jsonError('Project id is required.');
    await requireProjectAccess(db, actor, body.id, true);
    if (actor.role === 'member') return jsonError('Only managers and admins may edit projects.', 403);
    const [project] = await db.update(projects).set({ name: body.name?.trim(), code: body.code?.trim(), clientId: body.clientId, billableDefault: body.billableDefault, archivedAt: body.archived !== undefined ? (body.archived ? new Date() : null) : body.restore ? null : undefined }).where(and(eq(projects.companyId, actor.companyId), eq(projects.id, body.id))).returning();
    if (!project) return jsonError('Project not found.', 404);
    if (body.memberIds) {
      const valid = await db.select({ id: members.id }).from(members).where(and(eq(members.companyId, actor.companyId), inArray(members.id, body.memberIds), eq(members.active, true)));
      await db.delete(projectMembers).where(and(eq(projectMembers.companyId, actor.companyId), eq(projectMembers.projectId, project.id)));
      if (valid.length) await db.insert(projectMembers).values(valid.map((member) => ({ companyId: actor.companyId, projectId: project.id, memberId: member.id }))).onConflictDoNothing();
    }
    return jsonOk(project);
  });
}
