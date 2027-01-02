import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Database } from '../db';
import { backups } from '../db/schema';
import type { Actor } from './api';
import { requireRole } from './api';
import { audit } from './timesheet';
import { isSupportedWeekDate } from './timesheet-calendar';
import { isValidTimezone } from './validation';

// Company backup and isolated restore. A backup is every company-scoped table as JSON plus a manifest of
// {table, count, sha256}; a restore always creates a new company with fresh ids and never touches the source.
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
type Row = Record<string, unknown>;
type TableSpec = { table: string; refs?: Record<string, string>; later?: string[]; added?: true };

// Insert order. refs names every column that points at another row of the company (column -> table);
// later columns close a cycle, so they are written after every row exists.
// `added` marks a table that older backup files do not have; it is then restored as empty.
// tests/backup.integration.test.mjs fails when a company table or foreign key is missing here.
export const backupTables: TableSpec[] = [
  { table: 'companies', refs: { fallback_approver_id: 'members' }, later: ['fallback_approver_id'] },
  { table: 'company_logos', added: true },
  { table: 'members', refs: { manager_id: 'members', team_id: 'teams' }, later: ['manager_id', 'team_id'] },
  { table: 'teams', refs: { manager_id: 'members' } },
  { table: 'clients' },
  { table: 'projects', refs: { client_id: 'clients' } },
  { table: 'tasks', refs: { project_id: 'projects' } },
  { table: 'project_members', refs: { project_id: 'projects', member_id: 'members' } },
  { table: 'company_invitations', refs: { manager_id: 'members', team_id: 'teams' } },
  { table: 'timers', refs: { member_id: 'members', project_id: 'projects', task_id: 'tasks' } },
  { table: 'time_entries', refs: { member_id: 'members', project_id: 'projects', task_id: 'tasks', timer_id: 'timers', created_by: 'members' } },
  { table: 'timesheets', refs: { member_id: 'members', reviewer_id: 'members' } },
  { table: 'timesheet_revisions', refs: { timesheet_id: 'timesheets', actor_id: 'members' } },
  { table: 'audit_events', refs: { actor_id: 'members' } },
  { table: 'delivery_jobs' },
  { table: 'delivery_attempts', refs: { job_id: 'delivery_jobs' } },
  { table: 'import_batches' },
  { table: 'import_rows', refs: { batch_id: 'import_batches' } },
  { table: 'backups' },
];

export type ManifestEntry = { table: string; count: number; sha256: string };
export type BackupFile = { format: 'tempo-backup'; version: 1; createdAt: string; sourceCompanyId: string; manifest: ManifestEntry[]; tables: Record<string, Row[]> };
export type ShaCheck = { table: string; expected: string; actual: string; count: number; ok: boolean };
type Totals = { entries: number; seconds: number; minutes: number; billableSeconds: number };

export class BackupRejected extends Error {
  checks: ShaCheck[];
  constructor(message: string, checks: ShaCheck[] = []) { super(message); this.checks = checks; }
}

export class RestoreMismatch extends Error {
  report: unknown;
  constructor(report: unknown) { super('The restored copy did not match the backup; nothing was kept.'); this.report = report; }
}

// Canonical JSON: object keys sorted at every level, rows sorted by their canonical form, so the digest
// depends only on the data and not on key or row order.
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Row)[key])}`).join(',')}}`;
  return JSON.stringify(value ?? null);
}
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
export const tableSha256 = (rows: Row[]) => sha256(`[${rows.map(canonicalJson).sort().join(',')}]`);

async function rowsOf(tx: Tx, table: string, companyId: string) {
  const column = table === 'companies' ? 'id' : 'company_id';
  const result = await tx.execute(sql`select to_jsonb(t) as row from ${sql.identifier(table)} t where ${sql.identifier(column)} = ${companyId}`);
  return result.rows.map((item) => item.row as Row);
}

