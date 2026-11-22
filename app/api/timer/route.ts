import { and, eq, isNull } from 'drizzle-orm';
import { companies, members, projects, tasks, timeEntries, timers } from '../../db/schema';
import { intervalsOverlap, splitByLocalDate, validateCapturedInterval } from '../../lib/time';
import { assertDailyTotals, invalidateSubmitted, lockMutationWeeks } from '../../lib/timesheet';
import { jsonError, jsonOk, readJson, requireActor, requireProjectAccess, runRoute } from '../../lib/api';

type TimerBody = { projectId?: string; taskId?: string | null; notes?: string; clientRequestId?: string; stopRequestId?: string; endedAt?: string };

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const [timer] = await db.select().from(timers).where(and(eq(timers.companyId, actor.companyId), eq(timers.memberId, actor.memberId), isNull(timers.stoppedAt))).limit(1);
    return jsonOk(timer ?? null);
  });
}

export async function POST(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const body = await readJson<TimerBody>(request);
    if (body.stopRequestId || body.endedAt) return stopTimer(db, actor, body);
    if (!body.projectId || !body.clientRequestId) return jsonError('Project and clientRequestId are required.');
    if (body.clientRequestId.length > 128) return jsonError('clientRequestId is too long.');
    const [existingRequest] = await db.select().from(timers).where(and(eq(timers.companyId, actor.companyId), eq(timers.memberId, actor.memberId), eq(timers.clientRequestId, body.clientRequestId))).limit(1);
    if (existingRequest) return jsonOk(existingRequest);
    const project = await requireProjectAccess(db, actor, body.projectId, true);
    if (project.archivedAt) return jsonError('Archived projects cannot receive new time.', 409);
    if (body.taskId) {
      const [task] = await db.select().from(tasks).where(and(eq(tasks.companyId, actor.companyId), eq(tasks.id, body.taskId), eq(tasks.projectId, body.projectId))).limit(1);
      if (!task) return jsonError('Task does not belong to the project.', 400);
      if (task.archivedAt) return jsonError('Archived tasks cannot receive new time.', 409);
    }
    const [running] = await db.select({ id: timers.id }).from(timers).where(and(eq(timers.companyId, actor.companyId), eq(timers.memberId, actor.memberId), isNull(timers.stoppedAt))).limit(1);
    if (running) return jsonError('A timer is already running for this member.', 409);
    try {
      const [timer] = await db.insert(timers).values({ companyId: actor.companyId, memberId: actor.memberId, projectId: body.projectId, taskId: body.taskId ?? null, notes: body.notes?.trim() ?? '', startedAt: new Date(), clientRequestId: body.clientRequestId }).returning();
      return jsonOk(timer, 201);
    } catch (error) {
      const [runningAfterRace] = await db.select().from(timers).where(and(eq(timers.companyId, actor.companyId), eq(timers.memberId, actor.memberId), isNull(timers.stoppedAt))).limit(1);
      if (runningAfterRace) return jsonOk(runningAfterRace);
      throw error;
    }
  });
}

async function stopTimer(db: Parameters<typeof requireProjectAccess>[0], actor: Awaited<ReturnType<typeof requireActor>>['actor'], body: TimerBody) {
  if (!body.stopRequestId || body.stopRequestId.length > 128) return jsonError('stopRequestId is required.');
  const [alreadyStopped] = await db.select().from(timers).where(and(eq(timers.companyId, actor.companyId), eq(timers.memberId, actor.memberId), eq(timers.stopRequestId, body.stopRequestId))).limit(1);
  if (alreadyStopped) {
    const entries = await db.select().from(timeEntries).where(and(eq(timeEntries.companyId, actor.companyId), eq(timeEntries.timerId, alreadyStopped.id), isNull(timeEntries.deletedAt)));
    return jsonOk({ timer: alreadyStopped, entries });
  }
  const [timer] = await db.select().from(timers).where(and(eq(timers.companyId, actor.companyId), eq(timers.memberId, actor.memberId), isNull(timers.stoppedAt))).limit(1);
  if (!timer) return jsonError('No running timer.', 404);
  const endedAt = body.endedAt ? new Date(body.endedAt) : new Date();
  validateCapturedInterval(timer.startedAt, endedAt);
  const [member] = await db.select().from(members).where(and(eq(members.companyId, actor.companyId), eq(members.id, actor.memberId))).limit(1);
  const [company] = await db.select().from(companies).where(eq(companies.id, actor.companyId)).limit(1);
  const segments = splitByLocalDate(timer.startedAt, endedAt, member?.timezone ?? company?.timezone ?? 'UTC');
  const existing = await db.select({ startedAt: timeEntries.startedAt, endedAt: timeEntries.endedAt }).from(timeEntries).where(and(eq(timeEntries.companyId, actor.companyId), eq(timeEntries.memberId, actor.memberId), isNull(timeEntries.deletedAt)));
  for (const segment of segments) for (const row of existing) if (row.startedAt && row.endedAt && intervalsOverlap({ start: segment.startedAt, end: segment.endedAt }, { start: row.startedAt, end: row.endedAt })) return jsonError('The timer interval overlaps an existing time entry.', 409);
  const result = await db.transaction(async (tx) => {
    const locked = await lockMutationWeeks(tx, actor.companyId, actor.memberId, segments.map((segment) => segment.workDate), company?.weekStart ?? 0, company?.cutoffLockDate ?? null);
    await assertDailyTotals(tx, actor.companyId, actor.memberId, segments.map((segment) => ({ date: segment.workDate, seconds: segment.seconds })));
    const [stopped] = await tx.update(timers).set({ stoppedAt: endedAt, stopRequestId: body.stopRequestId }).where(and(eq(timers.companyId, actor.companyId), eq(timers.id, timer.id), isNull(timers.stoppedAt))).returning();
    if (!stopped) return null;
    const [project] = await tx.select().from(projects).where(and(eq(projects.companyId, actor.companyId), eq(projects.id, timer.projectId))).limit(1);
    const [task] = timer.taskId ? await tx.select().from(tasks).where(and(eq(tasks.companyId, actor.companyId), eq(tasks.id, timer.taskId))).limit(1) : [];
    const entries = await tx.insert(timeEntries).values(segments.map((segment) => ({ companyId: actor.companyId, memberId: actor.memberId, projectId: timer.projectId, taskId: timer.taskId, workDate: segment.workDate, seconds: segment.seconds, startedAt: segment.startedAt, endedAt: segment.endedAt, notes: timer.notes, billable: task?.billable ?? project?.billableDefault ?? false, source: 'timer' as const, timerId: timer.id, createdBy: actor.memberId }))).returning();
    await invalidateSubmitted(tx, actor.memberId, locked);
    return { timer: stopped, entries };
  });
  if (!result) return jsonOk(alreadyStopped ?? { status: 'already-stopped' });
  return jsonOk(result);
}
