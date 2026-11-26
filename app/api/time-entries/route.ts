import { and, eq, gte, isNull, lte } from 'drizzle-orm';
import { companies, members, projectMembers, projects, tasks, timeEntries } from '../../db/schema';
import { parseDuration, splitByLocalDate, validateCapturedInterval } from '../../lib/time';
import { assertDailyTotals, assertNoOverlap, invalidateSubmitted, lockMutationWeeks } from '../../lib/timesheet';
import { canManageMember, jsonError, jsonOk, readJson, requireActor, requireProjectAccess, runRoute } from '../../lib/api';
import type { Database } from '../../db';

type EntryBody = { id?: string; memberId?: string; projectId?: string; taskId?: string | null; workDate?: string; duration?: string; seconds?: number; startedAt?: string; endedAt?: string; notes?: string; billable?: boolean; deleted?: boolean; expectedVersion?: number; clientInput?: unknown };

function localToday(timezone: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

async function targetMember(db: Parameters<typeof requireProjectAccess>[0], actor: Awaited<ReturnType<typeof requireActor>>['actor'], memberId: string) {
  const [member] = await db.select().from(members).where(and(eq(members.companyId, actor.companyId), eq(members.id, memberId), eq(members.active, true))).limit(1);
  if (!member || !canManageMember(actor, member) && member.id !== actor.memberId) throw new Response('Member record is not accessible', { status: 403 });
  return member;
}

async function requireTargetProject(db: Database, actor: Awaited<ReturnType<typeof requireActor>>['actor'], memberId: string, projectId: string) {
  await requireProjectAccess(db, actor, projectId, true);
  if (memberId !== actor.memberId) {
    const [membership] = await db.select({ id: projectMembers.memberId }).from(projectMembers).where(and(eq(projectMembers.companyId, actor.companyId), eq(projectMembers.projectId, projectId), eq(projectMembers.memberId, memberId))).limit(1);
    if (!membership) throw new Response('The target member requires project membership.', { status: 403 });
  }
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
    await requireTargetProject(db, actor, member.id, body.projectId);
    const [project] = await db.select().from(projects).where(and(eq(projects.companyId, actor.companyId), eq(projects.id, body.projectId))).limit(1);
    if (!project) return jsonError('Project not found.', 404);
    const [company] = await db.select().from(companies).where(eq(companies.id, actor.companyId)).limit(1);
    if (project.archivedAt) return jsonError('Archived projects cannot receive new time.', 409);
    const memberTimezone = member.timezone ?? company?.timezone ?? 'UTC';
    if (body.workDate > localToday(memberTimezone)) {
      const tomorrow = new Date(`${localToday(memberTimezone)}T00:00:00Z`); tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
      if (body.workDate > tomorrow.toISOString().slice(0, 10)) return jsonError('Work date cannot be more than one day in the future.', 400);
    }
    let taskBillable: boolean | undefined;
    if (body.taskId) {
      const [task] = await db.select().from(tasks).where(and(eq(tasks.companyId, actor.companyId), eq(tasks.id, body.taskId), eq(tasks.projectId, body.projectId))).limit(1);
      if (!task) return jsonError('Task does not belong to the project.', 400);
      if (task.archivedAt) return jsonError('Archived tasks cannot receive new time.', 409);
      taskBillable = task.billable;
    }
    if (company?.cutoffLockDate && body.workDate <= company.cutoffLockDate) return jsonError('The company cutoff locks this date.', 409);
    const notes = body.notes?.trim() ?? '';
    const billable = body.billable ?? taskBillable ?? project.billableDefault;
    if (body.startedAt || body.endedAt) {
      if (!body.startedAt || !body.endedAt) return jsonError('Both startedAt and endedAt are required for an interval.');
      const start = new Date(body.startedAt); const end = new Date(body.endedAt);
      validateCapturedInterval(start, end);
      const segments = splitByLocalDate(start, end, member.timezone ?? company?.timezone ?? 'UTC');
      const inserted = await db.transaction(async (tx) => {
        const locked = await lockMutationWeeks(tx, actor.companyId, member.id, segments.map((segment) => segment.workDate), company?.weekStart ?? 0, company?.cutoffLockDate ?? null);
        await assertNoOverlap(tx, actor.companyId, member.id, start, end);
        await assertDailyTotals(tx, actor.companyId, member.id, segments.map((segment) => ({ date: segment.workDate, seconds: segment.seconds })));
        const rows = await tx.insert(timeEntries).values(segments.map((segment) => ({ companyId: actor.companyId, memberId: member.id, projectId: body.projectId!, taskId: body.taskId ?? null, workDate: segment.workDate, seconds: segment.seconds, startedAt: segment.startedAt, endedAt: segment.endedAt, notes, billable, source: 'manual' as const, createdBy: actor.memberId }))).returning();
        await invalidateSubmitted(tx, actor.memberId, locked);
        return rows;
      });
      return jsonOk(inserted, 201);
    }
    const seconds = body.seconds ?? (body.duration ? parseDuration(body.duration) : 0);
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86_400) return jsonError('Duration must be between one second and 24 hours.');
    const [entry] = await db.transaction(async (tx) => {
      const locked = await lockMutationWeeks(tx, actor.companyId, member.id, [body.workDate!], company?.weekStart ?? 0, company?.cutoffLockDate ?? null);
      await assertDailyTotals(tx, actor.companyId, member.id, [{ date: body.workDate!, seconds }]);
      const [created] = await tx.insert(timeEntries).values({ companyId: actor.companyId, memberId: member.id, projectId: body.projectId!, taskId: body.taskId ?? null, workDate: body.workDate!, seconds, notes, billable, source: 'manual', createdBy: actor.memberId }).returning();
      await invalidateSubmitted(tx, actor.memberId, locked);
      return [created];
    });
    return jsonOk(entry, 201);
  });
}