// Admin only. One REPEATABLE READ, read-only transaction, so every table comes from the same moment.
export async function createBackup(db: Database, actor: Actor): Promise<BackupFile> {
  requireRole(actor, ['admin']);
  const tables = await db.transaction(async (tx) => {
    const snapshot: Record<string, Row[]> = {};
    for (const { table } of backupTables) snapshot[table] = await rowsOf(tx, table, actor.companyId);
    return snapshot;
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  const manifest = backupTables.map(({ table }) => ({ table, count: tables[table].length, sha256: tableSha256(tables[table]) }));
  const file: BackupFile = { format: 'tempo-backup', version: 1, createdAt: new Date().toISOString(), sourceCompanyId: actor.companyId, manifest, tables };
  const fileSha256 = sha256(canonicalJson(manifest));
  await db.transaction(async (tx) => {
    const [record] = await tx.insert(backups).values({ companyId: actor.companyId, sha256: fileSha256, counts: Object.fromEntries(manifest.map((entry) => [entry.table, entry.count])) }).returning({ id: backups.id });
    await audit(tx, actor.companyId, actor.memberId, 'backup_exported', `backup:${record.id}`, { manifestSha256: fileSha256, manifest });
  });
  return file;
}

// Recomputes every table digest and count from the rows in the file and checks the file is a complete,
// single-company backup whose references all point at rows inside it. Throws BackupRejected otherwise.
export function verifyBackup(input: unknown) {
  const file = input as Partial<BackupFile> | null;
  if (!file || typeof file !== 'object' || file.format !== 'tempo-backup' || file.version !== 1) throw new BackupRejected('This is not a Neander Time Tracking backup file (format tempo-backup, version 1).');
  if (!Array.isArray(file.manifest) || !file.tables || typeof file.tables !== 'object') throw new BackupRejected('Backup is missing its manifest or tables.');
  const listed = file.manifest.map((entry) => entry?.table);
  const older = backupTables.filter((spec) => spec.added && !listed.includes(spec.table) && file.tables?.[spec.table] === undefined).map((spec) => spec.table);
  const expected = backupTables.map((spec) => spec.table).filter((table) => !older.includes(table));
  const missing = expected.filter((table) => !listed.includes(table) || !Array.isArray(file.tables?.[table]));
  const unknown = [...listed, ...Object.keys(file.tables)].filter((table) => !expected.includes(table as string));
  if (missing.length || unknown.length || listed.length !== expected.length) throw new BackupRejected(`Backup tables do not match this version of Neander Time Tracking (missing: ${missing.join(', ') || 'none'}; unexpected: ${[...new Set(unknown)].join(', ') || 'none'}).`);

  const tables = { ...file.tables, ...Object.fromEntries(older.map((table) => [table, []])) } as Record<string, Row[]>;
  const checks = file.manifest.map((entry) => {
    const rows = tables[entry.table];
    const actual = tableSha256(rows);
    return { table: entry.table, expected: String(entry.sha256), actual, count: rows.length, ok: actual === entry.sha256 && rows.length === entry.count };
  });
  const bad = checks.filter((check) => !check.ok);
  if (bad.length) throw new BackupRejected(`Backup has been changed or damaged: ${bad.map((check) => check.table).join(', ')} no longer match the manifest.`, checks);

  const [company] = tables.companies;
  if (tables.companies.length !== 1 || typeof company?.id !== 'string') throw new BackupRejected('Backup must contain exactly one company.', checks);
  if (!isValidTimezone(company.timezone)) throw new BackupRejected('Backup company has an invalid timezone.', checks);
  const weekStart = company.week_start;
  if (typeof weekStart !== 'number' || !Number.isInteger(weekStart) || weekStart < 0 || weekStart > 6) throw new BackupRejected('Backup company has an invalid week start.', checks);
  const ids = new Set<string>();
  for (const { table } of backupTables) {
    for (const row of tables[table]) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new BackupRejected(`A ${table} row is not an object.`, checks);
      if (table !== 'companies' && row.company_id !== company.id) throw new BackupRejected(`A ${table} row belongs to a different company.`, checks);
      // Drafts can predate a change to the company's configured first weekday.
      if (table === 'timesheets' && !isSupportedWeekDate(row.week_start_date, row.state === 'draft' ? undefined : weekStart)) throw new BackupRejected('Backup contains an unsupported timesheet week date.', checks);
      if (typeof row.id === 'string') {
        if (ids.has(row.id)) throw new BackupRejected(`Row id ${row.id} appears twice.`, checks);
        ids.add(row.id);
      }
    }
  }
  const owners = new Map(backupTables.flatMap(({ table }) => tables[table].filter((row) => typeof row.id === 'string').map((row) => [row.id as string, table] as const)));
  for (const { table, refs = {} } of backupTables) {
    for (const row of tables[table]) {
      for (const [column, target] of Object.entries(refs)) {
        if (row[column] != null && owners.get(String(row[column])) !== target) throw new BackupRejected(`${table}.${column} points at ${String(row[column])}, which is not a ${target} row in this backup.`, checks);
      }
    }
  }
  return { file: { ...file, tables } as BackupFile, checks, manifestSha256: sha256(canonicalJson(file.manifest)) };
}

function projectTotals(rows: Row[]) {
  const totals = new Map<string, Totals>();
  for (const row of rows) {
    if (row.deleted_at != null) continue;
    const current = totals.get(String(row.project_id)) ?? { entries: 0, seconds: 0, minutes: 0, billableSeconds: 0 };
    const seconds = Number(row.seconds);
    current.entries += 1; current.seconds += seconds; current.minutes = Math.round(current.seconds / 60 * 100) / 100;
    if (row.billable) current.billableSeconds += seconds;
    totals.set(String(row.project_id), current);
  }
  return totals;
}

// Admin only. Verifies the file, then copies it into a brand-new company inside one transaction: every row
// gets a new id, every reference is rewritten through the old->new map, and the copy is checked against the
// file before commit. Restored memberships are inactive (no reminders reach real people from a copy) except
// the restoring admin's own, which stays active as an admin so they can open the copy.
export async function restoreBackup(db: Database, actor: Actor, input: unknown) {
  requireRole(actor, ['admin']);
  let verified: ReturnType<typeof verifyBackup>;
  try { verified = verifyBackup(input); }
  catch (error) {
    if (error instanceof BackupRejected) await db.transaction((tx) => audit(tx, actor.companyId, actor.memberId, 'backup_restore_rejected', 'backup', { reason: error.message, failedTables: error.checks.filter((check) => !check.ok).map((check) => check.table) }));
    throw error;
  }
  const { file, checks, manifestSha256 } = verified;
  const source = file.tables;
  const sourceCompanyId = String(source.companies[0].id);
  const restoredAt = new Date().toISOString();
  const idMap = new Map<string, string>();
  for (const { table } of backupTables) for (const row of source[table]) if (typeof row.id === 'string') idMap.set(row.id, randomUUID());
  const newCompanyId = idMap.get(sourceCompanyId)!;
  const cancelled = new Set(['pending', 'retry', 'processing', 'queued', 'failed', 'not_configured']);

  const rewrite = (table: string, row: Row, refs: Record<string, string>, later: string[]): Row => {
    const copy: Row = { ...row };
    if (typeof row.id === 'string') copy.id = idMap.get(row.id);
    if (table !== 'companies') copy.company_id = newCompanyId;
    for (const column of Object.keys(refs)) copy[column] = later.includes(column) || row[column] == null ? null : idMap.get(String(row[column]));
    if (table === 'companies') copy.name = `${String(row.name)} (restored ${restoredAt.slice(0, 10)})`;
    // Files from before these switches existed: everything was on.
    if (table === 'companies') for (const key of ['reminder_submit_enabled', 'reminder_review_enabled']) copy[key] = row[key] ?? true;
    if (table === 'members') {
      for (const key of ['notify_due', 'notify_returned', 'notify_review']) copy[key] = row[key] ?? true;
      const restorer = row.user_id === actor.userId;
      copy.active = restorer;
      copy.role = restorer ? 'admin' : row.role;
      copy.deactivated_at = restorer ? null : row.deactivated_at ?? restoredAt;
    }
    // Globally unique keys get a suffix; old invitation links cannot open the copy.
    if (table === 'company_invitations') {
      copy.token_hash = `${String(row.token_hash)}:restored:${newCompanyId}`;
      copy.mailbox_only = row.mailbox_only ?? false;
    }
    if (table === 'delivery_jobs') {
      copy.event_key = `${String(row.event_key)}:restored:${newCompanyId}`;
      // A restored record has a new job ID and cannot use the source provider's receipt or request.
      copy.managed_request = null;
      if (cancelled.has(String(row.status))) { copy.status = 'cancelled'; copy.last_error = 'Restored from backup; not sent'; }
    }
    return copy;
  };

  const sourceTotals = projectTotals(source.time_entries);
  const report = await db.transaction(async (tx) => {
    for (const { table, refs = {}, later = [] } of backupTables) {
      const rows = source[table].map((row) => rewrite(table, row, refs, later));
      if (rows.length) await tx.execute(sql`insert into ${sql.identifier(table)} select * from jsonb_populate_recordset(null::${sql.identifier(table)}, ${JSON.stringify(rows)}::jsonb)`);
    }
    for (const { table, later = [] } of backupTables) {
      for (const column of later) {
        for (const row of source[table].filter((item) => item[column] != null)) {
          await tx.execute(sql`update ${sql.identifier(table)} set ${sql.identifier(column)} = ${idMap.get(String(row[column]))} where id = ${idMap.get(String(row.id))}`);
        }
      }
    }
    const restorer = source.members.find((row) => row.user_id === actor.userId);
    const restorerId = restorer ? idMap.get(String(restorer.id))! : null;
    const details = { sourceCompanyId, restoredCompanyId: newCompanyId, backupCreatedAt: file.createdAt, manifestSha256 };
    await audit(tx, newCompanyId, restorerId, 'backup_restored', `company:${newCompanyId}`, details);
    if (actor.companyId !== newCompanyId) await audit(tx, actor.companyId, actor.memberId, 'backup_restored', `company:${newCompanyId}`, details);

    // Verification against the file, through the id map. The two audit rows written just above are expected extras.
    const tables = [];
    for (const { table } of backupTables) {
      const column = table === 'companies' ? 'id' : 'company_id';
      const result = await tx.execute(sql`select count(*)::int as count from ${sql.identifier(table)} where ${sql.identifier(column)} = ${newCompanyId}`);
      const restored = Number(result.rows[0].count) - (table === 'audit_events' ? 1 : 0);
      tables.push({ table, backup: source[table].length, restored, ok: restored === source[table].length });
    }
    const restoredRows = await tx.execute(sql`select project_id, seconds, billable, deleted_at from time_entries where company_id = ${newCompanyId}`);
    const restoredTotals = projectTotals(restoredRows.rows as Row[]);
    const empty: Totals = { entries: 0, seconds: 0, minutes: 0, billableSeconds: 0 };
    const projects = source.projects.map((project) => {
      const projectId = String(project.id);
      const restoredProjectId = idMap.get(projectId)!;
      const backup = sourceTotals.get(projectId) ?? empty;
      const restored = restoredTotals.get(restoredProjectId) ?? empty;
      return { projectId, restoredProjectId, name: String(project.name), backup, restored, ok: canonicalJson(backup) === canonicalJson(restored) };
    });
    // Time without a project yet is compared as well.
    const loose = [sourceTotals.get('null') ?? empty, restoredTotals.get('null') ?? empty], looseOk = canonicalJson(loose[0]) === canonicalJson(loose[1]);
    const isolated = newCompanyId !== sourceCompanyId && newCompanyId !== actor.companyId;
    const result = { ok: isolated && checks.every((check) => check.ok) && tables.every((item) => item.ok) && projects.every((item) => item.ok) && looseOk, withoutProject: loose[1], isolated, sourceCompanyId, restoredCompanyId: newCompanyId, manifestSha256, sha256: checks, tables, projects };
    if (!result.ok) throw new RestoreMismatch(result);
    return result;
  });
  return { ...report, idMap: Object.fromEntries(idMap) };
}
