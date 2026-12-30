import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { sql } from 'drizzle-orm';
import { call, company, db, dbTotals, entry, entryCsv, expectStatus, exportText, person, pool, project } from './support/fixtures.mjs';

// Route-level checks for review defects D2-D14, run against the real handlers and the isolated test database.
// scripts/run-tests.mjs loads tests/support/resolve-app.mjs so the app's bundler-style imports resolve.
const { companies, timeEntries } = await import('../app/db/schema.ts');
const { handleRouteError } = await import('../app/lib/api.ts');
const timesheetRoute = await import('../app/api/timesheets/route.ts');
const reviewRoute = await import('../app/api/review/route.ts');
const timerRoute = await import('../app/api/timer/route.ts');
const entryRoute = await import('../app/api/time-entries/route.ts');
const importRoute = await import('../app/api/imports/route.ts');
const companyRoute = await import('../app/api/company/route.ts');
const memberRoute = await import('../app/api/members/route.ts');
const projectRoute = await import('../app/api/projects/route.ts');
const exportRoute = await import('../app/api/exports/route.ts');
const reportRoute = await import('../app/api/reports/route.ts');
const meRoute = await import('../app/api/me/route.ts');

const getSheet = (viewer, memberId, week) => call(timesheetRoute.GET, viewer, `/api/timesheets?memberId=${memberId}&weekStartDate=${week}`, { method: 'GET' });
const transition = (actor, body) => call(timesheetRoute.POST, actor, '/api/timesheets', { body });
const queue = async (actor, query = 'state=submitted') => expectStatus(await call(reviewRoute.GET, actor, `/api/review?${query}`, { method: 'GET' }), 200);

test('T9 users can edit only their own trimmed display name and live views use it without changing saved snapshots', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const other = await person(companyId, 'member');
  const { id: projectId } = await project(companyId, [admin.id]);
  await entry(admin, projectId, '2026-11-03', 3600);
  await expectStatus(await transition(admin, { action: 'submit', weekStartDate: '2026-11-02' }), 200);
  const before = await pool.query('SELECT count(*)::int AS n FROM timesheet_revisions WHERE company_id=$1', [companyId]);
  assert.equal((await expectStatus(await call(meRoute.PATCH, admin, '/api/me', { body: { name: '  Ibrahim Abdelrahman  ', id: other.id } }), 200)).name, 'Ibrahim Abdelrahman');
  assert.equal((await expectStatus(await call(meRoute.GET, admin, '/api/me', { method: 'GET' }), 200)).session.user.name, 'Ibrahim Abdelrahman');
  const reports = await expectStatus(await call(reportRoute.GET, admin, '/api/reports?from=2026-11-03&to=2026-11-03', { method: 'GET' }), 200);
  assert.ok(reports.byPerson.some((row) => row.name === 'Ibrahim Abdelrahman'));
  const people = await expectStatus(await call(memberRoute.GET, admin, '/api/members?page=1&pageSize=100', { method: 'GET' }), 200);
  assert.ok(people.items.some((row) => row.id === admin.id && row.name === 'Ibrahim Abdelrahman'));
  const reviews = await queue(admin, 'state=submitted');
  assert.ok(reviews.items.some((row) => row.member.id === admin.id && row.person.name === 'Ibrahim Abdelrahman'));
  const csv = entryCsv(await exportText(await call(exportRoute.GET, admin, '/api/exports?kind=entries&from=2026-11-03&to=2026-11-03', { method: 'GET' })));
  assert.ok(csv.some((row) => row[1] === 'Ibrahim Abdelrahman'));
  assert.equal(before.rows[0].n, (await pool.query('SELECT count(*)::int AS n FROM timesheet_revisions WHERE company_id=$1', [companyId])).rows[0].n);
  assert.equal((await pool.query('SELECT name FROM "user" WHERE id=$1', [other.userId])).rows[0].name, 'member person');
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE company_id=$1 AND actor_id=$2 AND action='member_name_updated' AND details->>'name'='Ibrahim Abdelrahman'", [companyId, admin.id])).rows[0].n, 1);
  const crossOrigin = await call(meRoute.PATCH, admin, '/api/me', { body: { name: 'forbidden' }, headers: { origin: 'https://attacker.example' } });
  assert.equal(crossOrigin.status, 403);
  assert.equal((await pool.query('SELECT name FROM "user" WHERE id=$1', [admin.userId])).rows[0].name, 'Ibrahim Abdelrahman');
  for (const name of ['', ' '.repeat(3), 'x'.repeat(121)]) await expectStatus(await call(meRoute.PATCH, admin, '/api/me', { body: { name } }), 400);
});

test('D2 the fallback approver opens, queues and approves timesheets once the assigned manager is inactive', async () => {
  const companyId = await company();
  await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const fallback = await person(companyId, 'manager');
  const otherManager = await person(companyId, 'manager');
  const worker = await person(companyId, 'member', { managerId: manager.id });
  await pool.query('UPDATE companies SET fallback_approver_id=$2 WHERE id=$1', [companyId, fallback.id]);
  const { id: projectId } = await project(companyId, [worker.id]);
  await entry(worker, projectId, '2026-11-03', 3600);
  const week = '2026-11-02';
  const submitted = await expectStatus(await transition(worker, { action: 'submit', weekStartDate: week }), 200);

  // While the assigned manager is active, the fallback approver is not this person's reviewer.
  await expectStatus(await getSheet(fallback, worker.id, week), 403);
  assert.equal((await queue(fallback)).items.some((item) => item.timesheet.id === submitted.id), false);
  assert.equal((await queue(manager)).items.some((item) => item.timesheet.id === submitted.id), true);

  await pool.query('UPDATE members SET active=false WHERE id=$1', [manager.id]);
  const opened = await expectStatus(await getSheet(fallback, worker.id, week), 200);
  assert.equal(opened.timesheet.id, submitted.id);
  const fallbackQueue = await queue(fallback);
  assert.deepEqual(fallbackQueue.items.map((item) => item.timesheet.id), [submitted.id]);
  assert.equal(fallbackQueue.total, 1);
  assert.equal((await queue(otherManager)).items.some((item) => item.timesheet.id === submitted.id), false);
  await expectStatus(await getSheet(otherManager, worker.id, week), 403);
  await expectStatus(await transition(otherManager, { action: 'approve', memberId: worker.id, weekStartDate: week, expectedVersion: submitted.version }), 403);

  const approved = await expectStatus(await transition(fallback, { action: 'approve', memberId: worker.id, weekStartDate: week, expectedVersion: submitted.version }), 200);
  assert.equal(approved.state, 'approved');
  assert.equal(approved.reviewerId, fallback.id);
});

