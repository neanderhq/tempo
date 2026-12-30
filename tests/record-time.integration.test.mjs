import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { call, company, dbTotals, entry, entryCsv, expectStatus, exportText, origin, person, pool, project, trackCompany } from './support/fixtures.mjs';

// Time that is only recorded: it starts without a project, gets one later, counts everywhere until then, and keeps its week from being submitted.
const timerRoute = await import('../app/api/timer/route.ts');
const entryRoute = await import('../app/api/time-entries/route.ts');
const timesheetRoute = await import('../app/api/timesheets/route.ts');
const reportRoute = await import('../app/api/reports/route.ts');
const exportRoute = await import('../app/api/exports/route.ts');
const backupRoute = await import('../app/api/backups/route.ts');
const { weekStartForDate } = await import('../app/lib/timesheet-calendar.ts');

const timer = (actor, body) => call(timerRoute.POST, actor, '/api/timer', { body });
const running = async (actor) => expectStatus(await call(timerRoute.GET, actor, '/api/timer', { method: 'GET' }), 200);
const record = async (actor, status = 201, more = {}) => expectStatus(await timer(actor, { quick: true, clientRequestId: randomUUID(), ...more }), status);
const stop = async (actor, more = {}, status = 200) => expectStatus(await timer(actor, { action: 'stop', stopRequestId: randomUUID(), ...more }), status);
const patch = (actor, body) => call(entryRoute.PATCH, actor, '/api/time-entries', { method: 'PATCH', body });
const week = async (actor, start, memberId = actor.id) => expectStatus(await call(timesheetRoute.GET, actor, `/api/timesheets?weekStartDate=${start}&memberId=${memberId}`, { method: 'GET' }), 200);
const act = (actor, body) => call(timesheetRoute.POST, actor, '/api/timesheets', { body });
const task = async (companyId, projectId, billable) => (await pool.query("INSERT INTO tasks (company_id, project_id, name, billable) VALUES ($1,$2,'Design',$3) RETURNING id", [companyId, projectId, billable])).rows[0].id;
/** Recorded from one moment to the other, both in the past. */
async function recorded(actor, from, to) {
  const { id } = await record(actor);
  await pool.query('UPDATE timers SET started_at=$2 WHERE id=$1', [id, from]);
  return (await stop(actor, { timerId: id, endedAt: to })).entries.sort((a, b) => a.workDate.localeCompare(b.workDate));
}

test('one press records for every role, and pressing again anywhere never starts a second timer', async () => {
  const companyId = await company();
  for (const role of ['member', 'manager', 'admin']) {
    const who = await person(companyId, role);
    const answers = await Promise.all(Array.from({ length: 5 }, () => timer(who, { quick: true, clientRequestId: randomUUID() })));
    const bodies = await Promise.all(answers.map(async (answer) => { assert.ok([200, 201].includes(answer.status)); return answer.json(); }));
    assert.equal(new Set(bodies.map((body) => body.id)).size, 1);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM timers WHERE member_id=$1', [who.id])).rows[0].n, 1);
    const now = await running(who);
    assert.deepEqual([now.id, now.projectId, now.project, now.client, now.task], [bodies[0].id, null, null, null, null]);
    await pool.query("UPDATE timers SET started_at=now() - interval '12 minutes' WHERE id=$1", [now.id]);
    // The answer to the first stop was lost: the same one again returns the same time.
    const stopRequestId = randomUUID(), first = await stop(who, { timerId: now.id, stopRequestId }), again = await stop(who, { timerId: now.id, stopRequestId });
    assert.deepEqual(again.entries.map((item) => item.id).sort(), first.entries.map((item) => item.id).sort());
    assert.ok(first.entries.every((item) => item.projectId === null && item.billable === false));
    assert.equal(first.entries.reduce((sum, item) => sum + item.seconds, 0) >= 720, true);
    assert.equal(await running(who), null);
  }
});

