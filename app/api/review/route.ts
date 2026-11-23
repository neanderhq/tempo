import { and, asc, eq, gte, isNull, lte, sql } from 'drizzle-orm';
import { clients, companies, members, projects, timeEntries, timesheets } from '../../db/schema';
import { jsonOk, pagination, requireActor, requireRole, runRoute } from '../../lib/api';
import { weekStartForDate, weekDates } from '../../lib/timesheet';
import { reviewedMembersPredicate } from '../../lib/visibility';
import { reminderDueAt } from '../../lib/jobs';

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    requireRole(actor, ['admin', 'manager']);
    const url = new URL(request.url);
    const state = url.searchParams.get('state') ?? 'submitted';
    const { page, pageSize, offset } = pagination(request, { pageSize: 25, maxPageSize: 100 });
    const from = url.searchParams.get('from'); const to = url.searchParams.get('to');
    const person = url.searchParams.get('memberId'); const team = url.searchParams.get('teamId');
    const projectId = url.searchParams.get('projectId'); const clientId = url.searchParams.get('clientId');
    const visibility = await reviewedMembersPredicate(db, actor);
    const visibleIds = new Set(visibility ? (await db.select({ id: members.id }).from(members).where(and(eq(members.companyId, actor.companyId), visibility))).map((member) => member.id) : []);
    const visible = (member: { id: string }) => actor.role === 'admin' || visibleIds.has(member.id);
    if (state !== 'missing' && !projectId && !clientId) {
      const filters = [eq(timesheets.companyId, actor.companyId), visibility, state === 'all' ? undefined : eq(timesheets.state, state as typeof timesheets.$inferSelect.state), person ? eq(members.id, person) : undefined, team ? eq(members.teamId, team) : undefined, from ? gte(timesheets.weekStartDate, from) : undefined, to ? lte(timesheets.weekStartDate, to) : undefined];
      const [{ total }] = await db.select({ total: sql<number>`count(*)` }).from(timesheets).innerJoin(members, and(eq(members.companyId, actor.companyId), eq(members.id, timesheets.memberId))).where(and(...filters));
      const items = await db.select({ timesheet: timesheets, member: members }).from(timesheets).innerJoin(members, and(eq(members.companyId, actor.companyId), eq(members.id, timesheets.memberId))).where(and(...filters)).orderBy(asc(timesheets.weekStartDate), asc(members.id), asc(timesheets.id)).limit(pageSize).offset(offset);
      return jsonOk({ items, page, pageSize, total: Number(total), hasMore: offset + items.length < Number(total), state });
    }
    const rows = await db.select({ timesheet: timesheets, member: members }).from(timesheets).innerJoin(members, and(eq(members.companyId, actor.companyId), eq(members.id, timesheets.memberId))).where(eq(timesheets.companyId, actor.companyId)).orderBy(asc(timesheets.weekStartDate));
    let scoped = rows.filter(({ member, timesheet }) => { const dates = weekDates(timesheet.weekStartDate); return visible(member) && (!person || member.id === person) && (!team || member.teamId === team) && (!from || dates[6] >= from) && (!to || dates[0] <= to) && (state === 'all' || timesheet.state === state); });
    const [company] = await db.select().from(companies).where(eq(companies.id, actor.companyId)).limit(1);
    if (state === 'missing') {
      const week = url.searchParams.get('weekStartDate') ?? weekStartForDate(new Date().toISOString().slice(0, 10), company?.weekStart ?? 0);
      const dueAt = reminderDueAt(week, company?.weekStart ?? 0, company?.reminderSubmitWeekday ?? 1, company?.reminderSubmitHour ?? 17, company?.timezone ?? 'UTC');
      if (new Date() < dueAt) return jsonOk({ items: [], page, pageSize, total: 0, state });
      const all = await db.select().from(members).where(eq(members.companyId, actor.companyId));
      const submittedByDue = new Set(rows.filter((r) => r.timesheet.weekStartDate === week && r.timesheet.submittedAt && r.timesheet.submittedAt <= dueAt).map((r) => r.member.id));
      scoped = all.filter((member) => visible(member) && (!person || member.id === person) && (!team || member.teamId === team) && (!from || weekDates(week)[6] >= from) && (!to || week <= to) && !submittedByDue.has(member.id)).map((member) => ({ member, timesheet: { memberId: member.id, weekStartDate: week, state: 'missing' } as unknown as typeof timesheets.$inferSelect }));
    }
    if (projectId || clientId) {
      const entryFilters = [eq(timeEntries.companyId, actor.companyId), isNull(timeEntries.deletedAt)];
      if (from) entryFilters.push(gte(timeEntries.workDate, from));
      if (to) entryFilters.push(lte(timeEntries.workDate, to));
      const entries = await db.select({ entry: timeEntries, project: projects, client: clients }).from(timeEntries).innerJoin(projects, and(eq(projects.companyId, actor.companyId), eq(projects.id, timeEntries.projectId))).innerJoin(clients, and(eq(clients.companyId, actor.companyId), eq(clients.id, projects.clientId))).where(and(...entryFilters));
      scoped = scoped.filter((r) => {
        const dates = new Set(weekDates(r.timesheet.weekStartDate));
        return entries.some((e) => dates.has(e.entry.workDate) && e.entry.memberId === r.member.id && (!projectId || e.project.id === projectId) && (!clientId || e.client.id === clientId));
      });
    }
    scoped.sort((a, b) => String(a.timesheet.weekStartDate).localeCompare(String(b.timesheet.weekStartDate)) || a.member.id.localeCompare(b.member.id) || String(a.timesheet.id ?? '').localeCompare(String(b.timesheet.id ?? '')));
    return jsonOk({ items: scoped.slice(offset, offset + pageSize), page, pageSize, total: scoped.length, state });
  });
}
