/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import {
  auditEvents, clients, companies, companyInvitations, deliveryAttempts, deliveryJobs, importBatches, importRows,
  members, projectMembers, projects, tasks, timers, timeEntries, timesheets, timesheetRevisions, teams,
} from '../../db/schema';
import { jsonError, jsonOk, readJson, requireActor, requireRole, runRoute } from '../../lib/api';

type AnyRow = Record<string, any>;
type Backup = Record<string, any>;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const toDate = (value: unknown) => value ? new Date(String(value)) : null;
const tables = { members, teams, clients, projects, tasks, projectMembers, timers, timeEntries, timesheets, revisions: timesheetRevisions, invitations: companyInvitations, deliveryJobs, deliveryAttempts, importBatches, importRows, auditEvents };

async function backupForCompany(db: any, companyId: string) {
  const [company] = await db.select().from(companies).where(eq(companies.id, companyId));
  const data: Backup = { company };
  for (const [key, table] of Object.entries(tables)) data[key] = await db.select().from(table).where(eq((table as any).companyId, companyId));
  return data;
}

function summary(data: Backup) {
  const entries = data.timeEntries ?? [];
  const counts = Object.fromEntries(Object.keys(tables).map((key) => [key, (data[key] ?? []).length]));
  counts.company = data.company ? 1 : 0;
  return { counts, totals: { seconds: entries.reduce((sum: number, row: AnyRow) => sum + Number(row.seconds ?? 0), 0), billableSeconds: entries.reduce((sum: number, row: AnyRow) => sum + (row.billable ? Number(row.seconds ?? 0) : 0), 0) } };
}

function canonical(data: Backup) {
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(strip);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value as AnyRow).filter(([key]) => key !== 'id' && key !== 'companyId').map(([key, item]) => [key, strip(item)]));
  };
  return JSON.stringify(Object.fromEntries(Object.entries(data).map(([key, rows]) => [key, (Array.isArray(rows) ? rows : [rows]).map(strip).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))])));
}

function mapId(value: unknown, mapping: Map<string, string>) { return value ? mapping.get(String(value)) ?? null : null; }
function requiredId(value: unknown, mapping: Map<string, string>, label: string) {
  if (!value) throw new Error(`Backup restore: ${label} reference is missing.`);
  const mapped = mapping.get(String(value));
  if (!mapped) throw new Error(`Backup restore: ${label} reference ${String(value)} was not found.`);
  return mapped;
}

export async function GET(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request); requireRole(actor, ['admin']);
    const data = await backupForCompany(db, actor.companyId); const body = JSON.stringify(data);
    return new Response(body, { headers: { 'content-type': 'application/json', 'content-disposition': 'attachment; filename="tempo-backup.json"', 'x-tempo-sha256': digest(body) } });
  });
}