test('only a quick recording may leave the project out', async () => {
  const companyId = await company(), who = await person(companyId, 'member'), target = await project(companyId, [who.id]), taskId = await task(companyId, target.id, true);
  await expectStatus(await timer(who, { clientRequestId: randomUUID() }), 400);
  await expectStatus(await timer(who, { quick: 'yes', clientRequestId: randomUUID() }), 400);
  await expectStatus(await timer(who, { quick: true }), 400);
  await record(who, 400, { projectId: target.id });
  await record(who, 400, { taskId });
  await expectStatus(await call(entryRoute.POST, who, '/api/time-entries', { body: { quick: true, workDate: '2026-10-06', duration: '1:00' } }), 400);
  // The database itself keeps a task or billable time from standing without a project.
  await assert.rejects(pool.query("INSERT INTO time_entries (company_id, member_id, work_date, seconds, billable, created_by, source) VALUES ($1,$2,'2026-10-06',60,true,$2,'timer')", [companyId, who.id]), /time_entries_without_project_check/);
  await assert.rejects(pool.query("INSERT INTO timers (company_id, member_id, task_id, started_at, client_request_id) VALUES ($1,$2,$3,now(),'x')", [companyId, who.id, taskId]), /timers_without_project_check/);
});

test('project, task and note are added while the time runs on', async () => {
  const companyId = await company(), who = await person(companyId, 'member'), other = await person(companyId, 'member');
  const mine = await project(companyId, [who.id]), foreign = await project(companyId, [other.id]), quiet = await task(companyId, mine.id, false), { id } = await record(who);
  const { rows: [before] } = await pool.query("UPDATE timers SET started_at=date_trunc('second', now()) - interval '1 hour' WHERE id=$1 RETURNING started_at", [id]);
  const update = (actor, body, status) => timer(actor, { action: 'update', timerId: id, ...body }).then((answer) => expectStatus(answer, status));
  await update(who, { taskId: quiet }, 400);
  await update(who, { projectId: foreign.id }, 403);
  await update(who, { projectId: mine.id, taskId: randomUUID() }, 400);
  await update(other, { projectId: foreign.id }, 404);
  await pool.query('UPDATE projects SET archived_at=now() WHERE id=$1', [mine.id]);
  await update(who, { projectId: mine.id }, 409);
  await pool.query('UPDATE projects SET archived_at=NULL WHERE id=$1', [mine.id]);
  await update(who, { notes: ' First a note ' }, 200);
  const now = await update(who, { projectId: mine.id, taskId: quiet }, 200);
  assert.deepEqual([now.projectId, now.taskId, now.notes, new Date(now.startedAt).getTime()], [mine.id, quiet, 'First a note', before.started_at.getTime()]);
  const { entries } = await stop(who, { timerId: id });
  assert.ok(entries.every((item) => item.projectId === mine.id && item.taskId === quiet && item.notes === 'First a note' && !item.billable));
  await update(who, { projectId: mine.id }, 409);
});

