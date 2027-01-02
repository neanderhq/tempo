import { and, eq, gte, isNull, lte, sql, asc } from 'drizzle-orm';
import { authUser, clients, members, projects, tasks, timeEntries } from '../../db/schema';
import { jsonOk, pagination, requireActor, runRoute } from '../../lib/api';
import { noProject } from '../../lib/display';
import { visibleMembersPredicate } from '../../lib/visibility';

// What took the most time comes first; the name decides between equal ones, so pages stay in order.
const biggest = sql`sum(${timeEntries.seconds}) desc`;

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const url = new URL(request.url); const from = url.searchParams.get('from'); const to = url.searchParams.get('to');
    if (!from || !to) return Response.json({ error: 'from and to are required' }, { status: 400 });
    const visibility = await visibleMembersPredicate(db, actor);
    // Totals and group counts are aggregated in the database; only the requested page of each group is returned.
    const [summary] = await db.select({
      seconds: sql<string>`coalesce(sum(${timeEntries.seconds}), 0)::bigint`,
      billableSeconds: sql<string>`coalesce(sum(case when ${timeEntries.billable} then ${timeEntries.seconds} else 0 end), 0)::bigint`,
      people: sql<number>`count(distinct ${members.id})::int`,
      projects: sql<number>`count(distinct ${projects.id})::int`,
      clients: sql<number>`count(distinct ${clients.id})::int`,
      withoutProject: sql<string>`coalesce(sum(${timeEntries.seconds}) filter (where ${timeEntries.projectId} is null), 0)::bigint`,
    }).from(timeEntries)
      .innerJoin(members, and(eq(members.companyId, actor.companyId), eq(members.id, timeEntries.memberId)))
      .leftJoin(projects, and(eq(projects.companyId, actor.companyId), eq(projects.id, timeEntries.projectId)))
      .leftJoin(clients, and(eq(clients.companyId, actor.companyId), eq(clients.id, projects.clientId)))
      .where(and(eq(timeEntries.companyId, actor.companyId), gte(timeEntries.workDate, from), lte(timeEntries.workDate, to), isNull(timeEntries.deletedAt), visibility));
    const { page, pageSize, offset } = pagination(request, { pageSize: 50, maxPageSize: 100 });
    const [personPage, projectPage, clientPage] = await Promise.all([
      db.select({ memberId: members.id, name: sql<string>`coalesce(${authUser.name}, ${authUser.email}, ${members.userId})`, seconds: sql<number>`coalesce(sum(${timeEntries.seconds}), 0)`, billableSeconds: sql<number>`coalesce(sum(case when ${timeEntries.billable} then ${timeEntries.seconds} else 0 end), 0)` }).from(timeEntries).innerJoin(members, and(eq(members.companyId, actor.companyId), eq(members.id, timeEntries.memberId))).leftJoin(authUser, eq(authUser.id, members.userId)).where(and(eq(timeEntries.companyId, actor.companyId), gte(timeEntries.workDate, from), lte(timeEntries.workDate, to), isNull(timeEntries.deletedAt), visibility)).groupBy(members.id, members.userId, authUser.name, authUser.email).orderBy(biggest, asc(sql`coalesce(${authUser.name}, ${authUser.email}, ${members.userId})`), asc(members.id)).limit(pageSize).offset(offset),
      db.select({ projectId: projects.id, name: projects.name, seconds: sql<number>`coalesce(sum(${timeEntries.seconds}), 0)`, billableSeconds: sql<number>`coalesce(sum(case when ${timeEntries.billable} then ${timeEntries.seconds} else 0 end), 0)` }).from(timeEntries).leftJoin(projects, and(eq(projects.companyId, actor.companyId), eq(projects.id, timeEntries.projectId))).innerJoin(members, and(eq(members.companyId, actor.companyId), eq(members.id, timeEntries.memberId))).where(and(eq(timeEntries.companyId, actor.companyId), gte(timeEntries.workDate, from), lte(timeEntries.workDate, to), isNull(timeEntries.deletedAt), visibility)).groupBy(projects.id, projects.name).orderBy(biggest, asc(projects.name), asc(projects.id)).limit(pageSize).offset(offset),
      db.select({ clientId: clients.id, name: clients.name, seconds: sql<number>`coalesce(sum(${timeEntries.seconds}), 0)`, billableSeconds: sql<number>`coalesce(sum(case when ${timeEntries.billable} then ${timeEntries.seconds} else 0 end), 0)` }).from(timeEntries).leftJoin(projects, and(eq(projects.companyId, actor.companyId), eq(projects.id, timeEntries.projectId))).leftJoin(clients, and(eq(clients.companyId, actor.companyId), eq(clients.id, projects.clientId))).innerJoin(members, and(eq(members.companyId, actor.companyId), eq(members.id, timeEntries.memberId))).where(and(eq(timeEntries.companyId, actor.companyId), gte(timeEntries.workDate, from), lte(timeEntries.workDate, to), isNull(timeEntries.deletedAt), visibility)).groupBy(clients.id, clients.name).orderBy(biggest, asc(clients.name), asc(clients.id)).limit(pageSize).offset(offset),
    ]);
    const taskPage = await db.select({ taskId: tasks.id, name: tasks.name, project: projects.name, seconds: sql<number>`coalesce(sum(${timeEntries.seconds}), 0)`, billableSeconds: sql<number>`coalesce(sum(case when ${timeEntries.billable} then ${timeEntries.seconds} else 0 end), 0)` }).from(timeEntries).innerJoin(tasks, and(eq(tasks.companyId, actor.companyId), eq(tasks.id, timeEntries.taskId))).innerJoin(projects, and(eq(projects.companyId, actor.companyId), eq(projects.id, tasks.projectId))).innerJoin(members, and(eq(members.companyId, actor.companyId), eq(members.id, timeEntries.memberId))).where(and(eq(timeEntries.companyId, actor.companyId), gte(timeEntries.workDate, from), lte(timeEntries.workDate, to), isNull(timeEntries.deletedAt), visibility)).groupBy(tasks.id, tasks.name, projects.name).orderBy(biggest, asc(tasks.name), asc(tasks.id)).limit(pageSize).offset(offset);
    // Time that waits for its project has a line of its own, so the lines always add up to the total.
    const named = <Row extends { name: string | null }>(rows: Row[]) => rows.map((row) => ({ ...row, name: row.name ?? noProject }));
    return jsonOk({ from, to, page, pageSize, totals: { seconds: Number(summary.seconds), billableSeconds: Number(summary.billableSeconds) }, byPerson: personPage, byProject: named(projectPage), byClient: named(clientPage), byTask: taskPage, totalsByGroup: { people: summary.people, projects: summary.projects, clients: summary.clients }, withoutProject: Number(summary.withoutProject) });
  });
}