export async function POST(request: Request) {
  return runRoute(async () => {
    const { db, actor } = await requireActor(request); requireRole(actor, ['admin']);
    const body = await readJson<{ backup?: Backup; sha256?: string }>(request);
    if (!body.backup || !body.sha256) return jsonError('backup and sha256 are required.');
    const source = body.backup; const bodySha = digest(JSON.stringify(source));
    if (body.sha256 !== bodySha) return jsonError('Backup SHA-256 does not match.', 400);
    if (!source.company?.name || !source.company?.timezone) return jsonError('Invalid backup company.', 400);

    const restored = await db.transaction(async (tx: any) => {
      const [company] = await tx.insert(companies).values({
        name: source.company.name, timezone: source.company.timezone, weekStart: source.company.weekStart,
        cutoffLockDate: source.company.cutoffLockDate ?? null, reminderSubmitWeekday: source.company.reminderSubmitWeekday,
        reminderSubmitHour: source.company.reminderSubmitHour, reminderReviewWeekday: source.company.reminderReviewWeekday,
        reminderReviewHour: source.company.reminderReviewHour,
      }).returning();
      const memberMap = new Map<string, string>();
      for (const row of source.members ?? []) {
        const [member] = await tx.insert(members).values({ companyId: company.id, userId: row.userId, role: row.role, timezone: row.timezone, active: row.active, invitedAt: toDate(row.invitedAt), deactivatedAt: toDate(row.deactivatedAt) }).returning();
        if (member) memberMap.set(row.id, member.id);
      }
      const teamMap = new Map<string, string>();
      for (const row of source.teams ?? []) {
        const [team] = await tx.insert(teams).values({ companyId: company.id, name: row.name, managerId: row.managerId == null ? null : requiredId(row.managerId, memberMap, 'team manager') }).returning(); teamMap.set(row.id, team.id);
      }
      for (const row of source.members ?? []) {
        const memberId = requiredId(row.id, memberMap, 'member');
        await tx.update(members).set({ managerId: row.managerId == null ? null : requiredId(row.managerId, memberMap, 'member manager'), teamId: row.teamId == null ? null : requiredId(row.teamId, teamMap, 'member team') }).where(eq(members.id, memberId));
      }
      const fallbackApproverId = source.company.fallbackApproverId == null ? null : requiredId(source.company.fallbackApproverId, memberMap, 'fallback approver');
      await tx.update(companies).set({ fallbackApproverId }).where(eq(companies.id, company.id));

      const clientMap = new Map<string, string>();
      for (const row of source.clients ?? []) { const [client] = await tx.insert(clients).values({ companyId: company.id, name: row.name, archivedAt: toDate(row.archivedAt) }).returning(); clientMap.set(row.id, client.id); }
      const projectMap = new Map<string, string>();
      for (const row of source.projects ?? []) { const clientId = requiredId(row.clientId, clientMap, 'project client'); const [project] = await tx.insert(projects).values({ companyId: company.id, clientId, name: row.name, code: row.code, billableDefault: row.billableDefault, archivedAt: toDate(row.archivedAt) }).returning(); projectMap.set(row.id, project.id); }
      const taskMap = new Map<string, string>();
      for (const row of source.tasks ?? []) { const [task] = await tx.insert(tasks).values({ companyId: company.id, projectId: row.projectId == null ? null : requiredId(row.projectId, projectMap, 'task project'), name: row.name, billable: row.billable, archivedAt: toDate(row.archivedAt) }).returning(); taskMap.set(row.id, task.id); }
      const projectMemberMap = new Map<string, string>();
      for (const row of source.projectMembers ?? []) { const projectId = requiredId(row.projectId, projectMap, 'project membership project'); const memberId = requiredId(row.memberId, memberMap, 'project membership member'); await tx.insert(projectMembers).values({ companyId: company.id, projectId, memberId }).onConflictDoNothing(); projectMemberMap.set(`${row.projectId}:${row.memberId}`, `${projectId}:${memberId}`); }

      const timerMap = new Map<string, string>();
      for (const row of source.timers ?? []) {
        const memberId = requiredId(row.memberId, memberMap, 'timer member'); const projectId = requiredId(row.projectId, projectMap, 'timer project');
        const [timer] = await tx.insert(timers).values({ companyId: company.id, memberId, projectId, taskId: mapId(row.taskId, taskMap), notes: row.notes ?? '', startedAt: new Date(row.startedAt), stoppedAt: toDate(row.stoppedAt), clientRequestId: `${row.clientRequestId}:restored:${company.id}`, stopRequestId: row.stopRequestId ? `${row.stopRequestId}:restored:${company.id}` : null }).returning(); timerMap.set(row.id, timer.id);
      }
      const timesheetMap = new Map<string, string>();
      for (const row of source.timesheets ?? []) { const memberId = requiredId(row.memberId, memberMap, 'timesheet member'); const [sheet] = await tx.insert(timesheets).values({ companyId: company.id, memberId, weekStartDate: row.weekStartDate, state: row.state, revision: row.revision, submittedAt: toDate(row.submittedAt), submittedRevision: row.submittedRevision, reviewerId: row.reviewerId == null ? null : requiredId(row.reviewerId, memberMap, 'timesheet reviewer'), reviewedAt: toDate(row.reviewedAt), version: row.version }).returning(); timesheetMap.set(row.id, sheet.id); }
      const timeEntryMap = new Map<string, string>();
      for (const row of source.timeEntries ?? []) { const memberId = requiredId(row.memberId, memberMap, 'time entry member'); const projectId = requiredId(row.projectId, projectMap, 'time entry project'); const [entry] = await tx.insert(timeEntries).values({ companyId: company.id, memberId, projectId, taskId: row.taskId == null ? null : requiredId(row.taskId, taskMap, 'time entry task'), workDate: row.workDate, seconds: row.seconds, startedAt: toDate(row.startedAt), endedAt: toDate(row.endedAt), notes: row.notes ?? '', billable: row.billable, source: row.source, timerId: row.timerId == null ? null : requiredId(row.timerId, timerMap, 'time entry timer'), version: row.version, createdBy: requiredId(row.createdBy, memberMap, 'time entry creator'), updatedAt: toDate(row.updatedAt) ?? new Date(), deletedAt: toDate(row.deletedAt) }).returning(); timeEntryMap.set(row.id, entry.id); }
      const revisionMap = new Map<string, string>();
      for (const row of source.revisions ?? []) { const timesheetId = requiredId(row.timesheetId, timesheetMap, 'revision timesheet'); const [revision] = await tx.insert(timesheetRevisions).values({ companyId: company.id, timesheetId, revision: row.revision, state: row.state, snapshot: row.snapshot, totals: row.totals, sha256: row.sha256, actorId: row.actorId == null ? null : requiredId(row.actorId, memberMap, 'revision actor'), comment: row.comment, createdAt: toDate(row.createdAt) ?? new Date() }).returning(); revisionMap.set(row.id, revision.id); }
      const invitationMap = new Map<string, string>();
      for (const row of source.invitations ?? []) { const [invitation] = await tx.insert(companyInvitations).values({ companyId: company.id, email: row.email, role: row.role, managerId: row.managerId == null ? null : requiredId(row.managerId, memberMap, 'invitation manager'), teamId: row.teamId == null ? null : requiredId(row.teamId, teamMap, 'invitation team'), tokenHash: `${row.tokenHash}:restored:${company.id}`, status: row.status, expiresAt: new Date(row.expiresAt), acceptedAt: toDate(row.acceptedAt), createdAt: toDate(row.createdAt) ?? new Date() }).returning(); invitationMap.set(row.id, invitation.id); }

      const batchMap = new Map<string, string>();
      for (const row of source.importBatches ?? []) { const [batch] = await tx.insert(importBatches).values({ companyId: company.id, kind: row.kind, fileSha256: row.fileSha256, idempotencyKey: `${row.idempotencyKey}:restored:${company.id}`, dryRun: row.dryRun, result: row.result, appliedAt: toDate(row.appliedAt), createdAt: toDate(row.createdAt) ?? new Date() }).returning(); batchMap.set(row.id, batch.id); }
      const importRowMap = new Map<string, string>();
      for (const row of source.importRows ?? []) { const batchId = requiredId(row.batchId, batchMap, 'import row batch'); const [inserted] = await tx.insert(importRows).values({ companyId: company.id, batchId, rowNumber: row.rowNumber, data: row.data, rowHash: row.rowHash, error: row.error, status: row.status }).returning(); importRowMap.set(row.id, inserted.id); }

      const jobMap = new Map<string, string>();
      // A restored copy must never send email: unfinished deliveries come back cancelled.
      for (const row of source.deliveryJobs ?? []) { const [job] = await tx.insert(deliveryJobs).values({ companyId: company.id, kind: row.kind, eventKey: `${row.eventKey}:restored:${company.id}`, status: ['pending', 'retry', 'processing'].includes(row.status) ? 'cancelled' : row.status, payload: row.payload, attempts: row.attempts, nextAt: toDate(row.nextAt) ?? new Date(), lastError: ['pending', 'retry', 'processing'].includes(row.status) ? 'Restored from backup; not sent' : row.lastError, providerId: row.providerId, createdAt: toDate(row.createdAt) ?? new Date() }).returning(); jobMap.set(row.id, job.id); }
      const deliveryMap = new Map<string, string>();
      for (const row of source.deliveryAttempts ?? []) { const [attempt] = await tx.insert(deliveryAttempts).values({ companyId: company.id, jobId: requiredId(row.jobId, jobMap, 'delivery attempt job'), status: row.status, detail: row.detail, createdAt: toDate(row.createdAt) ?? new Date() }).returning(); deliveryMap.set(row.id, attempt.id); }
      const auditMap = new Map<string, string>();
      for (const row of source.auditEvents ?? []) { const [event] = await tx.insert(auditEvents).values({ companyId: company.id, actorId: row.actorId == null ? null : requiredId(row.actorId, memberMap, 'audit actor'), action: row.action, subject: row.subject, details: row.details, createdAt: toDate(row.createdAt) ?? new Date() }).returning(); auditMap.set(row.id, event.id); }
      return { company, maps: { members: Object.fromEntries(memberMap), teams: Object.fromEntries(teamMap), clients: Object.fromEntries(clientMap), projects: Object.fromEntries(projectMap), tasks: Object.fromEntries(taskMap), projectMembers: Object.fromEntries(projectMemberMap), timers: Object.fromEntries(timerMap), timeEntries: Object.fromEntries(timeEntryMap), timesheets: Object.fromEntries(timesheetMap), revisions: Object.fromEntries(revisionMap), invitations: Object.fromEntries(invitationMap), importBatches: Object.fromEntries(batchMap), importRows: Object.fromEntries(importRowMap), deliveryJobs: Object.fromEntries(jobMap), deliveryAttempts: Object.fromEntries(deliveryMap), auditEvents: Object.fromEntries(auditMap) } };
    });

    const restoredData = await backupForCompany(db, restored.company.id);
    const sourceSummary = summary(source); const restoredSummary = summary(restoredData);
    const sourceCanonical = canonical(source); const restoredCanonical = canonical(restoredData);
    if (digest(sourceCanonical) !== digest(restoredCanonical)) throw new Error('Backup restore verification failed: canonical entity and relationship digest mismatch.');
    return jsonOk({ company: restored.company, sha256: bodySha, isolated: restored.company.id !== actor.companyId, idRemapping: restored.maps, verification: {
      counts: { source: sourceSummary.counts, restored: restoredSummary.counts, match: JSON.stringify(sourceSummary.counts) === JSON.stringify(restoredSummary.counts) },
      totals: { source: sourceSummary.totals, restored: restoredSummary.totals, match: JSON.stringify(sourceSummary.totals) === JSON.stringify(restoredSummary.totals) },
      sha256: { source: bodySha, restored: digest(JSON.stringify(restoredData)), sourceCanonical: digest(sourceCanonical), restoredCanonical: digest(restoredCanonical), canonicalMatch: digest(sourceCanonical) === digest(restoredCanonical), match: digest(sourceCanonical) === digest(restoredCanonical) },
    }});
  });
}
