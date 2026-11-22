import { and, eq } from 'drizzle-orm';
import { members, teams } from '../../db/schema';
import { jsonError, jsonOk, readJson, requireActor, requireRole, runRoute } from '../../lib/api';

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    return jsonOk(await db.select().from(teams).where(eq(teams.companyId, actor.companyId)));
  });
}

export async function POST(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin']);
    const body = await readJson<{ name?: string; managerId?: string | null }>(request);
    if (!body.name?.trim()) return jsonError('Team name is required.');
    if (body.managerId) {
      const [manager] = await db.select({ id: members.id }).from(members).where(and(eq(members.companyId, actor.companyId), eq(members.id, body.managerId), eq(members.active, true))).limit(1);
      if (!manager) return jsonError('Manager not found.', 400);
    }
    const [team] = await db.insert(teams).values({ companyId: actor.companyId, name: body.name.trim(), managerId: body.managerId ?? null }).returning();
    return jsonOk(team, 201);
  });
}

export async function PATCH(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin']);
    const body = await readJson<{ id?: string; name?: string; managerId?: string | null }>(request);
    if (!body.id) return jsonError('Team id is required.');
    const [team] = await db.update(teams).set({ name: body.name?.trim(), managerId: body.managerId }).where(and(eq(teams.companyId, actor.companyId), eq(teams.id, body.id))).returning();
    if (!team) return jsonError('Team not found.', 404);
    return jsonOk(team);
  });
}
