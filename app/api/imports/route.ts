import { createHash } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { authUser, clients, companies, importBatches, importRows, members, projects, tasks, timeEntries, timesheets } from '../../db/schema';
import { jsonError, jsonOk, readJson, requireActor, requireRole, runRoute } from '../../lib/api';
import { assertDailyTotals, invalidateSubmitted, lockMutationWeeks } from '../../lib/timesheet';
import { weekStartForDate } from '../../lib/timesheet-calendar';
import type { Database } from '../../db';
import { validateEntryTarget } from '../../lib/time-entry-validation';
import { ValidationError } from '../../lib/validation';

type Body = { kind?: 'people' | 'projects' | 'time'; csv?: string; dryRun?: boolean; idempotencyKey?: string };
const importColumns = {
  people: ['email', 'role', 'timezone'],
  projects: ['client', 'project', 'code', 'billable', 'task', 'taskBillable'],
  time: ['email', 'date', 'client', 'project', 'code', 'seconds', 'notes', 'task', 'billable'],
};
const maxImportRows = 1_000;

function parse(input: string, kind: keyof typeof importColumns) {
  const columns = importColumns[kind];
  const rows: string[][] = []; let row: string[] = []; let field = ''; let quoted = false;

  function finishRow(keepBlank = false) {
    row.push(field.trim());
    if (keepBlank || row.some(Boolean)) {
      if (rows.length > maxImportRows) throw new ValidationError(`CSV must contain at most ${maxImportRows} data rows.`);
      if (rows.length === 0) {
        row = row.map((name) => name.toLowerCase() === 'taskbillable' ? 'taskBillable' : name.toLowerCase());
        if (row.some((name) => !columns.includes(name))) throw new ValidationError('The first line names a column the app does not know.');
        if (new Set(row).size !== row.length) throw new ValidationError('The first line names one column twice.');
        if ((kind === 'people' || kind === 'time') && !row.includes('email')) throw new ValidationError('CSV header must include email.');
      }
      rows.push(row);
    }
    row = [];
    field = '';
  }

  for (let i = 0; i < input.length; i += 1) {
    const char = input[i];
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') { field += '"'; i += 1; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field.trim() === '') quoted = true;
    else if (char === ',') {
      if (row.length + 1 >= (rows[0]?.length ?? columns.length)) throw new ValidationError('One line has more columns than the first line.');
      row.push(field.trim());
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[i + 1] === '\n') i += 1;
      finishRow();
    } else field += char;
  }
  if (field || row.length) finishRow(true);
  return rows;
}
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

async function findImportProject(db: Database, companyId: string, row: Record<string, string>) {
  if (row.code) {
    const [project] = await db.select().from(projects).where(and(eq(projects.companyId, companyId), eq(projects.code, row.code))).limit(1);
    if (project) return project;
  }
  if (!row.client) return undefined;
  const [client] = await db.select({ id: clients.id }).from(clients).where(and(eq(clients.companyId, companyId), eq(clients.name, row.client))).limit(1);
  if (!client) return undefined;
  const [project] = await db.select().from(projects).where(and(eq(projects.companyId, companyId), eq(projects.clientId, client.id), eq(projects.name, row.project))).limit(1);
  return project;
}
async function timeEligibility(db: Database, companyId: string, member: typeof members.$inferSelect, project: typeof projects.$inferSelect, date: string, company: typeof companies.$inferSelect) {
  const targetError = await validateEntryTarget(db, companyId, member, project, date, company.timezone, company.cutoffLockDate, true);
  if (targetError) return targetError.message;
  const week = weekStartForDate(date, company.weekStart);
  const [sheet] = await db.select({ state: timesheets.state }).from(timesheets).where(and(eq(timesheets.companyId, companyId), eq(timesheets.memberId, member.id), eq(timesheets.weekStartDate, week))).limit(1);
  if (sheet?.state === 'approved') return 'This week is approved, so nothing in it can change. Ask an admin to open it again.';
  return null;
}

