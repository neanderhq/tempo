import { and, eq, isNull } from 'drizzle-orm';
import type { Database } from '../../db';
import { clients, companies, members, projectMembers, projects, tasks, timeEntries, timers, timesheets } from '../../db/schema';
import { splitByLocalDate, validateCapturedInterval } from '../../lib/time';
import { type Tx, audit, assertDailyTotals, assertNoOverlap, invalidateSubmitted, lockMutationWeeks, weekStartForDate } from '../../lib/timesheet';
import { workingTimezone } from '../../lib/validation';
import { type Actor, jsonError, jsonOk, readJson, requireActor, requireProjectAccess, runRoute } from '../../lib/api';

type TimerBody = { action?: 'start' | 'stop' | 'discard' | 'update'; /** Records at once. Only this may leave the project out. */ quick?: boolean; projectId?: string; taskId?: string | null; timerId?: string; notes?: string; clientRequestId?: string; stopRequestId?: string; endedAt?: string; confirmWithdrawSubmitted?: boolean };

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const [row] = await db.select({ timer: timers, project: projects.name, client: clients.name, task: tasks.name }).from(timers)
      .leftJoin(projects, and(eq(projects.companyId, actor.companyId), eq(projects.id, timers.projectId))).leftJoin(clients, and(eq(clients.companyId, actor.companyId), eq(clients.id, projects.clientId)))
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
    if (body.action === 'update') return updateTimer(db, actor, body);
    if (body.action === 'stop' || body.stopRequestId || body.endedAt) return stopTimer(db, actor, body);
    const quick = body.quick === true;
    if ((!body.projectId && !quick) || !body.clientRequestId) return jsonError('Project and clientRequestId are required.');
    if (quick && (body.projectId || body.taskId)) return jsonError('A quick recording starts without a project. Add it afterwards.');
    if (body.clientRequestId.length > 128) return jsonError('clientRequestId is too long.');
    const [existingRequest] = await db.select().from(timers).where(and(eq(timers.companyId, actor.companyId), eq(timers.memberId, actor.memberId), eq(timers.clientRequestId, body.clientRequestId))).limit(1);
    if (existingRequest) return jsonOk(existingRequest);
    if (body.projectId) await requireOpenTarget(db, actor, body.projectId, body.taskId);
    const [running] = await db.select().from(timers).where(and(eq(timers.companyId, actor.companyId), eq(timers.memberId, actor.memberId), isNull(timers.stoppedAt))).limit(1);
    // Pressed twice, or here and on another device: the one that runs is the answer.
    if (running) return quick ? jsonOk(running) : jsonError('A timer is already running. Stop it first.', 409);
    const [member] = await db.select().from(members).where(and(eq(members.companyId, actor.companyId), eq(members.id, actor.memberId))).limit(1);
    const [company] = await db.select().from(companies).where(eq(companies.id, actor.companyId)).limit(1);
    const currentWeek = weekStartForDate(new Intl.DateTimeFormat('en-CA', { timeZone: workingTimezone(member?.timezone, company?.timezone), year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()), company?.weekStart ?? 0);
    try {
      const started = await db.transaction(async (tx) => {
        await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, actor.companyId)).for('update');
        const [lockedWeek] = await tx.select().from(timesheets).where(and(eq(timesheets.companyId, actor.companyId), eq(timesheets.memberId, actor.memberId), eq(timesheets.weekStartDate, currentWeek))).for('update');
        if (lockedWeek?.state === 'approved') throw new Response('This week is approved, so nothing in it can change. Ask an admin to open it again.', { status: 409 });
        if (lockedWeek?.state === 'submitted' && !body.confirmWithdrawSubmitted) throw Response.json({ error: 'This week is submitted.', code: 'SUBMITTED_WEEK_CONFIRMATION_REQUIRED', weekStarts: [currentWeek] }, { status: 409 });
        const [timer] = await tx.insert(timers).values({ companyId: actor.companyId, memberId: actor.memberId, projectId: body.projectId ?? null, taskId: body.taskId ?? null, notes: body.notes?.trim() ?? '', startedAt: new Date(), clientRequestId: body.clientRequestId! }).returning();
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

/** The project and the task somebody chose, when time can still be tracked on them. */
async function requireOpenTarget(db: Database | Tx, actor: Actor, projectId: string, taskId?: string | null, lock?: 'share') {
  const project = await requireProjectAccess(db, actor, projectId, true, lock);
  if (project.archivedAt) throw jsonError('This project is archived. Choose another one.', 409);
  if (!taskId) return;
  const [task] = await db.select().from(tasks).where(and(eq(tasks.companyId, actor.companyId), eq(tasks.id, taskId), eq(tasks.projectId, projectId))).limit(1);
  if (!task) throw jsonError('This task belongs to another project. Choose the task again.', 400);
  if (task.archivedAt) throw jsonError('This task is archived. Choose another one, or no task.', 409);
}

/** Project, task and note of the running timer. The time runs on. */
async function updateTimer(db: Database, actor: Actor, body: TimerBody) {
  if (typeof body.timerId !== 'string' || !uuid.test(body.timerId)) return jsonError('A valid timerId is required.');
  if (body.projectId !== undefined && (typeof body.projectId !== 'string' || !body.projectId.trim())) return jsonError('Choose a project.');
  if (body.taskId != null && typeof body.taskId !== 'string' || body.notes !== undefined && typeof body.notes !== 'string') return jsonError('Please check what you entered.');
  if (body.notes && body.notes.length > 2000) return jsonError('Keep the note under 2000 characters.');
  return db.transaction(async (tx) => {
    const [running] = await tx.select().from(timers).where(and(eq(timers.companyId, actor.companyId), eq(timers.memberId, actor.memberId), eq(timers.id, body.timerId!))).for('update');
    if (!running) return jsonError('This timer no longer exists.', 404);
    if (running.stoppedAt) return jsonError('This timer no longer runs. Its time is in your timesheet, and you can change it there.', 409);
    const projectId = body.projectId ?? running.projectId, moved = projectId !== running.projectId;
    const taskId = body.taskId === undefined ? moved ? null : running.taskId : body.taskId || null;
    if (taskId && !projectId) return jsonError('Choose a project before the task.');
    if (projectId && (moved || taskId !== running.taskId)) await requireOpenTarget(tx, actor, projectId, taskId, 'share');
    const [updated] = await tx.update(timers).set({ projectId, taskId, notes: body.notes?.trim() ?? running.notes }).where(eq(timers.id, running.id)).returning();
    return jsonOk(updated);
  });
}

async function stopTimer(db: Database, actor: Actor, body: TimerBody) {
  const { stopRequestId, timerId } = body;
  if (typeof stopRequestId !== 'string' || !stopRequestId || stopRequestId.length > 128) return jsonError('stopRequestId is required.');
  if (timerId !== undefined && (typeof timerId !== 'string' || !uuid.test(timerId))) {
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
    // Archived, or the person was taken off it after they chose it: the work was done, so its time is saved all the same.
    const [project] = running.projectId ? await tx.select().from(projects).where(and(eq(projects.companyId, actor.companyId), eq(projects.id, running.projectId))).limit(1).for('share') : [];
    const [assigned] = running.projectId && currentMembership.role === 'member' ? await tx.select({ id: projectMembers.memberId }).from(projectMembers).where(and(eq(projectMembers.companyId, actor.companyId), eq(projectMembers.projectId, running.projectId), eq(projectMembers.memberId, actor.memberId))).limit(1).for('share') : [true];
    const [task] = running.projectId && running.taskId ? await tx.select().from(tasks).where(and(eq(tasks.companyId, actor.companyId), eq(tasks.id, running.taskId), eq(tasks.projectId, running.projectId))).limit(1).for('share') : [];
    if (running.taskId && !task) throw jsonError('This task belongs to another project. Choose the task again.', 400);
    const submittedWeeks = locked.filter((week) => week.state === 'submitted');
    if (submittedWeeks.length && !body.confirmWithdrawSubmitted) throw Response.json({ error: 'This week is submitted.', code: 'SUBMITTED_WEEK_CONFIRMATION_REQUIRED', weekStarts: submittedWeeks.map((week) => week.weekStartDate) }, { status: 409 });
    await assertNoOverlap(tx, actor.companyId, actor.memberId, timer.startedAt, endedAt);
    await assertDailyTotals(tx, actor.companyId, actor.memberId, segments.map((segment) => ({ date: segment.workDate, seconds: segment.seconds })));
    const [stopped] = await tx.update(timers).set({ stoppedAt: endedAt, stopRequestId }).where(and(eq(timers.companyId, actor.companyId), eq(timers.id, timer.id))).returning();
    const entries = await tx.insert(timeEntries).values(segments.map((segment) => ({ companyId: actor.companyId, memberId: actor.memberId, projectId: running.projectId, taskId: running.taskId, workDate: segment.workDate, seconds: segment.seconds, startedAt: segment.startedAt, endedAt: segment.endedAt, notes: running.notes, billable: task?.billable ?? project?.billableDefault ?? false, source: 'timer' as const, timerId: timer.id, createdBy: actor.memberId }))).returning();
    await invalidateSubmitted(tx, actor.memberId, locked);
    return { timer: stopped, entries, offProject: !assigned };
  });
  if (result) return jsonOk(result);
  // Another request stopped the timer first; a retry of that request returns its result.
  return (await previousStop()) ?? jsonError('This timer was already stopped.', 409);
}

async function discardTimer(db: Database, actor: Actor, body: TimerBody) {
  const { stopRequestId, timerId } = body;
  if (typeof stopRequestId !== 'string' || !stopRequestId || stopRequestId.length > 128) return jsonError('stopRequestId is required.');
  if (typeof timerId !== 'string' || !uuid.test(timerId)) return jsonError('A valid timerId is required.');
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
