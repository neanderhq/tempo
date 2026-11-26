import { and, eq } from 'drizzle-orm';
import { tasks } from '../../db/schema';
import { jsonError, jsonOk, readJson, requireActor, requireProjectAccess, requireRole, runRoute } from '../../lib/api';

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
    if (!body.projectId || !body.name?.trim()) return jsonError('Project and task name are required.');
    await requireProjectAccess(db, actor, body.projectId, true);
    const [task] = await db.insert(tasks).values({ companyId: actor.companyId, projectId: body.projectId, name: body.name.trim(), billable: body.billable ?? true }).returning();
    return jsonOk(task, 201);
  });
}

export async function PATCH(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin', 'manager']);
    const body = await readJson<{ id?: string; name?: string; billable?: boolean; archived?: boolean; restore?: boolean }>(request);
    if (!body.id) return jsonError('Task id is required.');
    const [task] = await db.select().from(tasks).where(and(eq(tasks.companyId, actor.companyId), eq(tasks.id, body.id))).limit(1);
    if (!task) return jsonError('Task not found.', 404);
    await requireProjectAccess(db, actor, task.projectId!, true);
    const [updated] = await db.update(tasks).set({ name: body.name?.trim(), billable: body.billable, archivedAt: body.archived !== undefined ? (body.archived ? new Date() : null) : body.restore ? null : undefined }).where(and(eq(tasks.companyId, actor.companyId), eq(tasks.id, body.id))).returning();
    return jsonOk(updated);
  });
}
