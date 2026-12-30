import { and, asc, count, desc, eq, gte, inArray, isNull, lte } from 'drizzle-orm';
import { authUser, clients, members, projects, tasks, timeEntries, timesheetRevisions, timesheets } from '../../db/schema';
import type { Database } from '../../db';
import { canManageMember, jsonError, jsonOk, readJson, requireActor, requireRole, runRoute } from '../../lib/api';
import { audit, companyFor, conflictResponse, lockTimesheet, readTimesheet, recordRevision, reviewerFor, snapshotForWeek, weekStartForDate } from '../../lib/timesheet';
import type { Tx } from '../../lib/timesheet';
import { canApproveOwnWeek } from '../../lib/timesheet';
import { queueWeekMail } from '../../lib/jobs';

type Body = { action?: 'submit' | 'return' | 'resubmit' | 'approve' | 'reopen' | 'withdraw'; memberId?: string; weekStartDate?: string; workDate?: string; comment?: string; reason?: string; expectedVersion?: number; clientInput?: unknown };

class TimesheetConflict extends Error {}

const maxComment = 2000;
const ownApprovalNote = 'approved own week, no other reviewer';

function virtualDraft(companyId: string, memberId: string, weekStartDate: string) {
  return {
    id: null, companyId, memberId, weekStartDate,
    state: 'draft' as const, revision: 1, version: 1,
    submittedAt: null, submittedRevision: null, reviewerId: null, reviewedAt: null,
  };
}

async function accessibleMember(db: Database | Tx, actor: Awaited<ReturnType<typeof requireActor>>['actor'], memberId: string) {
  const [member] = await db.select().from(members).where(and(eq(members.companyId, actor.companyId), eq(members.id, memberId), eq(members.active, true)));
  if (!member || (member.id !== actor.memberId && !canManageMember(actor, member) && (await reviewerFor(db, actor.companyId, member.id))?.id !== actor.memberId)) throw new Response('You cannot open this person.', { status: 403 });
  return member;
}

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const url = new URL(request.url);
    const member = await accessibleMember(db, actor, url.searchParams.get('memberId') ?? actor.memberId);
    const company = await companyFor(db, actor.companyId);
    const week = weekStartForDate(url.searchParams.get('weekStartDate') ?? url.searchParams.get('workDate') ?? new Date().toISOString().slice(0, 10), company.weekStart);
    const stored = await readTimesheet(db, actor.companyId, member.id, week);
    const timesheet = stored ?? virtualDraft(actor.companyId, member.id, week);
    const snapshot = await snapshotForWeek(db, actor.companyId, member.id, week);
    // A returned week shows the reviewer's comment so the person knows what to change.
    const [returned] = stored?.state === 'changes_requested' ? await db.select({ comment: timesheetRevisions.comment }).from(timesheetRevisions)
      .where(and(eq(timesheetRevisions.companyId, actor.companyId), eq(timesheetRevisions.timesheetId, stored.id), eq(timesheetRevisions.state, 'changes_requested')))
      .orderBy(desc(timesheetRevisions.createdAt)).limit(1) : [];
    // Who did what with this week, newest first, so a reviewer sees the whole story before deciding.
    const history = stored ? await db.select({ id: timesheetRevisions.id, state: timesheetRevisions.state, comment: timesheetRevisions.comment, createdAt: timesheetRevisions.createdAt, actorId: timesheetRevisions.actorId, actorName: authUser.name })
      .from(timesheetRevisions).leftJoin(members, eq(members.id, timesheetRevisions.actorId)).leftJoin(authUser, eq(authUser.id, members.userId))
      .where(and(eq(timesheetRevisions.companyId, actor.companyId), eq(timesheetRevisions.timesheetId, stored.id))).orderBy(desc(timesheetRevisions.createdAt)) : [];
    const ownApproval = member.id === actor.memberId && await canApproveOwnWeek(db, actor.companyId, member.id);
    // Everything the person sees about one entry. Old, archived and left projects keep their names.
    const days = [week, new Date(Date.parse(`${week}T00:00:00Z`) + 6 * 86_400_000).toISOString().slice(0, 10)];
    const entries = await db.select({
      id: timeEntries.id, version: timeEntries.version, workDate: timeEntries.workDate, seconds: timeEntries.seconds, notes: timeEntries.notes, billable: timeEntries.billable, source: timeEntries.source, timerId: timeEntries.timerId,
      startedAt: timeEntries.startedAt, endedAt: timeEntries.endedAt, projectId: timeEntries.projectId, taskId: timeEntries.taskId, project: projects.name, client: clients.name, task: tasks.name,
      projectArchivedAt: projects.archivedAt, taskArchivedAt: tasks.archivedAt,
    }).from(timeEntries).leftJoin(projects, and(eq(projects.companyId, actor.companyId), eq(projects.id, timeEntries.projectId)))
      .leftJoin(clients, and(eq(clients.companyId, actor.companyId), eq(clients.id, projects.clientId))).leftJoin(tasks, and(eq(tasks.companyId, actor.companyId), eq(tasks.id, timeEntries.taskId)))
      .where(and(eq(timeEntries.companyId, actor.companyId), eq(timeEntries.memberId, member.id), isNull(timeEntries.deletedAt), gte(timeEntries.workDate, days[0]), lte(timeEntries.workDate, days[1])))
      .orderBy(asc(timeEntries.workDate), asc(timeEntries.startedAt), asc(timeEntries.id));
    // A recording past midnight is two entries, sometimes in two weeks. Somebody who adds its project sees the other part too.
    const recorded = entries.filter((entry) => !entry.projectId && entry.timerId).map((entry) => entry.timerId!);
    const parts = recorded.length ? await db.select({ id: timeEntries.id, timerId: timeEntries.timerId, workDate: timeEntries.workDate, seconds: timeEntries.seconds }).from(timeEntries)
      .where(and(eq(timeEntries.companyId, actor.companyId), eq(timeEntries.memberId, member.id), isNull(timeEntries.deletedAt), isNull(timeEntries.projectId), inArray(timeEntries.timerId, recorded))) : [];
    const rows = entries.map(({ timerId, ...entry }) => ({ ...entry, rest: entry.projectId ? [] : parts.filter((part) => part.timerId === timerId && part.id !== entry.id && !(company.cutoffLockDate && part.workDate <= company.cutoffLockDate)).map(({ id, workDate, seconds }) => ({ id, workDate, seconds })) }));
    const [person] = await db.select({ name: authUser.name, email: authUser.email }).from(authUser).where(eq(authUser.id, member.userId)).limit(1);
    return jsonOk({ timesheet, ...snapshot, entries: rows, person: person ?? null, returnComment: returned?.comment ?? null, history, ownApproval });
  });
}

