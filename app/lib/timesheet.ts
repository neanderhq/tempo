import { createHash } from 'node:crypto';
import { and, asc, eq, gt, gte, inArray, isNull, lt, lte, ne } from 'drizzle-orm';
import { auditEvents, clients, companies, members, projects, tasks, timeEntries, timesheetRevisions, timesheets } from '../db/schema';
import type { Database } from '../db';
import { weekDates, weekStartForDate } from './timesheet-calendar';
export { weekDates, weekStartForDate } from './timesheet-calendar';

export type Tx = Parameters<Database['transaction']>[0] extends (tx: infer T) => unknown ? T : never;
export type TimesheetState = 'draft' | 'submitted' | 'changes_requested' | 'approved';

export async function lockTimesheet(tx: Tx, companyId: string, memberId: string, weekStartDate: string) {
  await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)).for('share');
  await tx.insert(timesheets).values({ companyId, memberId, weekStartDate }).onConflictDoNothing({ target: [timesheets.companyId, timesheets.memberId, timesheets.weekStartDate] });
  const [row] = await tx.select().from(timesheets).where(and(eq(timesheets.companyId, companyId), eq(timesheets.memberId, memberId), eq(timesheets.weekStartDate, weekStartDate))).for('update');
  if (!row) throw new Error('Timesheet could not be created.');
  return row;
}

export async function readTimesheet(db: Database, companyId: string, memberId: string, weekStartDate: string) {
  const [row] = await db.select().from(timesheets).where(and(eq(timesheets.companyId, companyId), eq(timesheets.memberId, memberId), eq(timesheets.weekStartDate, weekStartDate)));
  return row ?? null;
}

export async function snapshotForWeek(db: Database | Tx, companyId: string, memberId: string, start: string) {
  const dates = weekDates(start);
  const rows = await db.select({ entry: timeEntries, project: projects, client: clients, task: tasks })
    .from(timeEntries)
    .leftJoin(projects, and(eq(projects.companyId, companyId), eq(projects.id, timeEntries.projectId)))
    .leftJoin(clients, and(eq(clients.companyId, companyId), eq(clients.id, projects.clientId)))
    .leftJoin(tasks, and(eq(tasks.companyId, companyId), eq(tasks.id, timeEntries.taskId)))
    .where(and(eq(timeEntries.companyId, companyId), eq(timeEntries.memberId, memberId), isNull(timeEntries.deletedAt), gte(timeEntries.workDate, dates[0]), lte(timeEntries.workDate, dates[6])))
    .orderBy(asc(timeEntries.workDate), asc(timeEntries.id));
  const entries = rows.map(({ entry, project, client, task }) => ({
    id: entry.id, workDate: entry.workDate, projectId: entry.projectId, project: project?.name ?? null, client: client?.name ?? null,
    taskId: entry.taskId, task: task?.name ?? null, billable: entry.billable, seconds: entry.seconds, notes: entry.notes,
  }));
  const totals = { totalSeconds: entries.reduce((sum, entry) => sum + entry.seconds, 0), billableSeconds: entries.reduce((sum, entry) => sum + (entry.billable ? entry.seconds : 0), 0) };
  const snapshot = { weekStartDate: start, entries, totals };
  const sha256 = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  return { snapshot, totals, sha256 };
}

export async function recordRevision(tx: Tx, timesheet: typeof timesheets.$inferSelect, actorId: string | null, comment?: string) {
  const { snapshot, totals, sha256 } = await snapshotForWeek(tx, timesheet.companyId, timesheet.memberId, timesheet.weekStartDate);
  return tx.insert(timesheetRevisions).values({ companyId: timesheet.companyId, timesheetId: timesheet.id, revision: timesheet.revision, state: timesheet.state, snapshot, totals, sha256, actorId, comment: comment ?? null }).returning();
}

export async function audit(tx: Tx, companyId: string, actorId: string | null, action: string, subject: string, details: unknown) {
  await tx.insert(auditEvents).values({ companyId, actorId, action, subject, details });
}

export function conflictResponse(message: string, currentData: unknown, unsentInput: unknown) {
  return Response.json({ error: message, currentData, unsentInput }, { status: 409 });
}

export async function companyFor(db: Database, companyId: string) {
  const [company] = await db.select().from(companies).where(eq(companies.id, companyId));
  if (!company) throw new Error('Company not found.');
  return company;
}