export async function POST(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request); requireRole(actor, ['admin']);
    const body = await readJson<Body>(request);
    if (!body.kind || typeof body.csv !== 'string' || !body.csv || !body.idempotencyKey) return jsonError('kind, csv and idempotencyKey are required.');
    if (typeof body.kind !== 'string' || !Object.hasOwn(importColumns, body.kind)) return jsonError('Invalid import kind.');
    if (body.csv.length > 2_000_000) return jsonError('This file is too large.', 413);
    const fileSha256 = hash(body.csv);
    const [existing] = await db.select().from(importBatches).where(and(eq(importBatches.companyId, actor.companyId), eq(importBatches.idempotencyKey, body.idempotencyKey))).limit(1);
    if (existing) {
      if (existing.fileSha256 !== fileSha256 || existing.kind !== body.kind) return jsonError('The idempotency key is already used for a different CSV or import kind.', 409);
      const storedRows = await db.select().from(importRows).where(and(eq(importRows.companyId, actor.companyId), eq(importRows.batchId, existing.id)));
      if (body.dryRun !== false) return jsonOk({ batch: existing, preview: storedRows.map((row) => ({ row: row.rowNumber, data: row.data, error: row.error })), errors: storedRows.filter((row) => row.error).map((row) => ({ row: row.rowNumber, error: row.error })) });
      const applied = await applyBatch(db, actor.companyId, actor.memberId, existing.id, body.kind, storedRows.map((row) => ({ rowNumber: row.rowNumber, data: row.data as Record<string, string>, error: row.error, status: row.status })));
      return jsonOk(applied);
    }
    const [header, ...rows] = parse(body.csv, body.kind);
    if (!rows.length) return jsonError('The file needs a first line with the column names and at least one line below it.');
    const values = rows.map((row) => Object.fromEntries(header.map((name, i) => [name, row[i] ?? ''])));
    const errors: Array<{ row: number; error: string }> = [];
    for (const [index, row] of values.entries()) {
      if (body.kind === 'people' && !row.email?.includes('@')) errors.push({ row: index + 2, error: 'The email address is missing.' });
      if (body.kind === 'projects' && (!row.client || !row.project)) errors.push({ row: index + 2, error: 'The client or the project is missing.' });
      if (body.kind === 'time' && (!row.email || !row.date || !row.seconds || (!row.project && !row.code) || (!row.code && !row.client))) errors.push({ row: index + 2, error: 'Something is missing. Every line needs an email address, a day, the seconds, and a project code or a client with its project.' });
      if (body.kind === 'time' && row.seconds && (!Number.isInteger(Number(row.seconds)) || Number(row.seconds) < 1 || Number(row.seconds) > 86400)) errors.push({ row: index + 2, error: 'The seconds must be a whole number from 1 to 86400.' });
      if (body.kind === 'people') {
        const [user] = await db.select({ id: authUser.id }).from(authUser).where(eq(authUser.email, row.email.toLowerCase())).limit(1);
        if (!user) errors.push({ row: index + 2, error: 'This person has no account yet. Invite them under People.' });
        const [duplicate] = await db.select({ id: members.id }).from(members).innerJoin(authUser, eq(authUser.id, members.userId)).where(and(eq(members.companyId, actor.companyId), eq(authUser.email, row.email.toLowerCase()))).limit(1);
        if (duplicate) errors.push({ row: index + 2, error: 'This person is already in the company.' });
      }
      if (body.kind === 'projects') {
        const [client] = await db.select({ id: clients.id }).from(clients).where(and(eq(clients.companyId, actor.companyId), eq(clients.name, row.client))).limit(1);
        if (client) { const [duplicate] = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.companyId, actor.companyId), eq(projects.clientId, client.id), eq(projects.name, row.project))).limit(1); if (duplicate) errors.push({ row: index + 2, error: 'This project already exists.' }); }
      }
      if (body.kind === 'time') {
        const [memberRow] = await db.select({ member: members }).from(members).innerJoin(authUser, eq(authUser.id, members.userId)).where(and(eq(members.companyId, actor.companyId), eq(authUser.email, row.email.toLowerCase()))).limit(1);
        const member = memberRow?.member;
        const project = await findImportProject(db, actor.companyId, row);
        if (!member) errors.push({ row: index + 2, error: 'Nobody with this email address is in the company.' });
        if (!project) errors.push({ row: index + 2, error: 'There is no such project.' });
        if (member && project) {
          const [company] = await db.select().from(companies).where(eq(companies.id, actor.companyId)).limit(1);
          if (company) { const eligibilityError = await timeEligibility(db, actor.companyId, member, project, row.date, company); if (eligibilityError) errors.push({ row: index + 2, error: eligibilityError }); }
          const [task] = row.task ? await db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.companyId, actor.companyId), eq(tasks.projectId, project.id), eq(tasks.name, row.task))).limit(1) : [undefined];
          const conditions = [eq(timeEntries.companyId, actor.companyId), eq(timeEntries.memberId, member.id), eq(timeEntries.projectId, project.id), eq(timeEntries.workDate, row.date), eq(timeEntries.seconds, Number(row.seconds)), eq(timeEntries.notes, row.notes || ''), isNull(timeEntries.deletedAt)];
          conditions.push(task ? eq(timeEntries.taskId, task.id) : isNull(timeEntries.taskId));
          const [duplicate] = await db.select({ id: timeEntries.id }).from(timeEntries).where(and(...conditions)).limit(1);
          if (duplicate) errors.push({ row: index + 2, error: 'The same time is already there.' });
        }
      }
    }
    const batch = await db.transaction(async (tx) => {
      const [created] = await tx.insert(importBatches).values({ companyId: actor.companyId, kind: body.kind!, fileSha256, idempotencyKey: body.idempotencyKey!, dryRun: body.dryRun !== false, result: { total: values.length, errors } }).returning();
      await tx.insert(importRows).values(values.map((data, index) => ({ companyId: actor.companyId, batchId: created.id, rowNumber: index + 2, data, rowHash: hash(JSON.stringify(data)), error: errors.find((e) => e.row === index + 2)?.error ?? null, status: errors.some((e) => e.row === index + 2) ? 'error' : 'pending' })));
      return created;
    });
    if (body.dryRun !== false) return jsonOk({ batch, preview: values.map((data, i) => ({ row: i + 2, data, error: errors.find((e) => e.row === i + 2)?.error ?? null })), errors });
    const applied = await applyBatch(db, actor.companyId, actor.memberId, batch.id, body.kind, values.map((data, index) => ({ rowNumber: index + 2, data, error: errors.find((e) => e.row === index + 2)?.error ?? null, status: errors.some((e) => e.row === index + 2) ? 'error' : 'pending' })));
    return jsonOk(applied);
  });
}