test('time without a project counts in the week, the report and the file, and only for the people who see it today', async () => {
  const companyId = await company(), admin = await person(companyId, 'admin'), manager = await person(companyId, 'manager'), stranger = await person(companyId, 'manager'), who = await person(companyId, 'member', { managerId: manager.id }), colleague = await person(companyId, 'member');
  const target = await project(companyId, [who.id]);
  await entry(who, target.id, '2026-10-06', 3600);
  await recorded(who, '2026-10-06T13:00:00Z', '2026-10-06T13:20:00Z');
  const totals = await dbTotals(companyId, '2026-10-01', '2026-10-31');
  assert.deepEqual([totals.seconds, totals.billable], [4800, 3600]);
  const own = await week(who, '2026-10-05');
  assert.deepEqual([own.entries.length, own.totals.totalSeconds, own.totals.billableSeconds], [2, 4800, 3600]);
  assert.deepEqual((await week(manager, '2026-10-05', who.id)).entries.filter((item) => !item.projectId).map((item) => [item.project, item.seconds]), [[null, 1200]]);
  await expectStatus(await call(timesheetRoute.GET, stranger, `/api/timesheets?weekStartDate=2026-10-05&memberId=${who.id}`, { method: 'GET' }), 403);
  const report = async (actor) => expectStatus(await call(reportRoute.GET, actor, '/api/reports?from=2026-10-01&to=2026-10-31', { method: 'GET' }), 200);
  for (const actor of [admin, manager, who]) {
    const seen = await report(actor), sum = (rows) => rows.reduce((all, row) => all + Number(row.seconds), 0);
    assert.deepEqual([seen.totals.seconds, seen.totals.billableSeconds, sum(seen.byPerson), sum(seen.byProject), sum(seen.byClient), seen.withoutProject], [4800, 3600, 4800, 4800, 4800, 1200]);
    assert.deepEqual(seen.byProject.map((row) => row.name), [target.name, 'No project yet']);
    assert.equal(seen.totalsByGroup.projects, 1);
  }
  for (const actor of [stranger, colleague]) assert.deepEqual([(await report(actor)).totals.seconds, (await report(actor)).withoutProject], [0, 0]);
  const rows = entryCsv(await exportText(await call(exportRoute.GET, admin, '/api/exports?kind=entries&from=2026-10-01&to=2026-10-31', { method: 'GET' })));
  assert.deepEqual([rows.length, Number(rows.at(-1)[8]), Number(rows.at(-1)[13])], [4, 4800, 3600]);
  assert.ok(rows.some((row) => row[4] === 'No project yet' && row[6] === '' && row[8] === '1200'));
});

test('a week with such time is submitted only after every entry has its project, also after it was opened again', async () => {
  const companyId = await company(), admin = await person(companyId, 'admin'), who = await person(companyId, 'member'), target = await project(companyId, [who.id]);
  const [first] = await recorded(who, '2026-10-06T08:00:00Z', '2026-10-06T09:00:00Z'), [second] = await recorded(who, '2026-10-07T08:00:00Z', '2026-10-07T09:00:00Z');
  const refused = async (entries, action = 'submit') => { const body = await expectStatus(await act(who, { action, weekStartDate: '2026-10-05' }), 409); assert.deepEqual([body.code, body.entries], ['PROJECT_NEEDED', entries]); };
  await refused(2);
  assert.equal((await week(who, '2026-10-05')).timesheet.state, 'draft');
  const saved = await expectStatus(await patch(who, { id: first.id, expectedVersion: first.version, projectId: target.id }), 200);
  assert.deepEqual([saved.projectId, saved.billable], [target.id, true]);
  await refused(1);
  await expectStatus(await patch(who, { id: second.id, expectedVersion: second.version, billable: true }), 200).then((row) => assert.equal(row.billable, false));
  await expectStatus(await patch(who, { id: second.id, expectedVersion: second.version + 1, projectId: target.id }), 200);
  const sheet = await expectStatus(await act(who, { action: 'submit', weekStartDate: '2026-10-05' }), 200);
  const back = await expectStatus(await act(admin, { action: 'return', memberId: who.id, weekStartDate: '2026-10-05', expectedVersion: sheet.version, comment: 'Look again' }), 200);
  await recorded(who, '2026-10-08T08:00:00Z', '2026-10-08T08:30:00Z');
  await refused(1, 'resubmit');
  assert.equal(back.state, 'changes_requested');
});

