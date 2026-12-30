import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { call, company, entry, expectStatus, origin, person, pool, project } from './support/fixtures.mjs';

// The everyday parts: names of projects, clients, tasks and teams, the logo, correcting measured time,
// who counts as missing, the switches for reminders and emails, and what an invitation page may learn.
const route = async (name) => import(`../app/api/${name}/route.ts`);
const [clientRoute, projectRoute, taskRoute, teamRoute, companyRoute, meRoute, entryRoute, reviewRoute, invitationRoute, timesheetRoute, reportRoute, logoRoute] = await Promise.all(
  ['clients', 'projects', 'tasks', 'teams', 'company', 'me', 'time-entries', 'review', 'invitations', 'timesheets', 'reports', 'logo/[sha256]'].map(route));
const { enqueueDueReminders, unseal } = await import('../app/lib/jobs.ts');
const { getDatabase } = await import('../app/db/index.ts');
const { parseDuration } = await import('../app/lib/time.ts');
const send = (module, method, actor, path, body) => call(module[method], actor, path, { method, body });

test('the same name twice is refused for clients, projects, tasks and teams, and an empty name too', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const client = await expectStatus(await send(clientRoute, 'POST', admin, '/api/clients', { name: 'Pine & Co' }), 201);
  const work = await expectStatus(await send(projectRoute, 'POST', admin, '/api/projects', { name: 'Website', code: 'WEB', clientId: client.id }), 201);
  const kinds = [
    [clientRoute, '/api/clients', { name: ' pine &  co ' }, { name: '  ' }],
    [projectRoute, '/api/projects', { name: 'WEBSITE', code: 'OTHER', clientId: client.id }, { name: ' ', code: 'X', clientId: client.id }],
    [teamRoute, '/api/teams', { name: 'design' }, { name: '' }],
    [taskRoute, '/api/tasks', { projectId: work.id, name: 'Drawing ' }, { projectId: work.id, name: ' ' }],
  ];
  await expectStatus(await send(teamRoute, 'POST', admin, '/api/teams', { name: 'Design' }), 201);
  await expectStatus(await send(taskRoute, 'POST', admin, '/api/tasks', { projectId: work.id, name: 'Drawing' }), 201);
  for (const [module, path, double, empty] of kinds) {
    await expectStatus(await send(module, 'POST', admin, path, double), 409);
    await expectStatus(await send(module, 'POST', admin, path, empty), 400);
  }
  // Two people adding the same name at the same moment: one of them succeeds.
  const both = await Promise.all([1, 2].map(() => send(clientRoute, 'POST', admin, '/api/clients', { name: 'Harbor Market' })));
  assert.deepEqual(both.map((response) => response.status).sort(), [201, 409]);
});

test('renaming and archiving a project keeps its time, its old name in the week and the totals', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const worker = await person(companyId, 'member');
  const work = await project(companyId, [worker.id]);
  await entry(worker, work.id, '2026-10-06', 5400);
  await expectStatus(await send(projectRoute, 'PATCH', admin, '/api/projects', { id: work.id, name: 'New name' }), 200);
  await expectStatus(await send(projectRoute, 'PATCH', admin, '/api/projects', { id: work.id, archived: true }), 200);
  const week = await expectStatus(await send(timesheetRoute, 'GET', worker, '/api/timesheets?weekStartDate=2026-10-05'), 200);
  assert.equal(week.totals.totalSeconds, 5400);
  const report = await expectStatus(await send(reportRoute, 'GET', admin, '/api/reports?from=2026-10-05&to=2026-10-11'), 200);
  assert.deepEqual(report.byProject.map((row) => [row.name, Number(row.seconds)]), [['New name', 5400]]);
});

test('a deleted team leaves its people and their time', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const team = await expectStatus(await send(teamRoute, 'POST', admin, '/api/teams', { name: 'Design' }), 201);
  const worker = await person(companyId, 'member', { teamId: team.id });
  await expectStatus(await send(teamRoute, 'DELETE', worker, '/api/teams', { id: team.id }), 403);
  await expectStatus(await send(teamRoute, 'DELETE', admin, '/api/teams', { id: team.id }), 200);
  assert.deepEqual((await pool.query('SELECT active, team_id FROM members WHERE id=$1', [worker.id])).rows, [{ active: true, team_id: null }]);
});

