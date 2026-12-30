import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { call, company, entry, expectStatus, origin, person, pool, project, trackUser } from './support/fixtures.mjs';

// Situations in which somebody could not go on: a wrong time zone, a used-up invitation, a week sent back
// without a word, a forgotten timer and a company with only one admin.
const invitationRoute = await import('../app/api/invitations/route.ts');
const timesheetRoute = await import('../app/api/timesheets/route.ts');
const noticesRoute = await import('../app/api/timesheets/notices/route.ts');
const timerRoute = await import('../app/api/timer/route.ts');
const entryRoute = await import('../app/api/time-entries/route.ts');
const memberRoute = await import('../app/api/members/route.ts');
const auditRoute = await import('../app/api/audit/route.ts');
const authHttp = await import('../app/api/auth/[...all]/route.ts');
const { unseal } = await import('../app/lib/jobs.ts');

const invite = (actor, body) => call(invitationRoute.POST, actor, '/api/invitations', { body });
const week = (actor, body) => call(timesheetRoute.POST, actor, '/api/timesheets', { body });
const read = (route, actor, path) => call(route.GET, actor, path, { method: 'GET' });
const jobs = async (companyId, kind) => (await pool.query('SELECT * FROM delivery_jobs WHERE company_id=$1 AND kind=$2 ORDER BY created_at', [companyId, kind])).rows;
const address = () => `${randomUUID()}@tempo.test`;
const guest = (companyId) => ({ cookie: '', companyId });
const join = (companyId, email, link) => {
  const url = new URL(link);
  return call(authHttp.POST, guest(companyId), '/api/auth/sign-up/email', { headers: { origin }, body: { name: 'New teammate', email, password: randomUUID(), token: url.pathname.split('/').at(-1), proof: new URLSearchParams(url.hash.slice(1)).get('proof') } });
};
const totals = async (companyId) => (await pool.query('SELECT member_id, work_date::text, sum(seconds)::int AS seconds FROM time_entries WHERE company_id=$1 AND deleted_at IS NULL GROUP BY 1,2 ORDER BY 1,2', [companyId])).rows;

test('an invitation that ran out can be sent again, cancelled or replaced by a new one', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const email = address();
  const first = await expectStatus(await invite(admin, { email }), 201);
  await expectStatus(await invite(admin, { email }), 409);
  await pool.query("UPDATE company_invitations SET expires_at=now() - interval '1 day' WHERE id=$1", [first.invitation.id]);
  const second = await expectStatus(await invite(admin, { email: email.toUpperCase() }), 201);
  await pool.query("UPDATE company_invitations SET expires_at=now() - interval '1 day' WHERE id=$1", [second.invitation.id]);
  const third = await expectStatus(await invite(admin, { action: 'replace', invitationId: second.invitation.id }), 201);
  const [one, two, three] = (await jobs(companyId, 'invitation')).map((job) => unseal(job.payload).link);
  for (const old of [one, two]) await expectStatus(await join(companyId, email, old), 403);
  await expectStatus(await invite(admin, { action: 'cancel', invitationId: third.invitation.id }), 200);
  await expectStatus(await join(companyId, email, three), 403);
  await expectStatus(await invite(admin, { action: 'cancel', invitationId: third.invitation.id }), 409);
  const { rows } = await pool.query('SELECT status FROM delivery_jobs WHERE company_id=$1', [companyId]);
  assert.deepEqual(rows.map((row) => row.status), ['cancelled', 'cancelled', 'cancelled']);
  await expectStatus(await invite(admin, { email }), 201);
});

