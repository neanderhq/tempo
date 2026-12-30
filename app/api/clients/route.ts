import { and, eq, isNull } from 'drizzle-orm';
import { clients, projects } from '../../db/schema';
import { jsonError, jsonOk, readJson, requireActor, requireRole, runRoute } from '../../lib/api';
import { cleanName, holdNames, nameTaken, sameName } from '../../lib/names';
import { audit, type Tx } from '../../lib/timesheet';

async function requireFreeName(tx: Tx, companyId: string, name: string, except?: string) {
  await holdNames(tx, companyId);
  const taken = (await tx.select().from(clients).where(eq(clients.companyId, companyId))).find((client) => client.id !== except && sameName(client.name, name));
  if (taken) throw nameTaken('client', taken.name, Boolean(taken.archivedAt));
}

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const includeArchived = new URL(request.url).searchParams.get('archived') === 'true';
    return jsonOk(await db.select().from(clients).where(includeArchived ? eq(clients.companyId, actor.companyId) : and(eq(clients.companyId, actor.companyId), isNull(clients.archivedAt))));
  });
}

export async function POST(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin', 'manager']);
    const body = await readJson<{ name?: string }>(request);
    const name = cleanName(body.name ?? '', 'client')!;
    return db.transaction(async (tx) => {
      await requireFreeName(tx, actor.companyId, name);
      const [client] = await tx.insert(clients).values({ companyId: actor.companyId, name }).returning();
      await audit(tx, actor.companyId, actor.memberId, 'client_created', client.id, { name });
      return jsonOk(client, 201);
    });
  });
}

export async function PATCH(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin', 'manager']);
    const body = await readJson<{ id?: string; name?: string; archived?: boolean }>(request);
    if (!body.id) return jsonError('Client id is required.');
    const name = cleanName(body.name, 'client');
    return db.transaction(async (tx) => {
      const scope = and(eq(clients.companyId, actor.companyId), eq(clients.id, body.id!));
      const [current] = await tx.select().from(clients).where(scope).for('update');
      if (!current) return jsonError('This client no longer exists.', 404);
      if (name !== undefined && !sameName(name, current.name)) await requireFreeName(tx, actor.companyId, name, current.id);
      if (body.archived && !current.archivedAt) {
        const active = await tx.select({ id: projects.id }).from(projects).where(and(eq(projects.companyId, actor.companyId), eq(projects.clientId, current.id), isNull(projects.archivedAt)));
        if (active.length) return jsonError(`This client still has ${active.length === 1 ? 'an active project' : `${active.length} active projects`}. Archive ${active.length === 1 ? 'it' : 'them'} first.`, 409);
      }
      const archivedAt = body.archived === undefined ? undefined : body.archived ? current.archivedAt ?? new Date() : null;
      if (name === undefined && archivedAt === undefined) return jsonOk(current);
      const [client] = await tx.update(clients).set({ name, archivedAt }).where(scope).returning();
      if (name !== undefined && name !== current.name) await audit(tx, actor.companyId, actor.memberId, 'client_renamed', client.id, { from: current.name, name });
      if (Boolean(client.archivedAt) !== Boolean(current.archivedAt)) await audit(tx, actor.companyId, actor.memberId, client.archivedAt ? 'client_archived' : 'client_restored', client.id, { name: client.name });
      return jsonOk(client);
    });
  });
}
