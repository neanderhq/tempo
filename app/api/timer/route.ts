import { and, eq, isNull } from 'drizzle-orm';
import type { Database } from '../../db';
import { clients, companies, members, projects, tasks, timeEntries, timers, timesheets } from '../../db/schema';
import { splitByLocalDate, validateCapturedInterval } from '../../lib/time';
import { audit, assertDailyTotals, assertNoOverlap, invalidateSubmitted, lockMutationWeeks, weekStartForDate } from '../../lib/timesheet';
import { workingTimezone } from '../../lib/validation';
import { jsonError, jsonOk, readJson, requireActor, requireProjectAccess, runRoute } from '../../lib/api';

type TimerBody = { action?: 'start' | 'stop' | 'discard'; projectId?: string; taskId?: string | null; timerId?: string; notes?: string; clientRequestId?: string; stopRequestId?: string; endedAt?: string; confirmWithdrawSubmitted?: boolean };

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const [row] = await db.select({ timer: timers, project: projects.name, client: clients.name, task: tasks.name }).from(timers)
      .innerJoin(projects, and(eq(projects.companyId, actor.companyId), eq(projects.id, timers.projectId))).innerJoin(clients, and(eq(clients.companyId, actor.companyId), eq(clients.id, projects.clientId)))
      .leftJoin(tasks, and(eq(tasks.companyId, actor.companyId), eq(tasks.id, timers.taskId)))
      .where(and(eq(timers.companyId, actor.companyId), eq(timers.memberId, actor.memberId), isNull(timers.stoppedAt))).limit(1);
    return jsonOk(row ? { ...row.timer, project: row.project, client: row.client, task: row.task } : null);
  });
}

export async function POST(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const body = await readJson<TimerBody>(request);
    if (body.action === 'discard') return discardTimer(db, actor, body);
    if (body.action === 'stop' || body.stopRequestId || body.endedAt) return stopTimer(db, actor, body);
    if (!body.projectId || !body.clientRequestId) return jsonError('Project and clientRequestId are required.');
    if (body.clientRequestId.length > 128) return jsonError('clientRequestId is too long.');
    const [existingRequest] = await db.select().from(timers).where(and(eq(timers.companyId, actor.companyId), eq(timers.memberId, actor.memberId), eq(timers.clientRequestId, body.clientRequestId))).limit(1);
    if (existingRequest) return jsonOk(existingRequest);
    const project = await requireProjectAccess(db, actor, body.projectId, true);
    if (project.archivedAt) return jsonError('This project is archived. Choose another one.', 409);
    if (body.taskId) {
      const [task] = await db.select().from(tasks).where(and(eq(tasks.companyId, actor.companyId), eq(tasks.id, body.taskId), eq(tasks.projectId, body.projectId))).limit(1);
      if (!task) return jsonError('This task belongs to another project. Choose the task again.', 400);
      if (task.archivedAt) return jsonError('This task is archived. Choose another one, or no task.', 409);
    }
    const [running] = await db.select({ id: timers.id }).from(timers).where(and(eq(timers.companyId, actor.companyId), eq(timers.memberId, actor.memberId), isNull(timers.stoppedAt))).limit(1);
    if (running) return jsonError('A timer is already running. Stop it first.', 409);
    const [member] = await db.select().from(members).where(and(eq(members.companyId, actor.companyId), eq(members.id, actor.memberId))).limit(1);
    const [company] = await db.select().from(companies).where(eq(companies.id, actor.companyId)).limit(1);
    const currentWeek = weekStartForDate(new Intl.DateTimeFormat('en-CA', { timeZone: workingTimezone(member?.timezone, company?.timezone), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()), company?.weekStart ?? 0);
    try {
      const started = await db.transaction(async (tx) => {
        await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, actor.companyId)).for('update');
        const [lockedWeek] = await tx.select().from(timesheets).where(and(eq(timesheets.companyId, actor.companyId), eq(timesheets.memberId, actor.memberId), eq(timesheets.weekStartDate, currentWeek))).for('update');
        if (lockedWeek?.state === 'approved') throw new Response('This week is approved, so nothing in it can change. Ask an admin to open it again.', { status: 409 });
        if (lockedWeek?.state === 'submitted' && !body.confirmWithdrawSubmitted) throw Response.json({ error: 'This week is submitted.', code: 'SUBMITTED_WEEK_CONFIRMATION_REQUIRED', weekStarts: [currentWeek] }, { status: 409 });
        const [timer] = await tx.insert(timers).values({ companyId: actor.companyId, memberId: actor.memberId, projectId: body.projectId!, taskId: body.taskId ?? null, notes: body.notes?.trim() ?? '', startedAt: new Date(), clientRequestId: body.clientRequestId! }).returning();
        return { timer };
      });
      return jsonOk(started.timer, 201);
    } catch (error) {
      const [runningAfterRace] = await db.select().from(timers).where(and(eq(timers.companyId, actor.companyId), eq(timers.memberId, actor.memberId), isNull(timers.stoppedAt))).limit(1);
      if (runningAfterRace) return jsonOk(runningAfterRace);
      throw error;
    }
  });
}

