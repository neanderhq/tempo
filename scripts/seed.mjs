import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import pg from 'pg';
import { hashPassword } from 'better-auth/crypto';
import { createSeedFixture, SEED_VERSION } from './seed-data.mjs';

export function requireLocalSeedDatabase(connectionString, nodeEnv) {
  if (nodeEnv === 'production') throw new Error('Synthetic seeding is disabled in production.');
  if (!connectionString) throw new Error('DATABASE_URL is required; use an isolated local development database.');
  const url = new URL(connectionString);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.searchParams.has('host')) throw new Error('Synthetic seeding requires a loopback PostgreSQL URL without a host override.');
}

async function insertRows(client, table, rows) {
  if (!rows.length) return;
  const columns = Object.keys(rows[0]).map((column) => `"${column}"`).join(', ');
  for (let offset = 0; offset < rows.length; offset += 500) {
    await client.query(`INSERT INTO "${table}" (${columns}) SELECT ${columns} FROM jsonb_populate_recordset(NULL::"${table}", $1::jsonb)`, [JSON.stringify(rows.slice(offset, offset + 500))]);
  }
}

function normalizedRow(row) {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value !== null && (key.endsWith('_at') || key === 'created_at') ? new Date(value).toISOString() : value]));
}

export async function validateSeed(client, fixture = createSeedFixture()) {
  const companyIds = fixture.reports.map((report) => report.companyId);
  const userIds = fixture.rows.user.map((row) => row.id);
  for (const [table, expected] of Object.entries(fixture.rows)) {
    const columns = Object.keys(expected[0]).map((column) => {
      if (/^\d{4}-\d{2}-\d{2}$/.test(expected[0][column] ?? '')) return `"${column}"::text AS "${column}"`;
      if (['user', 'account'].includes(table) && column.endsWith('_at')) return `"${column}" AT TIME ZONE 'UTC' AS "${column}"`;
      return `"${column}"`;
    }).join(', ');
    const column = table === 'companies' || table === 'user' ? 'id' : table === 'account' ? 'user_id' : 'company_id';
    const values = table === 'user' || table === 'account' ? userIds : companyIds;
    const cast = table === 'user' || table === 'account' ? 'text[]' : 'uuid[]';
    const result = await client.query(`SELECT ${columns} FROM "${table}" WHERE "${column}" = ANY($1::${cast})`, [values]);
    if (result.rows.length !== expected.length) throw new Error(`Seed validation failed: ${table} count differs; existing data was not reset.`);
    const keyFor = (row) => row.id ?? `${row.company_id}:${row.project_id}:${row.member_id}`;
    const actual = new Map(result.rows.map((row) => [keyFor(row), normalizedRow(row)]));
    for (const row of expected) {
      if (!isDeepStrictEqual(actual.get(keyFor(row)), normalizedRow(row))) throw new Error(`Seed validation failed: ${table} differs; existing data was not reset.`);
    }
  }
  const passwords = await client.query('SELECT password FROM account WHERE user_id = ANY($1::text[])', [userIds]);
  if (passwords.rows.some((row) => !/^[a-f0-9]+:[a-f0-9]+$/.test(row.password ?? ''))) throw new Error('Seed validation failed: local credential hash missing or invalid.');
  for (const table of ['delivery_jobs', 'delivery_attempts', 'company_invitations', 'timers', 'import_batches', 'import_rows', 'backups']) {
    const result = await client.query(`SELECT count(*)::int AS count FROM "${table}" WHERE company_id = ANY($1::uuid[])`, [companyIds]);
    if (result.rows[0].count !== 0) throw new Error(`Seed validation failed: unexpected ${table}; existing data was not reset.`);
  }
  return fixture.reports;
}

