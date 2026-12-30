import { and, desc, eq, gte, or, sql } from 'drizzle-orm';
import { auditEvents, authUser, members, timesheetRevisions, timesheets } from '../../../db/schema';
import { jsonOk, requireActor, runRoute } from '../../../lib/api';

// What happened to the caller's own weeks and still matters: sent back, opened again, or approved in the last two weeks.
// Older weeks count too, because the timesheet itself opens on the current one.
export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request);
    const openedAgain = sql`exists (select 1 from ${auditEvents} where ${auditEvents.companyId} = ${timesheets.companyId} and ${auditEvents.action} = 'reopen'
      and ${auditEvents.subject} = ${timesheets.id}::text and (${auditEvents.details}->>'revision')::int = ${timesheets.revision})`;
    const sheets = await db.select().from(timesheets).where(and(
      eq(timesheets.companyId, actor.companyId), eq(timesheets.memberId, actor.memberId),
      or(eq(timesheets.state, 'changes_requested'), and(eq(timesheets.state, 'draft'), openedAgain),
        and(eq(timesheets.state, 'approved'), gte(timesheets.reviewedAt, new Date(Date.now() - 14 * 86_400_000)), sql`${timesheets.reviewerId} is distinct from ${actor.memberId}`)),
    )).orderBy(desc(timesheets.weekStartDate)).limit(20);
    return jsonOk(await Promise.all(sheets.map(async (sheet) => {
      const [last] = await db.select({ comment: timesheetRevisions.comment, by: authUser.name, at: timesheetRevisions.createdAt }).from(timesheetRevisions)
        .leftJoin(members, eq(members.id, timesheetRevisions.actorId)).leftJoin(authUser, eq(authUser.id, members.userId))
        .where(and(eq(timesheetRevisions.companyId, actor.companyId), eq(timesheetRevisions.timesheetId, sheet.id), eq(timesheetRevisions.state, sheet.state)))
        .orderBy(desc(timesheetRevisions.createdAt)).limit(1);
      const kind = sheet.state === 'changes_requested' ? 'returned' : sheet.state === 'draft' ? 'reopened' : 'approved';
      return { id: `${sheet.id}:${sheet.version}`, kind, weekStartDate: sheet.weekStartDate, by: last?.by ?? null, at: last?.at ?? sheet.reviewedAt, reason: kind === 'approved' ? null : last?.comment ?? null };
    })));
  });
}
