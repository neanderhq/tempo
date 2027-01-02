import { and, count, desc, eq, isNotNull, max, inArray, isNull, notInArray, or } from 'drizzle-orm';
import type { Database } from '../../db';
import { clients, companies, members, projectMembers, projects, tasks, timeEntries } from '../../db/schema';
import { cleanName, holdNames, nameTaken, sameName } from '../../lib/names';
import { audit } from '../../lib/timesheet';
import { type Actor, jsonError, jsonOk, readJson, requireActor, requireProjectAccess, requireRole, runRoute } from '../../lib/api';

type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

async function lockProjectCompany(tx: Tx, companyId: string) {
  // Member updates lock the company first. Assignment writes use the same order.
  await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)).for('key share');
}

function assignmentMemberScope(actor: Actor) {
  return and(eq(members.companyId, actor.companyId), actor.role === 'manager' ? or(eq(members.id, actor.memberId), eq(members.managerId, actor.memberId)) : undefined);
}

/** One client never has two projects with the same name, and a code stands for one project only. */
async function requireFree(tx: Tx, companyId: string, clientId: string, name: string | undefined, code: string | undefined, except?: string) {
  await holdNames(tx, companyId);
  const others = (await tx.select().from(projects).where(eq(projects.companyId, companyId))).filter((project) => project.id !== except);
  const named = name === undefined ? undefined : others.find((project) => project.clientId === clientId && sameName(project.name, name));
  if (named) throw nameTaken('project', named.name, Boolean(named.archivedAt));
  const coded = code === undefined ? undefined : others.find((project) => sameName(project.code, code));
  if (coded) throw new Response(`The code “${coded.code}” already belongs to ${coded.name}. Choose another one.`, { status: 409 });
  return others;
}
/** "Mobile app" becomes MA. A number follows when that is taken. */
function makeCode(name: string, taken: { code: string }[]) {
  const words = name.toUpperCase().match(/[\p{L}\p{N}]+/gu) ?? ['P'];
  const base = (words.length > 1 ? words.map((word) => word[0]).join('') : words[0]).slice(0, 6);
  for (let number = 1; ; number += 1) { const code = number === 1 ? base : `${base}-${number}`; if (!taken.some((project) => sameName(project.code, code))) return code; }
}
const cleanCode = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 40) || undefined : undefined;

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
    const search = new URL(request.url).searchParams, includeArchived = search.get('archived') === 'true';
    // Only the order for a quick choice: which projects this person tracked time on last.
    if (search.get('lastUsed') === 'true') {
      const rows = await db.select({ id: timeEntries.projectId }).from(timeEntries).where(and(eq(timeEntries.companyId, actor.companyId), eq(timeEntries.memberId, actor.memberId), isNull(timeEntries.deletedAt), isNotNull(timeEntries.projectId))).groupBy(timeEntries.projectId).orderBy(desc(max(timeEntries.workDate)), desc(max(timeEntries.updatedAt)), timeEntries.projectId).limit(5);
      return jsonOk(rows.map((row) => row.id));
    }
    if (actor.role === 'member') {
      const rows = await db.select({ project: projects, membership: projectMembers }).from(projectMembers).innerJoin(projects, and(eq(projects.id, projectMembers.projectId), eq(projects.companyId, actor.companyId))).where(and(eq(projectMembers.companyId, actor.companyId), eq(projectMembers.memberId, actor.memberId), includeArchived ? eq(projects.companyId, actor.companyId) : isNull(projects.archivedAt)));
      return jsonOk(rows.map((row) => row.project));
    }
    const rows = await db.select().from(projects).where(includeArchived ? eq(projects.companyId, actor.companyId) : and(eq(projects.companyId, actor.companyId), isNull(projects.archivedAt)));
    // Managers and admins also see who is on each project so they can assign people.
    const assigned = await db.select({ projectId: projectMembers.projectId, memberId: projectMembers.memberId }).from(projectMembers).where(eq(projectMembers.companyId, actor.companyId));
    const counted = await db.select({ projectId: tasks.projectId, total: count() }).from(tasks).where(and(eq(tasks.companyId, actor.companyId), isNull(tasks.archivedAt))).groupBy(tasks.projectId);
    return jsonOk(rows.map((project) => ({ ...project, taskCount: counted.find((row) => row.projectId === project.id)?.total ?? 0, memberIds: assigned.filter((row) => row.projectId === project.id).map((row) => row.memberId) })));
  });
}