test('D3 discarding a timer stops it without creating entries and records an audit event', async () => {
  const companyId = await company();
  const worker = await person(companyId, 'member');
  const { id: projectId } = await project(companyId, [worker.id]);
  const started = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { projectId, clientRequestId: randomUUID() } }), 201);
  const stopRequestId = randomUUID();
  const discarded = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { action: 'discard', timerId: started.id, stopRequestId } }), 200);
  assert.equal(discarded.timer.id, started.id);
  assert.ok(discarded.timer.stoppedAt);
  assert.equal(discarded.timer.discardedAt, discarded.timer.stoppedAt);
  assert.deepEqual(discarded.entries, []);
  // A retried discard returns the original result.
  const retried = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { action: 'discard', timerId: started.id, stopRequestId } }), 200);
  assert.equal(retried.timer.id, started.id);
  const saveAfterDiscard = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: {
    action: 'stop', timerId: started.id, stopRequestId,
  } }), 409);
  assert.deepEqual(saveAfterDiscard, { error: 'This timer was discarded without saving time.' });
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM time_entries WHERE company_id=$1 AND timer_id=$2', [companyId, started.id])).rows[0].n, 0);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE company_id=$1 AND action='timer_discarded' AND subject=$2", [companyId, started.id])).rows[0].n, 1);
  assert.equal(await expectStatus(await call(timerRoute.GET, worker, '/api/timer', { method: 'GET' }), 200), null);
  const replacement = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { projectId, clientRequestId: randomUUID() } }), 201);
  await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: {
    action: 'discard', timerId: started.id, stopRequestId: randomUUID(),
  } }), 409);
  await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: {
    action: 'stop', timerId: started.id, stopRequestId: randomUUID(), confirmWithdrawSubmitted: true,
  } }), 409);
  const running = await expectStatus(await call(timerRoute.GET, worker, '/api/timer', { method: 'GET' }), 200);
  assert.equal(running.id, replacement.id);
  assert.equal(running.stoppedAt, null);
});

test('timer stops wait for pending changes: lost access is refused, an archived project still keeps the measured time', async (t) => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const demote = "UPDATE members SET role='member' WHERE company_id=$1 AND id=$2";
  const cases = [
    ['assignment removed', 'DELETE FROM project_members WHERE company_id=$1 AND project_id=$2', 403],
    ['project archived', 'UPDATE projects SET archived_at=now() WHERE company_id=$1 AND id=$2', 200],
    ['task archived', 'UPDATE tasks SET archived_at=now() WHERE company_id=$1 AND project_id=$2', 200],
    ['admin demoted', demote, 403, 'admin'],
    ['manager demoted', demote, 403, 'manager'],
    ['member deactivated', 'UPDATE members SET active=false WHERE company_id=$1 AND id=$2', 403, 'member', true],
  ];
  for (const [name, changeTarget, status, role = 'member', deactivatesMember = false] of cases) {
    await t.test(name, async () => {
      const worker = await person(companyId, role);
      const { id: projectId } = await project(companyId, [role === 'member' ? worker.id : admin.id]);
      const { rows: [task] } = await pool.query("INSERT INTO tasks (company_id, project_id, name, billable) VALUES ($1,$2,'Timer task',true) RETURNING id", [companyId, projectId]);
      const started = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { projectId, taskId: task.id, clientRequestId: randomUUID() } }), 201);
      const { rows: [timer] } = await pool.query("UPDATE timers SET started_at=date_trunc('second', now() - interval '1 minute') WHERE id=$1 RETURNING started_at", [started.id]);

      const stopRequestId = randomUUID();
      const endedAt = new Date(timer.started_at.getTime() + 30_000).toISOString();
      const client = await pool.connect();
      let stop;
      let waiting = false;
      try {
        await client.query('BEGIN');
        const targetId = role === 'member' && !deactivatesMember ? projectId : worker.id;
        const changed = await client.query(changeTarget, [companyId, targetId]);
        assert.equal(changed.rowCount, 1);

        stop = call(timerRoute.POST, worker, '/api/timer', { body: { action: 'stop', stopRequestId, endedAt } });
        let settled = false;
        const markSettled = () => { settled = true; };
        void stop.then(markSettled, markSettled);
        const deadline = Date.now() + 10_000;
        // Observe the stop waiting for this transaction before allowing the change to commit.
        while (!settled && Date.now() < deadline) {
          const { rows: [lock] } = await client.query(`
            SELECT EXISTS (
              SELECT 1 FROM pg_locks
              WHERE NOT granted AND pid IS NOT NULL AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
            ) AS waiting
          `);
          waiting = lock.waiting;
          if (waiting) break;
          await delay(10);
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }

      const response = await stop;
      assert.ok(waiting, 'stop must wait for the pending change to commit');
      await expectStatus(response, status);
      if (status === 200) {
        assert.equal((await pool.query('SELECT sum(seconds)::int AS n FROM time_entries WHERE company_id=$1 AND timer_id=$2', [companyId, started.id])).rows[0].n, 30);
        return;
      }
      assert.equal((await pool.query('SELECT stopped_at FROM timers WHERE company_id=$1 AND id=$2', [companyId, started.id])).rows[0].stopped_at, null);
      assert.equal((await pool.query('SELECT count(*)::int AS n FROM time_entries WHERE company_id=$1 AND timer_id=$2', [companyId, started.id])).rows[0].n, 0);

      // Discard through the route requires an active company membership.
      if (deactivatesMember) return;
      const discarded = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { action: 'discard', timerId: started.id, stopRequestId } }), 200);
      assert.equal(discarded.timer.id, started.id);
      assert.ok(discarded.timer.discardedAt);
      assert.deepEqual(discarded.entries, []);
    });
  }
});

