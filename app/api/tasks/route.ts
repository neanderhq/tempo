import { and, eq } from 'drizzle-orm';
import { tasks } from '../../db/schema';
import { jsonError, jsonOk, readJson, requireActor, requireProjectAccess, requireRole, runRoute } from '../../lib/api';
import { cleanName, holdNames, nameTaken, sameName } from '../../lib/names';
import { audit, type Tx } from '../../lib/timesheet';

async function requireFreeName(tx: Tx, companyId: string, projectId: string, name: string, except?: string) {
  await holdNames(tx, companyId);
  const taken = (await tx.select().from(tasks).where(and(eq(tasks.companyId, companyId), eq(tasks.projectId, projectId)))).find((task) => task.id !== except && sameName(task.name, name));
  if (taken) throw nameTaken('task', taken.name, Boolean(taken.archivedAt));
}

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const projectId = new URL(request.url).searchParams.get('projectId');
    if (!projectId) return jsonError('projectId is required.');
    await requireProjectAccess(db, actor, projectId);
    return jsonOk(await db.select().from(tasks).where(and(eq(tasks.companyId, actor.companyId), eq(tasks.projectId, projectId))));
  });
}

export async function POST(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin', 'manager']);
    const body = await readJson<{ projectId?: string; name?: string; billable?: boolean }>(request);
    if (!body.projectId) return jsonError('Choose a project.');
    const name = cleanName(body.name ?? '', 'task')!, project = await requireProjectAccess(db, actor, body.projectId, true);
    return db.transaction(async (tx) => {
      await requireFreeName(tx, actor.companyId, project.id, name);
      const [task] = await tx.insert(tasks).values({ companyId: actor.companyId, projectId: project.id, name, billable: body.billable ?? project.billableDefault }).returning();
      await audit(tx, actor.companyId, actor.memberId, 'task_created', task.id, { name, project: project.name });
      return jsonOk(task, 201);
    });
  });
}

export async function PATCH(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin', 'manager']);
    const body = await readJson<{ id?: string; name?: string; billable?: boolean; archived?: boolean; restore?: boolean }>(request);
    if (!body.id) return jsonError('Task id is required.');
    const name = cleanName(body.name, 'task');
    return db.transaction(async (tx) => {
      const scope = and(eq(tasks.companyId, actor.companyId), eq(tasks.id, body.id!));
      const [current] = await tx.select().from(tasks).where(scope).for('update');
      if (!current) return jsonError('This task no longer exists.', 404);
      const project = await requireProjectAccess(tx, actor, current.projectId!, true);
      if (name !== undefined && !sameName(name, current.name)) await requireFreeName(tx, actor.companyId, project.id, name, current.id);
      const archivedAt = body.archived !== undefined ? (body.archived ? current.archivedAt ?? new Date() : null) : body.restore ? null : undefined;
      if (name === undefined && body.billable === undefined && archivedAt === undefined) return jsonOk(current);
      const [updated] = await tx.update(tasks).set({ name, billable: body.billable, archivedAt }).where(scope).returning();
      if (name !== undefined && name !== current.name) await audit(tx, actor.companyId, actor.memberId, 'task_renamed', updated.id, { from: current.name, name, project: project.name });
      if (Boolean(updated.archivedAt) !== Boolean(current.archivedAt)) await audit(tx, actor.companyId, actor.memberId, updated.archivedAt ? 'task_archived' : 'task_restored', updated.id, { name: updated.name, project: project.name });
      return jsonOk(updated);
    });
  });
}
