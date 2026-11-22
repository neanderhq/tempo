import { and, eq, gte, isNull, lte, sql, asc } from 'drizzle-orm';
import { clients, members, projects, timeEntries, tasks } from '../../db/schema';
import { jsonOk, pagination, requireActor, runRoute } from '../../lib/api';

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const url = new URL(request.url); const from = url.searchParams.get('from'); const to = url.searchParams.get('to');
    if (!from || !to) return Response.json({ error: 'from and to are required' }, { status: 400 });
    const visibility = actor.role === 'admin' ? undefined : actor.role === 'manager' ? eq(members.managerId, actor.memberId) : eq(members.id, actor.memberId);
    const rows = await db.select({ entry: timeEntries, member: members, project: projects, client: clients, task: tasks }).from(timeEntries)
      .innerJoin(members, and(eq(members.companyId, actor.companyId), eq(members.id, timeEntries.memberId)))
      .innerJoin(projects, and(eq(projects.companyId, actor.companyId), eq(projects.id, timeEntries.projectId)))
      .innerJoin(clients, and(eq(clients.companyId, actor.companyId), eq(clients.id, projects.clientId)))
      .leftJoin(tasks, and(eq(tasks.companyId, actor.companyId), eq(tasks.id, timeEntries.taskId)))
      .where(and(eq(timeEntries.companyId, actor.companyId), gte(timeEntries.workDate, from), lte(timeEntries.workDate, to), isNull(timeEntries.deletedAt), visibility));
    const visible = rows;
    const byPerson = new Map<string, { memberId: string; name: string; seconds: number; billableSeconds: number }>();
    const byProject = new Map<string, { projectId: string; name: string; seconds: number; billableSeconds: number }>();
    const byClient = new Map<string, { clientId: string; name: string; seconds: number; billableSeconds: number }>();
    for (const row of visible) {
      const add = <T extends { seconds: number; billableSeconds: number }>(map: Map<string, T>, key: string, value: T) => { const old = map.get(key); if (old) { old.seconds += value.seconds; old.billableSeconds += value.billableSeconds; } else map.set(key, value); };
      add(byPerson, row.member.id, { memberId: row.member.id, name: row.member.userId, seconds: row.entry.seconds, billableSeconds: row.entry.billable ? row.entry.seconds : 0 });
      add(byProject, row.project.id, { projectId: row.project.id, name: row.project.name, seconds: row.entry.seconds, billableSeconds: row.entry.billable ? row.entry.seconds : 0 });
      add(byClient, row.client.id, { clientId: row.client.id, name: row.client.name, seconds: row.entry.seconds, billableSeconds: row.entry.billable ? row.entry.seconds : 0 });
    }
    const { page, pageSize, offset } = pagination(request, { pageSize: 50, maxPageSize: 100 });
    const sortRows = <T extends { name: string; memberId?: string; projectId?: string; clientId?: string }>(rows: T[]) => rows.sort((a, b) => a.name.localeCompare(b.name) || String(a.memberId ?? a.projectId ?? a.clientId).localeCompare(String(b.memberId ?? b.projectId ?? b.clientId)));
    const personRows = sortRows([...byPerson.values()]); const projectRows = sortRows([...byProject.values()]); const clientRows = sortRows([...byClient.values()]);
    const [personPage, projectPage, clientPage] = await Promise.all([
      db.select({ memberId: members.id, name: members.userId, seconds: sql<number>`coalesce(sum(${timeEntries.seconds}), 0)`, billableSeconds: sql<number>`coalesce(sum(case when ${timeEntries.billable} then ${timeEntries.seconds} else 0 end), 0)` }).from(timeEntries).innerJoin(members, and(eq(members.companyId, actor.companyId), eq(members.id, timeEntries.memberId))).where(and(eq(timeEntries.companyId, actor.companyId), gte(timeEntries.workDate, from), lte(timeEntries.workDate, to), isNull(timeEntries.deletedAt), visibility)).groupBy(members.id, members.userId).orderBy(asc(members.userId), asc(members.id)).limit(pageSize).offset(offset),
      db.select({ projectId: projects.id, name: projects.name, seconds: sql<number>`coalesce(sum(${timeEntries.seconds}), 0)`, billableSeconds: sql<number>`coalesce(sum(case when ${timeEntries.billable} then ${timeEntries.seconds} else 0 end), 0)` }).from(timeEntries).innerJoin(projects, and(eq(projects.companyId, actor.companyId), eq(projects.id, timeEntries.projectId))).innerJoin(members, and(eq(members.companyId, actor.companyId), eq(members.id, timeEntries.memberId))).where(and(eq(timeEntries.companyId, actor.companyId), gte(timeEntries.workDate, from), lte(timeEntries.workDate, to), isNull(timeEntries.deletedAt), visibility)).groupBy(projects.id, projects.name).orderBy(asc(projects.name), asc(projects.id)).limit(pageSize).offset(offset),
      db.select({ clientId: clients.id, name: clients.name, seconds: sql<number>`coalesce(sum(${timeEntries.seconds}), 0)`, billableSeconds: sql<number>`coalesce(sum(case when ${timeEntries.billable} then ${timeEntries.seconds} else 0 end), 0)` }).from(timeEntries).innerJoin(projects, and(eq(projects.companyId, actor.companyId), eq(projects.id, timeEntries.projectId))).innerJoin(clients, and(eq(clients.companyId, actor.companyId), eq(clients.id, projects.clientId))).innerJoin(members, and(eq(members.companyId, actor.companyId), eq(members.id, timeEntries.memberId))).where(and(eq(timeEntries.companyId, actor.companyId), gte(timeEntries.workDate, from), lte(timeEntries.workDate, to), isNull(timeEntries.deletedAt), visibility)).groupBy(clients.id, clients.name).orderBy(asc(clients.name), asc(clients.id)).limit(pageSize).offset(offset),
    ]);
    return jsonOk({ from, to, page, pageSize, totals: { seconds: visible.reduce((n, r) => n + r.entry.seconds, 0), billableSeconds: visible.reduce((n, r) => n + (r.entry.billable ? r.entry.seconds : 0), 0) }, byPerson: personPage, byProject: projectPage, byClient: clientPage, totalsByGroup: { people: personRows.length, projects: projectRows.length, clients: clientRows.length } });
  });
}
