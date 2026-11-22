import { and, eq, isNull } from 'drizzle-orm';
import { clients } from '../../db/schema';
import { jsonError, jsonOk, readJson, requireActor, requireRole, runRoute } from '../../lib/api';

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
    if (!body.name?.trim()) return jsonError('Client name is required.');
    const [client] = await db.insert(clients).values({ companyId: actor.companyId, name: body.name.trim() }).returning();
    return jsonOk(client, 201);
  });
}

export async function PATCH(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin', 'manager']);
    const body = await readJson<{ id?: string; name?: string; archived?: boolean }>(request);
    if (!body.id) return jsonError('Client id is required.');
    const [client] = await db.update(clients).set({ name: body.name?.trim(), archivedAt: body.archived === undefined ? undefined : body.archived ? new Date() : null }).where(and(eq(clients.companyId, actor.companyId), eq(clients.id, body.id))).returning();
    if (!client) return jsonError('Client not found.', 404);
    return jsonOk(client);
  });
}