export async function seedInTransaction(client, { password, checkOnly = false } = {}) {
  const fixture = createSeedFixture();
  await client.query("SELECT pg_advisory_xact_lock(hashtext('tempo-synthetic-v1'))");
  const markers = await client.query('SELECT id FROM audit_events WHERE action = $1 AND subject = ANY($2::text[])', [SEED_VERSION, fixture.reports.map((report) => report.companyId)]);
  if (checkOnly || markers.rowCount > 0) return { result: 'validated_existing', companies: await validateSeed(client, fixture) };
  if (typeof password !== 'string' || password.length < 16 || password.length > 128) throw new Error('Set TEMPO_SEED_PASSWORD (16–128 characters) in ignored .env.seed.local; it is never printed.');
  const collision = await client.query('SELECT id FROM companies WHERE name = ANY($1::text[]) OR id = ANY($2::uuid[])', [fixture.reports.map((report) => report.company), fixture.reports.map((report) => report.companyId)]);
  const users = await client.query('SELECT id FROM "user" WHERE email = ANY($1::text[]) OR id = ANY($2::text[])', [fixture.rows.user.map((row) => row.email), fixture.rows.user.map((row) => row.id)]);
  if (collision.rowCount || users.rowCount) throw new Error('Seed identity/name/email collision; no existing accounts or companies will be adopted, overwritten or deleted.');
  const passwordHash = await hashPassword(password);
  await insertRows(client, 'companies', fixture.rows.companies.map((row) => ({ ...row, fallback_approver_id: null })));
  await insertRows(client, 'user', fixture.rows.user);
  await insertRows(client, 'account', fixture.rows.account.map((row) => ({ ...row, password: passwordHash })));
  await insertRows(client, 'members', fixture.rows.members.map((row) => ({ ...row, team_id: null })));
  await insertRows(client, 'teams', fixture.rows.teams);
  for (const row of fixture.rows.members) await client.query('UPDATE members SET team_id = $1 WHERE id = $2 AND company_id = $3', [row.team_id, row.id, row.company_id]);
  for (const row of fixture.rows.companies) await client.query('UPDATE companies SET fallback_approver_id = $1 WHERE id = $2', [row.fallback_approver_id, row.id]);
  for (const table of ['clients', 'projects', 'tasks', 'project_members', 'time_entries']) await insertRows(client, table, fixture.rows[table]);
  const target = fixture.reopened;
  await insertRows(client, 'timesheets', fixture.rows.timesheets.map((row) => row.id !== target.timesheetId ? row : { ...row, state: 'approved', revision: 2, submitted_at: '2026-11-13T18:00:00.000Z', submitted_revision: 1, reviewer_id: fixture.rows.members.find((member) => member.id === target.memberId).manager_id, reviewed_at: '2026-11-14T10:00:00.000Z', version: 3 }));
  await insertRows(client, 'timesheet_revisions', fixture.rows.timesheet_revisions.filter((row) => row.timesheet_id !== target.timesheetId || row.state !== 'draft'));
  await insertRows(client, 'audit_events', fixture.rows.audit_events.filter((row) => row.action !== 'reopen'));
  const reopened = await client.query(`UPDATE timesheets SET state = 'draft', revision = revision + 1, submitted_at = NULL, submitted_revision = NULL, reviewer_id = NULL, reviewed_at = NULL, version = version + 1
    WHERE id = $1 AND company_id = $2 AND state = 'approved'
    AND EXISTS (SELECT 1 FROM members WHERE id = $3 AND company_id = $2 AND role = 'admin' AND active)
    AND length(trim($4::text)) > 0 RETURNING id`, [target.timesheetId, target.companyId, target.adminId, target.reason]);
  if (reopened.rowCount !== 1) throw new Error('Seed reopen failed: an approved week, active admin and reason are required.');
  await insertRows(client, 'timesheet_revisions', fixture.rows.timesheet_revisions.filter((row) => row.timesheet_id === target.timesheetId && row.state === 'draft'));
  await insertRows(client, 'audit_events', fixture.rows.audit_events.filter((row) => row.action === 'reopen'));
  return { result: 'created', companies: await validateSeed(client, fixture) };
}

async function main() {
  try {
    if (process.argv.slice(2).some((argument) => argument !== '--check')) throw new Error('Usage: pnpm db:seed or pnpm db:seed:check');
    requireLocalSeedDatabase(process.env.DATABASE_URL, process.env.NODE_ENV);
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
    try {
      await client.connect();
      const checkOnly = process.argv.includes('--check');
      await client.query(checkOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
      const result = await seedInTransaction(client, { password: process.env.TEMPO_SEED_PASSWORD, checkOnly });
      await client.query('COMMIT');
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      await client.end();
    }
  } catch (error) {
    console.error(error.message?.startsWith('Seed ') || error.message?.startsWith('Synthetic ') || error.message?.startsWith('Set TEMPO_') || error.message?.startsWith('DATABASE_URL') || error.message?.startsWith('Usage:') ? error.message : 'Synthetic seed failed; transaction rolled back. Check local PostgreSQL connectivity and run pnpm db:migrate. Database details and credentials are not logged.');
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
