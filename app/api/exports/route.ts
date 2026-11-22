import { and, eq, gte, isNull, lte } from 'drizzle-orm';
import { clients, companies, members, projects, tasks, timeEntries, timesheetRevisions, timesheets } from '../../db/schema';
import { jsonError, requireActor, requireRole, runRoute } from '../../lib/api';
import { weekStartForDate } from '../../lib/timesheet';

const safe = (value: unknown) => { const text = String(value ?? ''); return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text; };
const csv = (rows: unknown[][]) => '\uFEFF' + rows.map((row) => row.map((v) => `"${safe(v).replaceAll('"', '""')}"`).join(',')).join('\r\n') + '\r\n';

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request); requireRole(actor, ['admin', 'manager']);
    const url = new URL(request.url); const kind = url.searchParams.get('kind') ?? 'entries'; const from = url.searchParams.get('from'); const to = url.searchParams.get('to');
    if (kind === 'approved') {
      const rows = await db.transaction(async (tx) => tx.select({ revision: timesheetRevisions, timesheet: timesheets, member: members }).from(timesheetRevisions).innerJoin(timesheets, and(eq(timesheets.companyId, actor.companyId), eq(timesheets.id, timesheetRevisions.timesheetId), eq(timesheets.state, 'approved'), eq(timesheetRevisions.revision, timesheets.revision), eq(timesheetRevisions.state, 'approved'))).innerJoin(members, and(eq(members.companyId, actor.companyId), eq(members.id, timesheets.memberId))).where(eq(timesheetRevisions.companyId, actor.companyId)));
      const visible = rows.filter((r) => actor.role === 'admin' || r.member.managerId === actor.memberId);
      const data = [['timesheet_id', 'person', 'week_start', 'revision', 'sha256', 'snapshot'], ...visible.map((r) => [r.timesheet.id, r.member.userId, r.timesheet.weekStartDate, r.revision.revision, r.revision.sha256, JSON.stringify(r.revision.snapshot)])];
      return new Response(csv(data), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="tempo-approved-timesheets.csv"' } });
    }
    if (!from || !to) return jsonError('from and to are required.');
    const { company, rows, sheetRows } = await db.transaction(async (tx) => {
      const [company] = await tx.select().from(companies).where(eq(companies.id, actor.companyId)).limit(1);
      const rows = await tx.select({ entry: timeEntries, member: members, project: projects, client: clients, task: tasks }).from(timeEntries).innerJoin(members, and(eq(members.companyId, actor.companyId), eq(members.id, timeEntries.memberId))).innerJoin(projects, and(eq(projects.companyId, actor.companyId), eq(projects.id, timeEntries.projectId))).innerJoin(clients, and(eq(clients.companyId, actor.companyId), eq(clients.id, projects.clientId))).leftJoin(tasks, and(eq(tasks.companyId, actor.companyId), eq(tasks.id, timeEntries.taskId))).where(and(eq(timeEntries.companyId, actor.companyId), gte(timeEntries.workDate, from), lte(timeEntries.workDate, to), isNull(timeEntries.deletedAt)));
      const sheetRows = await tx.select().from(timesheets).where(eq(timesheets.companyId, actor.companyId));
      return { company, rows, sheetRows };
    });
    const sheetByWeek = new Map(sheetRows.map((sheet) => [`${sheet.memberId}:${sheet.weekStartDate}`, sheet]));
    const visible = rows.filter((r) => actor.role === 'admin' || r.member.id === actor.memberId || r.member.managerId === actor.memberId).map((r) => ({ ...r, timesheet: sheetByWeek.get(`${r.entry.memberId}:${weekStartForDate(r.entry.workDate, company?.weekStart ?? 0)}`) }));
    const data = [['entry_id', 'person', 'date', 'project', 'task', 'client', 'billable', 'seconds', 'hours', 'notes', 'timesheet_state', 'revision'], ...visible.map((r) => [r.entry.id, r.member.userId, r.entry.workDate, r.project.name, r.task?.name ?? '', r.client.name, r.entry.billable, r.entry.seconds, (r.entry.seconds / 3600).toFixed(2), r.entry.notes, r.timesheet?.state ?? 'draft', r.timesheet?.revision ?? 1])];
    return new Response(csv(data), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="tempo-entries.csv"' } });
  });
}