async function stopTimer(db: Database, actor: Awaited<ReturnType<typeof requireActor>>['actor'], body: TimerBody) {
  const { stopRequestId, timerId } = body;
  if (typeof stopRequestId !== 'string' || !stopRequestId || stopRequestId.length > 128) return jsonError('stopRequestId is required.');
  if (timerId !== undefined && (typeof timerId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(timerId))) {
    return jsonError('A valid timerId is required.');
  }
  const expectedTimer = timerId?.toLowerCase();
  const previousStop = async () => {
    const [stopped] = await db.select().from(timers).where(and(eq(timers.companyId, actor.companyId), eq(timers.memberId, actor.memberId), eq(timers.stopRequestId, stopRequestId))).limit(1);
    if (!stopped) return null;
    if (expectedTimer && stopped.id !== expectedTimer) return jsonError('This timer was already started. Load the page again.', 409);
    if (stopped.discardedAt) return jsonError('This timer was discarded without saving time.', 409);
    const entries = await db.select().from(timeEntries).where(and(eq(timeEntries.companyId, actor.companyId), eq(timeEntries.timerId, stopped.id), isNull(timeEntries.deletedAt)));
    return jsonOk({ timer: stopped, entries });
  };
  const retried = await previousStop();
  if (retried) return retried;
  if (body.confirmWithdrawSubmitted && !expectedTimer) {
    return jsonError('Your timer changed in the meantime. Load the page again and look at it first.', 409);
  }
  const [timer] = await db.select().from(timers).where(and(eq(timers.companyId, actor.companyId), eq(timers.memberId, actor.memberId), isNull(timers.stoppedAt))).limit(1);
  if (expectedTimer && timer?.id !== expectedTimer) return jsonError('This timer no longer runs. Load the page again and look at it first.', 409);
  if (!timer) return jsonError('No timer is running.', 404);
  const endedAt = body.endedAt ? new Date(body.endedAt) : new Date();
  if (!Number.isFinite(endedAt.getTime()) || endedAt.getTime() > Date.now() + 60_000 || endedAt <= timer.startedAt) return jsonError('The end has to be after the start and not in the future.');
  // A forgotten timer is never silently capped: the client chooses an end time within 24 hours or discards it.
  if (!body.endedAt && endedAt.getTime() - timer.startedAt.getTime() > 86_400_000) return Response.json({ error: 'This timer has run for more than 24 hours. Choose an end time within 24 hours of the start, or discard the timer.', startedAt: timer.startedAt }, { status: 409 });
  validateCapturedInterval(timer.startedAt, endedAt);
  const [member] = await db.select().from(members).where(and(eq(members.companyId, actor.companyId), eq(members.id, actor.memberId))).limit(1);
  const [company] = await db.select().from(companies).where(eq(companies.id, actor.companyId)).limit(1);
  const segments = splitByLocalDate(timer.startedAt, endedAt, workingTimezone(member?.timezone, company?.timezone));
  const result = await db.transaction(async (tx) => {
    const locked = await lockMutationWeeks(tx, actor.companyId, actor.memberId, segments.map((segment) => segment.workDate), company?.weekStart ?? 0, company?.cutoffLockDate ?? null);
    const [running] = await tx.select().from(timers).where(and(eq(timers.companyId, actor.companyId), eq(timers.id, timer.id), isNull(timers.stoppedAt))).for('update');
    if (!running) return null;
    const [currentMembership] = await tx.select({ role: members.role }).from(members).where(and(
      eq(members.companyId, actor.companyId),
      eq(members.id, actor.memberId),
      eq(members.userId, actor.userId),
      eq(members.active, true),
    )).limit(1).for('share');
    if (!currentMembership) throw new Response('You are not in a company of this app.', { status: 403 });
    const project = await requireProjectAccess(tx, { ...actor, role: currentMembership.role }, running.projectId, true, 'share');
    // Archived after the timer started: the work was done, so its time is saved all the same.
    const [task] = running.taskId ? await tx.select().from(tasks).where(and(eq(tasks.companyId, actor.companyId), eq(tasks.id, running.taskId), eq(tasks.projectId, running.projectId))).limit(1).for('share') : [];
    if (running.taskId && !task) throw jsonError('This task belongs to another project. Choose the task again.', 400);
    const submittedWeeks = locked.filter((week) => week.state === 'submitted');
    if (submittedWeeks.length && !body.confirmWithdrawSubmitted) throw Response.json({ error: 'This week is submitted.', code: 'SUBMITTED_WEEK_CONFIRMATION_REQUIRED', weekStarts: submittedWeeks.map((week) => week.weekStartDate) }, { status: 409 });
    await assertNoOverlap(tx, actor.companyId, actor.memberId, timer.startedAt, endedAt);
    await assertDailyTotals(tx, actor.companyId, actor.memberId, segments.map((segment) => ({ date: segment.workDate, seconds: segment.seconds })));
    const [stopped] = await tx.update(timers).set({ stoppedAt: endedAt, stopRequestId }).where(and(eq(timers.companyId, actor.companyId), eq(timers.id, timer.id))).returning();
    const entries = await tx.insert(timeEntries).values(segments.map((segment) => ({ companyId: actor.companyId, memberId: actor.memberId, projectId: running.projectId, taskId: running.taskId, workDate: segment.workDate, seconds: segment.seconds, startedAt: segment.startedAt, endedAt: segment.endedAt, notes: timer.notes, billable: task?.billable ?? project.billableDefault, source: 'timer' as const, timerId: timer.id, createdBy: actor.memberId }))).returning();
    await invalidateSubmitted(tx, actor.memberId, locked);
    return { timer: stopped, entries };
  });
  if (result) return jsonOk(result);
  // Another request stopped the timer first; a retry of that request returns its result.
  return (await previousStop()) ?? jsonError('This timer was already stopped.', 409);
}