test('a private link works once, ends every earlier link and stays out of the audit log', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const member = await person(companyId, 'member');
  const manager = await person(companyId, 'manager');
  const stranger = await person(await company(), 'admin');
  const email = address();
  const { invitation } = await expectStatus(await invite(admin, { email }), 201);
  const link = (actor) => invite(actor, { action: 'link', invitationId: invitation.id });
  for (const [actor, status] of [[member, 403], [manager, 404], [stranger, 404]]) await expectStatus(await link(actor), status);
  const mailed = unseal((await jobs(companyId, 'invitation'))[0].payload).link;
  const answer = await link(admin);
  assert.equal(answer.headers.get('cache-control'), 'no-store');
  const first = (await expectStatus(answer, 200)).link;
  const second = (await expectStatus(await link(admin), 200)).link;
  for (const old of [mailed, first]) await expectStatus(await join(companyId, email, old), 403);
  await expectStatus(await join(companyId, address(), second), 403);
  const joined = await join(companyId, email, second);
  const { user } = await expectStatus(joined, 200);
  trackUser(user.id);
  await expectStatus(await join(companyId, email, second), 403);
  const token = new URL(second).pathname.split('/').at(-1), proof = second.split('proof=')[1];
  const stored = JSON.stringify([(await pool.query('SELECT * FROM audit_events WHERE company_id=$1', [companyId])).rows, (await pool.query('SELECT * FROM company_invitations WHERE company_id=$1', [companyId])).rows, (await pool.query('SELECT * FROM verification WHERE value=$1', [invitation.id])).rows]);
  for (const secret of [token, proof]) assert.ok(!stored.includes(secret));
  assert.match(JSON.stringify(await expectStatus(await read(auditRoute, admin, '/api/audit'), 200)), /Made a private link for/);
  const invitee = { companyId, cookie: joined.headers.get('set-cookie').split(';')[0] };
  await expectStatus(await invite(invitee, { action: 'accept', token }), 201);
  await expectStatus(await link(admin), 409);
});

test('a private link that ran out opens nothing', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const email = address();
  const { invitation } = await expectStatus(await invite(admin, { email }), 201);
  const { link } = await expectStatus(await invite(admin, { action: 'link', invitationId: invitation.id }), 200);
  await pool.query("UPDATE company_invitations SET expires_at=now() - interval '1 minute' WHERE id=$1", [invitation.id]);
  await pool.query("UPDATE verification SET expires_at=now() - interval '1 minute' WHERE value=$1", [invitation.id]);
  await expectStatus(await join(companyId, email, link), 403);
});

test('somebody who is already here is not invited, and a manager does not learn it', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const here = await person(companyId, 'member');
  assert.match((await expectStatus(await invite(admin, { email: here.email }), 409)).error, /already in your company/);
  const known = await expectStatus(await invite(manager, { email: here.email }), 202);
  const unknown = await expectStatus(await invite(manager, { email: address() }), 202);
  assert.deepEqual(known, unknown);
});

test('a wrongly saved time zone is refused from now on and no longer stops anybody', async () => {
  const companyId = await company({ timezone: 'Europe/Rome' });
  const admin = await person(companyId, 'admin');
  const worker = await person(companyId, 'member', { managerId: admin.id });
  const { id: projectId } = await project(companyId, [worker.id]);
  const change = (timezone) => call(memberRoute.PATCH, worker, '/api/members', { method: 'PATCH', body: { id: worker.id, timezone } });
  for (const wrong of ['Rome', 'Italy/Rome', 'nonsense', '   ']) await expectStatus(await change(wrong), 400);
  assert.equal((await expectStatus(await change(''), 200)).timezone, null);
  await pool.query("UPDATE members SET timezone='Italy/Rome' WHERE id=$1", [worker.id]);
  await expectStatus(await call(entryRoute.POST, worker, '/api/time-entries', { body: { projectId, workDate: '2026-11-04', seconds: 3600 } }), 201);
  const before = await totals(companyId);
  const running = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { projectId, clientRequestId: randomUUID() } }), 201);
  await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { action: 'discard', timerId: running.id, stopRequestId: randomUUID() } }), 200);
  await expectStatus(await change('Asia/Tokyo'), 200);
  assert.deepEqual(await totals(companyId), before);
});