export async function PATCH(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const body = await readJson<EntryBody>(request);
    if (!body.id) return jsonError('Entry id is required.');
    if (!Number.isInteger(body.expectedVersion) || Number(body.expectedVersion) < 1) return jsonError('expectedVersion is required.');
    const [entry] = await db.select().from(timeEntries).where(and(eq(timeEntries.companyId, actor.companyId), eq(timeEntries.id, body.id), isNull(timeEntries.deletedAt))).limit(1);
    if (!entry) return jsonError('Entry not found.', 404);
    const entryMember = await targetMember(db, actor, entry.memberId);
    const [company] = await db.select().from(companies).where(eq(companies.id, actor.companyId)).limit(1);
    await requireTargetProject(db, actor, entry.memberId, entry.projectId);
    const expectedVersion = body.expectedVersion;
    let segment: ReturnType<typeof splitByLocalDate>[number] | undefined;
    // Existing captured intervals remain authoritative even for a notes-only edit.
    if (!body.deleted && (body.startedAt !== undefined || body.endedAt !== undefined || entry.startedAt || entry.endedAt)) {
      const start = body.startedAt !== undefined ? new Date(body.startedAt) : entry.startedAt;
      const end = body.endedAt !== undefined ? new Date(body.endedAt) : entry.endedAt;
      if (!start || !end) return jsonError('Both startedAt and endedAt are required for an interval.');
      validateCapturedInterval(start, end);
      const segments = splitByLocalDate(start, end, entryMember.timezone ?? company?.timezone ?? 'UTC');
      if (segments.length !== 1) return jsonError('An edited interval must fit within one local day.', 409);
      segment = segments[0];
    }
    const workDate = body.deleted ? entry.workDate : segment?.workDate ?? body.workDate ?? entry.workDate;
    const seconds = segment?.seconds ?? body.seconds ?? (body.duration ? parseDuration(body.duration) : undefined);
    if (seconds !== undefined && (!Number.isInteger(seconds) || seconds < 1 || seconds > 86_400)) return jsonError('Duration must be between one second and 24 hours.');
    const result = await db.transaction(async (tx) => {
      const locked = await lockMutationWeeks(tx, actor.companyId, entry.memberId, [entry.workDate, workDate], company?.weekStart ?? 0, company?.cutoffLockDate ?? null);
      const [current] = await tx.select().from(timeEntries).where(and(eq(timeEntries.companyId, actor.companyId), eq(timeEntries.id, entry.id), isNull(timeEntries.deletedAt))).for('update');
      if (!current || current.version !== expectedVersion) return { conflict: true, current: current ?? entry };
      if (body.deleted) { const [deleted] = await tx.update(timeEntries).set({ deletedAt: new Date(), version: current.version + 1 }).where(and(eq(timeEntries.companyId, actor.companyId), eq(timeEntries.id, entry.id), eq(timeEntries.version, current.version))).returning(); await invalidateSubmitted(tx, actor.memberId, locked); return { row: deleted }; }
      const values: Partial<typeof timeEntries.$inferInsert> = { notes: body.notes, billable: body.billable, version: current.version + 1, updatedAt: new Date() };
      values.workDate = workDate;
      if (seconds !== undefined) values.seconds = seconds;
      if (segment) {
        await assertNoOverlap(tx, actor.companyId, entry.memberId, segment.startedAt, segment.endedAt, entry.id);
        values.startedAt = segment.startedAt; values.endedAt = segment.endedAt;
      }
      if (values.workDate) {
        const today = new Intl.DateTimeFormat('en-CA', { timeZone: entryMember.timezone ?? company?.timezone ?? 'UTC' }).format(new Date());
        const max = new Date(`${today}T00:00:00Z`); max.setUTCDate(max.getUTCDate() + 1);
        if (values.workDate > max.toISOString().slice(0, 10)) throw new Response('Work date cannot be more than one day in the future.', { status: 400 });
      }
      await assertDailyTotals(tx, actor.companyId, entry.memberId, [{ date: workDate, seconds: Number(values.seconds ?? current.seconds) }], { id: current.id, date: current.workDate, seconds: current.seconds });
      const [updated] = await tx.update(timeEntries).set(values).where(and(eq(timeEntries.companyId, actor.companyId), eq(timeEntries.id, entry.id), eq(timeEntries.version, current.version))).returning();
      if (!updated) return { conflict: true, current };
      await invalidateSubmitted(tx, actor.memberId, locked);
      return { row: updated };
    });
    if ('conflict' in result) return Response.json({ error: 'Entry changed in another tab.', currentData: result.current, unsentInput: body.clientInput }, { status: 409 });
    return jsonOk(result.row);
  });
}

export async function DELETE(request: Request) {
  return runRoute(async () => {
    const body = await readJson<EntryBody>(request);
    return PATCH(new Request(request.url, { method: 'PATCH', headers: request.headers, body: JSON.stringify({ ...body, deleted: true }) }));
  });
}