test('a timer still saves once when a concurrent project edit retains its member', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const worker = await person(companyId, 'member');
  const removed = await person(companyId, 'member');
  const { id: projectId } = await project(companyId, [worker.id, removed.id]);
  const started = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', {
    body: { projectId, clientRequestId: randomUUID() },
  }), 201);
  const { rows: [timer] } = await pool.query("UPDATE timers SET started_at=date_trunc('second',now()-interval '1 minute') WHERE id=$1 RETURNING started_at", [started.id]);
  const body = { action: 'stop', stopRequestId: randomUUID(), endedAt: new Date(timer.started_at.getTime() + 30_000).toISOString() };
  const stopTimer = () => call(timerRoute.POST, worker, '/api/timer', { body });
  const blocker = await pool.connect();
  let edit, stop;
  try {
    const { rows: [{ pid }] } = await blocker.query('SELECT pg_backend_pid() AS pid');
    async function blockedBy(process, query) {
      for (let attempt = 0; attempt < 200; attempt++) {
        const waiting = await pool.query(`SELECT pid FROM pg_stat_activity WHERE datname=current_database()
          AND query ILIKE $1 AND $2=ANY(pg_blocking_pids(pid))`, [query, process]);
        if (waiting.rowCount) return waiting.rows[0].pid;
        await delay(20);
      }
      assert.fail('The overlapping requests did not acquire their expected row locks');
    }
    await blocker.query('BEGIN');
    await blocker.query('SELECT member_id FROM project_members WHERE project_id=$1 AND member_id=$2 FOR UPDATE', [projectId, removed.id]);
    edit = call(projectRoute.PATCH, admin, '/api/projects', { method: 'PATCH', body: { id: projectId, memberIds: [worker.id] } });
    const editor = await blockedBy(pid, '%delete from "project_members"%');
    stop = stopTimer();
    await blockedBy(editor, '%from "projects"%for share%');
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
    await Promise.all([edit, stop]);
  }
  await expectStatus(await edit, 200);
  const result = await expectStatus(await stop, 200);
  const retried = await expectStatus(await stopTimer(), 200);
  assert.deepEqual(retried.entries.map(entry => entry.id), result.entries.map(entry => entry.id));
  assert.equal((await pool.query('SELECT id FROM time_entries WHERE timer_id=$1', [started.id])).rowCount, 1);
});

test('D3 a timer running for more than 24 hours returns 409 with startedAt; a capped end time saves exactly 24 hours', async () => {
  const companyId = await company();
  const worker = await person(companyId, 'member');
  const { id: projectId } = await project(companyId, [worker.id]);
  const timer = (await pool.query("INSERT INTO timers (company_id, member_id, project_id, started_at, client_request_id) VALUES ($1,$2,$3,date_trunc('second', now() - interval '30 hours'),$4) RETURNING id, started_at", [companyId, worker.id, projectId, randomUUID()])).rows[0];
  const stopRequestId = randomUUID();
  const overdue = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { action: 'stop', stopRequestId } }), 409);
  assert.equal(overdue.startedAt, timer.started_at.toISOString());
  assert.equal((await pool.query('SELECT stopped_at FROM timers WHERE id=$1', [timer.id])).rows[0].stopped_at, null);
  const endedAt = new Date(timer.started_at.getTime() + 86_400_000).toISOString();
  const stopped = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { action: 'stop', stopRequestId, endedAt } }), 200);
  assert.equal(stopped.timer.stoppedAt, endedAt);
  assert.equal(stopped.entries.reduce((sum, row) => sum + row.seconds, 0), 86_400);
});

test('D4 a stop time in the future or not after the start returns 400 and leaves the timer running', async () => {
  const companyId = await company();
  const worker = await person(companyId, 'member');
  const { id: projectId } = await project(companyId, [worker.id]);
  const timer = (await pool.query("INSERT INTO timers (company_id, member_id, project_id, started_at, client_request_id) VALUES ($1,$2,$3,date_trunc('second', now() - interval '1 hour'),$4) RETURNING id, started_at", [companyId, worker.id, projectId, randomUUID()])).rows[0];
  const startedAt = timer.started_at.getTime();
  for (const endedAt of [new Date(Date.now() + 5 * 60_000).toISOString(), new Date(startedAt).toISOString(), new Date(startedAt - 1000).toISOString(), 'not-a-date']) {
    await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { action: 'stop', stopRequestId: randomUUID(), endedAt } }), 400);
    assert.equal((await pool.query('SELECT stopped_at FROM timers WHERE id=$1', [timer.id])).rows[0].stopped_at, null, endedAt);
  }
  const stopped = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { action: 'stop', stopRequestId: randomUUID(), endedAt: new Date(startedAt + 30 * 60_000).toISOString() } }), 200);
  assert.equal(stopped.entries.reduce((sum, row) => sum + row.seconds, 0), 1800);
});

test('D5 imported time invalidates a submitted week, and an approved week refuses imported rows', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const worker = await person(companyId, 'member');
  const target = await project(companyId, [worker.id]);
  await entry(worker, target.id, '2026-11-03', 3600);
  const submitted = await expectStatus(await transition(worker, { action: 'submit', weekStartDate: '2026-11-02' }), 200);
  const importTime = async (date) => expectStatus(await call(importRoute.POST, admin, '/api/imports', { body: { kind: 'time', dryRun: false, idempotencyKey: randomUUID(), csv: `email,date,client,project,seconds,notes\n${worker.email},${date},Client,${target.name},1800,Imported` } }), 200);
  const applied = await importTime('2026-11-04');
  assert.equal(applied.applied, 1);
  assert.deepEqual(applied.errors, []);
  const { rows: [sheet] } = await pool.query('SELECT state, revision, version FROM timesheets WHERE id=$1', [submitted.id]);
  assert.deepEqual(sheet, { state: 'draft', revision: submitted.revision + 1, version: submitted.version + 1 });
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE company_id=$1 AND action='invalidate' AND subject=$2", [companyId, submitted.id])).rows[0].n, 1);

  await entry(worker, target.id, '2026-11-10', 2400, { billable: false });
  await entry(worker, target.id, '2026-11-11', 1200);
  const next = await expectStatus(await transition(worker, { action: 'submit', weekStartDate: '2026-11-09' }), 200);
  await expectStatus(await transition(admin, { action: 'approve', memberId: worker.id, weekStartDate: '2026-11-09', expectedVersion: next.version }), 200);
  const refused = await importTime('2026-11-12');
  assert.equal(refused.applied, 0);
  assert.deepEqual(refused.errors, [{ row: 2, error: 'This week is approved, so nothing in it can change. Ask an admin to open it again.' }]);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM time_entries WHERE company_id=$1 AND work_date='2026-11-12'", [companyId])).rows[0].n, 0);

  // The approved export TOTAL row equals the database sums for the approved week.
  const lines = (await exportText(await call(exportRoute.GET, admin, '/api/exports?kind=approved', { method: 'GET' }))).split('\r\n').filter(Boolean);
  const totals = await dbTotals(companyId, '2026-11-09', '2026-11-15', [worker.id]);
  assert.equal(lines.at(-1), `"TOTAL","","","","","","","${totals.seconds}","${totals.billable}"`);
  assert.deepEqual([totals.seconds, totals.billable], [3600, 1200]);
});

