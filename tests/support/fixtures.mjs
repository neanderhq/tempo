import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, mock } from 'node:test';

// Shared fixtures for route-level tests against the isolated test database created by scripts/run-tests.mjs.
// Route handlers, membership authorization and all database behavior are real; only the session lookup for
// fixture cookies is isolated. Any other cookie goes through Better Auth unchanged.
if (!process.env.TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL is required; run pnpm test for an isolated database.');
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

export const { auth } = await import('../../app/lib/auth.ts');
const { getDatabase } = await import('../../app/db/index.ts');
export const { db, pool } = getDatabase();

const fixtureCookie = 'fixture-session=';
const sessions = new Map();
const realGetSession = auth.api.getSession.bind(auth.api);
mock.method(auth.api, 'getSession', async (context) => {
  const cookie = context.headers.get('cookie') ?? '';
  if (!cookie.startsWith(fixtureCookie)) return realGetSession(context);
  const user = sessions.get(cookie);
  return user ? { user } : null;
});

const createdCompanies = [];
const createdUsers = [];
export const trackUser = (id) => createdUsers.push(id);
export const trackCompany = (id) => createdCompanies.push(id);
after(async () => {
  for (const companyId of createdCompanies) {
    await pool.query('UPDATE companies SET fallback_approver_id=NULL WHERE id=$1', [companyId]);
    await pool.query('UPDATE members SET manager_id=NULL, team_id=NULL WHERE company_id=$1', [companyId]);
    await pool.query('UPDATE teams SET manager_id=NULL WHERE company_id=$1', [companyId]);
    await pool.query("DELETE FROM verification WHERE id IN (SELECT 'tempo-invite:' || id FROM company_invitations WHERE company_id=$1)", [companyId]);
    for (const table of ['company_logos', 'backups', 'audit_events', 'delivery_attempts', 'delivery_jobs', 'company_invitations', 'import_rows', 'import_batches', 'timesheet_revisions', 'timesheets', 'time_entries', 'timers', 'project_members', 'tasks', 'projects', 'clients', 'members', 'teams']) {
      await pool.query(`DELETE FROM ${table} WHERE company_id=$1`, [companyId]);
    }
    await pool.query('DELETE FROM companies WHERE id=$1', [companyId]);
  }
  if (createdUsers.length) {
    await pool.query('DELETE FROM session WHERE user_id=ANY($1::text[])', [createdUsers]);
    await pool.query('DELETE FROM account WHERE user_id=ANY($1::text[])', [createdUsers]);
    await pool.query('DELETE FROM "user" WHERE id=ANY($1::text[])', [createdUsers]);
  }
  mock.restoreAll();
  await pool.end();
});

export const origin = 'http://localhost:3000';

export async function company({ weekStart = 1, timezone = 'UTC', name = 'Route checks' } = {}) {
  const id = (await pool.query('INSERT INTO companies (name, timezone, week_start) VALUES ($1, $2, $3) RETURNING id', [name, timezone, weekStart])).rows[0].id;
  trackCompany(id);
  return id;
}

export async function person(companyId, role, { managerId = null, timezone = null, teamId = null } = {}) {
  const user = { id: randomUUID(), name: `${role} person`, email: `${randomUUID()}@tempo.test` };
  await pool.query('INSERT INTO "user" (id, name, email) VALUES ($1,$2,$3)', [user.id, user.name, user.email]);
  trackUser(user.id);
  const cookie = `${fixtureCookie}${user.id}`;
  sessions.set(cookie, user);
  const id = (await pool.query('INSERT INTO members (company_id, user_id, role, manager_id, timezone, team_id, invited_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [companyId, user.id, role, managerId, timezone, teamId, '2026-09-01T08:00:00Z'])).rows[0].id;
  return { id, userId: user.id, email: user.email, cookie, companyId };
}

export async function project(companyId, memberIds = [], { clientName = 'Client' } = {}) {
  const name = `Project ${randomUUID().slice(0, 8)}`;
  const clientId = (await pool.query('INSERT INTO clients (company_id, name) VALUES ($1, $2) RETURNING id', [companyId, clientName])).rows[0].id;
  const id = (await pool.query("INSERT INTO projects (company_id, client_id, name, code, billable_default) VALUES ($1,$2,$3,'P',true) RETURNING id", [companyId, clientId, name])).rows[0].id;
  for (const memberId of memberIds) await pool.query('INSERT INTO project_members (company_id, project_id, member_id) VALUES ($1,$2,$3)', [companyId, id, memberId]);
  return { id, name, clientId };
}

export async function entry(actor, projectId, workDate, seconds, { billable = true, memberId = actor.id } = {}) {
  return (await pool.query("INSERT INTO time_entries (company_id, member_id, project_id, work_date, seconds, billable, notes, created_by, source) VALUES ($1,$2,$3,$4,$5,$6,'seeded',$2,'manual') RETURNING id", [actor.companyId, memberId, projectId, workDate, seconds, billable])).rows[0].id;
}

export function call(handler, actor, path, { method = 'POST', body, headers = {} } = {}) {
  return handler(new Request(origin + path, {
    method,
    headers: { cookie: actor.cookie, 'x-company-id': actor.companyId, 'content-type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
}

export async function expectStatus(response, status) {
  const text = await response.text();
  assert.equal(response.status, status, text);
  // Access failures raised as plain Responses carry text, not JSON.
  try { return text ? JSON.parse(text) : null; } catch { return text; }
}

export const exportText = async (response) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(await response.arrayBuffer());

// Entry exports carry no embedded JSON, so every field is a plain quoted CSV value.
export function entryCsv(text) {
  assert.ok(text.startsWith('\uFEFF'), 'export starts with a UTF-8 BOM');
  return text.slice(1).split('\r\n').filter(Boolean).map((line) => line.slice(1, -1).split('","').map((value) => value.replaceAll('""', '"')));
}

export async function dbTotals(companyId, from, to, memberIds) {
  const { rows: [row] } = await pool.query('SELECT count(*)::int AS rows, coalesce(sum(seconds),0)::int AS seconds, coalesce(sum(CASE WHEN billable THEN seconds ELSE 0 END),0)::int AS billable FROM time_entries WHERE company_id=$1 AND work_date BETWEEN $2 AND $3 AND deleted_at IS NULL AND ($4::uuid[] IS NULL OR member_id=ANY($4::uuid[]))', [companyId, from, to, memberIds ?? null]);
  return row;
}
