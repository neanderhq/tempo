import { and, eq, inArray, isNull, notInArray, or } from 'drizzle-orm';
import type { Database } from '../../db';
import { clients, companies, members, projectMembers, projects } from '../../db/schema';
import { type Actor, jsonError, jsonOk, readJson, requireActor, requireProjectAccess, requireRole, runRoute } from '../../lib/api';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

async function lockProjectCompany(tx: Tx, companyId: string) {
  // Member updates lock the company first. Assignment writes use the same order.
  await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)).for('key share');
}

function assignmentMemberScope(actor: Actor) {
  return and(eq(members.companyId, actor.companyId), actor.role === 'manager' ? or(eq(members.id, actor.memberId), eq(members.managerId, actor.memberId)) : undefined);
}

async function resolveMemberIds(tx: Tx, actor: Actor, memberIds: string[]) {
  const ids = [...new Set(memberIds)];
  if (!ids.length) return ids;
  const found = await tx.select({ id: members.id }).from(members).where(and(assignmentMemberScope(actor), inArray(members.id, ids), eq(members.active, true))).for('share');
  if (found.length !== ids.length) throw jsonError(actor.role === 'manager' ? 'One or more people cannot be assigned by this manager.' : 'One or more people are not in this company.');
  return ids;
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
    const name = body.name?.trim();
    const code = body.code?.trim();
    if (!name || !code || !body.clientId) return jsonError('Project name, code, and client are required.');
    const [client] = await db.select({ id: clients.id }).from(clients).where(and(eq(clients.companyId, actor.companyId), eq(clients.id, body.clientId), isNull(clients.archivedAt))).limit(1);
    if (!client) return jsonError('Client not found.', 404);
    const project = await db.transaction(async (tx) => {
      await lockProjectCompany(tx, actor.companyId);
      const memberIds = await resolveMemberIds(tx, actor, body.memberIds ?? []);
      const [row] = await tx.insert(projects).values({ companyId: actor.companyId, clientId: client.id, name, code, billableDefault: body.billableDefault ?? true }).returning();
      if (memberIds.length) await tx.insert(projectMembers).values(memberIds.map((memberId) => ({ companyId: actor.companyId, projectId: row.id, memberId }))).onConflictDoNothing();
      return row;
    });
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
    const changes = Object.fromEntries(Object.entries({ name: body.name?.trim(), code: body.code?.trim(), clientId: body.clientId, billableDefault: body.billableDefault, archivedAt: body.archived !== undefined ? (body.archived ? new Date() : null) : body.restore ? null : undefined }).filter(([, value]) => value !== undefined));
    const scope = and(eq(projects.companyId, actor.companyId), eq(projects.id, body.id));
    const project = await db.transaction(async (tx) => {
      await lockProjectCompany(tx, actor.companyId);
      // Lock the project even when only assignments change to serialize assignment edits.
      const [row] = Object.keys(changes).length ? await tx.update(projects).set(changes).where(scope).returning() : await tx.select().from(projects).where(scope).for('no key update').limit(1);
      if (row && body.memberIds) {
        const assignmentScope = and(eq(projectMembers.companyId, actor.companyId), eq(projectMembers.projectId, row.id));
        const requestedIds = [...new Set(body.memberIds)];
        let additions = requestedIds;
        if (actor.role === 'manager') {
          const assigned = await tx.select({ id: projectMembers.memberId }).from(projectMembers).where(assignmentScope);
          const assignedIds = new Set(assigned.map(({ id }) => id));
          additions = additions.filter((id) => !assignedIds.has(id));
        }
        const memberIds = await resolveMemberIds(tx, actor, additions);
        const omitted = requestedIds.length ? notInArray(projectMembers.memberId, requestedIds) : undefined;
        const manageable = actor.role === 'manager' ? tx.select({ id: members.id }).from(members).where(assignmentMemberScope(actor)).for('share') : undefined;
        await tx.delete(projectMembers).where(and(assignmentScope, omitted, manageable ? inArray(projectMembers.memberId, manageable) : undefined));
        if (memberIds.length) await tx.insert(projectMembers).values(memberIds.map((memberId) => ({ companyId: actor.companyId, projectId: row.id, memberId }))).onConflictDoNothing();
      }
      return row;
    });
    if (!project) return jsonError('Project not found.', 404);
    return jsonOk(project);
  });
}