test('D6 changing the company week start returns 409 once any timesheet is not draft', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const worker = await person(companyId, 'member');
  await expectStatus(await getSheet(worker, worker.id, '2026-11-02'), 200);
  assert.equal((await expectStatus(await call(companyRoute.PATCH, admin, '/api/company', { method: 'PATCH', body: { weekStart: 0 } }), 200)).weekStart, 0);
  await expectStatus(await transition(worker, { action: 'submit', workDate: '2026-11-03' }), 200);
  await expectStatus(await call(companyRoute.PATCH, admin, '/api/company', { method: 'PATCH', body: { weekStart: 2 } }), 409);
  assert.equal((await pool.query('SELECT week_start FROM companies WHERE id=$1', [companyId])).rows[0].week_start, 0);
  // Other settings, and an unchanged week start, still save.
  assert.equal((await expectStatus(await call(companyRoute.PATCH, admin, '/api/company', { method: 'PATCH', body: { weekStart: 0, name: 'Renamed' } }), 200)).name, 'Renamed');
});

test('D7 approve, return, reopen and entry edits and deletes require expectedVersion', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const worker = await person(companyId, 'member', { managerId: manager.id });
  const { id: projectId } = await project(companyId, [worker.id]);
  const created = await expectStatus(await call(entryRoute.POST, worker, '/api/time-entries', { body: { projectId, workDate: '2026-11-03', duration: '1:00' } }), 201);
  assert.equal(created.version, 1);
  const patch = (body) => call(entryRoute.PATCH, worker, '/api/time-entries', { method: 'PATCH', body: { id: created.id, ...body } });
  const remove = (body) => call(entryRoute.DELETE, worker, '/api/time-entries', { method: 'DELETE', body: { id: created.id, ...body } });
  assert.equal((await expectStatus(await patch({ notes: 'no version' }), 400)).error, 'expectedVersion is required.');
  await expectStatus(await remove({}), 400);
  const stale = await expectStatus(await patch({ notes: 'stale', expectedVersion: 7, clientInput: { notes: 'stale' } }), 409);
  assert.equal(stale.currentData.version, 1);
  assert.deepEqual(stale.unsentInput, { notes: 'stale' });
  const edited = await expectStatus(await patch({ notes: 'edited', expectedVersion: 1 }), 200);
  assert.equal(edited.version, 2);
  await expectStatus(await remove({ expectedVersion: 1 }), 409);
  assert.ok((await expectStatus(await remove({ expectedVersion: 2 }), 200)).deletedAt);

  await entry(worker, projectId, '2026-11-04', 1800);
  const week = { memberId: worker.id, weekStartDate: '2026-11-02' };
  let sheet = await expectStatus(await transition(worker, { action: 'submit', ...week }), 200);
  for (const [actor, action, extra] of [[manager, 'approve', {}], [manager, 'return', { comment: 'Check' }]]) {
    assert.equal((await expectStatus(await transition(actor, { action, ...week, ...extra }), 400)).error, 'expectedVersion is required.');
  }
  await expectStatus(await transition(manager, { action: 'approve', ...week, expectedVersion: sheet.version - 1 }), 409);
  sheet = await expectStatus(await transition(manager, { action: 'approve', ...week, expectedVersion: sheet.version }), 200);
  await expectStatus(await transition(admin, { action: 'reopen', ...week, reason: 'Correction' }), 400);
  const reopened = await expectStatus(await transition(admin, { action: 'reopen', ...week, reason: 'Correction', expectedVersion: sheet.version }), 200);
  assert.equal(reopened.state, 'draft');
});

test('D8 overlapping intervals and timer stops are rejected inside the locked transaction, also under concurrency', async () => {
  const companyId = await company();
  const worker = await person(companyId, 'member');
  const { id: projectId } = await project(companyId, [worker.id]);
  const interval = (startedAt, endedAt) => call(entryRoute.POST, worker, '/api/time-entries', { body: { projectId, workDate: startedAt.slice(0, 10), startedAt, endedAt } });
  for (const hour of [1, 3, 5, 7, 9]) {
    const pad = (value) => String(value).padStart(2, '0');
    const statuses = (await Promise.all([
      interval(`2026-11-04T${pad(hour)}:00:00Z`, `2026-11-04T${pad(hour + 1)}:00:00Z`),
      interval(`2026-11-04T${pad(hour)}:30:00Z`, `2026-11-04T${pad(hour + 1)}:30:00Z`),
    ])).map((response) => response.status).sort();
    assert.deepEqual(statuses, [201, 409], `round starting ${hour}:00`);
  }
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM time_entries WHERE company_id=$1 AND work_date='2026-11-04'", [companyId])).rows[0].n, 5);

  const timer = (await pool.query("INSERT INTO timers (company_id, member_id, project_id, started_at, client_request_id) VALUES ($1,$2,$3,date_trunc('second', now() - interval '3 hours'),$4) RETURNING id, started_at", [companyId, worker.id, projectId, randomUUID()])).rows[0];
  const at = (minutes) => new Date(timer.started_at.getTime() + minutes * 60_000).toISOString();
  const blocking = await expectStatus(await interval(at(10), at(20)), 201);
  await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { action: 'stop', stopRequestId: randomUUID(), endedAt: at(60) } }), 409);
  assert.equal((await pool.query('SELECT stopped_at FROM timers WHERE id=$1', [timer.id])).rows[0].stopped_at, null);
  await pool.query('UPDATE time_entries SET deleted_at=now() WHERE id=$1', [blocking[0].id]);
  const [stop, manual] = await Promise.all([
    call(timerRoute.POST, worker, '/api/timer', { body: { action: 'stop', stopRequestId: randomUUID(), endedAt: at(60) } }),
    interval(at(30), at(40)),
  ]);
  const outcomes = [stop.status, manual.status];
  assert.equal(outcomes.filter((status) => status === 200 || status === 201).length, 1, JSON.stringify(outcomes));
  assert.equal(outcomes.filter((status) => status === 409).length, 1, JSON.stringify(outcomes));
});