test('a recording past midnight is two entries, and one choice can give both their project', async () => {
  const companyId = await company({ timezone: 'America/New_York' }), who = await person(companyId, 'member'), target = await project(companyId, [who.id]), taskId = await task(companyId, target.id, true);
  // Sunday to Monday: the two parts stand in two weeks. 1 November 2026 has 25 hours in New York.
  const [sunday, monday] = await recorded(who, '2026-10-05T03:30:00Z', '2026-10-05T05:00:00Z');
  assert.deepEqual([sunday.workDate, sunday.seconds, monday.workDate, monday.seconds], ['2026-10-04', 1800, '2026-10-05', 3600]);
  const seen = (await week(who, weekStartForDate('2026-10-04', 1))).entries[0];
  assert.deepEqual(seen.rest, [{ id: monday.id, workDate: '2026-10-05', seconds: 3600 }]);
  await expectStatus(await patch(who, { id: sunday.id, expectedVersion: 1, projectId: target.id, taskId, wholeRecording: true }), 200);
  const both = (await pool.query('SELECT project_id, task_id, billable, version, seconds FROM time_entries WHERE timer_id=$1 ORDER BY work_date', [sunday.timerId])).rows;
  assert.deepEqual(both, [1800, 3600].map((seconds) => ({ project_id: target.id, task_id: taskId, billable: true, version: 2, seconds })));
  const [saturday, clock] = await recorded(who, '2026-11-01T03:30:00Z', '2026-11-01T07:30:00Z');
  assert.deepEqual([saturday.seconds, clock.seconds], [1800, 12600]);
  // Without the wish for both, the other day waits. A part that has a project already is never changed.
  await expectStatus(await patch(who, { id: clock.id, expectedVersion: 1, projectId: target.id }), 200);
  assert.equal((await pool.query('SELECT project_id FROM time_entries WHERE id=$1', [saturday.id])).rows[0].project_id, null);
  const other = await project(companyId, [who.id]);
  await expectStatus(await patch(who, { id: saturday.id, expectedVersion: 1, projectId: other.id, wholeRecording: true }), 200);
  assert.equal((await pool.query('SELECT project_id FROM time_entries WHERE id=$1', [clock.id])).rows[0].project_id, target.id);
  // In spring the hour that does not exist is not counted either.
  const [night, morning] = await recorded(who, '2026-03-08T04:30:00Z', '2026-03-08T08:00:00Z');
  assert.deepEqual([night.workDate, night.seconds, morning.workDate, morning.seconds], ['2026-03-07', 1800, '2026-03-08', 10800]);
});

test('a recording longer than a day and one into a submitted week ask first', async () => {
  const companyId = await company(), who = await person(companyId, 'member'), target = await project(companyId, [who.id]), { id } = await record(who);
  await pool.query("UPDATE timers SET started_at=now() - interval '26 hours' WHERE id=$1", [id]);
  assert.ok((await stop(who, { timerId: id }, 409)).startedAt);
  await expectStatus(await timer(who, { action: 'discard', timerId: id, stopRequestId: randomUUID() }), 200);
  const today = new Date().toISOString().slice(0, 10), start = weekStartForDate(today, 1);
  await entry(who, target.id, start, 3600);
  await expectStatus(await act(who, { action: 'submit', weekStartDate: start }), 200);
  assert.equal((await record(who, 409)).code, 'SUBMITTED_WEEK_CONFIRMATION_REQUIRED');
  const again = await record(who, 201, { confirmWithdrawSubmitted: true });
  await pool.query("UPDATE timers SET started_at=now() - interval '2 seconds' WHERE id=$1", [again.id]);
  assert.equal((await stop(who, { timerId: again.id }, 409)).code, 'SUBMITTED_WEEK_CONFIRMATION_REQUIRED');
  await stop(who, { timerId: again.id, confirmWithdrawSubmitted: true });
  assert.equal((await pool.query('SELECT state FROM timesheets WHERE member_id=$1 AND week_start_date=$2', [who.id, start])).rows[0].state, 'draft');
});

test('stopping on two devices at once saves the time once', async () => {
  const companyId = await company(), who = await person(companyId, 'member'), { id } = await record(who);
  await pool.query("UPDATE timers SET started_at=now() - interval '10 minutes' WHERE id=$1", [id]);
  const answers = await Promise.all([1, 2].map(() => timer(who, { action: 'stop', timerId: id, stopRequestId: randomUUID() })));
  assert.deepEqual(answers.map((answer) => answer.status).sort(), [200, 409]);
  const { rows: [saved] } = await pool.query('SELECT sum(seconds)::int AS seconds FROM time_entries WHERE timer_id=$1', [id]);
  assert.ok(saved.seconds >= 600 && saved.seconds < 610);
});