export async function POST(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin', 'manager']);
    const body = await readJson<{ name?: string; code?: string; clientId?: string; billableDefault?: boolean; memberIds?: string[] }>(request);
    const name = cleanName(body.name ?? '', 'project')!, wantedCode = cleanCode(body.code);
    if (!body.clientId) return jsonError('Choose a client for the project.');
    const [client] = await db.select({ id: clients.id }).from(clients).where(and(eq(clients.companyId, actor.companyId), eq(clients.id, body.clientId), isNull(clients.archivedAt))).limit(1);
    if (!client) return jsonError('This client no longer exists.', 404);
    const project = await db.transaction(async (tx) => {
      await lockProjectCompany(tx, actor.companyId);
      const memberIds = await resolveMemberIds(tx, actor, body.memberIds ?? []);
      const others = await requireFree(tx, actor.companyId, client.id, name, wantedCode);
      const code = wantedCode ?? makeCode(name, others);
      const [row] = await tx.insert(projects).values({ companyId: actor.companyId, clientId: client.id, name, code, billableDefault: body.billableDefault ?? true }).returning();
      if (memberIds.length) await tx.insert(projectMembers).values(memberIds.map((memberId) => ({ companyId: actor.companyId, projectId: row.id, memberId }))).onConflictDoNothing();
      await audit(tx, actor.companyId, actor.memberId, 'project_created', row.id, { name });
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
    if (actor.role === 'member') return jsonError('Only managers and admins can change projects.', 403);
    const changes = Object.fromEntries(Object.entries({ name: cleanName(body.name, 'project'), code: cleanCode(body.code), clientId: body.clientId, billableDefault: body.billableDefault, archivedAt: body.archived !== undefined ? (body.archived ? new Date() : null) : body.restore ? null : undefined }).filter(([, value]) => value !== undefined));
    const scope = and(eq(projects.companyId, actor.companyId), eq(projects.id, body.id));
    const project = await db.transaction(async (tx) => {
      await lockProjectCompany(tx, actor.companyId);
      // Lock the project even when only assignments change to serialize assignment edits.
      const [current] = await tx.select().from(projects).where(scope).for('no key update').limit(1);
      if (!current) return undefined;
      const { name, code } = changes as { name?: string; code?: string };
      if (body.clientId !== undefined && body.clientId !== current.clientId) {
        const [client] = await tx.select({ id: clients.id }).from(clients).where(and(eq(clients.companyId, actor.companyId), eq(clients.id, body.clientId), isNull(clients.archivedAt))).limit(1);
        if (!client) throw jsonError('This client no longer exists.', 404);
      }
      const moved = body.clientId !== undefined && body.clientId !== current.clientId;
      if (moved || (name !== undefined && !sameName(name, current.name)) || (code !== undefined && !sameName(code, current.code))) {
        await requireFree(tx, actor.companyId, body.clientId ?? current.clientId, moved || (name !== undefined && !sameName(name, current.name)) ? name ?? current.name : undefined, code !== undefined && !sameName(code, current.code) ? code : undefined, current.id);
      }
      if (changes.archivedAt === null && current.archivedAt) {
        // A project cannot be open while its client is put away: the client comes back with it.
        await tx.update(clients).set({ archivedAt: null }).where(and(eq(clients.companyId, actor.companyId), eq(clients.id, current.clientId)));
      }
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
      if (row.name !== current.name) await audit(tx, actor.companyId, actor.memberId, 'project_renamed', row.id, { from: current.name, name: row.name });
      if (Boolean(row.archivedAt) !== Boolean(current.archivedAt)) await audit(tx, actor.companyId, actor.memberId, row.archivedAt ? 'project_archived' : 'project_restored', row.id, { name: row.name });
      return row;
    });
    if (!project) return jsonError('This project no longer exists.', 404);
    return jsonOk(project);
  });
}