test('a corrected time zone and an edited note never move timed work to another day', async () => {
  const companyId = await company();
  const worker = await person(companyId, 'member', { timezone: 'America/New_York' });
  const { id: projectId } = await project(companyId, [worker.id]);
  // 22:00 to 23:00 in New York is already the next day in Tokyo.
  const [row] = await expectStatus(await call(entryRoute.POST, worker, '/api/time-entries', { body: { projectId, workDate: '2026-11-04', startedAt: '2026-11-05T03:00:00Z', endedAt: '2026-11-05T04:00:00Z' } }), 201);
  await expectStatus(await call(memberRoute.PATCH, worker, '/api/members', { method: 'PATCH', body: { id: worker.id, timezone: 'Asia/Tokyo' } }), 200);
  const edited = await expectStatus(await call(entryRoute.PATCH, worker, '/api/time-entries', { method: 'PATCH', body: { id: row.id, expectedVersion: row.version, notes: 'Better words', startedAt: '2026-11-05T03:00:00Z', endedAt: '2026-11-05T04:00:00Z', workDate: '2026-11-09', seconds: 5 } }), 200);
  assert.deepEqual([edited.workDate, edited.seconds, edited.notes], ['2026-11-04', 3600, 'Better words']);
});

test('a week that is sent back or opened again reaches the person with the reason, also when it is an old one', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const worker = await person(companyId, 'member', { managerId: manager.id });
  const { id: projectId } = await project(companyId, [worker.id]);
  const weekStartDate = '2026-10-05';
  await entry(worker, projectId, '2026-10-06', 7200);
  const notices = async (actor = worker) => expectStatus(await read(noticesRoute, actor, '/api/timesheets/notices'), 200);
  assert.deepEqual(await notices(), []);
  let sheet = await expectStatus(await week(worker, { action: 'submit', weekStartDate }), 200);
  const opened = await expectStatus(await read(timesheetRoute, manager, `/api/timesheets?memberId=${worker.id}&weekStartDate=${weekStartDate}`), 200);
  assert.deepEqual(opened.snapshot.entries.map((item) => [item.workDate, item.seconds, item.notes]), [['2026-10-06', 7200, 'seeded']]);
  assert.equal(opened.history[0].comment, 'submitted');
  sheet = await expectStatus(await week(manager, { action: 'return', memberId: worker.id, weekStartDate, expectedVersion: sheet.version, comment: 'Tuesday is missing the client call' }), 200);
  let [notice] = await notices();
  assert.deepEqual([notice.kind, notice.weekStartDate, notice.reason, notice.by], ['returned', weekStartDate, 'Tuesday is missing the client call', 'manager person']);
  const [mail] = await jobs(companyId, 'week_returned');
  const payload = unseal(mail.payload);
  assert.equal(payload.to, worker.email);
  assert.match(payload.text, /Tuesday is missing the client call/);
  assert.equal(payload.link, `${origin}/?week=${weekStartDate}`);
  assert.deepEqual(await notices(manager), []);
  sheet = await expectStatus(await week(worker, { action: 'resubmit', weekStartDate }), 200);
  assert.deepEqual(await notices(), []);
  sheet = await expectStatus(await week(manager, { action: 'approve', memberId: worker.id, weekStartDate, expectedVersion: sheet.version }), 200);
  assert.equal((await notices())[0].kind, 'approved');
  await expectStatus(await week(admin, { action: 'reopen', memberId: worker.id, weekStartDate, expectedVersion: sheet.version, reason: 'Wrong project' }), 200);
  [notice] = await notices();
  assert.deepEqual([notice.kind, notice.reason], ['reopened', 'Wrong project']);
  assert.match(unseal((await jobs(companyId, 'week_reopened'))[0].payload).text, /Wrong project/);
});

