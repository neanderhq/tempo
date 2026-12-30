import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { call, company, entry, expectStatus, person, pool, project } from './support/fixtures.mjs';

// Data the screens depend on: the reviewer's comment on a returned week, people's names instead of ids,
// and project assignments, all from the real route handlers against the isolated test database.
const timesheetRoute = await import('../app/api/timesheets/route.ts');
const memberRoute = await import('../app/api/members/route.ts');
const reportRoute = await import('../app/api/reports/route.ts');
const projectRoute = await import('../app/api/projects/route.ts');
const get = async (handler, actor, path, status = 200) => expectStatus(await call(handler, actor, path, { method: 'GET' }), status);
const post = (actor, body) => call(timesheetRoute.POST, actor, '/api/timesheets', { body });

test('a returned week carries the reviewer comment to the member until it is resubmitted', async () => {
  const companyId = await company();
  const manager = await person(companyId, 'manager');
  const member = await person(companyId, 'member', { managerId: manager.id });
  const alpha = await project(companyId, [member.id]);
  const week = '2026-10-05';
  await entry(member, alpha.id, '2026-10-06', 3600);

  const readRows = () => Promise.all(['timesheets', 'timesheet_revisions', 'audit_events'].map(async (table) =>
    (await pool.query(`SELECT * FROM ${table} WHERE company_id=$1 ORDER BY id`, [companyId])).rows));
  const before = await readRows();
  for (const date of [week, '2026-10-12']) {
    const { timesheet, returnComment } = await get(timesheetRoute.GET, member, `/api/timesheets?workDate=${date}`);
    assert.deepEqual([timesheet.id, timesheet.state, timesheet.weekStartDate, timesheet.version, returnComment], [null, 'draft', date, 1, null]);
  }
  assert.deepEqual(await readRows(), before);

  const rejected = await expectStatus(await post(member, { action: 'submit', weekStartDate: week, expectedVersion: 2 }), 409);
  assert.deepEqual(await readRows(), before, 'a rejected transition leaves timesheets, revisions, and audit events unchanged');
  const { timesheet: draft } = await get(timesheetRoute.GET, member, `/api/timesheets?workDate=${week}`);
  assert.equal(draft.id, null);
  assert.deepEqual(rejected.currentData, draft);

  const submitted = await expectStatus(await post(member, { action: 'submit', weekStartDate: week, expectedVersion: 1 }), 200);
  assert.ok(submitted.id);
  const returned = await expectStatus(await post(manager, { action: 'return', memberId: member.id, weekStartDate: week, expectedVersion: submitted.version, comment: 'Split Tuesday by project' }), 200);
  const shown = await get(timesheetRoute.GET, member, '/api/timesheets?workDate=2026-10-08');
  assert.equal(shown.timesheet.state, 'changes_requested');
  assert.equal(shown.returnComment, 'Split Tuesday by project');

  // A stale version is refused with 409 and the server echoes the unsent comment back.
  const stale = await expectStatus(await post(manager, { action: 'approve', memberId: member.id, weekStartDate: week, expectedVersion: submitted.version }), 409);
  assert.equal(stale.currentData.version, returned.version);

  await expectStatus(await post(member, { action: 'resubmit', weekStartDate: week, expectedVersion: returned.version }), 200);
  assert.equal((await get(timesheetRoute.GET, member, `/api/timesheets?workDate=${week}`)).returnComment, null);
});

test('people lists, reports and projects name people and show assignments to admins and managers only', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const member = await person(companyId, 'member', { managerId: manager.id });
  const alpha = await project(companyId, [member.id]);
  await entry(member, alpha.id, '2026-10-06', 5400);

  const people = await get(memberRoute.GET, admin, '/api/members?pageSize=100');
  const row = people.items.find((item) => item.id === member.id);
  assert.equal(row.name, 'member person');
  assert.equal(row.email, member.email);

  const report = await get(reportRoute.GET, admin, '/api/reports?from=2026-10-01&to=2026-10-31');
  assert.deepEqual(report.byPerson.map((item) => [item.name, Number(item.seconds)]), [['member person', 5400]]);

  const managed = await get(projectRoute.GET, manager, '/api/projects');
  assert.deepEqual(managed.find((item) => item.id === alpha.id).memberIds, [member.id]);
  const own = await get(projectRoute.GET, member, '/api/projects');
  assert.equal(own.find((item) => item.id === alpha.id).memberIds, undefined);
});

test('managers can change project assignments for their direct reports', async () => {
  const companyId = await company();
  const manager = await person(companyId, 'manager');
  const otherManager = await person(companyId, 'manager');
  const report = await person(companyId, 'member', { managerId: manager.id });
  const assigned = await person(companyId, 'member', { managerId: otherManager.id });
  const unassigned = await person(companyId, 'member', { managerId: otherManager.id });
  const target = await project(companyId, [assigned.id]);
  const update = (memberIds, changes = {}) => call(projectRoute.PATCH, manager, '/api/projects', { method: 'PATCH', body: { id: target.id, memberIds, ...changes } });
  const readProject = async () => (await get(projectRoute.GET, manager, '/api/projects')).find((row) => row.id === target.id);

  await expectStatus(await update([report.id]), 200);
  const updated = await readProject();
  assert.deepEqual(updated.memberIds.sort(), [assigned.id, report.id].sort());

  await expectStatus(await update([unassigned.id], { name: `${updated.name} (renamed)` }), 400);
  const afterRejection = await readProject();
  assert.deepEqual(afterRejection.memberIds.sort(), [assigned.id, report.id].sort());
  assert.equal(afterRejection.name, updated.name);

  await expectStatus(await update([]), 200);
  const remaining = await readProject();
  assert.deepEqual(remaining.memberIds, [assigned.id]);

  await expectStatus(await update([...remaining.memberIds, report.id]), 200);
  assert.deepEqual((await readProject()).memberIds.sort(), [assigned.id, report.id].sort());

  const create = (code, memberIds) => call(projectRoute.POST, manager, '/api/projects', { body: { name: 'New project', code, clientId: target.clientId, memberIds } });
  const rejectedCode = 'NEW';
  await expectStatus(await create(rejectedCode, [unassigned.id]), 400);
  const created = await expectStatus(await create('OWN', [report.id]), 201);
  const projects = await get(projectRoute.GET, manager, '/api/projects');
  assert.equal(projects.some((row) => row.code === rejectedCode), false);
  assert.deepEqual(projects.find((row) => row.id === created.id)?.memberIds, [report.id]);
});

