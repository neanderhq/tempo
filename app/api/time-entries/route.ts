import { and, eq, gt, gte, isNull, lte, ne, sql } from 'drizzle-orm';
import { companies, members, projectMembers, tasks, timeEntries } from '../../db/schema';
import { parseDuration, splitByLocalDate, validateCapturedInterval } from '../../lib/time';
import { assertDailyTotals, assertNoOverlap, invalidateSubmitted, lockMutationWeeks, type Tx } from '../../lib/timesheet';
import { canManageMember, jsonError, jsonOk, readJson, requireActor, requireProjectAccess, runRoute } from '../../lib/api';
import { validateEntryTarget, validateWorkDates } from '../../lib/time-entry-validation';
import { workingTimezone } from '../../lib/validation';
import type { Database } from '../../db';

type EntryBody = { id?: string; memberId?: string; projectId?: string; taskId?: string | null; workDate?: string; duration?: string; seconds?: number; startedAt?: string; endedAt?: string; notes?: string; billable?: boolean; deleted?: boolean; expectedVersion?: number; clientInput?: unknown; /** The other day of a recording past midnight gets the project too. */ wholeRecording?: boolean };

async function targetMember(db: Parameters<typeof requireProjectAccess>[0], actor: Awaited<ReturnType<typeof requireActor>>['actor'], memberId: string) {
  const [member] = await db.select().from(members).where(and(eq(members.companyId, actor.companyId), eq(members.id, memberId), eq(members.active, true))).limit(1);
  if (!member || !canManageMember(actor, member) && member.id !== actor.memberId) throw new Response('You cannot open this person.', { status: 403 });
  return member;
}

async function requireTargetProject(db: Database | Tx, actor: Awaited<ReturnType<typeof requireActor>>['actor'], memberId: string, projectId: string, lock?: 'share') {
  const project = await requireProjectAccess(db, actor, projectId, true, lock);
  if (memberId !== actor.memberId) {
    const query = db.select({ id: projectMembers.memberId }).from(projectMembers).where(and(eq(projectMembers.companyId, actor.companyId), eq(projectMembers.projectId, projectId), eq(projectMembers.memberId, memberId))).limit(1);
    const [membership] = await (lock ? query.for(lock) : query);
    if (!membership) throw new Response('This person is not on the project. Add them to it first.', { status: 403 });
  }
  return project;
}

async function requireEntryTask(db: Database | Tx, companyId: string, projectId: string, taskId: string, lock?: 'share') {
  const query = db.select().from(tasks).where(and(eq(tasks.companyId, companyId), eq(tasks.id, taskId), eq(tasks.projectId, projectId))).limit(1);
  const [task] = await (lock ? query.for(lock) : query);
  if (!task) throw jsonError('This task belongs to another project. Choose the task again.');
  if (task.archivedAt) throw jsonError('This task is archived. Choose another one, or no task.', 409);
  return task;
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
    if (!body.projectId || !body.workDate) return jsonError('Choose a project and a day.');
    const project = await requireTargetProject(db, actor, member.id, body.projectId);
    const [company] = await db.select().from(companies).where(eq(companies.id, actor.companyId)).limit(1);
    const memberTimezone = workingTimezone(member.timezone, company?.timezone);
    const targetError = await validateEntryTarget(db, actor.companyId, member, project, body.workDate, memberTimezone, company?.cutoffLockDate ?? null, member.id !== actor.memberId);
    if (targetError) return jsonError(targetError.message, targetError.status);
    const taskBillable = body.taskId ? (await requireEntryTask(db, actor.companyId, body.projectId, body.taskId)).billable : undefined;
    const notes = body.notes?.trim() ?? '';
    const billable = body.billable ?? taskBillable ?? project.billableDefault;
    if (body.startedAt || body.endedAt) {
      if (!body.startedAt || !body.endedAt) return jsonError('Both startedAt and endedAt are required for an interval.');
      const start = new Date(body.startedAt); const end = new Date(body.endedAt);
      validateCapturedInterval(start, end);
      const segments = splitByLocalDate(start, end, memberTimezone);
      const dates = segments.map((segment) => segment.workDate);
      const dateError = validateWorkDates(dates, memberTimezone);
      if (dateError) return jsonError(dateError.message, dateError.status);
      const inserted = await db.transaction(async (tx) => {
        const locked = await lockMutationWeeks(tx, actor.companyId, member.id, dates, company?.weekStart ?? 0, company?.cutoffLockDate ?? null);
        await assertNoOverlap(tx, actor.companyId, member.id, start, end);
        await assertDailyTotals(tx, actor.companyId, member.id, segments.map((segment) => ({ date: segment.workDate, seconds: segment.seconds })));
        const rows = await tx.insert(timeEntries).values(segments.map((segment) => ({ companyId: actor.companyId, memberId: member.id, projectId: body.projectId!, taskId: body.taskId ?? null, workDate: segment.workDate, seconds: segment.seconds, startedAt: segment.startedAt, endedAt: segment.endedAt, notes, billable, source: 'manual' as const, createdBy: actor.memberId }))).returning();
        await invalidateSubmitted(tx, actor.memberId, locked);
        return rows;
      });
      return jsonOk(inserted, 201);
    }
    const seconds = body.seconds ?? (body.duration ? parseDuration(body.duration) : 0);
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86_400) return jsonError('Enter more than nothing and at most 24 hours.');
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
  return updateEntry(request);
}

