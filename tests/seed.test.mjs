import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { createSeedFixture, REOPEN_REASON } from '../scripts/seed-data.mjs';
import { requireLocalSeedDatabase } from '../scripts/seed.mjs';

test('synthetic fixture has the requested people, relationships, eight weeks and exact totals', () => {
  const { rows, reports, reopened } = createSeedFixture();
  const northwind = reports[0];
  assert.equal(northwind.company, 'Northwind Studio');
  assert.deepEqual(northwind.roles, { admin: 1, manager: 12, member: 187 });
  assert.deepEqual([northwind.people, northwind.teams, northwind.clients, northwind.projects, northwind.tasks, northwind.projectMemberships, northwind.weeks, northwind.entries, northwind.timesheets], [200, 8, 25, 60, 180, 600, 8, 40000, 1600]);
  const scoped = (table) => rows[table].filter((row) => row.company_id === northwind.companyId);
  assert.deepEqual(Object.fromEntries(['admin', 'manager', 'member'].map((role) => [role, scoped('members').filter((row) => row.role === role).length])), northwind.roles);
  assert.deepEqual(['members', 'teams', 'clients', 'projects', 'tasks', 'project_members'].map((table) => scoped(table).length), [200, 8, 25, 60, 180, 600]);
  assert.equal(reports[1].company, 'Harbor Labs');
  assert.equal(reports[1].people, 4);
  assert.equal(new Set(rows.user.map((row) => row.email)).size, 204);
  assert.ok(rows.user.every((row) => row.email.endsWith('.test')));
  const byId = (table) => new Map(rows[table].map((row) => [row.id, row]));
  const members = byId('members'), projects = byId('projects'), tasks = byId('tasks');
  const memberships = new Set(rows.project_members.map((row) => `${row.company_id}:${row.member_id}:${row.project_id}`));
  for (const entry of rows.time_entries) {
    assert.equal(members.get(entry.member_id).company_id, entry.company_id);
    assert.equal(projects.get(entry.project_id).company_id, entry.company_id);
    assert.equal(tasks.get(entry.task_id).project_id, entry.project_id);
    assert.ok(memberships.has(`${entry.company_id}:${entry.member_id}:${entry.project_id}`));
  }
  for (const report of reports) {
    const entries = rows.time_entries.filter((row) => row.company_id === report.companyId);
    assert.equal(report.totalSeconds, entries.reduce((sum, row) => sum + row.seconds, 0));
    assert.equal(report.billableSeconds, entries.reduce((sum, row) => sum + (row.billable ? row.seconds : 0), 0));
    const sheets = rows.timesheets.filter((row) => row.company_id === report.companyId);
    assert.equal(new Set(sheets.map((row) => row.week_start_date)).size, 8);
    assert.ok(Object.values(report.states).every((count) => count > 0));
    assert.equal(report.approvedSeconds, report.states.approved * 144000);
  }
  const keys = new Set();
  for (const revision of rows.timesheet_revisions) {
    const key = `${revision.company_id}:${revision.timesheet_id}:${revision.revision}:${revision.state}`;
    assert.ok(!keys.has(key), 'compatible with the planned revision/state uniqueness');
    keys.add(key);
    assert.equal(revision.sha256, createHash('sha256').update(JSON.stringify(revision.snapshot)).digest('hex'));
    assert.equal(revision.totals.totalSeconds, revision.snapshot.entries.reduce((sum, row) => sum + row.seconds, 0));
    assert.equal(revision.totals.billableSeconds, revision.snapshot.entries.reduce((sum, row) => sum + (row.billable ? row.seconds : 0), 0));
  }
  assert.deepEqual(rows.timesheet_revisions.filter((row) => row.timesheet_id === reopened.timesheetId).map((row) => row.state), ['submitted', 'approved', 'draft']);
  const events = rows.audit_events.filter((row) => row.action === 'reopen');
  assert.equal(events.length, 1);
  assert.equal(events[0].details.reason, REOPEN_REASON);
  assert.equal(members.get(events[0].actor_id).role, 'admin');
  assert.equal(rows.timesheets.find((row) => row.id === reopened.timesheetId).state, 'draft');
});

test('seed refuses production, remote databases and host overrides', () => {
  for (const url of ['postgres://localhost/tempo', 'postgresql://127.0.0.1/tempo', 'postgres://[::1]/tempo']) assert.doesNotThrow(() => requireLocalSeedDatabase(url, 'development'));
  for (const url of [undefined, 'postgres://db.example.test/tempo', 'postgres://localhost/tempo?host=remote', 'https://localhost/tempo']) assert.throws(() => requireLocalSeedDatabase(url, 'development'));
  assert.throws(() => requireLocalSeedDatabase('postgres://localhost/tempo', 'production'), /disabled in production/);
});