async function applyBatch(db: ReturnType<typeof import('../../db').getDatabase>['db'], companyId: string, actorMemberId: string, batchId: string, kind: Body['kind'], rows: Array<{ rowNumber: number; data: Record<string, string>; error: string | null; status?: string }>) {
  const rowResults: Array<{ row: number; error: string | null }> = [];
  for (const row of rows.filter((candidate) => candidate.status !== 'applied')) {
    // Rows that failed validation are reported, never applied.
    if (row.error || row.status === 'error') {
      const message = row.error ?? 'row failed validation';
      await db.update(importRows).set({ status: 'error', error: message }).where(and(eq(importRows.companyId, companyId), eq(importRows.batchId, batchId), eq(importRows.rowNumber, row.rowNumber)));
      rowResults.push({ row: row.rowNumber, error: message });
      continue;
    }
    try {
      await db.transaction(async (tx) => {
        const [company] = await tx.select().from(companies).where(eq(companies.id, companyId)).limit(1);
        const rowData = row.data;
        if (kind === 'people') {
          const [user] = await tx.select().from(authUser).where(eq(authUser.email, rowData.email.toLowerCase())).limit(1);
          if (!user) throw new Error('This person has no account yet. Invite them under People.');
          await tx.insert(members).values({ companyId, userId: user.id, role: rowData.role === 'admin' || rowData.role === 'manager' ? rowData.role : 'member', timezone: rowData.timezone || null }).onConflictDoNothing();
        } else if (kind === 'projects') {
          let [client] = await tx.select().from(clients).where(and(eq(clients.companyId, companyId), eq(clients.name, rowData.client))).limit(1);
          if (!client) [client] = await tx.insert(clients).values({ companyId, name: rowData.client }).returning();
          let [project] = await tx.select().from(projects).where(and(eq(projects.companyId, companyId), eq(projects.clientId, client.id), eq(projects.name, rowData.project))).limit(1);
          if (!project) [project] = await tx.insert(projects).values({ companyId, clientId: client.id, name: rowData.project, code: rowData.code || rowData.project.slice(0, 12), billableDefault: rowData.billable !== 'false' }).returning();
          if (rowData.task) { const [task] = await tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.companyId, companyId), eq(tasks.projectId, project.id), eq(tasks.name, rowData.task))).limit(1); if (!task) await tx.insert(tasks).values({ companyId, projectId: project.id, name: rowData.task, billable: rowData.taskBillable !== 'false' }); }
        } else {
          const [joined] = await tx.select({ member: members }).from(members).innerJoin(authUser, eq(authUser.id, members.userId)).where(and(eq(members.companyId, companyId), eq(authUser.email, rowData.email.toLowerCase()))).limit(1);
          const project = await findImportProject(tx as unknown as Database, companyId, rowData);
          if (!joined?.member || !project) throw new Error('This person or project does not exist here.');
          const eligibilityError = await timeEligibility(tx as unknown as Database, companyId, joined.member, project, rowData.date, company!);
          if (eligibilityError) throw new Error(eligibilityError);
          const [task] = rowData.task ? await tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.companyId, companyId), eq(tasks.projectId, project.id), eq(tasks.name, rowData.task))).limit(1) : [undefined];
          const locked = await lockMutationWeeks(tx, companyId, joined.member.id, [rowData.date], company?.weekStart ?? 0, company?.cutoffLockDate ?? null);
          await assertDailyTotals(tx, companyId, joined.member.id, [{ date: rowData.date, seconds: Number(rowData.seconds) }]);
          const conditions = [eq(timeEntries.companyId, companyId), eq(timeEntries.memberId, joined.member.id), eq(timeEntries.projectId, project.id), eq(timeEntries.workDate, rowData.date), eq(timeEntries.seconds, Number(rowData.seconds)), eq(timeEntries.notes, rowData.notes || ''), isNull(timeEntries.deletedAt), task ? eq(timeEntries.taskId, task.id) : isNull(timeEntries.taskId)];
          const [duplicate] = await tx.select({ id: timeEntries.id }).from(timeEntries).where(and(...conditions)).limit(1);
          if (duplicate) throw new Error('The same time is already there.');
          await tx.insert(timeEntries).values({ companyId, memberId: joined.member.id, projectId: project.id, taskId: task?.id ?? null, workDate: rowData.date, seconds: Number(rowData.seconds), notes: rowData.notes || '', billable: rowData.billable !== 'false', source: 'import', createdBy: actorMemberId });
          await invalidateSubmitted(tx, actorMemberId, locked);
        }
      });
      await db.update(importRows).set({ status: 'applied', error: null }).where(and(eq(importRows.companyId, companyId), eq(importRows.batchId, batchId), eq(importRows.rowNumber, row.rowNumber)));
      rowResults.push({ row: row.rowNumber, error: null });
    } catch (error) {
      // Locked periods and daily limits are raised as HTTP responses; keep their text as the row error.
      const message = error instanceof Response ? await error.text() : error instanceof Error ? error.message : String(error);
      await db.update(importRows).set({ status: 'error', error: message }).where(and(eq(importRows.companyId, companyId), eq(importRows.batchId, batchId), eq(importRows.rowNumber, row.rowNumber)));
      rowResults.push({ row: row.rowNumber, error: message });
    }
  }
  const [batch] = await db.update(importBatches).set({ dryRun: false, appliedAt: new Date(), result: { total: rows.length, applied: rowResults.filter((r) => !r.error).length, errors: rowResults.filter((r) => r.error) } }).where(and(eq(importBatches.companyId, companyId), eq(importBatches.id, batchId))).returning();
  return { batch, applied: rowResults.filter((r) => !r.error).length, errors: rowResults.filter((r) => r.error) };
}
