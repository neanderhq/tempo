import { createHash } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { authUser, clients, companies, importBatches, importRows, members, projects, tasks, timeEntries } from '../../db/schema';
import { jsonError, jsonOk, readJson, requireActor, requireRole, runRoute } from '../../lib/api';
import { assertDailyTotals, lockMutationWeeks } from '../../lib/timesheet';

type Body = { kind?: 'people' | 'projects' | 'time'; csv?: string; dryRun?: boolean; idempotencyKey?: string };
const parse = (input: string) => input.trim().split(/\r?\n/).filter(Boolean).map((line) => line.split(',').map((v) => v.trim().replace(/^"|"$/g, '')));
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

export async function POST(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request); requireRole(actor, ['admin']);
    const body = await readJson<Body>(request);
    if (!body.kind || !body.csv || !body.idempotencyKey) return jsonError('kind, csv and idempotencyKey are required.');
    if (body.csv.length > 2_000_000) return jsonError('CSV is too large.', 413);
    const fileSha256 = hash(body.csv);
    const [existing] = await db.select().from(importBatches).where(and(eq(importBatches.companyId, actor.companyId), eq(importBatches.idempotencyKey, body.idempotencyKey))).limit(1);
    if (existing) {
      if (existing.fileSha256 !== fileSha256 || existing.kind !== body.kind) return jsonError('The idempotency key is already used for a different CSV or import kind.', 409);
      const storedRows = await db.select().from(importRows).where(and(eq(importRows.companyId, actor.companyId), eq(importRows.batchId, existing.id)));
      if (body.dryRun !== false) return jsonOk({ batch: existing, preview: storedRows.map((row) => ({ row: row.rowNumber, data: row.data, error: row.error })), errors: storedRows.filter((row) => row.error).map((row) => ({ row: row.rowNumber, error: row.error })) });
      if (existing.appliedAt) {
        const result = (existing.result ?? {}) as { applied?: number; errors?: Array<{ row: number; error: string | null }> };
        return jsonOk({ batch: existing, applied: result.applied ?? storedRows.filter((row) => row.status === 'applied').length, errors: result.errors ?? storedRows.filter((row) => row.error).map((row) => ({ row: row.rowNumber, error: row.error })) });
      }
      const applied = await applyBatch(db, actor.companyId, actor.memberId, existing.id, body.kind, storedRows.map((row) => ({ rowNumber: row.rowNumber, data: row.data as Record<string, string>, error: row.error })));
      return jsonOk(applied);
    }
    const rows = parse(body.csv); if (rows.length < 2) return jsonError('CSV must contain a header and at least one row.');
    const header = rows[0].map((v) => v.toLowerCase());
    const values = rows.slice(1).map((row) => Object.fromEntries(header.map((name, i) => [name, row[i] ?? ''])));
    const errors: Array<{ row: number; error: string }> = [];
    for (const [index, row] of values.entries()) {
      if (body.kind === 'people' && !row.email?.includes('@')) errors.push({ row: index + 2, error: 'email is required' });
      if (body.kind === 'projects' && (!row.client || !row.project)) errors.push({ row: index + 2, error: 'client and project are required' });
      if (body.kind === 'time' && (!row.email || !row.date || !row.seconds || !row.project)) errors.push({ row: index + 2, error: 'email, date, project and seconds are required' });
      if (body.kind === 'time' && row.seconds && (!Number.isInteger(Number(row.seconds)) || Number(row.seconds) < 1 || Number(row.seconds) > 86400)) errors.push({ row: index + 2, error: 'seconds must be 1..86400' });
      if (body.kind === 'people') {
        const [duplicate] = await db.select({ id: members.id }).from(members).innerJoin(authUser, eq(authUser.id, members.userId)).where(and(eq(members.companyId, actor.companyId), eq(authUser.email, row.email.toLowerCase()))).limit(1);
        if (duplicate) errors.push({ row: index + 2, error: 'email already belongs to this company' });
      }
      if (body.kind === 'projects') {
        const [client] = await db.select({ id: clients.id }).from(clients).where(and(eq(clients.companyId, actor.companyId), eq(clients.name, row.client))).limit(1);
        if (client) { const [duplicate] = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.companyId, actor.companyId), eq(projects.clientId, client.id), eq(projects.name, row.project))).limit(1); if (duplicate) errors.push({ row: index + 2, error: 'client and project already exist' }); }
      }
      if (body.kind === 'time') {
        const [member] = await db.select({ id: members.id }).from(members).innerJoin(authUser, eq(authUser.id, members.userId)).where(and(eq(members.companyId, actor.companyId), eq(authUser.email, row.email.toLowerCase()))).limit(1);
        const [project] = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.companyId, actor.companyId), eq(projects.name, row.project))).limit(1);
        if (member && project) {
          const [task] = row.task ? await db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.companyId, actor.companyId), eq(tasks.projectId, project.id), eq(tasks.name, row.task))).limit(1) : [undefined];
          const conditions = [eq(timeEntries.companyId, actor.companyId), eq(timeEntries.memberId, member.id), eq(timeEntries.projectId, project.id), eq(timeEntries.workDate, row.date), eq(timeEntries.seconds, Number(row.seconds)), eq(timeEntries.notes, row.notes || ''), isNull(timeEntries.deletedAt)];
          conditions.push(task ? eq(timeEntries.taskId, task.id) : isNull(timeEntries.taskId));
          const [duplicate] = await db.select({ id: timeEntries.id }).from(timeEntries).where(and(...conditions)).limit(1);
          if (duplicate) errors.push({ row: index + 2, error: 'matching time entry already exists' });
        }
      }
    }
    const batch = await db.transaction(async (tx) => {
      const [created] = await tx.insert(importBatches).values({ companyId: actor.companyId, kind: body.kind!, fileSha256, idempotencyKey: body.idempotencyKey!, dryRun: body.dryRun !== false, result: { total: values.length, errors } }).returning();
      await tx.insert(importRows).values(values.map((data, index) => ({ companyId: actor.companyId, batchId: created.id, rowNumber: index + 2, data, rowHash: hash(JSON.stringify(data)), error: errors.find((e) => e.row === index + 2)?.error ?? null, status: errors.some((e) => e.row === index + 2) ? 'error' : 'pending' })));
      return created;
    });
    if (body.dryRun !== false || errors.length) return jsonOk({ batch, preview: values.map((data, i) => ({ row: i + 2, data, error: errors.find((e) => e.row === i + 2)?.error ?? null })), errors });
    const applied = await applyBatch(db, actor.companyId, actor.memberId, batch.id, body.kind, values.map((data, index) => ({ rowNumber: index + 2, data, error: errors.find((e) => e.row === index + 2)?.error ?? null })));
    return jsonOk(applied);
  });
}

