// Fictional starter data for a newly provisioned project. Reruns preserve edits.
import { pathToFileURL } from 'node:url';
import { Client } from 'pg';
import { hashPassword } from 'better-auth/crypto';
import { createSeedFixture } from './seed-data.mjs';
export const templateMarker = 'tempo-template-v1';
export function templateFixture() {
  const monday = new Date();
  monday.setUTCHours(0, 0, 0, 0);
  const today = monday.toISOString().slice(0, 10);
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7 - 28);
  return createSeedFixture({ template: true, firstWeek: monday.toISOString().slice(0, 10), today });
}
export async function seedTemplate(client, password) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('tempo-template-v1'))");
  if ((await client.query('SELECT id FROM audit_events WHERE action=$1 LIMIT 1', [templateMarker])).rowCount) return 'already_initialized';
  if (!password || password.length < 16 || password.length > 128) throw new Error('DEMO_PASSWORD must contain 16–128 characters; use a generated value.');
  const fixture = templateFixture();
  if ((await client.query('SELECT id FROM companies LIMIT 1')).rowCount) throw new Error('Template initialization requires an empty application database.');
  const credential = await hashPassword(password);
  async function insert(table, rows) {
    for (const row of rows) {
      const columns = Object.keys(row);
      await client.query(`INSERT INTO "${table}" (${columns.map(key => `"${key}"`).join(',')}) VALUES (${columns.map((_, index) => '$' + (index + 1)).join(',')})`, Object.values(row).map(value => typeof value === 'object' && value !== null ? JSON.stringify(value) : value));
    }
  }
  const rows = fixture.rows;
  await insert('companies', rows.companies.map(row => ({ ...row, fallback_approver_id: null })));
  await insert('user', rows.user);
  await insert('account', rows.account.map(row => ({ ...row, password: credential })));
  await insert('members', rows.members.map(row => ({ ...row, team_id: null })));
  await insert('teams', rows.teams);
  for (const row of rows.members) await client.query('UPDATE members SET team_id=$1 WHERE id=$2', [row.team_id, row.id]);
  for (const row of rows.companies) await client.query('UPDATE companies SET fallback_approver_id=$1 WHERE id=$2', [row.fallback_approver_id, row.id]);
  for (const table of ['clients', 'projects', 'tasks', 'project_members', 'time_entries', 'timesheets', 'timesheet_revisions']) await insert(table, rows[table]);
  await insert('audit_events', rows.audit_events.map(row => row.action === 'tempo-synthetic-v1' ? { ...row, action: templateMarker } : row));
  return 'initialized';
}
async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query('BEGIN');
    const result = await seedTemplate(client, process.env.DEMO_PASSWORD);
    await client.query('COMMIT');
    console.info('Tempo template: ' + result);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { await client.end(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error('Tempo template initialization failed; no changes committed. Check configuration and database migrations.'); process.exitCode = 1; });
}