test('D9 editing an interval recomputes seconds and the local work date, and refuses an edit that spans two dates', async () => {
  const companyId = await company();
  const worker = await person(companyId, 'member', { timezone: 'America/New_York' });
  const { id: projectId } = await project(companyId, [worker.id]);
  let [row] = await expectStatus(await call(entryRoute.POST, worker, '/api/time-entries', { body: { projectId, workDate: '2026-11-04', startedAt: '2026-11-04T15:00:00Z', endedAt: '2026-11-04T16:00:00Z' } }), 201);
  const patch = async (body, status = 200) => expectStatus(await call(entryRoute.PATCH, worker, '/api/time-entries', { method: 'PATCH', body: { id: row.id, expectedVersion: row.version, ...body } }), status);
  row = await patch({ endedAt: '2026-11-04T17:30:00Z' });
  assert.deepEqual([row.workDate, row.seconds], ['2026-11-04', 9000]);
  // 22:00-23:00 New York time on 4 November, although the UTC date is the 5th.
  row = await patch({ startedAt: '2026-11-05T03:00:00Z', endedAt: '2026-11-05T04:00:00Z' });
  assert.deepEqual([row.workDate, row.seconds], ['2026-11-04', 3600]);
  row = await patch({ startedAt: '2026-11-05T06:00:00Z', endedAt: '2026-11-05T07:15:00Z', workDate: '2026-11-04' });
  assert.deepEqual([row.workDate, row.seconds], ['2026-11-05', 4500]);
  // 23:30-00:30 local crosses midnight.
  await patch({ startedAt: '2026-11-05T04:30:00Z', endedAt: '2026-11-05T05:30:00Z' }, 409);
  // Echoing the current date in a notes edit does not reassign the captured interval.
  row = await patch({ notes: 'kept', seconds: 10, workDate: row.workDate });
  assert.deepEqual([row.workDate, row.seconds, row.notes], ['2026-11-05', 4500, 'kept']);
  // Timestamp edits may include a stale date; the supplied timestamp still determines the local date.
  row = await patch({ endedAt: '2026-11-05T07:30:00Z', seconds: 10, workDate: '2026-11-01' });
  assert.deepEqual([row.workDate, row.seconds, row.notes], ['2026-11-05', 5400, 'kept']);
});

test('D10 the sole-admin guard holds under concurrent demotion and deactivation', async () => {
  const companyId = await company();
  const first = await person(companyId, 'admin');
  const second = await person(companyId, 'admin');
  const update = (body) => call(memberRoute.PATCH, first, '/api/members', { method: 'PATCH', body });
  const statuses = (await Promise.all([update({ id: first.id, role: 'member' }), update({ id: second.id, active: false })])).map((response) => response.status);
  assert.equal(statuses.filter((status) => status === 200).length, 1, JSON.stringify(statuses));
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM members WHERE company_id=$1 AND role='admin' AND active", [companyId])).rows[0].n, 1);
  const { rows: [remaining] } = await pool.query("SELECT id FROM members WHERE company_id=$1 AND role='admin' AND active", [companyId]);
  const lastAdmin = remaining.id === first.id ? first : second;
  await expectStatus(await call(memberRoute.PATCH, lastAdmin, '/api/members', { method: 'PATCH', body: { id: lastAdmin.id, role: 'manager' } }), 409);
  await expectStatus(await call(memberRoute.PATCH, lastAdmin, '/api/members', { method: 'PATCH', body: { id: lastAdmin.id, active: false } }), 409);
});

