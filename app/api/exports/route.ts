import { and, asc, count, eq, gte, isNull, lte, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { getDatabase } from '../../db';
import * as schema from '../../db/schema';
import { authUser, clients, companies, members, projects, tasks, timeEntries, timesheetRevisions, timesheets } from '../../db/schema';
import { jsonError, requireActor, requireRole, runRoute } from '../../lib/api';
import { noProject } from '../../lib/display';
import { visibleMembersPredicate } from '../../lib/visibility';

const BATCH_SIZE = 1000;
const MAX_EXPORT_SNAPSHOTS = 2;
const SNAPSHOT_TIMEOUT_MS = 60_000;
let activeExports = 0;

const safe = (value: unknown) => { const text = String(value ?? ''); return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text; };
const line = (row: unknown[]) => row.map((v) => `"${safe(v).replaceAll('"', '""')}"`).join(',') + '\r\n';
const hours = (seconds: number) => (seconds / 3600).toFixed(2);
const isDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);

export async function GET(request: Request) {
  return runRoute(async () => {
    const { actor } = await requireActor(request); requireRole(actor, ['admin', 'manager']);
    const url = new URL(request.url); const kind = url.searchParams.get('kind') ?? 'entries'; const from = url.searchParams.get('from'); const to = url.searchParams.get('to');
    if (kind !== 'entries' && kind !== 'approved') return jsonError('Unknown export kind.');
    if (kind === 'entries' && (!from || !to)) return jsonError('from and to are required.');
    if ((from && !isDate(from)) || (to && !isDate(to))) return jsonError('from and to must be dates (YYYY-MM-DD).');

    const { pool } = getDatabase();
    // Reserve capacity for other routes before requesting a snapshot connection.
    const limit = Math.min(MAX_EXPORT_SNAPSHOTS, pool.options.max - 1);
    if (activeExports >= limit) return jsonError('Other downloads are running. Try again in a moment.', 503);
    activeExports++;
    const client = await pool.connect().catch((error: unknown) => {
      activeExports--;
      throw error;
    });

    let released = false;
    let finishing = false;
    let expired = false;
    let streamController: ReadableStreamDefaultController<Uint8Array> | undefined;
    const timeoutError = new Error('CSV export timed out.');
    const expiresAt = performance.now() + SNAPSHOT_TIMEOUT_MS;
    const release = (discard: boolean) => {
      if (released) return;
      released = true;
      clearTimeout(deadline);
      client.release(discard);
      activeExports--;
    };
    const deadline = setTimeout(() => {
      expired = true;
      // Discard the connection even if the consumer has stopped reading.
      release(true);
      streamController?.error(timeoutError);
    }, SNAPSHOT_TIMEOUT_MS);
    const refreshStatementTimeout = async () => {
      const remainingMs = Math.floor(expiresAt - performance.now());
      if (remainingMs <= 0) {
        expired = true;
        throw timeoutError;
      }
      // Recompute the PostgreSQL limit before each statement so later batches cannot
      // spend a fresh timeout. SET LOCAL keeps the budget on this transaction only.
      await client.query(`SET LOCAL statement_timeout = ${remainingMs}`);
    };
    const finish = async (statement: 'COMMIT' | 'ROLLBACK', discard = false) => {
      if (released || finishing) return;
      finishing = true;
      try {
        if (statement === 'COMMIT') await refreshStatementTimeout();
        await client.query(statement);
      } catch (error) {
        discard = true;
        throw error;
      } finally {
        release(discard);
      }
    };

    try {
      // The row count, visibility rules and all batches share a read-only snapshot.
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      const tx = drizzle(client, { schema });
      await refreshStatementTimeout();
      const visibility = await visibleMembersPredicate(tx, actor);
      let header: unknown[];
      let total: number;
      let filename: string;
      let nextBatch: () => Promise<unknown[][]>;
      let totalRow: () => unknown[];
      let seconds = 0; let billableSeconds = 0;

      if (kind === 'approved') {
        filename = 'tempo-approved-timesheets.csv';
        header = ['timesheet_id', 'person', 'email', 'week_start', 'revision', 'sha256', 'snapshot', 'total_seconds', 'billable_seconds'];
        const approvedRevision = and(eq(timesheets.companyId, actor.companyId), eq(timesheets.id, timesheetRevisions.timesheetId), eq(timesheets.state, 'approved'), eq(timesheetRevisions.revision, timesheets.revision), eq(timesheetRevisions.state, 'approved'));
        const where = and(eq(timesheetRevisions.companyId, actor.companyId), visibility);
        await refreshStatementTimeout();
        [{ total }] = await tx.select({ total: count() }).from(timesheetRevisions).innerJoin(timesheets, approvedRevision).innerJoin(members, and(eq(members.companyId, actor.companyId), eq(members.id, timesheets.memberId))).where(where);
        let after: { weekStartDate: string; memberId: string; id: string } | undefined;
        nextBatch = async () => {
          const rows = await tx.select({ id: timesheets.id, memberId: timesheets.memberId, person: authUser.name, email: authUser.email, weekStartDate: timesheets.weekStartDate, revision: timesheetRevisions.revision, sha256: timesheetRevisions.sha256, snapshot: timesheetRevisions.snapshot, totals: timesheetRevisions.totals })
            .from(timesheetRevisions).innerJoin(timesheets, approvedRevision).innerJoin(members, and(eq(members.companyId, actor.companyId), eq(members.id, timesheets.memberId))).leftJoin(authUser, eq(authUser.id, members.userId))
            .where(and(where, after ? sql`(${timesheets.weekStartDate}, ${timesheets.memberId}, ${timesheets.id}) > (${after.weekStartDate}::date, ${after.memberId}::uuid, ${after.id}::uuid)` : undefined))
            .orderBy(asc(timesheets.weekStartDate), asc(timesheets.memberId), asc(timesheets.id)).limit(BATCH_SIZE);
          after = rows.at(-1);
          return rows.map((r) => {
            const totals = r.totals as { totalSeconds: number; billableSeconds: number };
            seconds += totals.totalSeconds; billableSeconds += totals.billableSeconds;
            return [r.id, r.person ?? '', r.email ?? '', r.weekStartDate, r.revision, r.sha256, JSON.stringify(r.snapshot), totals.totalSeconds, totals.billableSeconds];
          });
        };
        totalRow = () => ['TOTAL', '', '', '', '', '', '', seconds, billableSeconds];
      } else {
        filename = 'tempo-entries.csv';
        header = ['entry_id', 'person', 'email', 'date', 'project', 'task', 'client', 'billable', 'seconds', 'hours', 'notes', 'timesheet_state', 'revision', 'billable_seconds'];
        await refreshStatementTimeout();
        const [company] = await tx.select({ weekStart: companies.weekStart }).from(companies).where(eq(companies.id, actor.companyId)).limit(1);
        const entryWeekStart = sql`(${timeEntries.workDate} - ((extract(dow from ${timeEntries.workDate})::int - ${company?.weekStart ?? 0}::int + 7) % 7))`;
        const where = and(eq(timeEntries.companyId, actor.companyId), gte(timeEntries.workDate, from!), lte(timeEntries.workDate, to!), isNull(timeEntries.deletedAt), visibility);
        await refreshStatementTimeout();
        [{ total }] = await tx.select({ total: count() }).from(timeEntries).innerJoin(members, and(eq(members.companyId, actor.companyId), eq(members.id, timeEntries.memberId))).where(where);
        let after: { workDate: string; memberId: string; id: string } | undefined;
        nextBatch = async () => {
          const rows = await tx.select({ id: timeEntries.id, memberId: timeEntries.memberId, person: authUser.name, email: authUser.email, workDate: timeEntries.workDate, project: projects.name, task: tasks.name, client: clients.name, billable: timeEntries.billable, seconds: timeEntries.seconds, notes: timeEntries.notes, state: timesheets.state, revision: timesheets.revision })
            .from(timeEntries)
            .innerJoin(members, and(eq(members.companyId, actor.companyId), eq(members.id, timeEntries.memberId)))
            .leftJoin(authUser, eq(authUser.id, members.userId))
            .leftJoin(projects, and(eq(projects.companyId, actor.companyId), eq(projects.id, timeEntries.projectId)))
            .leftJoin(clients, and(eq(clients.companyId, actor.companyId), eq(clients.id, projects.clientId)))
            .leftJoin(tasks, and(eq(tasks.companyId, actor.companyId), eq(tasks.id, timeEntries.taskId)))
            .leftJoin(timesheets, and(eq(timesheets.companyId, actor.companyId), eq(timesheets.memberId, timeEntries.memberId), eq(timesheets.weekStartDate, entryWeekStart)))
            .where(and(where, after ? sql`(${timeEntries.workDate}, ${timeEntries.memberId}, ${timeEntries.id}) > (${after.workDate}::date, ${after.memberId}::uuid, ${after.id}::uuid)` : undefined))
            .orderBy(asc(timeEntries.workDate), asc(timeEntries.memberId), asc(timeEntries.id)).limit(BATCH_SIZE);
          after = rows.at(-1);
          return rows.map((r) => {
            const billable = r.billable ? r.seconds : 0;
            seconds += r.seconds; billableSeconds += billable;
            return [r.id, r.person ?? '', r.email ?? '', r.workDate, r.project ?? noProject, r.task ?? '', r.client ?? '', r.billable, r.seconds, hours(r.seconds), r.notes, r.state ?? 'draft', r.revision ?? 1, billable];
          });
        };
        totalRow = () => ['TOTAL', '', '', '', '', '', '', '', seconds, hours(seconds), '', '', '', billableSeconds];
      }

      const encoder = new TextEncoder();
      let started = false;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) { streamController = controller; },
        async pull(controller) {
          try {
            let text = started ? '' : '\uFEFF' + line(header);
            started = true;
            await refreshStatementTimeout();
            if (released || finishing) return;
            const rows = await nextBatch();
            if (released || finishing) return;
            for (const row of rows) text += line(row);
            if (rows.length < BATCH_SIZE) {
              text += line(totalRow());
              await finish('COMMIT');
              controller.enqueue(encoder.encode(text));
              controller.close();
              return;
            }
            controller.enqueue(encoder.encode(text));
          } catch (error) {
            await finish('ROLLBACK', true).catch(() => undefined);
            controller.error(error);
          }
        },
        async cancel() { await finish('ROLLBACK'); },
      }, { highWaterMark: 0 });
      return new Response(stream, { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${filename}"`, 'x-tempo-total': String(total) } });
    } catch (error) {
      await finish('ROLLBACK', true).catch(() => undefined);
      if (expired) return jsonError(timeoutError.message, 503);
      throw error;
    }
  });
}
