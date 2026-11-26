import assert from 'node:assert/strict';
import { test } from 'node:test';
import { call, company, entry, expectStatus, person, project } from './support/fixtures.mjs';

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

  assert.equal((await get(timesheetRoute.GET, member, `/api/timesheets?workDate=${week}`)).returnComment, null);
  const submitted = await expectStatus(await post(member, { action: 'submit', weekStartDate: week }), 200);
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