async function waitForCompanyLock(blockerPid, lock) {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    const blocked = await pool.query(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
      AND query ILIKE $2 AND $1=ANY(pg_blocking_pids(pid))`, [blockerPid, `%from "companies"%for ${lock}%`]);
    if (blocked.rowCount > 0) return;
    await delay(20);
  }
  assert.fail(`The request did not wait for the company ${lock} lock`);
}

test('a pending member role update is denied after the requester is demoted', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  await person(companyId, 'admin');
  const report = await person(companyId, 'member', { managerId: admin.id });
  const blocker = await pool.connect();
  let pending, response;
  try {
    const { rows: [{ pid }] } = await blocker.query('SELECT pg_backend_pid() AS pid');
    await blocker.query('BEGIN');
    await blocker.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE', [companyId]);
    pending = call(memberRoute.PATCH, admin, '/api/members', { method: 'PATCH', body: { id: report.id, role: 'manager' } });
    await waitForCompanyLock(pid, 'update');
    await blocker.query("UPDATE members SET role='manager' WHERE company_id=$1 AND id=$2", [companyId, admin.id]);
    await blocker.query('COMMIT');
  } catch (error) {
    await blocker.query('ROLLBACK');
    throw error;
  } finally {
    blocker.release();
    response = await pending;
  }
  const denial = await expectStatus(response, 403);
  assert.equal(denial.error, 'Managers may only update member timezone.');
  assert.equal((await pool.query('SELECT role FROM members WHERE company_id=$1 AND id=$2', [companyId, report.id])).rows[0].role, 'member');
  assert.equal((await pool.query("SELECT 1 FROM audit_events WHERE company_id=$1 AND action='member_updated'", [companyId])).rowCount, 0);
});

// Change the isolated fixture after the real lock query and before authorization reads.
function changeFixtureAfterCompanyLock(t, change) {
  const transaction = db.transaction.bind(db);
  t.mock.method(db, 'transaction', (run, options) => transaction(async (tx) => {
    const select = tx.select.bind(tx);
    t.mock.method(tx, 'select', (...args) => {
      const builder = select(...args);
      const from = builder.from.bind(builder);
      t.mock.method(builder, 'from', (table) => {
        const query = from(table);
        if (table === companies) {
          const execute = query.execute.bind(query);
          t.mock.method(query, 'execute', async (...params) => {
            assert.match(query.toSQL().sql, /\bfor update\b/i);
            const rows = await execute(...params);
            assert.equal((await tx.execute(change)).rowCount, 1);
            return rows;
          });
        }
        return query;
      });
      return builder;
    });
    return run(tx);
  }, options));
}

for (const action of ['approve', 'reopen']) {
  test(`queued timesheet ${action} denies a reviewer after the membership change commits`, async () => {
    const companyId = await company();
    const admin = await person(companyId, 'admin');
    const remainingAdmin = await person(companyId, 'admin');
    const worker = await person(companyId, 'member', { managerId: admin.id });
    const weekStartDate = '2026-11-16';
    const submitted = await expectStatus(await transition(worker, { action: 'submit', weekStartDate }), 200);
    const sheet = action === 'approve' ? submitted : await expectStatus(await transition(admin, {
      action: 'approve', memberId: worker.id, weekStartDate, expectedVersion: submitted.version,
    }), 200);
    const readRecords = async () => {
      const [sheets, revisions, audit] = await Promise.all([
        pool.query('SELECT state, version FROM timesheets WHERE id=$1', [sheet.id]),
        pool.query('SELECT * FROM timesheet_revisions WHERE timesheet_id=$1 ORDER BY id', [sheet.id]),
        pool.query('SELECT * FROM audit_events WHERE company_id=$1 AND subject=$2 ORDER BY id', [companyId, sheet.id]),
      ]);
      return [sheets.rows, revisions.rows, audit.rows];
    };
    const before = await readRecords();
    const deactivate = action === 'approve';
    const blocker = await pool.connect();
    let pending, response;
    try {
      const { rows: [{ pid }] } = await blocker.query('SELECT pg_backend_pid() AS pid');
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE', [companyId]);
      pending = transition(admin, {
        action, memberId: worker.id, weekStartDate, expectedVersion: sheet.version, reason: 'Review updated allocation',
      });
      await waitForCompanyLock(pid, 'share');

      // Apply the fixture change on the connection holding the same lock as membership updates.
      const changed = await blocker.query(`UPDATE members SET role=$3, active=$4,
        deactivated_at=CASE WHEN $4 THEN NULL ELSE now() END WHERE company_id=$1 AND id=$2`,
      [companyId, admin.id, deactivate ? 'admin' : 'manager', !deactivate]);
      assert.equal(changed.rowCount, 1);
      await blocker.query('COMMIT');
    } catch (error) {
      await blocker.query('ROLLBACK');
      throw error;
    } finally {
      blocker.release();
      response = await pending;
    }

    assert.equal(await expectStatus(response, 403), deactivate ? 'You are not in a company of this app.' : 'Your role does not allow this. Ask an admin.');
    const { rows } = await pool.query("SELECT id FROM members WHERE company_id=$1 AND active AND role='admin'", [companyId]);
    assert.deepEqual(rows, [{ id: remainingAdmin.id }]);
    assert.deepEqual(await readRecords(), before);
  });
}

test('the locked member update denies an inactive requester', async (t) => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  await person(companyId, 'admin');
  const target = await person(companyId, 'member');
  changeFixtureAfterCompanyLock(t, sql`UPDATE members SET active=false, deactivated_at=now() WHERE company_id=${companyId} AND id=${admin.id}`);

  const response = await call(memberRoute.PATCH, admin, '/api/members', { method: 'PATCH', body: { id: target.id, role: 'manager' } });
  assert.equal(await expectStatus(response, 403), 'You are not in a company of this app.');
  assert.equal((await pool.query('SELECT role FROM members WHERE company_id=$1 AND id=$2', [companyId, target.id])).rows[0].role, 'member');
  assert.equal((await pool.query("SELECT 1 FROM audit_events WHERE company_id=$1 AND action='member_updated'", [companyId])).rowCount, 0);
});

test('the locked member update denies a timezone change after reassignment', async (t) => {
  const companyId = await company();
  const manager = await person(companyId, 'manager');
  const newManager = await person(companyId, 'manager');
  const target = await person(companyId, 'member', { managerId: manager.id, timezone: 'UTC' });
  changeFixtureAfterCompanyLock(t, sql`UPDATE members SET manager_id=${newManager.id} WHERE company_id=${companyId} AND id=${target.id}`);

  const response = await call(memberRoute.PATCH, manager, '/api/members', { method: 'PATCH', body: { id: target.id, timezone: 'Europe/Paris' } });
  assert.deepEqual(await expectStatus(response, 403), { error: 'You cannot change this person.' });
  assert.deepEqual((await pool.query('SELECT timezone, manager_id FROM members WHERE company_id=$1 AND id=$2', [companyId, target.id])).rows[0], {
    timezone: 'UTC', manager_id: newManager.id,
  });
  assert.equal((await pool.query("SELECT 1 FROM audit_events WHERE company_id=$1 AND action='member_updated'", [companyId])).rowCount, 0);
});

test('D10 the last active admin cannot be demoted or deactivated; once another admin exists the change saves', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const former = await person(companyId, 'admin');
  // A deactivated admin does not count towards keeping the company administered.
  await pool.query('UPDATE members SET active=false WHERE id=$1', [former.id]);
  const update = (actor, body) => call(memberRoute.PATCH, actor, '/api/members', { method: 'PATCH', body });
  const state = async (id) => (await pool.query('SELECT role, active, deactivated_at FROM members WHERE id=$1', [id])).rows[0];
  await expectStatus(await update(admin, { id: admin.id, role: 'member', active: 'invalid' }), 400);
  for (const body of [{ role: 'manager' }, { role: 'member' }, { active: false }, { role: 'member', active: false }]) {
    assert.equal((await expectStatus(await update(admin, { id: admin.id, ...body }), 409)).error, 'The company needs at least one active admin. Make somebody else an admin first.', JSON.stringify(body));
  }
  await expectStatus(await update(admin, { id: admin.id, active: 'false' }), 400);
  assert.deepEqual(await state(admin.id), { role: 'admin', active: true, deactivated_at: null });
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM audit_events WHERE company_id=$1 AND action='member_updated' AND subject=$2", [companyId, admin.id])).rows[0].n, 0);

  await expectStatus(await update(admin, { id: manager.id, role: 'admin' }), 200);
  assert.equal((await expectStatus(await update(admin, { id: admin.id, active: false }), 200)).active, false);
  // The promoted admin is now the last one and is refused in turn.
  await expectStatus(await update(manager, { id: manager.id, role: 'member' }), 409);
  assert.deepEqual(await state(manager.id), { role: 'admin', active: true, deactivated_at: null });
});

test('members and managers can update timezone only', async () => {
  const companyId = await company();
  const manager = await person(companyId, 'manager');
  const worker = await person(companyId, 'member', { managerId: manager.id });
  const former = await person(companyId, 'member', { managerId: manager.id });
  await pool.query('UPDATE members SET active=false, deactivated_at=now() WHERE id=$1', [former.id]);
  const update = (actor, id, changes) => call(memberRoute.PATCH, actor, '/api/members', { method: 'PATCH', body: { id, ...changes } });
  const membership = async () => (await pool.query('SELECT * FROM members WHERE company_id=$1 ORDER BY id', [companyId])).rows;
  const auditEvents = async () => (await pool.query('SELECT * FROM audit_events WHERE company_id=$1 ORDER BY id', [companyId])).rows;
  const before = await membership();
  const auditBefore = await auditEvents();

  await expectStatus(await update(manager, former.id, { active: true }), 403);
  for (const actor of [worker, manager]) {
    for (const changes of [{ managerId: null }, { teamId: null }, { active: 'invalid' }]) {
      await expectStatus(await update(actor, worker.id, { timezone: 'Europe/Paris', ...changes }), 403);
    }
  }
  assert.deepEqual(await membership(), before);
  assert.deepEqual(await auditEvents(), auditBefore);

  assert.equal((await expectStatus(await update(worker, worker.id, { timezone: 'Europe/Paris' }), 200)).timezone, 'Europe/Paris');
  assert.equal((await expectStatus(await update(manager, worker.id, { timezone: null }), 200)).timezone, null);
});

test('D11 the entries export streams every row from one snapshot, appends exact totals and releases its connection', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const worker = await person(companyId, 'member');
  const { id: projectId } = await project(companyId, [worker.id]);
  await pool.query("INSERT INTO time_entries (company_id, member_id, project_id, work_date, seconds, billable, notes, created_by, source) SELECT $1, $2, $3, date '2026-01-01' + (i % 300), 60 + (i % 50), i % 3 <> 0, 'bulk', $2, 'manual' FROM generate_series(1, 1205) AS i", [companyId, worker.id, projectId]);
  const range = '/api/exports?kind=entries&from=2026-01-01&to=2026-12-31';
  const expected = await dbTotals(companyId, '2026-01-01', '2026-12-31');

  const response = await call(exportRoute.GET, admin, range, { method: 'GET' });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-tempo-total'), String(expected.rows));
  // A row written after the export began is not part of its snapshot, even though it sorts into the second batch.
  await entry(worker, projectId, '2026-12-30', 999);
  const rows = entryCsv(await exportText(response));
  assert.deepEqual(rows[0].slice(0, 4), ['entry_id', 'person', 'email', 'date']);
  assert.equal(rows[1][1], 'member person');
  assert.equal(rows[1][2], worker.email);
  const data = rows.slice(1, -1);
  const total = rows.at(-1);
  assert.equal(data.length, expected.rows);
  assert.equal(new Set(data.map((row) => row[0])).size, expected.rows);
  assert.equal(total[0], 'TOTAL');
  assert.equal(Number(total[8]), expected.seconds);
  assert.equal(Number(total[13]), expected.billable);
  assert.equal(data.reduce((sum, row) => sum + Number(row[8]), 0), expected.seconds);
  assert.equal(data.reduce((sum, row) => sum + Number(row[13]), 0), expected.billable);

  const after = await dbTotals(companyId, '2026-01-01', '2026-12-31');
  assert.equal(Number(entryCsv(await exportText(await call(exportRoute.GET, admin, range, { method: 'GET' }))).at(-1)[8]), after.seconds);

  // Cancelling a download part-way rolls back and releases the database connection.
  const cancelled = await call(exportRoute.GET, admin, range, { method: 'GET' });
  const reader = cancelled.body.getReader();
  await reader.read();
  await reader.cancel();
  assert.equal(pool.totalCount - pool.idleCount, 0);
});

test('paused CSV exports leave pool capacity for other requests and release their snapshots at the deadline', { timeout: 10_000 }, async (t) => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const { id: projectId } = await project(companyId, [admin.id]);
  await pool.query(`
    INSERT INTO time_entries (company_id, member_id, project_id, work_date, seconds, billable, created_by, source)
    SELECT $1, $2, $3, date '2026-01-01', 60, true, $2, 'manual' FROM generate_series(1, 2001)
  `, [companyId, admin.id, projectId]);
  const startExport = () => call(exportRoute.GET, admin, '/api/exports?kind=entries&from=2026-01-01&to=2026-01-01', { method: 'GET' });
  const checkedOut = () => pool.totalCount - pool.idleCount;
  const readers = [];
  t.mock.timers.enable({ apis: ['setTimeout'] });

  try {
    for (let i = 0; i < 2; i++) {
      const response = await startExport();
      assert.equal(response.status, 200);
      const reader = response.body.getReader();
      readers.push(reader);
      // Leave the remaining batches unread.
      assert.equal((await reader.read()).done, false);
    }
    assert.equal(checkedOut(), 2);
    await expectStatus(await startExport(), 503);
    const unrelated = await expectStatus(await call(companyRoute.GET, admin, '/api/company', { method: 'GET' }), 200);
    assert.equal(unrelated.id, companyId);

    t.mock.timers.tick(59_999);
    assert.equal(checkedOut(), 2);
    t.mock.timers.tick(1);
    assert.equal(checkedOut(), 0, 'the deadline releases snapshots without another read or cancellation');
    for (const reader of readers) await assert.rejects(reader.read(), /CSV export timed out/);

    const retry = await startExport();
    assert.equal(retry.status, 200);
    const rows = entryCsv(await exportText(retry));
    assert.equal(rows.length, 2003);
    assert.equal(Number(rows.at(-1)[8]), 2001 * 60);
    assert.equal(checkedOut(), 0);
  } finally {
    await Promise.allSettled(readers.map((reader) => reader.cancel()));
  }
});

test('PostgreSQL ends an export transaction when a batch runs past the remaining snapshot budget', { timeout: 10_000 }, async (t) => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const { id: projectId } = await project(companyId, [admin.id]);
  await entry(admin, projectId, '2026-01-01', 60);

  // Keep the JavaScript timer on real time so only the database can stop this batch.
  let snapshotClock = 0;
  t.mock.method(performance, 'now', () => snapshotClock);
  const response = await call(exportRoute.GET, admin, '/api/exports?kind=entries&from=2026-01-01&to=2026-01-01', { method: 'GET' });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const blocker = await pool.connect();
  try {
    const { rows: [{ pid: blockerPid }] } = await blocker.query('SELECT pg_backend_pid() AS pid');
    await blocker.query('BEGIN');
    // The batch joins tasks. Authorization and the count query have already finished.
    await blocker.query('LOCK TABLE tasks IN ACCESS EXCLUSIVE MODE');
    snapshotClock = 58_000;
    const outcome = reader.read().then(() => null, (error) => error);

    let exportPid;
    for (let i = 0; i < 50 && !exportPid; i++) {
      const { rows } = await pool.query('SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid)) AND query LIKE \'%"time_entries"%\'', [blockerPid]);
      exportPid = rows[0]?.pid;
      if (!exportPid) await delay(20);
    }
    assert.ok(exportPid, 'the export batch reached PostgreSQL and was waiting on the fixture lock');
    const error = await Promise.race([outcome, delay(4000, null, { ref: false })]);
    assert.equal(error?.cause?.code, '57014', 'PostgreSQL must cancel the export statement while the fixture lock is held');
    const { rows: [session] } = await pool.query('SELECT xact_start FROM pg_stat_activity WHERE pid = $1', [exportPid]);
    assert.equal(session?.xact_start ?? null, null, 'the server no longer holds the export transaction');
  } finally {
    try { await blocker.query('ROLLBACK'); } finally { blocker.release(); }
    await reader.cancel().catch(() => undefined);
  }
});

test('D12 reports and exports apply the same visibility to admins, managers and fallback approvers', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const fallback = await person(companyId, 'manager');
  const otherManager = await person(companyId, 'manager');
  const departed = await person(companyId, 'manager');
  const managed = await person(companyId, 'member', { managerId: manager.id });
  const orphaned = await person(companyId, 'member', { managerId: departed.id });
  const unassigned = await person(companyId, 'member');
  const otherReport = await person(companyId, 'member', { managerId: otherManager.id });
  await pool.query('UPDATE members SET active=false WHERE id=$1', [departed.id]);
  await pool.query('UPDATE companies SET fallback_approver_id=$2 WHERE id=$1', [companyId, fallback.id]);
  const everyone = [admin, manager, fallback, otherManager, managed, orphaned, unassigned, otherReport];
  const { id: projectId } = await project(companyId, everyone.map((member) => member.id));
  for (const [index, member] of everyone.entries()) {
    await entry(member, projectId, '2026-11-03', 600 + index * 37, { billable: index % 2 === 0 });
    await entry(member, projectId, '2026-11-05', 900 + index * 11, { billable: index % 3 === 0 });
  }
  const expectations = [
    [admin, everyone],
    [manager, [manager, managed]],
    // reviewerFor() falls back to the approver for everyone without an active manager, including admins and managers.
    [fallback, [admin, manager, fallback, otherManager, orphaned, unassigned]],
    [otherManager, [otherManager, otherReport]],
  ];
  for (const [actor, visible] of expectations) {
    const report = await expectStatus(await call(reportRoute.GET, actor, '/api/reports?from=2026-11-01&to=2026-11-30', { method: 'GET' }), 200);
    const rows = entryCsv(await exportText(await call(exportRoute.GET, actor, '/api/exports?kind=entries&from=2026-11-01&to=2026-11-30', { method: 'GET' })));
    const expected = await dbTotals(companyId, '2026-11-01', '2026-11-30', visible.map((member) => member.id));
    const expectedNames = (await pool.query(`SELECT u.name FROM members m JOIN "user" u ON u.id=m.user_id WHERE m.company_id=$1 AND m.id=ANY($2::uuid[])`, [companyId, visible.map((member) => member.id)])).rows.map((row) => row.name);
    assert.deepEqual(new Set(rows.slice(1, -1).map((row) => row[1])), new Set(expectedNames));
    assert.deepEqual(report.totals, { seconds: expected.seconds, billableSeconds: expected.billable });
    assert.deepEqual([Number(rows.at(-1)[8]), Number(rows.at(-1)[13])], [expected.seconds, expected.billable]);
  }
});

test('D13 validation failures and database check violations return 400', async () => {
  const companyId = await company();
  const worker = await person(companyId, 'member');
  const { id: projectId } = await project(companyId, [worker.id]);
  const created = await expectStatus(await call(entryRoute.POST, worker, '/api/time-entries', { body: { projectId, workDate: '2026-11-03', duration: '0:30' } }), 201);
  const patch = (body) => call(entryRoute.PATCH, worker, '/api/time-entries', { method: 'PATCH', body: { id: created.id, expectedVersion: created.version, ...body } });
  assert.equal((await expectStatus(await patch({ duration: 'abc' }), 400)).error, 'Enter the time like 1:30, 1.5 or 45m.');
  await expectStatus(await patch({ seconds: 0 }), 400);
  await expectStatus(await patch({ seconds: 1.5 }), 400);
  assert.equal((await expectStatus(await call(entryRoute.POST, worker, '/api/time-entries', { body: { projectId, workDate: '2026-02-30', duration: '1:00' } }), 400)).error, 'Invalid week date.');
  await expectStatus(await call(entryRoute.POST, worker, '/api/time-entries', { body: { projectId, workDate: '2026-11-03', startedAt: 'garbage', endedAt: '2026-11-03T10:00:00Z' } }), 400);
  await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { projectId, clientRequestId: randomUUID() } }), 201);
  await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { action: 'stop', stopRequestId: randomUUID(), endedAt: '2000-01-01T00:00:00Z' } }), 400);

  // A real PostgreSQL check violation (23514), wrapped by Drizzle, maps to 400 rather than 500.
  const violation = await db.insert(timeEntries).values({ companyId, memberId: worker.id, projectId, workDate: '2026-11-03', seconds: 0, notes: '', billable: true, source: 'manual', createdBy: worker.id }).then(() => null, (error) => error);
  assert.ok(violation, 'the insert violates time_entries_seconds_check');
  const response = handleRouteError(violation);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'Something in this entry is not allowed. Check it and try again.');
});

test('D14 logging time for someone else requires that person to be on the project', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const worker = await person(companyId, 'member', { managerId: manager.id });
  const { id: projectId } = await project(companyId, [manager.id]);
  const log = (actor) => call(entryRoute.POST, actor, '/api/time-entries', { body: { memberId: worker.id, projectId, workDate: '2026-11-03', duration: '1:00' } });
  assert.equal(await expectStatus(await log(manager), 403), 'This person is not on the project. Add them to it first.');
  await expectStatus(await log(admin), 403);
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM time_entries WHERE company_id=$1', [companyId])).rows[0].n, 0);
  await pool.query('INSERT INTO project_members (company_id, project_id, member_id) VALUES ($1,$2,$3)', [companyId, projectId, worker.id]);
  const created = await expectStatus(await log(manager), 201);
  assert.equal(created.memberId, worker.id);
  // Removing the membership blocks later edits on the person's behalf as well.
  await pool.query('DELETE FROM project_members WHERE company_id=$1 AND project_id=$2 AND member_id=$3', [companyId, projectId, worker.id]);
  await expectStatus(await call(entryRoute.PATCH, manager, '/api/time-entries', { method: 'PATCH', body: { id: created.id, expectedVersion: created.version, notes: 'edit' } }), 403);
});