async function updateEntry(request: Request, parsedBody?: EntryBody) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const body = parsedBody ?? await readJson<EntryBody>(request);
    if (!body.id) return jsonError('Entry id is required.');
    if (!Number.isInteger(body.expectedVersion) || Number(body.expectedVersion) < 1) return jsonError('expectedVersion is required.');
    const [entry] = await db.select().from(timeEntries).where(and(eq(timeEntries.companyId, actor.companyId), eq(timeEntries.id, body.id), isNull(timeEntries.deletedAt))).limit(1);
    if (!entry) return jsonError('This entry no longer exists.', 404);
    const entryMember = await targetMember(db, actor, entry.memberId);
    const [company] = await db.select().from(companies).where(eq(companies.id, actor.companyId)).limit(1);
    // For somebody else, only while that person is on the project. Your own time you can always put right.
    if (entry.memberId !== actor.memberId && entry.projectId) await requireTargetProject(db, actor, entry.memberId, entry.projectId);
    const expectedVersion = body.expectedVersion;
    // Timestamp edits derive their own date; only an independent date change is a reassignment.
    const correctingDate = body.workDate !== undefined && body.workDate !== entry.workDate
      && body.startedAt === undefined && body.endedAt === undefined;
    const correcting = !body.deleted && (body.projectId !== undefined || body.taskId !== undefined || correctingDate);
    if (correcting) {
      if (body.projectId !== undefined && (typeof body.projectId !== 'string' || !body.projectId.trim())) return jsonError('Project id is required.');
      if (body.taskId != null && (typeof body.taskId !== 'string' || !body.taskId.trim())) return jsonError('Choose a task or use null to clear it.');
      // Time measured by the clock keeps its day. Its project, task and times can be put right.
      if (correctingDate && (entry.source === 'timer' || entry.startedAt || entry.endedAt)) return jsonError('This time was measured by the timer, so it stays on its day. Change its start and end instead.', 409);
    }
    let segment: ReturnType<typeof splitByLocalDate>[number] | undefined;
    const captured = Boolean(entry.startedAt || entry.endedAt);
    const start = body.startedAt !== undefined ? new Date(body.startedAt) : entry.startedAt;
    // A length somebody typed keeps the start of measured time and moves its end. Seconds that are only sent along change nothing.
    const typed = body.seconds ?? (body.duration ? parseDuration(body.duration) : undefined);
    const lengthened = !body.deleted && captured && entry.startedAt && body.startedAt === undefined && body.endedAt === undefined && body.duration && body.seconds === undefined && typed !== undefined && typed !== entry.seconds;
    if (lengthened && (!Number.isInteger(typed) || typed < 1 || typed > 86_400)) return jsonError('Enter more than nothing and at most 24 hours.');
    const end = lengthened ? new Date(entry.startedAt!.getTime() + typed * 1000) : body.endedAt !== undefined ? new Date(body.endedAt) : entry.endedAt;
    // Captured time keeps its day and length until its own times change. A corrected time zone never moves it to another day.
    const timesChanged = start?.getTime() !== entry.startedAt?.getTime() || end?.getTime() !== entry.endedAt?.getTime();
    if (!body.deleted && timesChanged) {
      if (!start || !end) return jsonError('Both startedAt and endedAt are required for an interval.');
      validateCapturedInterval(start, end);
      const segments = splitByLocalDate(start, end, workingTimezone(entryMember.timezone, company?.timezone));
      if (segments.length !== 1) return jsonError('Start and end have to be on the same day.', 409);
      segment = segments[0];
    }
    const workDate = body.deleted || lengthened ? entry.workDate : segment?.workDate ?? (captured ? entry.workDate : body.workDate ?? entry.workDate);
    const seconds = segment?.seconds ?? (captured ? undefined : typed);
    if (seconds !== undefined && (!Number.isInteger(seconds) || seconds < 1 || seconds > 86_400)) return jsonError('Enter more than nothing and at most 24 hours.');
    // The rest of the same recording, as long as it has no project either and its day is open.
    const rest = body.wholeRecording && body.projectId && !entry.projectId && entry.timerId ? and(eq(timeEntries.companyId, actor.companyId), eq(timeEntries.memberId, entry.memberId), eq(timeEntries.timerId, entry.timerId), ne(timeEntries.id, entry.id), isNull(timeEntries.projectId), isNull(timeEntries.deletedAt), company?.cutoffLockDate ? gt(timeEntries.workDate, company.cutoffLockDate) : undefined) : undefined;
    const restDates = rest ? (await db.select({ date: timeEntries.workDate }).from(timeEntries).where(rest)).map((row) => row.date) : [];
    const result = await db.transaction(async (tx) => {
      const locked = await lockMutationWeeks(tx, actor.companyId, entry.memberId, [entry.workDate, workDate, ...restDates], company?.weekStart ?? 0, company?.cutoffLockDate ?? null);
      const [current] = await tx.select().from(timeEntries).where(and(eq(timeEntries.companyId, actor.companyId), eq(timeEntries.id, entry.id), isNull(timeEntries.deletedAt))).for('update');
      if (!current || current.version !== expectedVersion || current.version !== entry.version) return { conflict: true, current: current ?? entry };
      if (body.deleted) { const [deleted] = await tx.update(timeEntries).set({ deletedAt: new Date(), version: current.version + 1 }).where(and(eq(timeEntries.companyId, actor.companyId), eq(timeEntries.id, entry.id), eq(timeEntries.version, current.version))).returning(); await invalidateSubmitted(tx, actor.memberId, locked); return { row: deleted }; }
      const values: Partial<typeof timeEntries.$inferInsert> = { notes: body.notes, billable: body.billable, version: current.version + 1, updatedAt: new Date() };
      if (correcting) {
        if (locked.some((week) => week.state === 'submitted')) throw jsonError('This week is submitted. Take it back before you change it.', 409);
        const projectId = body.projectId ?? current.projectId;
        const projectChanged = projectId !== current.projectId;
        const taskId = body.taskId === undefined ? (projectChanged ? null : current.taskId) : body.taskId;
        if (!projectId) { if (taskId) throw jsonError('Choose a project before the task.'); }
        else if (projectChanged || taskId !== current.taskId) {
          const project = await requireTargetProject(tx, actor, current.memberId, projectId, 'share');
          if (project.archivedAt) throw jsonError('This project is archived. Choose another one.', 409);
          const task = taskId ? await requireEntryTask(tx, actor.companyId, projectId, taskId, 'share') : null;
          values.projectId = projectId;
          values.taskId = taskId;
          values.billable = body.billable ?? task?.billable ?? project.billableDefault;
        }
      }
      // Nobody can bill time that belongs to no project yet.
      if (!(values.projectId ?? current.projectId)) values.billable = false;
      values.workDate = workDate;
      if (seconds !== undefined) values.seconds = seconds;
      if (segment) {
        await assertNoOverlap(tx, actor.companyId, entry.memberId, segment.startedAt, segment.endedAt, entry.id);
        values.startedAt = segment.startedAt; values.endedAt = segment.endedAt;
      }
      if (values.workDate) {
        const today = new Intl.DateTimeFormat('en-CA', { timeZone: workingTimezone(entryMember.timezone, company?.timezone) }).format(new Date());
        const max = new Date(`${today}T00:00:00Z`); max.setUTCDate(max.getUTCDate() + 1);
        if (values.workDate > max.toISOString().slice(0, 10)) throw new Response('This day is still to come. Time can be added up to tomorrow.', { status: 400 });
      }
      await assertDailyTotals(tx, actor.companyId, entry.memberId, [{ date: workDate, seconds: Number(values.seconds ?? current.seconds) }], { id: current.id, date: current.workDate, seconds: current.seconds });
      const [updated] = await tx.update(timeEntries).set(values).where(and(eq(timeEntries.companyId, actor.companyId), eq(timeEntries.id, entry.id), eq(timeEntries.version, current.version))).returning();
      if (!updated) return { conflict: true, current };
      if (rest && restDates.length && updated.projectId) await tx.update(timeEntries).set({ projectId: updated.projectId, taskId: updated.taskId, billable: updated.billable, version: sql`${timeEntries.version} + 1`, updatedAt: new Date() }).where(rest);
      await invalidateSubmitted(tx, actor.memberId, locked);
      return { row: updated };
    });
    if ('conflict' in result) return Response.json({ error: 'This entry was changed somewhere else in the meantime. Close it and open it again.', currentData: result.current, unsentInput: body.clientInput }, { status: 409 });
    return jsonOk(result.row);
  });
}

export async function DELETE(request: Request) {
  return runRoute(async () => {
    const body = await readJson<EntryBody>(request);
    return updateEntry(request, { ...body, deleted: true });
  });
}
