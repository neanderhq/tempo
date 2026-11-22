import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { clients, companies, members, projects, tasks, timeEntries, timesheets, timesheetRevisions } from '../../db/schema';
import { jsonError, jsonOk, readJson, requireActor, requireRole, runRoute } from '../../lib/api';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

/* eslint-disable @typescript-eslint/no-explicit-any */
function summary(data: Record<string, any>) {
  const entries = data.timeEntries ?? [];
  return {
    counts: { members: (data.members ?? []).length, clients: (data.clients ?? []).length, projects: (data.projects ?? []).length, tasks: (data.tasks ?? []).length, timeEntries: entries.length, timesheets: (data.timesheets ?? []).length, revisions: (data.revisions ?? []).length },
    totals: { seconds: entries.reduce((sum: number, row: any) => sum + Number(row.seconds ?? 0), 0), billableSeconds: entries.reduce((sum: number, row: any) => sum + (row.billable ? Number(row.seconds ?? 0) : 0), 0) },
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request); requireRole(actor, ['admin']);
    const [company] = await db.select().from(companies).where(eq(companies.id, actor.companyId));
    const data = { company, members: await db.select().from(members).where(eq(members.companyId, actor.companyId)), clients: await db.select().from(clients).where(eq(clients.companyId, actor.companyId)), projects: await db.select().from(projects).where(eq(projects.companyId, actor.companyId)), tasks: await db.select().from(tasks).where(eq(tasks.companyId, actor.companyId)), timeEntries: await db.select().from(timeEntries).where(eq(timeEntries.companyId, actor.companyId)), timesheets: await db.select().from(timesheets).where(eq(timesheets.companyId, actor.companyId)), revisions: await db.select().from(timesheetRevisions).where(eq(timesheetRevisions.companyId, actor.companyId)) };
    const body = JSON.stringify(data); const sha256 = digest(body);
    return new Response(body, { headers: { 'content-type': 'application/json', 'content-disposition': 'attachment; filename="tempo-backup.json"', 'x-tempo-sha256': sha256 } });
  });
}