export async function POST(request: Request) {
  return runRoute(async () => {
    const { db, actor: sessionActor } = await requireActor(request);
    const body = await readJson<Body>(request);
    if (!body.action) return jsonError('Action is required.');
    if (['approve', 'return', 'reopen', 'withdraw'].includes(body.action) && (!Number.isInteger(body.expectedVersion) || Number(body.expectedVersion) < 1)) return jsonError('expectedVersion is required.');
    const member = await accessibleMember(db, sessionActor, body.memberId ?? sessionActor.memberId);
    if ((body.action === 'submit' || body.action === 'resubmit') && member.id !== sessionActor.memberId) return jsonError('Only the person themselves can submit their week.', 403);
    const company = await companyFor(db, sessionActor.companyId);
    const week = weekStartForDate(body.weekStartDate ?? body.workDate ?? new Date().toISOString().slice(0, 10), company.weekStart);
    const result = await db.transaction(async (tx) => {
      const current = await lockTimesheet(tx, sessionActor.companyId, member.id, week);
      const [membership] = await tx.select({ role: members.role }).from(members).where(and(
        eq(members.companyId, sessionActor.companyId),
        eq(members.id, sessionActor.memberId),
        eq(members.userId, sessionActor.userId),
        eq(members.active, true),
      ));
      if (!membership) throw new Response('You are not in a company of this app.', { status: 403 });
      const actor = { ...sessionActor, role: membership.role };
      await accessibleMember(tx, actor, member.id);
      // Throw on refusal so the transaction rolls back any draft inserted by the lock.
      if (body.expectedVersion !== undefined && body.expectedVersion !== current.version) throw new TimesheetConflict('This week changed in the meantime. Look at it again, then decide.');
      if (body.action === 'submit' || body.action === 'resubmit') {
        if (current.state !== 'draft' && current.state !== 'changes_requested') throw new TimesheetConflict('This week is already submitted or approved.');
        const last = new Date(Date.parse(`${week}T00:00:00Z`) + 6 * 86_400_000).toISOString().slice(0, 10);
        const [{ open }] = await tx.select({ open: count() }).from(timeEntries).where(and(eq(timeEntries.companyId, actor.companyId), eq(timeEntries.memberId, member.id), isNull(timeEntries.deletedAt), isNull(timeEntries.projectId), gte(timeEntries.workDate, week), lte(timeEntries.workDate, last)));
        if (open) throw Response.json({ error: `${open === 1 ? 'One entry has' : `${open} entries have`} no project yet. Add the project, then submit the week.`, code: 'PROJECT_NEEDED', entries: open }, { status: 409 });
        const revision = current.state === 'changes_requested' ? current.revision + 1 : current.revision;
        const [updated] = await tx.update(timesheets).set({ state: 'submitted', revision, submittedAt: new Date(), submittedRevision: revision, version: current.version + 1 }).where(eq(timesheets.id, current.id)).returning();
        if (!updated) throw new TimesheetConflict('This week changed in the meantime. Look at it again, then decide.');
        await recordRevision(tx, updated, actor.memberId, body.action === 'resubmit' ? 'resubmitted' : 'submitted');
        await audit(tx, actor.companyId, actor.memberId, body.action, current.id, { weekStartDate: week, revision: updated.revision });
        return updated;
      }
      if (body.action === 'return') {
        if (!body.comment?.trim()) throw jsonError('Write what needs to change.');
        if (body.comment.length > maxComment) throw jsonError(`Keep the comment under ${maxComment} characters.`);
        requireRole(actor, ['admin', 'manager']);
        const reviewer = await reviewerFor(tx, actor.companyId, member.id);
        if (actor.role !== 'admin' && reviewer?.id !== actor.memberId) throw new Response('Only this person’s manager or an admin can send this week back.', { status: 403 });
        if (current.state !== 'submitted') throw new TimesheetConflict('This week is no longer waiting for approval.');
        const [updated] = await tx.update(timesheets).set({ state: 'changes_requested', reviewerId: actor.memberId, reviewedAt: new Date(), version: current.version + 1 }).where(eq(timesheets.id, current.id)).returning();
        await recordRevision(tx, updated, actor.memberId, body.comment.trim());
        await audit(tx, actor.companyId, actor.memberId, 'return', current.id, { comment: body.comment.trim() });
        await queueWeekMail(tx, 'week_returned', updated, actor.memberId, body.comment.trim());
        return updated;
      }
      if (body.action === 'approve') {
        requireRole(actor, ['admin', 'manager']);
        const reviewer = await reviewerFor(tx, actor.companyId, member.id);
        // The only exception: nobody else can. It ends as soon as a second admin or a manager for this person exists.
        const own = actor.memberId === member.id;
        if (own && !await canApproveOwnWeek(tx, actor.companyId, member.id)) throw jsonError('Somebody else has to approve your own week.', 403);
        if (actor.role !== 'admin' && reviewer?.id !== actor.memberId) throw new Response('Only this person’s manager or an admin can approve this week.', { status: 403 });
        if (current.state !== 'submitted') throw new TimesheetConflict('This week is no longer waiting for approval.');
        const [updated] = await tx.update(timesheets).set({ state: 'approved', reviewerId: actor.memberId, reviewedAt: new Date(), version: current.version + 1 }).where(eq(timesheets.id, current.id)).returning();
        await recordRevision(tx, updated, actor.memberId, own ? ownApprovalNote : 'approved');
        await audit(tx, actor.companyId, actor.memberId, 'approve', current.id, { revision: updated.revision, ...(own ? { ownWeek: true } : {}) });
        return updated;
      }
      if (body.action === 'reopen') {
        requireRole(actor, ['admin']);
        if (!body.reason?.trim()) throw jsonError('Write why you open this week again.');
        if (body.reason.length > maxComment) throw jsonError(`Keep the reason under ${maxComment} characters.`);
        if (current.state !== 'approved') throw new TimesheetConflict('This week is no longer approved.');
        const [updated] = await tx.update(timesheets).set({ state: 'draft', revision: current.revision + 1, submittedAt: null, submittedRevision: null, reviewerId: null, reviewedAt: null, version: current.version + 1 }).where(eq(timesheets.id, current.id)).returning();
        await recordRevision(tx, updated, actor.memberId, body.reason.trim());
        await audit(tx, actor.companyId, actor.memberId, 'reopen', current.id, { reason: body.reason.trim(), revision: updated.revision });
        await queueWeekMail(tx, 'week_reopened', updated, actor.memberId, body.reason.trim());
        return updated;
      }
      if (body.action === 'withdraw') {
        if (member.id !== actor.memberId) throw new Response('Only the person who submitted this week can take it back.', { status: 403 });
        if (current.state !== 'submitted') throw new TimesheetConflict('This week is no longer submitted.');
        const [updated] = await tx.update(timesheets).set({ state: 'draft', revision: current.revision + 1, submittedAt: null, submittedRevision: null, reviewerId: null, reviewedAt: null, version: current.version + 1 }).where(eq(timesheets.id, current.id)).returning();
        await recordRevision(tx, updated, actor.memberId, 'withdrawn');
        await audit(tx, actor.companyId, actor.memberId, 'withdraw', current.id, { weekStartDate: week, revision: updated.revision });
        return updated;
      }
      throw jsonError('Unknown action.');
    }).catch(async (error: unknown) => {
      if (!(error instanceof TimesheetConflict)) throw error;
      // Read after rollback so the response only describes committed state.
      const stored = await readTimesheet(db, sessionActor.companyId, member.id, week);
      throw conflictResponse(error.message, stored ?? virtualDraft(sessionActor.companyId, member.id, week), body.clientInput);
    });
    return jsonOk(result);
  });
}

export async function PATCH(request: Request) { return POST(request); }