test('a manager gives the time of their own people a project, and nobody else does', async () => {
  const companyId = await company(), manager = await person(companyId, 'manager'), stranger = await person(companyId, 'manager'), who = await person(companyId, 'member', { managerId: manager.id });
  const target = await project(companyId, [who.id]), foreign = await project(companyId, []), [item] = await recorded(who, '2026-10-06T08:00:00Z', '2026-10-06T09:00:00Z');
  await expectStatus(await patch(stranger, { id: item.id, expectedVersion: 1, projectId: target.id }), 403);
  await expectStatus(await patch(manager, { id: item.id, expectedVersion: 1, projectId: foreign.id }), 403);
  await expectStatus(await patch(manager, { id: item.id, expectedVersion: 1, projectId: target.id }), 200);
});

test('a backup brings running and saved time without a project back', async () => {
  const companyId = await company({ name: 'Loose time' }), admin = await person(companyId, 'admin');
  await recorded(admin, '2026-10-06T08:00:00Z', '2026-10-06T09:00:00Z');
  await record(admin);
  const backup = await expectStatus(await call(backupRoute.POST, admin, '/api/backups', { body: { action: 'create' }, headers: { origin } }), 200);
  const report = await expectStatus(await call(backupRoute.POST, admin, '/api/backups', { body: { backup } }), 201);
  trackCompany(report.restoredCompanyId);
  assert.deepEqual([report.ok, report.withoutProject.entries, report.withoutProject.seconds], [true, 1, 3600]);
  assert.equal((await dbTotals(report.restoredCompanyId, '2026-10-01', '2026-10-31')).seconds, 3600);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM timers WHERE company_id=$1 AND stopped_at IS NULL AND project_id IS NULL', [report.restoredCompanyId])).rows[0].n, 1);
});

test('somebody taken off the project while recording keeps the time, and cannot start new time there', async () => {
  const companyId = await company(), who = await person(companyId, 'member'), target = await project(companyId, [who.id]), { id } = await record(who);
  await expectStatus(await timer(who, { action: 'update', timerId: id, projectId: target.id }), 200);
  await pool.query("UPDATE timers SET started_at=now() - interval '2 hours' WHERE id=$1", [id]);
  await pool.query('DELETE FROM project_members WHERE project_id=$1 AND member_id=$2', [target.id, who.id]);
  const saved = await stop(who, { timerId: id });
  assert.equal(saved.offProject, true);
  assert.ok(saved.entries.every((item) => item.projectId === target.id && item.billable));
  assert.ok(saved.entries.reduce((sum, item) => sum + item.seconds, 0) >= 7200);
  await expectStatus(await timer(who, { projectId: target.id, clientRequestId: randomUUID() }), 403);
  const next = await record(who);
  await expectStatus(await timer(who, { action: 'update', timerId: next.id, projectId: target.id }), 403);
});

test('the projects used last are only this person\'s own', async () => {
  const projectsRoute = await import('../app/api/projects/route.ts');
  const companyId = await company(), who = await person(companyId, 'member'), other = await person(companyId, 'member'), [a, b, c] = [await project(companyId, [who.id]), await project(companyId, [who.id]), await project(companyId, [who.id, other.id])];
  await entry(who, a.id, '2026-10-05', 60); await entry(who, b.id, '2026-10-07', 60); await entry(other, c.id, '2026-10-08', 60);
  await recorded(who, '2026-10-06T08:00:00Z', '2026-10-06T09:00:00Z');
  assert.deepEqual(await expectStatus(await call(projectsRoute.GET, who, '/api/projects?lastUsed=true', { method: 'GET' }), 200), [b.id, a.id]);
});