export async function POST(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request); requireRole(actor, ['admin']);
    // The backup is validated by its SHA-256 and restored through company-scoped mappings below.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const body = await readJson<{ backup?: Record<string, any>; sha256?: string }>(request);
    if (!body.backup) return jsonError('backup is required.');
    const canonical = JSON.stringify(body.backup); const sha256 = digest(canonical);
    if (body.sha256 && body.sha256 !== sha256) return jsonError('Backup SHA-256 does not match.', 400);
    const restored = await db.transaction(async (tx) => {
      const source = body.backup!.company; if (!source?.name) throw new Response('Invalid backup company.', { status: 400 });
      const [company] = await tx.insert(companies).values({ name: `${source.name} (restored)`, timezone: source.timezone, weekStart: source.weekStart, cutoffLockDate: null, reminderSubmitWeekday: source.reminderSubmitWeekday, reminderSubmitHour: source.reminderSubmitHour, reminderReviewWeekday: source.reminderReviewWeekday, reminderReviewHour: source.reminderReviewHour }).returning();
      const memberMap = new Map<string, string>(); for (const row of body.backup!.members ?? []) { const [m] = await tx.insert(members).values({ companyId: company.id, userId: row.userId, role: row.role, timezone: row.timezone, active: row.active }).onConflictDoNothing().returning(); if (m) memberMap.set(row.id, m.id); }
      const clientMap = new Map<string, string>(); for (const row of body.backup!.clients ?? []) { const [c] = await tx.insert(clients).values({ companyId: company.id, name: row.name, archivedAt: row.archivedAt ? new Date(row.archivedAt) : null }).returning(); clientMap.set(row.id, c.id); }
      const projectMap = new Map<string, string>(); for (const row of body.backup!.projects ?? []) { const clientId = clientMap.get(row.clientId); if (!clientId) continue; const [p] = await tx.insert(projects).values({ companyId: company.id, clientId, name: row.name, code: row.code, billableDefault: row.billableDefault, archivedAt: row.archivedAt ? new Date(row.archivedAt) : null }).returning(); projectMap.set(row.id, p.id); }
      const taskMap = new Map<string, string>(); for (const row of body.backup!.tasks ?? []) { const [t] = await tx.insert(tasks).values({ companyId: company.id, projectId: row.projectId ? projectMap.get(row.projectId) : null, name: row.name, billable: row.billable, archivedAt: row.archivedAt ? new Date(row.archivedAt) : null }).returning(); taskMap.set(row.id, t.id); }
      const timesheetMap = new Map<string, string>();
      for (const row of body.backup!.timesheets ?? []) {
        const memberId = memberMap.get(row.memberId); if (!memberId) continue;
        const reviewerId = row.reviewerId ? memberMap.get(row.reviewerId) ?? null : null;
        const [sheet] = await tx.insert(timesheets).values({ companyId: company.id, memberId, weekStartDate: row.weekStartDate, state: row.state, revision: row.revision, submittedAt: row.submittedAt ? new Date(row.submittedAt) : null, submittedRevision: row.submittedRevision, reviewerId, reviewedAt: row.reviewedAt ? new Date(row.reviewedAt) : null, version: row.version }).returning();
        timesheetMap.set(row.id, sheet.id);
      }
      for (const row of body.backup!.timeEntries ?? []) { const memberId = memberMap.get(row.memberId); const projectId = projectMap.get(row.projectId); if (!memberId || !projectId) continue; await tx.insert(timeEntries).values({ companyId: company.id, memberId, projectId, taskId: row.taskId ? taskMap.get(row.taskId) : null, workDate: row.workDate, seconds: row.seconds, startedAt: row.startedAt ? new Date(row.startedAt) : null, endedAt: row.endedAt ? new Date(row.endedAt) : null, notes: row.notes, billable: row.billable, source: row.source, timerId: null, version: row.version, createdBy: memberMap.get(row.createdBy) ?? memberId, updatedAt: row.updatedAt ? new Date(row.updatedAt) : undefined, deletedAt: row.deletedAt ? new Date(row.deletedAt) : null }); }
      for (const row of body.backup!.revisions ?? []) { const timesheetId = timesheetMap.get(row.timesheetId); if (!timesheetId) continue; await tx.insert(timesheetRevisions).values({ companyId: company.id, timesheetId, revision: row.revision, state: row.state, snapshot: row.snapshot, totals: row.totals, sha256: row.sha256, actorId: row.actorId ? memberMap.get(row.actorId) ?? null : null, comment: row.comment, createdAt: row.createdAt ? new Date(row.createdAt) : undefined }); }
      return company;
    });
    const restoredData = { members: await db.select().from(members).where(eq(members.companyId, restored.id)), clients: await db.select().from(clients).where(eq(clients.companyId, restored.id)), projects: await db.select().from(projects).where(eq(projects.companyId, restored.id)), tasks: await db.select().from(tasks).where(eq(tasks.companyId, restored.id)), timeEntries: await db.select().from(timeEntries).where(eq(timeEntries.companyId, restored.id)), timesheets: await db.select().from(timesheets).where(eq(timesheets.companyId, restored.id)), revisions: await db.select().from(timesheetRevisions).where(eq(timesheetRevisions.companyId, restored.id)) };
    const sourceSummary = summary(body.backup!); const restoredSummary = summary(restoredData);
    const sourceDataSha = digest(JSON.stringify(sourceSummary)); const restoredDataSha = digest(JSON.stringify(restoredSummary));
    return jsonOk({ company: restored, sha256, isolated: true, verification: { counts: { source: sourceSummary.counts, restored: restoredSummary.counts, match: JSON.stringify(sourceSummary.counts) === JSON.stringify(restoredSummary.counts) }, totals: { source: sourceSummary.totals, restored: restoredSummary.totals, match: JSON.stringify(sourceSummary.totals) === JSON.stringify(restoredSummary.totals) }, sha256: { source: sourceDataSha, restored: restoredDataSha, match: sourceDataSha === restoredDataSha } } });
  });
}