test('time can be typed the ways people write it', () => {
  for (const [typed, seconds] of [['1:30', 5400], ['1.5', 5400], ['1,5', 5400], ['1h 30m', 5400], ['1h30', 5400], ['90m', 5400], ['45 min', 2700], ['2h', 7200], ['2 hours', 7200]]) assert.equal(parseDuration(typed), seconds, typed);
  for (const typed of ['abc', '0m', '25h', '1h 30m 20', '-2']) assert.throws(() => parseDuration(typed), undefined, typed);
});

test('measured time can be put right without leaving its day, and somebody else only while the person is on the project', async () => {
  const companyId = await company({ timezone: 'Europe/Rome' });
  const admin = await person(companyId, 'admin');
  const worker = await person(companyId, 'member');
  const [first, second] = [await project(companyId, [worker.id]), await project(companyId, [worker.id])];
  const [saved] = await expectStatus(await send(entryRoute, 'POST', worker, '/api/time-entries', { projectId: first.id, workDate: '2026-10-06', startedAt: '2026-10-06T07:00:00Z', endedAt: '2026-10-06T09:00:00Z' }), 201);
  const edit = (actor, version, changes) => send(entryRoute, 'PATCH', actor, '/api/time-entries', { id: saved.id, expectedVersion: version, ...changes });
  const moved = await expectStatus(await edit(worker, 1, { projectId: second.id, endedAt: '2026-10-06T08:30:00Z', notes: 'Stopped too late' }), 200);
  assert.deepEqual([moved.projectId, moved.workDate, moved.seconds], [second.id, '2026-10-06', 5400]);
  await expectStatus(await edit(worker, 2, { workDate: '2026-10-07' }), 409);
  // The company's clock is corrected: the entry stays on the day it was saved on.
  await expectStatus(await send(companyRoute, 'PATCH', admin, '/api/company', { timezone: 'Pacific/Auckland' }), 200);
  const noted = await expectStatus(await edit(worker, 2, { notes: 'After the correction' }), 200);
  assert.deepEqual([noted.workDate, noted.seconds], ['2026-10-06', 5400]);
  // A new length moves the end, never the start or the day.
  const longer = await expectStatus(await edit(worker, 3, { duration: '2:15' }), 200);
  assert.deepEqual([longer.workDate, longer.seconds, longer.startedAt, longer.endedAt], ['2026-10-06', 8100, '2026-10-06T07:00:00.000Z', '2026-10-06T09:15:00.000Z']);
  await expectStatus(await edit(worker, 4, { duration: '0m' }), 400);
  await pool.query('DELETE FROM project_members WHERE project_id=$1', [second.id]);
  await expectStatus(await edit(admin, 4, { notes: 'Not mine' }), 403);
  await expectStatus(await edit(worker, 4, { notes: 'My own time' }), 200);
});

test('nobody is missing or reminded for a week before they joined', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const early = await person(companyId, 'member');
  const late = await person(companyId, 'member');
  await pool.query("UPDATE members SET invited_at='2026-11-25T09:00:00Z' WHERE id=$1", [late.id]);
  const body = await expectStatus(await send(reviewRoute, 'GET', admin, '/api/review?state=missing&from=2026-11-16&to=2026-11-29&pageSize=100'), 200);
  const weeks = (id) => body.items.filter((item) => item.timesheet.memberId === id).map((item) => item.timesheet.weekStartDate).sort();
  assert.deepEqual(weeks(early.id), ['2026-11-16', '2026-11-23']);
  assert.deepEqual(weeks(late.id), ['2026-11-23']);
  await pool.query("UPDATE members SET invited_at='2026-12-01T09:00:00Z' WHERE id=$1", [late.id]);
  await pool.query('UPDATE members SET notify_due=false WHERE id=$1', [admin.id]);
  const remind = () => getDatabase().db.transaction((tx) => enqueueDueReminders(tx, new Date('2026-11-30T18:00:00Z')));
  const reminded = async () => (await pool.query("SELECT payload FROM delivery_jobs WHERE company_id=$1 AND kind='submission_due'", [companyId])).rows.map(({ payload }) => unseal(payload).to);
  await expectStatus(await send(companyRoute, 'PATCH', admin, '/api/company', { reminderSubmitEnabled: false }), 200);
  await remind();
  assert.deepEqual(await reminded(), [], 'reminders are switched off for the company');
  await expectStatus(await send(companyRoute, 'PATCH', admin, '/api/company', { reminderSubmitEnabled: true }), 200);
  await remind();
  await remind();
  assert.deepEqual(await reminded(), [early.email], 'not the person who joined later, not the one who turned it off, and only once');
});

