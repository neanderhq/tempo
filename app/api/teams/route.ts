import { and, eq } from 'drizzle-orm';
import { companyInvitations, members, teams } from '../../db/schema';
import { cleanName, holdNames, nameTaken, sameName } from '../../lib/names';
import { audit, type Tx } from '../../lib/timesheet';
import { jsonError, jsonOk, readJson, requireActor, requireRole, runRoute } from '../../lib/api';

async function requireFreeName(tx: Tx, companyId: string, name: string, except?: string) {
  await holdNames(tx, companyId);
  const taken = (await tx.select().from(teams).where(eq(teams.companyId, companyId))).find((team) => team.id !== except && sameName(team.name, name));
  if (taken) throw nameTaken('team', taken.name, false);
}
async function requireLead(tx: Tx, companyId: string, managerId: string) {
  const [manager] = await tx.select({ id: members.id }).from(members).where(and(eq(members.companyId, companyId), eq(members.id, managerId), eq(members.active, true))).limit(1);
  if (!manager) throw jsonError('Choose an active person as team lead.');
}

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
    const name = cleanName(body.name ?? '', 'team')!;
    return db.transaction(async (tx) => {
      if (body.managerId) await requireLead(tx, actor.companyId, body.managerId);
      await requireFreeName(tx, actor.companyId, name);
      const [team] = await tx.insert(teams).values({ companyId: actor.companyId, name, managerId: body.managerId ?? null }).returning();
      await audit(tx, actor.companyId, actor.memberId, 'team_created', team.id, { name });
      return jsonOk(team, 201);
    });
  });
}

export async function PATCH(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin']);
    const body = await readJson<{ id?: string; name?: string; managerId?: string | null }>(request);
    if (!body.id) return jsonError('Team id is required.');
    const name = cleanName(body.name, 'team');
    return db.transaction(async (tx) => {
      const scope = and(eq(teams.companyId, actor.companyId), eq(teams.id, body.id!));
      const [current] = await tx.select().from(teams).where(scope).for('update');
      if (!current) return jsonError('This team no longer exists.', 404);
      if (body.managerId) await requireLead(tx, actor.companyId, body.managerId);
      if (name !== undefined && !sameName(name, current.name)) await requireFreeName(tx, actor.companyId, name, current.id);
      if (name === undefined && body.managerId === undefined) return jsonOk(current);
      const [team] = await tx.update(teams).set({ name, managerId: body.managerId }).where(scope).returning();
      if (name !== undefined && name !== current.name) await audit(tx, actor.companyId, actor.memberId, 'team_renamed', team.id, { from: current.name, name });
      return jsonOk(team);
    });
  });
}

/** Takes a team off the list. The people in it stay, and so does their time. */
export async function DELETE(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin']);
    const body = await readJson<{ id?: string }>(request);
    if (!body.id) return jsonError('Team id is required.');
    return db.transaction(async (tx) => {
      const scope = and(eq(teams.companyId, actor.companyId), eq(teams.id, body.id!));
      const [team] = await tx.select().from(teams).where(scope).for('update');
      if (!team) return jsonError('This team no longer exists.', 404);
      await tx.update(members).set({ teamId: null }).where(and(eq(members.companyId, actor.companyId), eq(members.teamId, team.id)));
      await tx.update(companyInvitations).set({ teamId: null }).where(and(eq(companyInvitations.companyId, actor.companyId), eq(companyInvitations.teamId, team.id)));
      await tx.delete(teams).where(scope);
      await audit(tx, actor.companyId, actor.memberId, 'team_deleted', team.id, { name: team.name });
      return jsonOk({ id: team.id });
    });
  });
}