export async function reviewerFor(db: Database | Tx, companyId: string, memberId: string) {
  const [member] = await db.select().from(members).where(and(eq(members.companyId, companyId), eq(members.id, memberId)));
  if (!member) return null;
  if (member.managerId) {
    const [manager] = await db.select().from(members).where(and(eq(members.companyId, companyId), eq(members.id, member.managerId), eq(members.active, true), inArray(members.role, ['manager', 'admin'])));
    if (manager) return manager;
  }
  const [company] = await db.select().from(companies).where(eq(companies.id, companyId));
  if (company?.fallbackApproverId) {
    const [fallback] = await db.select().from(members).where(and(eq(members.companyId, companyId), eq(members.id, company.fallbackApproverId), eq(members.active, true)));
    if (fallback) return fallback;
  }
  const [admin] = await db.select().from(members).where(and(eq(members.companyId, companyId), eq(members.role, 'admin'), eq(members.active, true))).orderBy(asc(members.id));
  return admin ?? null;
}

/** Only for an admin whom nobody else can review: no other active admin, and no manager or stand-in who may approve. */
export async function canApproveOwnWeek(db: Database | Tx, companyId: string, memberId: string) {
  const admins = await db.select({ id: members.id }).from(members).where(and(eq(members.companyId, companyId), eq(members.role, 'admin'), eq(members.active, true))).limit(2);
  if (admins.length !== 1 || admins[0].id !== memberId) return false;
  const reviewer = await reviewerFor(db, companyId, memberId);
  // A stand-in who is a plain member cannot approve anything, so that person does not count as a reviewer.
  return !reviewer || reviewer.id === memberId || reviewer.role === 'member';
}

export async function lockMutationWeeks(tx: Tx, companyId: string, memberId: string, dates: string[], weekStart: number, cutoffLockDate: string | null) {
  const unique = [...new Set(dates)].sort();
  if (cutoffLockDate && unique.some((date) => date <= cutoffLockDate)) throw new Response('This day is locked. Ask an admin if something in it has to change.', { status: 409 });
  const locked = [];
  for (const start of [...new Set(unique.map((date) => weekStartForDate(date, weekStart)))].sort()) {
    const week = await lockTimesheet(tx, companyId, memberId, start);
    if (week.state === 'approved') throw new Response('This week is approved, so nothing in it can change. Ask an admin to open it again.', { status: 409 });
    locked.push(week);
  }
  return locked;
}

export async function invalidateSubmitted(tx: Tx, actorId: string, locked: Array<typeof timesheets.$inferSelect>) {
  for (const current of locked) {
    if (current.state !== 'submitted') continue;
    const [updated] = await tx.update(timesheets).set({ state: 'draft', revision: current.revision + 1, submittedAt: null, submittedRevision: null, reviewerId: null, reviewedAt: null, version: current.version + 1 }).where(eq(timesheets.id, current.id)).returning();
    await recordRevision(tx, updated, actorId, 'invalidated by edit');
    await audit(tx, current.companyId, actorId, 'invalidate', current.id, { reason: 'invalidated by edit', revision: updated.revision });
  }
}

// Call inside the mutation transaction after lockMutationWeeks so concurrent writers for the same person serialize.
export async function assertNoOverlap(tx: Tx, companyId: string, memberId: string, start: Date, end: Date, ignoreId?: string) {
  const [overlap] = await tx.select({ id: timeEntries.id }).from(timeEntries).where(and(eq(timeEntries.companyId, companyId), eq(timeEntries.memberId, memberId), isNull(timeEntries.deletedAt), lt(timeEntries.startedAt, end), gt(timeEntries.endedAt, start), ignoreId ? ne(timeEntries.id, ignoreId) : undefined)).limit(1);
  if (overlap) throw new Response('You already have timed work in these hours. Choose other times, or change that entry first.', { status: 409 });
}

export async function assertDailyTotals(tx: Tx, companyId: string, memberId: string, additions: Array<{ date: string; seconds: number }>, replacing?: { id: string; date: string; seconds: number }) {
  for (const date of [...new Set(additions.map((item) => item.date))]) {
    const rows = await tx.select({ seconds: timeEntries.seconds }).from(timeEntries).where(and(eq(timeEntries.companyId, companyId), eq(timeEntries.memberId, memberId), eq(timeEntries.workDate, date), isNull(timeEntries.deletedAt)));
    const existing = rows.reduce((sum, row) => sum + row.seconds, 0) - (replacing?.date === date ? replacing.seconds : 0);
    const added = additions.filter((item) => item.date === date).reduce((sum, item) => sum + item.seconds, 0);
    if (existing + added > 86_400) throw new Response('This day would then have more than 24 hours.', { status: 409 });
  }
}