async function discardTimer(db: Database, actor: Awaited<ReturnType<typeof requireActor>>['actor'], body: TimerBody) {
  const { stopRequestId, timerId } = body;
  if (typeof stopRequestId !== 'string' || !stopRequestId || stopRequestId.length > 128) return jsonError('stopRequestId is required.');
  if (typeof timerId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(timerId)) return jsonError('A valid timerId is required.');
  return db.transaction(async (tx) => {
    const owner = and(eq(timers.companyId, actor.companyId), eq(timers.memberId, actor.memberId));
    const [timer] = await tx.select().from(timers).where(and(owner, eq(timers.id, timerId))).for('update');
    if (!timer) return jsonError('This timer no longer exists.', 404);
    if (timer.discardedAt && timer.stopRequestId === stopRequestId) return jsonOk({ timer, entries: [] });
    if (timer.stoppedAt) return jsonError('This timer was already stopped. Load the page again and look at it first.', 409);
    const [previous] = await tx.select({ id: timers.id }).from(timers).where(and(owner, eq(timers.stopRequestId, stopRequestId))).limit(1);
    if (previous) return jsonError('This timer was already started. Load the page again.', 409);
    const now = new Date();
    const [discarded] = await tx.update(timers).set({ stoppedAt: now, discardedAt: now, stopRequestId }).where(eq(timers.id, timer.id)).returning();
    await audit(tx, actor.companyId, actor.memberId, 'timer_discarded', timer.id, { startedAt: timer.startedAt });
    return jsonOk({ timer: discarded, entries: [] });
  });
}