test('admins can replace project assignments across reporting relationships', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const firstManager = await person(companyId, 'manager');
  const secondManager = await person(companyId, 'manager');
  const assigned = await person(companyId, 'member', { managerId: firstManager.id });
  const replacement = await person(companyId, 'member', { managerId: secondManager.id });
  const target = await project(companyId, [assigned.id]);

  await expectStatus(await call(projectRoute.PATCH, admin, '/api/projects', { method: 'PATCH', body: { id: target.id, memberIds: [replacement.id] } }), 200);
  const projects = await get(projectRoute.GET, admin, '/api/projects');
  assert.deepEqual(projects.find((row) => row.id === target.id)?.memberIds, [replacement.id]);
});

test('project assignment writes and member timezone updates take the company lock first', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const member = await person(companyId, 'member');
  const existing = await project(companyId, []);
  const blocker = await pool.connect();
  try {
    const { rows: [{ pid }] } = await blocker.query('SELECT pg_backend_pid() AS pid');
    async function waitForCompanyLock(clause, queuedBehind = pid) {
      for (let attempt = 0; attempt < 150; attempt++) {
        const waiting = await pool.query(`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
          AND query ILIKE $1 AND ARRAY[$2::int,$3::int] && pg_blocking_pids(pid)`, [`%from "companies"%${clause}%`, pid, queuedBehind]);
        if (waiting.rowCount) return waiting.rows[0].pid;
        await delay(20);
      }
      assert.fail(`Route was not waiting for the company ${clause} lock`);
    }
    for (const operation of ['POST', 'PATCH']) {
      const body = operation === 'POST'
        ? { name: 'Assigned concurrently', code: 'CONCURRENT', clientId: existing.clientId, memberIds: [member.id] }
        : { id: existing.id, memberIds: [member.id] };
      let projectWrite, memberWrite;
      await blocker.query('BEGIN');
      try {
        await blocker.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE', [companyId]);
        projectWrite = call(projectRoute[operation], admin, '/api/projects', { method: operation, body });
        const writingProject = await waitForCompanyLock('for key share');
        memberWrite = call(memberRoute.PATCH, admin, '/api/members', { method: 'PATCH', body: { id: member.id, timezone: 'Europe/Rome' } });
        await waitForCompanyLock('for update', writingProject);
      } finally {
        await blocker.query('ROLLBACK');
        await Promise.all([projectWrite, memberWrite]);
      }
      const saved = await expectStatus(await projectWrite, operation === 'POST' ? 201 : 200);
      assert.equal((await expectStatus(await memberWrite, 200)).timezone, 'Europe/Rome');
      const { rows } = await pool.query('SELECT member_id FROM project_members WHERE project_id=$1', [saved.id]);
      assert.deepEqual(rows, [{ member_id: member.id }]);
    }
  } finally {
    blocker.release();
  }
});

test('tasks can be created for a project and appear as a by-task report row', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const member = await person(companyId, 'member');
  const projectRow = await project(companyId, [member.id]);
  const taskRoute = await import('../app/api/tasks/route.ts');
  const task = await expectStatus(await call(taskRoute.POST, admin, '/api/tasks', { body: { projectId: projectRow.id, name: 'Review' } }), 201);
  const entryRoute = await import('../app/api/time-entries/route.ts');
  await expectStatus(await call(entryRoute.POST, member, '/api/time-entries', { body: { projectId: projectRow.id, taskId: task.id, workDate: '2026-10-06', duration: '1:00' } }), 201);
  const reports = await get(reportRoute.GET, admin, '/api/reports?from=2026-10-01&to=2026-10-31');
  assert.deepEqual(reports.byTask.map((row) => [row.name, Number(row.seconds)]), [['Review', 3600]]);
  assert.equal((await get(taskRoute.GET, admin, `/api/tasks?projectId=${projectRow.id}`)).find((row) => row.id === task.id).name, 'Review');
});

test('withdrawing a submitted week is explicit, advances the revision, and records an audit event', async () => {
  const companyId = await company();
  const member = await person(companyId, 'member');
  const submitted = await expectStatus(await post(member, { action: 'submit', weekStartDate: '2026-10-05' }), 200);
  const withdrawn = await expectStatus(await post(member, { action: 'withdraw', weekStartDate: '2026-10-05', expectedVersion: submitted.version }), 200);
  assert.equal(withdrawn.state, 'draft');
  assert.equal(withdrawn.revision, submitted.revision + 1);
  const audit = await import('../app/api/audit/route.ts');
  const events = await get(audit.GET, await person(companyId, 'admin'), '/api/audit');
  const row = events.find((event) => event.action === 'withdraw' && event.subject === submitted.id);
  assert.equal(row.entityType, 'Timesheet');
  assert.match(row.summary, /^Took back the week of Oct 5, 2026$/);
  assert.equal(row.actorName, 'member person');
});
