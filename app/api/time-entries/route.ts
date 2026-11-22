import { and, eq, gte, isNull, lte } from 'drizzle-orm';
import { companies, members, projects, tasks, timeEntries } from '../../db/schema';
import { parseDuration, splitByLocalDate, validateCapturedInterval, intervalsOverlap } from '../../lib/time';
import { canManageMember, jsonError, jsonOk, readJson, requireActor, requireProjectAccess, runRoute } from '../../lib/api';

type EntryBody = { id?: string; memberId?: string; projectId?: string; taskId?: string | null; workDate?: string; duration?: string; seconds?: number; startedAt?: string; endedAt?: string; notes?: string; billable?: boolean; deleted?: boolean };

async function targetMember(db: Parameters<typeof requireProjectAccess>[0], actor: Awaited<ReturnType<typeof requireActor>>['actor'], memberId: string) {
  const [member] = await db.select().from(members).where(and(eq(members.companyId, actor.companyId), eq(members.id, memberId), eq(members.active, true))).limit(1);
  if (!member || !canManageMember(actor, member) && member.id !== actor.memberId) throw new Response('Member record is not accessible', { status: 403 });
  return member;
}

async function assertNoOverlap(db: Parameters<typeof requireProjectAccess>[0], companyId: string, memberId: string, start: Date, end: Date, ignoreId?: string) {
  const rows = await db.select({ id: timeEntries.id, startedAt: timeEntries.startedAt, endedAt: timeEntries.endedAt }).from(timeEntries).where(and(eq(timeEntries.companyId, companyId), eq(timeEntries.memberId, memberId), isNull(timeEntries.deletedAt)));
  for (const row of rows) if (row.startedAt && row.endedAt && row.id !== ignoreId && intervalsOverlap({ start, end }, { start: row.startedAt, end: row.endedAt })) throw new Response('The interval overlaps an existing time entry.', { status: 409 });
}

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const url = new URL(request.url);
    const from = url.searchParams.get('from');
    const to = url.searchParams.get('to');
    const memberId = url.searchParams.get('memberId') ?? actor.memberId;
    const member = await targetMember(db, actor, memberId);
    const conditions = [eq(timeEntries.companyId, actor.companyId), eq(timeEntries.memberId, member.id), isNull(timeEntries.deletedAt)];
    if (from) conditions.push(gte(timeEntries.workDate, from));
    if (to) conditions.push(lte(timeEntries.workDate, to));
    return jsonOk(await db.select().from(timeEntries).where(and(...conditions)));
  });
}

export async function POST(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const body = await readJson<EntryBody>(request);
    const member = await targetMember(db, actor, body.memberId ?? actor.memberId);
    if (!body.projectId || !body.workDate) return jsonError('Project and work date are required.');
    await requireProjectAccess(db, actor, body.projectId, true);
    const [project] = await db.select().from(projects).where(and(eq(projects.companyId, actor.companyId), eq(projects.id, body.projectId))).limit(1);
    if (!project) return jsonError('Project not found.', 404);
    if (body.taskId) {
      const [task] = await db.select().from(tasks).where(and(eq(tasks.companyId, actor.companyId), eq(tasks.id, body.taskId), eq(tasks.projectId, body.projectId))).limit(1);
      if (!task) return jsonError('Task does not belong to the project.', 400);
    }
    const [company] = await db.select().from(companies).where(eq(companies.id, actor.companyId)).limit(1);
    if (company?.cutoffLockDate && body.workDate <= company.cutoffLockDate) return jsonError('The company cutoff locks this date.', 409);
    const notes = body.notes?.trim() ?? '';
    const billable = body.billable ?? project.billableDefault;
    if (body.startedAt || body.endedAt) {
      if (!body.startedAt || !body.endedAt) return jsonError('Both startedAt and endedAt are required for an interval.');
      const start = new Date(body.startedAt); const end = new Date(body.endedAt);
      validateCapturedInterval(start, end);
      await assertNoOverlap(db, actor.companyId, member.id, start, end);
      const segments = splitByLocalDate(start, end, member.timezone ?? company?.timezone ?? 'UTC');
      const inserted = await db.insert(timeEntries).values(segments.map((segment) => ({ companyId: actor.companyId, memberId: member.id, projectId: body.projectId!, taskId: body.taskId ?? null, workDate: segment.workDate, seconds: segment.seconds, startedAt: segment.startedAt, endedAt: segment.endedAt, notes, billable, source: 'manual' as const, createdBy: actor.memberId }))).returning();
      return jsonOk(inserted, 201);
    }
    const seconds = body.seconds ?? (body.duration ? parseDuration(body.duration) : 0);
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86_400) return jsonError('Duration must be between one second and 24 hours.');
    const [entry] = await db.insert(timeEntries).values({ companyId: actor.companyId, memberId: member.id, projectId: body.projectId, taskId: body.taskId ?? null, workDate: body.workDate, seconds, notes, billable, source: 'manual', createdBy: actor.memberId }).returning();
    return jsonOk(entry, 201);
  });
}

export async function PATCH(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const body = await readJson<EntryBody>(request);
    if (!body.id) return jsonError('Entry id is required.');
    const [entry] = await db.select().from(timeEntries).where(and(eq(timeEntries.companyId, actor.companyId), eq(timeEntries.id, body.id), isNull(timeEntries.deletedAt))).limit(1);
    if (!entry) return jsonError('Entry not found.', 404);
    await targetMember(db, actor, entry.memberId);
    if (body.deleted) { const [deleted] = await db.update(timeEntries).set({ deletedAt: new Date(), version: entry.version + 1 }).where(and(eq(timeEntries.companyId, actor.companyId), eq(timeEntries.id, entry.id), eq(timeEntries.version, entry.version))).returning(); return jsonOk(deleted); }
    const values: Partial<typeof timeEntries.$inferInsert> = { notes: body.notes, billable: body.billable, version: entry.version + 1 };
    if (body.workDate) values.workDate = body.workDate;
    if (body.seconds !== undefined || body.duration) values.seconds = body.seconds ?? parseDuration(body.duration!);
    const [updated] = await db.update(timeEntries).set(values).where(and(eq(timeEntries.companyId, actor.companyId), eq(timeEntries.id, entry.id), eq(timeEntries.version, entry.version))).returning();
    if (!updated) return jsonError('Entry changed in another tab; reload and retry.', 409);
    return jsonOk(updated);
  });
}
