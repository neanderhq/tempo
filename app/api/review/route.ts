import { and, asc, desc, eq, gte, lte, sql } from 'drizzle-orm';
import { authUser, companies, members, projectMembers, projects, timeEntries, timesheets } from '../../db/schema';
import { jsonError, jsonOk, pagination, requireActor, runRoute } from '../../lib/api';
import { weekStartForDate } from '../../lib/timesheet';
import { reviewedMembersPredicate } from '../../lib/visibility';
import { joinedOn, reminderDueAt } from '../../lib/jobs';
import { ValidationError, workingTimezone } from '../../lib/validation';

const buckets = ['missing', 'submitted', 'changes_requested', 'approved'] as const;
type Bucket = typeof buckets[number];
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const maxMissingWeeks = 53;

function uuidParam(url: URL, name: string) {
  const value = url.searchParams.get(name);
  if (value && !uuidPattern.test(value)) throw new ValidationError(`${name} must be an id.`);
  return value || null;
}

function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`); value.setUTCDate(value.getUTCDate() + days); return value.toISOString().slice(0, 10);
}

function localToday(timeZone: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

// Queues for reviewers: admins see the company; managers and the fallback approver see the people they review
// (app/lib/visibility.ts mirrors reviewerFor). Filters and pagination run in the database.
export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const [company] = await db.select().from(companies).where(eq(companies.id, actor.companyId)).limit(1);
    if (!company) throw new Response('Company not found', { status: 404 });
    const zone = workingTimezone(company.timezone);
    // A plain member only reviews anyone when the company names them as fallback approver.
    if (actor.role === 'member' && company.fallbackApproverId !== actor.memberId) throw new Response('Your role does not allow this. Ask an admin.', { status: 403 });

    const url = new URL(request.url);
    const requested = url.searchParams.get('state') ?? 'submitted';
    const state = (requested === 'returned' ? 'changes_requested' : requested) as Bucket;
    if (!buckets.includes(state)) return jsonError(`state must be one of ${buckets.join(', ')}.`);
    const { page, pageSize, offset } = pagination(request, { pageSize: 25, maxPageSize: 100 });
    const personId = uuidParam(url, 'memberId'); const teamId = uuidParam(url, 'teamId');
    const projectId = uuidParam(url, 'projectId'); const clientId = uuidParam(url, 'clientId');
    // The date range selects every week that overlaps it.
    const from = url.searchParams.get('from'); const to = url.searchParams.get('to');
    const fromWeek = from ? weekStartForDate(from, company.weekStart) : null;
    const toWeek = to ? weekStartForDate(to, company.weekStart) : null;
    if (fromWeek && toWeek && fromWeek > toWeek) return jsonError('from must not be after to.');

    const memberFilters = and(
      eq(members.companyId, actor.companyId),
      await reviewedMembersPredicate(db, actor),
      personId ? eq(members.id, personId) : undefined,
      teamId ? eq(members.teamId, teamId) : undefined,
    );

    // Submitted, returned and approved weeks come straight from timesheets.
    const weekEntries = (projectId || clientId) ? sql`exists (select 1 from ${timeEntries} inner join ${projects} on ${projects.companyId} = ${timeEntries.companyId} and ${projects.id} = ${timeEntries.projectId}
      where ${timeEntries.companyId} = ${timesheets.companyId} and ${timeEntries.memberId} = ${timesheets.memberId} and ${timeEntries.deletedAt} is null
      and ${timeEntries.workDate} between ${timesheets.weekStartDate} and ${timesheets.weekStartDate} + 6
      ${projectId ? sql`and ${projects.id} = ${projectId}` : sql``} ${clientId ? sql`and ${projects.clientId} = ${clientId}` : sql``})` : undefined;
    const sheetFilters = and(memberFilters, eq(timesheets.companyId, actor.companyId), fromWeek ? gte(timesheets.weekStartDate, fromWeek) : undefined, toWeek ? lte(timesheets.weekStartDate, toWeek) : undefined, weekEntries);
    const sheetCounts = await db.select({ state: timesheets.state, total: sql<number>`count(*)::int` }).from(timesheets)
      .innerJoin(members, and(eq(members.companyId, timesheets.companyId), eq(members.id, timesheets.memberId)))
      .where(and(sheetFilters, sql`${timesheets.state} <> 'draft'`)).groupBy(timesheets.state);

    // Missing: an active person with no current submission (no timesheet or a draft) for a week whose due time has passed.
    const currentWeek = weekStartForDate(localToday(zone), company.weekStart);
    const lastWeek = toWeek && toWeek < currentWeek ? toWeek : currentWeek;
    // Without a range: this week and the one before it, so nobody drops out of sight on Monday morning.
    const firstWeek = fromWeek ?? addDays(lastWeek, -7);
    const weeks: string[] = [];
    for (let week = firstWeek; week <= lastWeek; week = addDays(week, 7)) {
      if (weeks.length === maxMissingWeeks) return jsonError(`Choose a date range of at most ${maxMissingWeeks} weeks.`);
      if (reminderDueAt(week, company.weekStart, company.reminderSubmitWeekday, company.reminderSubmitHour, zone, company.reminderSubmitMinute) <= new Date()) weeks.push(week);
    }
    const onProject = (projectId || clientId) ? sql`and exists (select 1 from ${projectMembers} inner join ${projects} on ${projects.companyId} = ${projectMembers.companyId} and ${projects.id} = ${projectMembers.projectId}
      where ${projectMembers.companyId} = ${members.companyId} and ${projectMembers.memberId} = ${members.id}
      ${projectId ? sql`and ${projects.id} = ${projectId}` : sql``} ${clientId ? sql`and ${projects.clientId} = ${clientId}` : sql``})` : sql``;
    const missingFrom = sql`from ${members} cross join unnest(${`{${weeks.join(',')}}`}::date[]) as due_week(week_start_date)
      left join ${timesheets} on ${timesheets.companyId} = ${members.companyId} and ${timesheets.memberId} = ${members.id} and ${timesheets.weekStartDate} = due_week.week_start_date
      left join ${authUser} on ${authUser.id} = ${members.userId}
      where ${memberFilters} and ${members.active} and due_week.week_start_date + 6 >= coalesce(${joinedOn(zone)}::date, due_week.week_start_date) and (${timesheets.id} is null or ${timesheets.state} = 'draft') ${onProject}`;
    const missingTotal = weeks.length ? Number((await db.execute<{ total: number }>(sql`select count(*)::int as total ${missingFrom}`)).rows[0].total) : 0;

    const counts: Record<Bucket, number> = { missing: missingTotal, submitted: 0, changes_requested: 0, approved: 0 };
    for (const row of sheetCounts) counts[row.state as Bucket] = Number(row.total);
    const total = counts[state];

    let items: unknown[] = [];
    if (state === 'missing' && total > 0) {
      const { rows } = await db.execute<{ member_id: string; user_id: string; role: string; manager_id: string | null; team_id: string | null; timezone: string | null; week_start_date: string; timesheet_id: string | null; name: string | null; email: string | null }>(sql`
        select ${members.id} as member_id, ${members.userId} as user_id, ${members.role} as role, ${members.managerId} as manager_id, ${members.teamId} as team_id, ${members.timezone} as timezone,
          to_char(due_week.week_start_date, 'YYYY-MM-DD') as week_start_date, ${timesheets.id} as timesheet_id, ${authUser.name} as name, ${authUser.email} as email
        ${missingFrom}
        order by due_week.week_start_date desc, lower(coalesce(${authUser.name}, ${authUser.email})), ${members.id} limit ${pageSize} offset ${offset}`);
      items = rows.map((row) => ({
        timesheet: { id: row.timesheet_id, memberId: row.member_id, weekStartDate: row.week_start_date, state: 'missing' },
        member: { id: row.member_id, companyId: actor.companyId, userId: row.user_id, role: row.role, managerId: row.manager_id, teamId: row.team_id, timezone: row.timezone, active: true },
        person: { name: row.name, email: row.email },
      }));
    } else if (state !== 'missing' && total > 0) {
      const weekTotal = (billableOnly: boolean) => sql<number>`(select coalesce(sum(${timeEntries.seconds}), 0)::int from ${timeEntries}
        where ${timeEntries.companyId} = ${timesheets.companyId} and ${timeEntries.memberId} = ${timesheets.memberId} and ${timeEntries.deletedAt} is null
        and ${timeEntries.workDate} between ${timesheets.weekStartDate} and ${timesheets.weekStartDate} + 6 ${billableOnly ? sql`and ${timeEntries.billable}` : sql``})`;
      // What waits longest comes first; among decided weeks the newest does.
      const rows = await db.select({ timesheet: timesheets, member: members, name: authUser.name, email: authUser.email, totalSeconds: weekTotal(false), billableSeconds: weekTotal(true) })
        .from(timesheets)
        .innerJoin(members, and(eq(members.companyId, timesheets.companyId), eq(members.id, timesheets.memberId)))
        .leftJoin(authUser, eq(authUser.id, members.userId))
        .where(and(sheetFilters, eq(timesheets.state, state)))
        .orderBy(state === 'submitted' ? asc(timesheets.weekStartDate) : desc(timesheets.weekStartDate), sql`lower(coalesce(${authUser.name}, ${authUser.email}))`, asc(timesheets.id)).limit(pageSize).offset(offset);
      items = rows.map(({ timesheet, member, name, email, totalSeconds, billableSeconds }) => ({ timesheet, member, person: { name, email }, totals: { totalSeconds: Number(totalSeconds), billableSeconds: Number(billableSeconds) } }));
    }
    return jsonOk({ items, page, pageSize, total, hasMore: offset + items.length < total, state, counts });
  });
}