test('a person switches only their own emails', async () => {
  const companyId = await company();
  const worker = await person(companyId, 'member');
  const other = await person(companyId, 'member');
  const mine = { headers: { origin }, method: 'PATCH' };
  assert.deepEqual(await expectStatus(await call(meRoute.PATCH, worker, '/api/me', { ...mine, body: { notifyDue: false } }), 200), { notifyDue: false, notifyReturned: true, notifyReview: true });
  await expectStatus(await call(meRoute.PATCH, worker, '/api/me', { ...mine, body: { notifyDue: 'no' } }), 400);
  assert.equal((await pool.query('SELECT notify_due FROM members WHERE id=$1', [other.id])).rows[0].notify_due, true);
});

const crc = (data) => { let value = ~0; for (const byte of data) { value ^= byte; for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1; } return ~value >>> 0; };
const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]), size = Buffer.alloc(4), sum = Buffer.alloc(4); size.writeUInt32BE(data.length); sum.writeUInt32BE(crc(body)); return Buffer.concat([size, body, sum]); };
const picture = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', Buffer.from('00000001000000010802000000', 'hex')), chunk('IDAT', deflateSync(Buffer.from([0, 20, 40, 60]))), chunk('IEND', Buffer.alloc(0))]);

test('only an admin changes the logo, only a picture is accepted, and removing it takes it off the web', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const save = (actor, logo) => send(companyRoute, 'PATCH', actor, '/api/company', { logo });
  await expectStatus(await save(manager, picture.toString('base64')), 403);
  await expectStatus(await save(admin, Buffer.from('<svg onload="alert(1)"></svg>'.repeat(5)).toString('base64')), 400);
  await expectStatus(await save(admin, Buffer.alloc(200_000, 1).toString('base64')), 413);
  const { logo } = await expectStatus(await save(admin, picture.toString('base64')), 200);
  const sha256 = logo.split('/').at(-1).split('?')[0];
  const show = () => logoRoute.GET(new Request(`${origin}/api/logo/${sha256}`), { params: Promise.resolve({ sha256 }) });
  const shown = await show();
  assert.equal(shown.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await shown.arrayBuffer()), picture);
  assert.deepEqual(await expectStatus(await save(admin, null), 200), { logo: null });
  assert.equal((await show()).status, 404);
});

test('the invitation page learns the address only from the whole link, and nothing once it is used up', async () => {
  const companyId = await company({ name: 'Look Studio' });
  const admin = await person(companyId, 'admin');
  const email = `${randomUUID()}@tempo.test`;
  await expectStatus(await send(invitationRoute, 'POST', admin, '/api/invitations', { email }), 201);
  const { payload } = (await pool.query("SELECT payload FROM delivery_jobs WHERE company_id=$1 AND kind='invitation'", [companyId])).rows[0];
  const link = new URL(unseal(payload).link), token = link.pathname.split('/').at(-1), proof = new URLSearchParams(link.hash.slice(1)).get('proof');
  const look = (body) => call(invitationRoute.POST, { cookie: '', companyId }, '/api/invitations', { headers: { origin }, body: { action: 'look', ...body } });
  assert.deepEqual(await expectStatus(await look({ token, proof }), 200), { email, company: 'Look Studio' });
  await expectStatus(await look({ token }), 400);
  for (const wrong of [{ token, proof: 'x'.repeat(43) }, { token: 'x'.repeat(43), proof }]) assert.ok(!(await (await look(wrong)).text()).includes(email));
  await pool.query("UPDATE company_invitations SET status='revoked' WHERE company_id=$1", [companyId]);
  await expectStatus(await look({ token, proof }), 410);
});