test('only an admin whom nobody else can review approves their own week, and the history says so', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const { id: projectId } = await project(companyId, [admin.id]);
  const start = async (weekStartDate) => { await entry(admin, projectId, weekStartDate, 3600); return expectStatus(await week(admin, { action: 'submit', weekStartDate }), 200); };
  const approve = (sheet) => week(admin, { action: 'approve', memberId: admin.id, weekStartDate: sheet.weekStartDate, expectedVersion: sheet.version });
  const mayApprove = async (sheet) => (await expectStatus(await read(timesheetRoute, admin, `/api/timesheets?weekStartDate=${sheet.weekStartDate}`), 200)).ownApproval;
  const one = await start('2026-10-05');
  assert.equal(await mayApprove(one), true);
  await expectStatus(await approve(one), 200);
  const { history } = await expectStatus(await read(timesheetRoute, admin, '/api/timesheets?weekStartDate=2026-10-05'), 200);
  assert.equal(history[0].comment, 'approved own week, no other reviewer');
  assert.match(JSON.stringify(await expectStatus(await read(auditRoute, admin, '/api/audit'), 200)), /Approved their own week, no other reviewer/);

  // A manager of this admin, a stand-in who may review, and a second admin each end the exception.
  const two = await start('2026-10-12');
  const manager = await person(companyId, 'manager');
  await pool.query('UPDATE members SET manager_id=$1 WHERE id=$2', [manager.id, admin.id]);
  await expectStatus(await approve(two), 403);
  assert.equal(await mayApprove(two), false);
  await pool.query('UPDATE members SET manager_id=NULL WHERE id=$1', [admin.id]);
  await pool.query('UPDATE companies SET fallback_approver_id=$1 WHERE id=$2', [manager.id, companyId]);
  await expectStatus(await approve(two), 403);
  await pool.query('UPDATE companies SET fallback_approver_id=NULL WHERE id=$1', [companyId]);
  const second = await person(companyId, 'admin');
  await expectStatus(await approve(two), 403);
  await pool.query('UPDATE members SET active=false, deactivated_at=now() WHERE id=$1', [second.id]);
  await expectStatus(await approve(two), 200);
  const member = await person(companyId, 'member');
  await entry(member, projectId, '2026-10-12', 60);
  const theirs = await expectStatus(await week(member, { action: 'submit', weekStartDate: '2026-10-12' }), 200);
  await expectStatus(await week(member, { action: 'approve', memberId: member.id, weekStartDate: '2026-10-12', expectedVersion: theirs.version }), 403);
});

test('a forgotten timer is saved with the end its owner names, never by itself and never into a closed week', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const worker = await person(companyId, 'member', { managerId: admin.id });
  const { id: projectId } = await project(companyId, [worker.id]);
  const started = new Date(Date.now() - 50 * 3_600_000);
  const begin = async () => { const timer = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { projectId, clientRequestId: randomUUID() } }), 201); await pool.query('UPDATE timers SET started_at=$1 WHERE id=$2', [started, timer.id]); return timer; };
  const stop = (endedAt) => call(timerRoute.POST, worker, '/api/timer', { body: { action: 'stop', stopRequestId: randomUUID(), ...(endedAt ? { endedAt } : {}) } });
  const timer = await begin();
  await expectStatus(await stop(), 409);
  assert.deepEqual(await totals(companyId), []);
  await pool.query("UPDATE companies SET cutoff_lock_date=current_date WHERE id=$1", [companyId]);
  const end = new Date(started.getTime() + 90 * 60_000).toISOString();
  assert.equal((await stop(end)).status, 409);
  assert.deepEqual(await totals(companyId), []);
  await pool.query('UPDATE companies SET cutoff_lock_date=NULL WHERE id=$1', [companyId]);
  await expectStatus(await stop(end), 200);
  assert.equal((await totals(companyId)).reduce((sum, row) => sum + row.seconds, 0), 5400);
  assert.equal((await pool.query('SELECT stopped_at IS NOT NULL AS done FROM timers WHERE id=$1', [timer.id])).rows[0].done, true);
});

