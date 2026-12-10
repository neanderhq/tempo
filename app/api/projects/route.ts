import { and, eq, inArray, isNull } from 'drizzle-orm';
import { clients, companies, members, projectMembers, projects } from '../../db/schema';
import { jsonError, jsonOk, readJson, requireActor, requireProjectAccess, requireRole, runRoute } from '../../lib/api';

type Database = Awaited<ReturnType<typeof requireActor>>['db'];

// Returns the de-duplicated ids when every one is an active member of the company, otherwise null.
async function resolveMemberIds(db: Database, companyId: string, memberIds: string[]) {
  const ids = [...new Set(memberIds)];
  if (!ids.length) return ids;
  const found = await db.select({ id: members.id }).from(members).where(and(eq(members.companyId, companyId), inArray(members.id, ids), eq(members.active, true)));
  return found.length === ids.length ? ids : null;
}

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const includeArchived = new URL(request.url).searchParams.get('archived') === 'true';
    if (actor.role === 'member') {
      const rows = await db.select({ project: projects, membership: projectMembers }).from(projectMembers).innerJoin(projects, and(eq(projects.id, projectMembers.projectId), eq(projects.companyId, actor.companyId))).where(and(eq(projectMembers.companyId, actor.companyId), eq(projectMembers.memberId, actor.memberId), includeArchived ? eq(projects.companyId, actor.companyId) : isNull(projects.archivedAt)));
      return jsonOk(rows.map((row) => row.project));
    }
    const rows = await db.select().from(projects).where(includeArchived ? eq(projects.companyId, actor.companyId) : and(eq(projects.companyId, actor.companyId), isNull(projects.archivedAt)));
    // Managers and admins also see who is on each project so they can assign people.
    const assigned = await db.select({ projectId: projectMembers.projectId, memberId: projectMembers.memberId }).from(projectMembers).where(eq(projectMembers.companyId, actor.companyId));
    return jsonOk(rows.map((project) => ({ ...project, memberIds: assigned.filter((row) => row.projectId === project.id).map((row) => row.memberId) })));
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
    const memberIds = body.memberIds ? await resolveMemberIds(db, actor.companyId, body.memberIds) : [];
    if (!memberIds) return jsonError('One or more people are not in this company.', 400);
    const [project] = await db.insert(projects).values({ companyId: actor.companyId, clientId: body.clientId, name: body.name.trim(), code: body.code.trim(), billableDefault: body.billableDefault ?? true }).returning();
    if (memberIds.length) await db.insert(projectMembers).values(memberIds.map((memberId) => ({ companyId: actor.companyId, projectId: project.id, memberId }))).onConflictDoNothing();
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
    const memberIds = body.memberIds ? await resolveMemberIds(db, actor.companyId, body.memberIds) : undefined;
    if (memberIds === null) return jsonError('One or more people are not in this company.', 400);
    const changes = Object.fromEntries(Object.entries({ name: body.name?.trim(), code: body.code?.trim(), clientId: body.clientId, billableDefault: body.billableDefault, archivedAt: body.archived !== undefined ? (body.archived ? new Date() : null) : body.restore ? null : undefined }).filter(([, value]) => value !== undefined));
    const scope = and(eq(projects.companyId, actor.companyId), eq(projects.id, body.id));
    const project = await db.transaction(async (tx) => {
      // Match timer stops' company-before-project lock order before replacing assignments.
      await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, actor.companyId)).for('key share');
      const [row] = Object.keys(changes).length ? await tx.update(projects).set(changes).where(scope).returning() : await tx.select().from(projects).where(scope).limit(1).for('no key update');
      if (row && memberIds) {
        await tx.delete(projectMembers).where(and(eq(projectMembers.companyId, actor.companyId), eq(projectMembers.projectId, row.id)));
        if (memberIds.length) await tx.insert(projectMembers).values(memberIds.map((memberId) => ({ companyId: actor.companyId, projectId: row.id, memberId }))).onConflictDoNothing();
      }
      return row;
    });
    if (!project) return jsonError('Project not found.', 404);
    return jsonOk(project);
  });
}