async function applyBatch(db: ReturnType<typeof import('../../db').getDatabase>['db'], companyId: string, actorMemberId: string, batchId: string, kind: Body['kind'], rows: Array<{ rowNumber: number; data: Record<string, string>; error: string | null }>) {
  const valid = rows.filter((row) => !row.error);
  const applied = await db.transaction(async (tx) => {
    const [company] = await tx.select().from(companies).where(eq(companies.id, companyId)).limit(1);
    let count = 0;
    for (const { data: row } of valid) {
      if (kind === 'people') {
        const [user] = await tx.select().from(authUser).where(eq(authUser.email, row.email.toLowerCase())).limit(1);
        if (user) { await tx.insert(members).values({ companyId, userId: user.id, role: row.role === 'admin' || row.role === 'manager' ? row.role : 'member', timezone: row.timezone || null }).onConflictDoNothing(); count += 1; }
      } else if (kind === 'projects') {
        let [client] = await tx.select().from(clients).where(and(eq(clients.companyId, companyId), eq(clients.name, row.client))).limit(1);
        if (!client) [client] = await tx.insert(clients).values({ companyId, name: row.client }).returning();
        let [project] = await tx.select().from(projects).where(and(eq(projects.companyId, companyId), eq(projects.clientId, client.id), eq(projects.name, row.project))).limit(1);
        if (!project) [project] = await tx.insert(projects).values({ companyId, clientId: client.id, name: row.project, code: row.code || row.project.slice(0, 12), billableDefault: row.billable !== 'false' }).returning();
        if (project && row.task) { const [task] = await tx.select().from(tasks).where(and(eq(tasks.companyId, companyId), eq(tasks.projectId, project.id), eq(tasks.name, row.task))).limit(1); if (!task) await tx.insert(tasks).values({ companyId, projectId: project.id, name: row.task, billable: row.taskBillable !== 'false' }); }
        count += 1;
      } else {
        const [joined] = await tx.select({ member: members }).from(members).innerJoin(authUser, eq(authUser.id, members.userId)).where(and(eq(members.companyId, companyId), eq(authUser.email, row.email.toLowerCase()))).limit(1);
        const member = joined?.member;
        const [project] = await tx.select().from(projects).where(and(eq(projects.companyId, companyId), eq(projects.name, row.project))).limit(1);
        if (!member || !project) continue;
        const [task] = row.task ? await tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.companyId, companyId), eq(tasks.projectId, project.id), eq(tasks.name, row.task))).limit(1) : [undefined];
        const conditions = [eq(timeEntries.companyId, companyId), eq(timeEntries.memberId, member.id), eq(timeEntries.projectId, project.id), eq(timeEntries.workDate, row.date), eq(timeEntries.seconds, Number(row.seconds)), eq(timeEntries.notes, row.notes || ''), isNull(timeEntries.deletedAt)];
        conditions.push(task ? eq(timeEntries.taskId, task.id) : isNull(timeEntries.taskId));
        const [duplicate] = await tx.select({ id: timeEntries.id }).from(timeEntries).where(and(...conditions)).limit(1);
        if (duplicate) { count += 1; continue; }
        await lockMutationWeeks(tx, companyId, member.id, [row.date], company?.weekStart ?? 0, company?.cutoffLockDate ?? null);
        await assertDailyTotals(tx, companyId, member.id, [{ date: row.date, seconds: Number(row.seconds) }]);
        await tx.insert(timeEntries).values({ companyId, memberId: member.id, projectId: project.id, workDate: row.date, seconds: Number(row.seconds), notes: row.notes || '', billable: row.billable !== 'false', source: 'import', createdBy: actorMemberId });
        count += 1;
      }
    }
    const errors = rows.filter((row) => row.error).map((row) => ({ row: row.rowNumber, error: row.error }));
    const [batch] = await tx.update(importBatches).set({ dryRun: false, appliedAt: new Date(), result: { total: rows.length, applied: count, errors } }).where(and(eq(importBatches.companyId, companyId), eq(importBatches.id, batchId))).returning();
    await Promise.all(valid.map((row) => tx.update(importRows).set({ status: 'applied' }).where(and(eq(importRows.companyId, companyId), eq(importRows.batchId, batchId), eq(importRows.rowNumber, row.rowNumber)))));
    return { batch, applied: count, errors };
  });
  return applied;
}
