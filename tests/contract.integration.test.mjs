import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { auth, call, company, db, dbTotals, entry, entryCsv, expectStatus, exportText, origin, person, pool, project, trackUser } from './support/fixtures.mjs';

// Route-level contract checks for review queues, week locking, concurrency, time splitting, exports, imports,
// cross-company isolation and session revocation, run against the real handlers and the isolated test database.
// Sole-admin protection is covered by D10 in tests/defects.integration.test.mjs.
const timesheetRoute = await import('../app/api/timesheets/route.ts');
const reviewRoute = await import('../app/api/review/route.ts');
const timerRoute = await import('../app/api/timer/route.ts');
const entryRoute = await import('../app/api/time-entries/route.ts');
const importRoute = await import('../app/api/imports/route.ts');
const companyRoute = await import('../app/api/company/route.ts');
const clientRoute = await import('../app/api/clients/route.ts');
const memberRoute = await import('../app/api/members/route.ts');
const reportRoute = await import('../app/api/reports/route.ts');
const exportRoute = await import('../app/api/exports/route.ts');
const sessionRoute = await import('../app/api/sessions/route.ts');
const meRoute = await import('../app/api/me/route.ts');
const invitationRoute = await import('../app/api/invitations/route.ts');
const authHttp = await import('../app/api/auth/[...all]/route.ts');
const { passwordResetRequestPath } = await import('../app/lib/auth-paths.ts');
const { unseal } = await import('../app/lib/jobs.ts');
const { mailConfigured } = await import('../app/lib/email.ts');

const transition = (actor, body) => call(timesheetRoute.POST, actor, '/api/timesheets', { body });
const submit = async (actor, weekStartDate, action = 'submit') => expectStatus(await transition(actor, { action, weekStartDate }), 200);
const approve = async (reviewer, sheet) => expectStatus(await transition(reviewer, { action: 'approve', memberId: sheet.memberId, weekStartDate: sheet.weekStartDate, expectedVersion: sheet.version }), 200);
const queue = async (actor, query, status = 200) => expectStatus(await call(reviewRoute.GET, actor, `/api/review?${query}`, { method: 'GET' }), status);
const keys = (body) => body.items.map((item) => `${item.timesheet.memberId}:${item.timesheet.weekStartDate}`);
const sorted = (values) => [...values].sort();
const addEntry = (actor, body) => call(entryRoute.POST, actor, '/api/time-entries', { body });
const count = async (query, values) => (await pool.query(query, values)).rows[0].n;

async function team(companyId, name) {
  return (await pool.query('INSERT INTO teams (company_id, name) VALUES ($1, $2) RETURNING id', [companyId, name])).rows[0].id;
}

// RFC 4180 parser for exports whose fields may hold quoted JSON.
function parseCsv(text) {
  assert.ok(text.startsWith('\uFEFF'), 'export starts with a UTF-8 BOM');
  const rows = []; let row = []; let field = ''; let quoted = false;
  for (let index = 1; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { field += '"'; index += 1; } else if (char === '"') quoted = false; else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(field); field = ''; }
    else if (char === '\r' && text[index + 1] === '\n') { row.push(field); rows.push(row); row = []; field = ''; index += 1; }
    else field += char;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

test('authorized approval and return reuse their transaction connections', { timeout: 10_000 }, async (t) => {
  const { max, connectionTimeoutMillis } = pool.options;
  pool.options.max = 2;
  pool.options.connectionTimeoutMillis = 3_000;
  try {
    const companyId = await company();
    const manager = await person(companyId, 'manager');
    const first = await person(companyId, 'member', { managerId: manager.id });
    const second = await person(companyId, 'member', { managerId: manager.id });
    const week = '2026-10-05';
    const submitted = await submit(first, week);
    const toReturn = await submit(second, week);

    // Fail immediately if a transaction tries to query through the shared pool.
    const inTransaction = new AsyncLocalStorage();
    const transaction = db.transaction.bind(db);
    t.mock.method(db, 'transaction', (run, options) => transaction((tx) => inTransaction.run(true, run, tx), options));
    const query = pool.query.bind(pool);
    t.mock.method(pool, 'query', (...args) => {
      assert.equal(inTransaction.getStore(), undefined, 'Use the transaction connection for queries inside the transaction');
      return query(...args);
    });

    const [approval, returned, profile] = await Promise.all([
      approve(manager, submitted),
      transition(manager, { action: 'return', memberId: second.id, weekStartDate: week, expectedVersion: toReturn.version, comment: 'Please review your hours' }).then((response) => expectStatus(response, 200)),
      call(meRoute.GET, first, '/api/me', { method: 'GET' }).then((response) => expectStatus(response, 200)),
    ]);
    assert.equal(profile.member.id, first.id);
    assert.deepEqual([approval.state, returned.state], ['approved', 'changes_requested']);
    const { rows } = await pool.query('SELECT id, state, version, reviewer_id FROM timesheets WHERE id = ANY($1::uuid[])', [[submitted.id, toReturn.id]]);
    const saved = new Map(rows.map(({ id, ...row }) => [id, row]));
    assert.deepEqual(saved.get(submitted.id), { state: 'approved', version: submitted.version + 1, reviewer_id: manager.id });
    assert.deepEqual(saved.get(toReturn.id), { state: 'changes_requested', version: toReturn.version + 1, reviewer_id: manager.id });
  } finally {
    Object.assign(pool.options, { max, connectionTimeoutMillis });
  }
});

test('review queues bucket, filter and paginate weeks for the reviewer through submit, return, resubmit and approve', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const otherManager = await person(companyId, 'manager');
  const fallback = await person(companyId, 'member');
  await pool.query('UPDATE companies SET fallback_approver_id=$2 WHERE id=$1', [companyId, fallback.id]);
  const design = await team(companyId, 'Design');
  const build = await team(companyId, 'Build');
  const w1 = await person(companyId, 'member', { managerId: manager.id, teamId: design });
  const w2 = await person(companyId, 'member', { managerId: manager.id, teamId: design });
  const w3 = await person(companyId, 'member', { managerId: manager.id, teamId: build });
  const w4 = await person(companyId, 'member', { managerId: manager.id });
  const departed = await person(companyId, 'member', { managerId: manager.id, teamId: design });
  const orphan = await person(companyId, 'member');
  const alpha = await project(companyId, [w1.id, w2.id, w3.id, w4.id, departed.id, orphan.id], { clientName: 'Alpha' });
  const beta = await project(companyId, [w3.id], { clientName: 'Beta' });
  const [W1, W2, W3] = ['2026-10-05', '2026-10-12', '2026-10-19'];
  const range = `from=${W1}&to=2026-10-25`;
  await entry(w1, alpha.id, '2026-10-06', 3600);
  await entry(w1, alpha.id, '2026-10-13', 1800);
  await entry(w2, alpha.id, '2026-10-07', 7200);
  await entry(w3, beta.id, '2026-10-08', 1200, { billable: false });
  await entry(w3, alpha.id, '2026-10-14', 600);
  await entry(orphan, alpha.id, '2026-10-06', 900);
  await pool.query('UPDATE members SET active=false WHERE id=$1', [departed.id]);

  await approve(manager, await submit(w1, W1));
  const w1Second = await submit(w1, W2);
  await expectStatus(await transition(manager, { action: 'return', memberId: w1.id, weekStartDate: W2, expectedVersion: w1Second.version }), 400);
  const returned = await expectStatus(await transition(manager, { action: 'return', memberId: w1.id, weekStartDate: W2, expectedVersion: w1Second.version, comment: 'Split the design hours' }), 200);
  assert.equal(returned.state, 'changes_requested');
  await submit(w2, W1);
  await submit(w2, W2);
  await submit(w3, W1);
  await approve(manager, await submit(w3, W2));
  await submit(orphan, W1);

  const submitted = await queue(manager, `state=submitted&${range}`);
  assert.deepEqual(submitted.counts, { missing: 6, submitted: 3, changes_requested: 1, approved: 2 });
  assert.deepEqual(sorted(keys(submitted)), sorted([`${w2.id}:${W1}`, `${w2.id}:${W2}`, `${w3.id}:${W1}`]));
  assert.equal(submitted.total, 3);
  assert.deepEqual(keys(await queue(manager, `state=returned&${range}`)), [`${w1.id}:${W2}`]);
  const approved = await queue(manager, `state=approved&${range}`);
  assert.deepEqual(Object.fromEntries(approved.items.map((item) => [`${item.timesheet.memberId}:${item.timesheet.weekStartDate}`, item.totals])), {
    [`${w1.id}:${W1}`]: { totalSeconds: 3600, billableSeconds: 3600 },
    [`${w3.id}:${W2}`]: { totalSeconds: 600, billableSeconds: 600 },
  });
  // Missing: active people without a submission for a week that is due; the deactivated person never appears.
  const missing = await queue(manager, `state=missing&${range}&pageSize=100`);
  const expectedMissing = [`${w4.id}:${W1}`, `${w4.id}:${W2}`, ...sorted([w1, w2, w3, w4].map((worker) => `${worker.id}:${W3}`))];
  assert.deepEqual(sorted(keys(missing)), sorted(expectedMissing));
  assert.ok(missing.items.every((item) => item.timesheet.state === 'missing' && item.person.email));

  // Pages concatenate to the full ordered list without duplicates, and every page reports the total.
  const pages = [];
  for (let page = 1; page <= 3; page += 1) pages.push(await queue(manager, `state=missing&${range}&pageSize=4&page=${page}`));
  assert.deepEqual(pages.map((body) => [body.items.length, body.total, body.hasMore]), [[4, 6, true], [2, 6, false], [0, 6, false]]);
  assert.deepEqual(pages.flatMap(keys), keys(missing));
  const submittedPages = [await queue(manager, `state=submitted&${range}&pageSize=2&page=1`), await queue(manager, `state=submitted&${range}&pageSize=2&page=2`)];
  assert.deepEqual(submittedPages.map((body) => [body.items.length, body.hasMore]), [[2, true], [1, false]]);
  assert.deepEqual(submittedPages.flatMap(keys), keys(submitted));

  // Filters by person, team, project, client and date range.
  assert.deepEqual(sorted(keys(await queue(manager, `state=submitted&teamId=${design}`))), sorted([`${w2.id}:${W1}`, `${w2.id}:${W2}`]));
  assert.deepEqual(keys(await queue(manager, `state=submitted&teamId=${build}`)), [`${w3.id}:${W1}`]);
  assert.deepEqual(sorted(keys(await queue(manager, `state=missing&teamId=${design}&${range}`))), sorted([`${w1.id}:${W3}`, `${w2.id}:${W3}`]));
  assert.deepEqual(sorted(keys(await queue(manager, `state=submitted&memberId=${w2.id}`))), sorted([`${w2.id}:${W1}`, `${w2.id}:${W2}`]));
  assert.deepEqual(keys(await queue(manager, `state=submitted&projectId=${beta.id}`)), [`${w3.id}:${W1}`]);
  assert.deepEqual(keys(await queue(manager, `state=missing&projectId=${beta.id}&${range}`)), [`${w3.id}:${W3}`]);
  assert.deepEqual(keys(await queue(manager, `state=submitted&clientId=${alpha.clientId}`)), [`${w2.id}:${W1}`]);
  assert.deepEqual(sorted(keys(await queue(manager, `state=approved&clientId=${alpha.clientId}`))), sorted([`${w1.id}:${W1}`, `${w3.id}:${W2}`]));
  assert.deepEqual(sorted(keys(await queue(manager, 'state=submitted&from=2026-10-08&to=2026-10-08'))), sorted([`${w2.id}:${W1}`, `${w3.id}:${W1}`]));
  assert.deepEqual(keys(await queue(manager, `state=submitted&from=${W2}&to=2026-10-18`)), [`${w2.id}:${W2}`]);

  // Admins see the company, the member-role fallback approver sees people without an active manager, and a
  // manager with no reports sees nothing. Other members are refused.
  assert.equal((await queue(admin, `state=submitted&${range}`)).total, 4);
  assert.deepEqual(keys(await queue(fallback, `state=submitted&${range}`)), [`${orphan.id}:${W1}`]);
  assert.deepEqual((await queue(otherManager, `state=submitted&${range}`)).counts, { missing: 0, submitted: 0, changes_requested: 0, approved: 0 });
  await queue(w1, 'state=submitted', 403);
  for (const query of ['state=bogus', 'memberId=not-an-id', 'from=2026-10-20&to=2026-10-01', 'state=missing&from=2024-01-01&to=2026-10-25']) await queue(manager, query, 400);

  // Resubmitting the returned week moves it back to submitted; approving moves it to approved.
  const resubmitted = await submit(w1, W2, 'resubmit');
  assert.equal(resubmitted.revision, returned.revision + 1);
  assert.deepEqual((await queue(manager, `state=submitted&${range}`)).counts, { missing: 6, submitted: 4, changes_requested: 0, approved: 2 });
  await approve(manager, resubmitted);
  assert.deepEqual((await queue(manager, `state=approved&${range}`)).counts, { missing: 6, submitted: 3, changes_requested: 0, approved: 3 });

  // Another company's admin cannot reach these people by filtering on their ids.
  const otherAdmin = await person(await company(), 'admin');
  for (const query of [`memberId=${w2.id}`, `teamId=${design}`, `projectId=${alpha.id}`, `clientId=${alpha.clientId}`]) {
    const foreign = await queue(otherAdmin, `state=submitted&${range}&${query}`);
    assert.deepEqual([foreign.total, foreign.counts.submitted, foreign.counts.approved, foreign.counts.missing], [0, 0, 0, 0]);
  }
});

test('an active demoted manager loses timesheet access and the fallback reviewer inherits only eligible rows', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const former = await person(companyId, 'manager');
  const fallback = await person(companyId, 'manager');
  const other = await person(companyId, 'manager');
  const worker = await person(companyId, 'member', { managerId: former.id });
  const unrelated = await person(companyId, 'member', { managerId: other.id });
  const work = await project(companyId, [worker.id, unrelated.id]);
  const week = '2026-10-05';
  const range = `from=${week}&to=2026-10-11`;
  await expectStatus(await call(companyRoute.PATCH, admin, '/api/company', { method: 'PATCH', body: { fallbackApproverId: fallback.id } }), 200);
  const visible = await entry(worker, work.id, '2026-10-06', 3600);
  await entry(unrelated, work.id, '2026-10-06', 7200);
  await submit(worker, week);
  await submit(unrelated, week);

  const details = actor => call(timesheetRoute.GET, actor, `/api/timesheets?memberId=${worker.id}&weekStartDate=${week}`, { method: 'GET' });
  const reports = async actor => expectStatus(await call(reportRoute.GET, actor, `/api/reports?${range}`, { method: 'GET' }), 200);
  const csv = actor => call(exportRoute.GET, actor, `/api/exports?kind=entries&${range}`, { method: 'GET' });
  assert.equal((await expectStatus(await details(former), 200)).timesheet.memberId, worker.id);
  assert.deepEqual((await reports(former)).byPerson.map(row => row.memberId), [worker.id]);
  assert.deepEqual(keys(await queue(fallback, `state=submitted&${range}`)), []);

  const demoted = await expectStatus(await call(memberRoute.PATCH, admin, '/api/members', {
    method: 'PATCH', body: { id: former.id, role: 'member' },
  }), 200);
  assert.equal(demoted.active, true);
  assert.equal(demoted.role, 'member');
  assert.equal((await pool.query('SELECT manager_id FROM members WHERE id=$1', [worker.id])).rows[0].manager_id, former.id);
  await expectStatus(await details(former), 403);
  assert.deepEqual((await reports(former)).byPerson, []);
  await expectStatus(await csv(former), 403);
  assert.deepEqual(keys(await queue(fallback, `state=submitted&${range}`)), [`${worker.id}:${week}`]);
  assert.equal((await expectStatus(await details(fallback), 200)).timesheet.memberId, worker.id);
  assert.deepEqual((await reports(fallback)).byPerson.map(row => row.memberId), [worker.id]);
  const fallbackExport = await csv(fallback);
  assert.equal(fallbackExport.status, 200);
  assert.deepEqual(parseCsv(await exportText(fallbackExport)).slice(1, -1).map(row => row[0]), [visible]);
});

test('a member corrects a saved manual entry in place and the reviewer sees the corrected allocation', async () => {
  const companyId = await company();
  const manager = await person(companyId, 'manager');
  const worker = await person(companyId, 'member', { managerId: manager.id });
  const original = await project(companyId, [worker.id]);
  const destination = await project(companyId, [worker.id]);
  const unassigned = await project(companyId);
  const createTask = async (target, name, { billable = true, archivedAt = null } = {}) => (await pool.query(
    'INSERT INTO tasks (company_id, project_id, name, billable, archived_at) VALUES ($1, $2, $3, $4, $5) RETURNING id',
    [companyId, target.id, name, billable, archivedAt],
  )).rows[0].id;
  const originalTask = await createTask(original, 'Discovery');
  const destinationTask = await createTask(destination, 'Design', { billable: false });
  const archivedTask = await createTask(destination, 'Archived design', { archivedAt: new Date() });
  const week = '2026-10-05';
  const workDate = '2026-10-06';
  const created = await expectStatus(await addEntry(worker, { projectId: original.id, taskId: originalTask, workDate, seconds: 1800 }), 201);
  const captured = await expectStatus(await addEntry(worker, {
    projectId: original.id, workDate: '2026-10-13', startedAt: '2026-10-13T09:00:00Z', endedAt: '2026-10-13T09:30:00Z',
  }), 201);
  const patch = (changes, actor = worker) => call(entryRoute.PATCH, actor, '/api/time-entries', {
    method: 'PATCH', body: { id: created.id, expectedVersion: created.version, ...changes },
  });
  const correction = { projectId: destination.id, taskId: destinationTask, duration: '1:15', notes: 'Corrected project allocation' };

  await expectStatus(await patch({ projectId: unassigned.id }), 403);
  await expectStatus(await patch({ projectId: unassigned.id }, manager), 403);
  await expectStatus(await patch({ ...correction, taskId: originalTask }), 400);
  await expectStatus(await patch({ ...correction, taskId: archivedTask }), 409);
  // Time measured by the clock can go to another project too, but its day and length stay.
  const reassigned = await expectStatus(await patch({ projectId: destination.id, id: captured[0].id, expectedVersion: captured[0].version }), 200);
  assert.deepEqual([reassigned.projectId, reassigned.workDate, reassigned.seconds], [destination.id, '2026-10-13', 1800]);
  await expectStatus(await patch({ ...correction, expectedVersion: created.version + 1 }), 409);
  await pool.query('UPDATE projects SET archived_at=now() WHERE id=$1', [destination.id]);
  await expectStatus(await patch(correction), 409);
  await pool.query('UPDATE projects SET archived_at=NULL, billable_default=false WHERE id=$1', [destination.id]);

  assert.equal(created.billable, true);
  const moved = await expectStatus(await patch({ projectId: destination.id }), 200);
  assert.deepEqual([moved.id, moved.projectId, moved.taskId, moved.billable], [created.id, destination.id, null, false]);
  const overridden = await expectStatus(await patch({ taskId: destinationTask, billable: true, expectedVersion: moved.version }), 200);
  assert.equal(overridden.billable, true);
  const edited = await expectStatus(await patch({ ...correction, expectedVersion: overridden.version }), 200);
  assert.equal(edited.billable, true, 'Editing duration and notes without reallocating preserves an earlier override');
  await pool.query('UPDATE projects SET billable_default=true WHERE id=$1', [destination.id]);
  const cleared = await expectStatus(await patch({ taskId: null, expectedVersion: edited.version }), 200);
  const corrected = await expectStatus(await patch({ ...correction, expectedVersion: cleared.version }), 200);
  assert.deepEqual([corrected.id, corrected.projectId, corrected.taskId, corrected.seconds, corrected.notes, corrected.version],
    [created.id, destination.id, destinationTask, 4500, correction.notes, cleared.version + 1]);
  assert.equal(corrected.billable, false, 'The destination task takes precedence over the project default');
  await expectStatus(await patch(correction), 409);

  const saved = await expectStatus(await call(entryRoute.GET, worker, `/api/time-entries?from=${workDate}&to=${workDate}`, { method: 'GET' }), 200);
  assert.deepEqual(saved, [corrected]);
  const report = await expectStatus(await call(reportRoute.GET, worker, `/api/reports?from=${workDate}&to=${workDate}`, { method: 'GET' }), 200);
  assert.deepEqual(report.totals, { seconds: 4500, billableSeconds: 0 });
  assert.deepEqual(report.byProject.map((row) => [row.projectId, Number(row.seconds), Number(row.billableSeconds)]), [[destination.id, 4500, 0]]);

  const submitted = await submit(worker, week);
  const latestCorrection = { projectId: original.id, taskId: originalTask, expectedVersion: corrected.version };
  await expectStatus(await patch(latestCorrection), 409);
  const review = await expectStatus(await call(timesheetRoute.GET, manager, `/api/timesheets?memberId=${worker.id}&weekStartDate=${week}`, { method: 'GET' }), 200);
  assert.equal(review.timesheet.state, 'submitted');
  assert.deepEqual(review.totals, { totalSeconds: 4500, billableSeconds: 0 });
  assert.deepEqual(review.snapshot.entries.map(({ id, projectId, taskId, seconds, notes }) => [id, projectId, taskId, seconds, notes]),
    [[created.id, destination.id, destinationTask, 4500, correction.notes]]);
  const csv = await exportText(await call(exportRoute.GET, manager, `/api/exports?kind=entries&from=${workDate}&to=${workDate}`, { method: 'GET' }));
  const rows = parseCsv(csv);
  assert.deepEqual(rows.slice(1, -1).map((row) => [row[0], row[4], row[5], row[8], row[10], row[11], row[13]]),
    [[created.id, destination.name, 'Design', '4500', correction.notes, 'submitted', '0']]);
  await approve(manager, submitted);
  await expectStatus(await patch(latestCorrection), 409);
});

test('an approved week is frozen on every day, including empty days and timer stops; the cutoff locks earlier dates and imports', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const worker = await person(companyId, 'member', { managerId: manager.id });
  const target = await project(companyId, [worker.id]);
  const week = '2026-10-05';
  const created = await expectStatus(await addEntry(worker, { projectId: target.id, workDate: '2026-10-05', seconds: 3600 }), 201);
  const approved = await approve(manager, await submit(worker, week));
  const frozen = 'This week is approved, so nothing in it can change. Ask an admin to open it again.';

  for (const workDate of ['2026-10-06', '2026-10-11']) assert.equal((await expectStatus(await addEntry(worker, { projectId: target.id, workDate, seconds: 600 }), 409)), frozen);
  await expectStatus(await addEntry(worker, { projectId: target.id, workDate: '2026-10-08', startedAt: '2026-10-08T09:00:00Z', endedAt: '2026-10-08T10:00:00Z' }), 409);
  await expectStatus(await addEntry(manager, { memberId: worker.id, projectId: target.id, workDate: '2026-10-09', seconds: 600 }), 409);
  await expectStatus(await call(entryRoute.PATCH, worker, '/api/time-entries', { method: 'PATCH', body: { id: created.id, expectedVersion: created.version, notes: 'Late edit' } }), 409);
  await expectStatus(await call(entryRoute.PATCH, worker, '/api/time-entries', { method: 'PATCH', body: { id: created.id, expectedVersion: created.version, workDate: '2026-10-13' } }), 409);
  await expectStatus(await call(entryRoute.DELETE, worker, '/api/time-entries', { method: 'DELETE', body: { id: created.id, expectedVersion: created.version } }), 409);

  // A timer started inside the approved week cannot be stopped into it and keeps running.
  const timer = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { projectId: target.id, clientRequestId: randomUUID() } }), 201);
  await pool.query('UPDATE timers SET started_at=$2 WHERE id=$1', [timer.id, '2026-10-07T09:00:00Z']);
  assert.equal(await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { action: 'stop', stopRequestId: randomUUID(), endedAt: '2026-10-07T10:00:00Z' } }), 409), frozen);
  const running = await expectStatus(await call(timerRoute.GET, worker, '/api/timer', { method: 'GET' }), 200);
  assert.deepEqual([running.id, running.stoppedAt], [timer.id, null]);
  assert.equal(await count('SELECT count(*)::int AS n FROM time_entries WHERE company_id=$1 AND deleted_at IS NULL', [companyId]), 1);
  const { rows: [sheet] } = await pool.query('SELECT state, version FROM timesheets WHERE id=$1', [approved.id]);
  assert.deepEqual(sheet, { state: 'approved', version: approved.version });
  await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { action: 'discard', timerId: timer.id, stopRequestId: randomUUID() } }), 200);

  // The company cutoff locks every date on or before it, for manual entries and imports alike.
  await expectStatus(await call(companyRoute.PATCH, admin, '/api/company', { method: 'PATCH', body: { cutoffLockDate: '2026-10-20' } }), 200);
  assert.equal((await expectStatus(await addEntry(worker, { projectId: target.id, workDate: '2026-10-20', seconds: 600 }), 409)).error, 'This day is locked. Ask an admin if something in it has to change.');
  await expectStatus(await addEntry(worker, { projectId: target.id, workDate: '2026-10-21', seconds: 600 }), 201);
  const imported = await expectStatus(await call(importRoute.POST, admin, '/api/imports', { body: { kind: 'time', dryRun: false, idempotencyKey: randomUUID(), csv: `email,date,client,project,seconds,notes\n${worker.email},2026-10-19,Client,${target.name},1800,Locked` } }), 200);
  assert.equal(imported.applied, 0);
  assert.deepEqual(imported.errors, [{ row: 2, error: 'This day is locked. Ask an admin if something in it has to change.' }]);
  assert.equal(await count("SELECT count(*)::int AS n FROM time_entries WHERE company_id=$1 AND work_date='2026-10-19'", [companyId]), 0);
});

test('the cutoff lock refuses edits, deletes, moves and timer stops on or before the cutoff for everyone, and only an admin can change it', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const worker = await person(companyId, 'member', { managerId: manager.id });
  const target = await project(companyId, [admin.id, worker.id]);
  const locked = 'This day is locked. Ask an admin if something in it has to change.';
  const early = await expectStatus(await addEntry(worker, { projectId: target.id, workDate: '2026-09-02', seconds: 1800, notes: 'early' }), 201);
  const late = await expectStatus(await addEntry(worker, { projectId: target.id, workDate: '2026-09-10', seconds: 1200, notes: 'late' }), 201);
  const setCutoff = (actor, cutoffLockDate) => call(companyRoute.PATCH, actor, '/api/company', { method: 'PATCH', body: { cutoffLockDate } });
  const patch = (actor, id, body) => call(entryRoute.PATCH, actor, '/api/time-entries', { method: 'PATCH', body: { id, ...body } });

  // Changing the cutoff is admin-only and audited.
  await expectStatus(await setCutoff(manager, '2026-09-05'), 403);
  await expectStatus(await setCutoff(worker, '2026-09-05'), 403);
  assert.equal((await expectStatus(await setCutoff(admin, '2026-09-05'), 200)).cutoffLockDate, '2026-09-05');
  const { rows: events } = await pool.query("SELECT actor_id, details FROM audit_events WHERE company_id=$1 AND action='cutoff_lock_changed'", [companyId]);
  assert.deepEqual(events.map((event) => [event.actor_id, event.details.cutoffLockDate]), [[admin.id, '2026-09-05']]);

  // Nobody, not even an admin, can change a date on or before the cutoff or move an entry into one.
  assert.equal(await expectStatus(await patch(worker, early.id, { expectedVersion: early.version, notes: 'edited' }), 409), locked);
  assert.equal(await expectStatus(await patch(admin, early.id, { expectedVersion: early.version, seconds: 600 }), 409), locked);
  assert.equal(await expectStatus(await patch(worker, early.id, { expectedVersion: early.version, workDate: '2026-09-08' }), 409), locked);
  assert.equal(await expectStatus(await call(entryRoute.DELETE, admin, '/api/time-entries', { method: 'DELETE', body: { id: early.id, expectedVersion: early.version } }), 409), locked);
  assert.equal(await expectStatus(await patch(worker, late.id, { expectedVersion: late.version, workDate: '2026-09-05' }), 409), locked);
  assert.equal((await expectStatus(await addEntry(admin, { projectId: target.id, workDate: '2026-09-05', seconds: 600 }), 409)).error, locked);
  assert.equal((await expectStatus(await addEntry(manager, { memberId: worker.id, projectId: target.id, workDate: '2026-09-01', seconds: 600 }), 409)).error, locked);

  // A timer started before the cutoff cannot be stopped into it and keeps running.
  const timer = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { projectId: target.id, clientRequestId: randomUUID() } }), 201);
  await pool.query('UPDATE timers SET started_at=$2 WHERE id=$1', [timer.id, '2026-09-04T09:00:00Z']);
  assert.equal(await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { action: 'stop', stopRequestId: randomUUID(), endedAt: '2026-09-04T10:00:00Z' } }), 409), locked);
  assert.deepEqual((await pool.query('SELECT stopped_at, stop_request_id FROM timers WHERE id=$1', [timer.id])).rows[0], { stopped_at: null, stop_request_id: null });
  await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { action: 'discard', timerId: timer.id, stopRequestId: randomUUID() } }), 200);

  // Nothing changed, and dates after the cutoff stay editable.
  const { rows } = await pool.query("SELECT id, to_char(work_date, 'YYYY-MM-DD') AS work_date, seconds, notes, version, deleted_at FROM time_entries WHERE company_id=$1 ORDER BY work_date", [companyId]);
  assert.deepEqual(rows, [
    { id: early.id, work_date: '2026-09-02', seconds: 1800, notes: 'early', version: 1, deleted_at: null },
    { id: late.id, work_date: '2026-09-10', seconds: 1200, notes: 'late', version: 1, deleted_at: null },
  ]);
  assert.equal((await expectStatus(await patch(worker, late.id, { expectedVersion: late.version, notes: 'still open' }), 200)).notes, 'still open');

  // Clearing the cutoff unlocks the earlier date again.
  await expectStatus(await setCutoff(admin, null), 200);
  assert.equal((await expectStatus(await patch(worker, early.id, { expectedVersion: early.version, notes: 'edited' }), 200)).notes, 'edited');
  assert.equal(await count("SELECT count(*)::int AS n FROM audit_events WHERE company_id=$1 AND action='cutoff_lock_changed'", [companyId]), 2);
});

test('only an admin can reopen an approved week, and only with a reason', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const worker = await person(companyId, 'member', { managerId: manager.id });
  const target = await project(companyId, [worker.id]);
  const week = '2026-09-07';
  await entry(worker, target.id, '2026-09-08', 3600);
  const approved = await approve(manager, await submit(worker, week));
  const reopen = (actor, reason) => transition(actor, { action: 'reopen', memberId: worker.id, weekStartDate: week, expectedVersion: approved.version, reason });

  await expectStatus(await reopen(manager, 'Manager wants changes'), 403);
  await expectStatus(await reopen(worker, 'Member wants changes'), 403);
  await expectStatus(await reopen(admin), 400);
  await expectStatus(await reopen(admin, '   '), 400);
  const reopened = await expectStatus(await reopen(admin, 'Client disputed Tuesday'), 200);
  assert.deepEqual([reopened.state, reopened.revision, reopened.version], ['draft', approved.revision + 1, approved.version + 1]);
  const { rows: [event] } = await pool.query("SELECT details FROM audit_events WHERE company_id=$1 AND action='reopen' AND subject=$2", [companyId, approved.id]);
  assert.equal(event.details.reason, 'Client disputed Tuesday');
  await expectStatus(await addEntry(worker, { projectId: target.id, workDate: '2026-09-09', seconds: 600 }), 201);
});

test('a concurrent approve and entry edit on the same week: exactly one wins and the other gets 409', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const worker = await person(companyId, 'member', { managerId: manager.id });
  const target = await project(companyId, [worker.id]);
  const week = '2026-08-03';
  const created = await expectStatus(await addEntry(worker, { projectId: target.id, workDate: '2026-08-04', seconds: 3600, notes: 'start' }), 201);
  let sheet = await submit(worker, week);
  for (let round = 0; round < 8; round += 1) {
    const { rows: [current] } = await pool.query('SELECT version, notes FROM time_entries WHERE id=$1', [created.id]);
    const [approval, edit] = await Promise.all([
      transition(manager, { action: 'approve', memberId: worker.id, weekStartDate: week, expectedVersion: sheet.version }),
      call(entryRoute.PATCH, worker, '/api/time-entries', { method: 'PATCH', body: { id: created.id, expectedVersion: current.version, notes: `round ${round}` } }),
    ]);
    const statuses = [approval.status, edit.status];
    assert.deepEqual(sorted(statuses), [200, 409], `round ${round}: ${statuses}`);
    const { rows: [after] } = await pool.query('SELECT t.state, e.notes FROM timesheets t, time_entries e WHERE t.id=$1 AND e.id=$2', [sheet.id, created.id]);
    if (approval.status === 200) {
      // The edit was refused, so the approved snapshot still matches the stored entry.
      assert.deepEqual(after, { state: 'approved', notes: current.notes });
      await expectStatus(await transition(admin, { action: 'reopen', memberId: worker.id, weekStartDate: week, expectedVersion: (await approval.json()).version, reason: `round ${round}` }), 200);
    } else {
      // The edit returned the submitted week to draft, so the stale approval was refused.
      assert.deepEqual(after, { state: 'draft', notes: `round ${round}` });
    }
    sheet = await submit(worker, week);
  }
});

test('concurrent timer starts create one timer, and a repeated or concurrent stop with the same stopRequestId is idempotent', async () => {
  const companyId = await company();
  const worker = await person(companyId, 'member');
  const target = await project(companyId, [worker.id]);
  const starts = await Promise.all(Array.from({ length: 6 }, () => call(timerRoute.POST, worker, '/api/timer', { body: { projectId: target.id, clientRequestId: randomUUID() } })));
  const bodies = await Promise.all(starts.map(async (response) => ({ status: response.status, body: await response.json() })));
  assert.equal(bodies.filter((result) => result.status === 201).length, 1, JSON.stringify(bodies));
  assert.ok(bodies.every((result) => [200, 201, 409].includes(result.status)));
  const running = (await pool.query('SELECT id FROM timers WHERE company_id=$1 AND stopped_at IS NULL', [companyId])).rows;
  assert.equal(running.length, 1);
  assert.ok(bodies.filter((result) => result.status !== 409).every((result) => result.body.id === running[0].id));
  assert.equal(await count('SELECT count(*)::int AS n FROM timers WHERE company_id=$1', [companyId]), 1);

  // A stop milliseconds after start is a rejected zero-second interval, so give the timer a real duration.
  await pool.query("UPDATE timers SET started_at = now() - interval '10 minutes' WHERE id=$1", [running[0].id]);
  const stopRequestId = randomUUID();
  const endedAt = new Date().toISOString();
  const stop = () => call(timerRoute.POST, worker, '/api/timer', { body: { action: 'stop', stopRequestId, endedAt } });
  const stops = [...await Promise.all([stop(), stop(), stop()]), await stop()];
  const results = await Promise.all(stops.map((response) => expectStatus(response, 200)));
  assert.ok(results.every((result) => result.timer.id === running[0].id && result.timer.stopRequestId === stopRequestId));
  const entryIds = sorted(results[0].entries.map((item) => item.id));
  assert.ok(entryIds.length >= 1);
  assert.ok(results.every((result) => JSON.stringify(sorted(result.entries.map((item) => item.id))) === JSON.stringify(entryIds)));
  assert.equal(await count('SELECT count(*)::int AS n FROM time_entries WHERE company_id=$1 AND timer_id=$2', [companyId, running[0].id]), entryIds.length);
});

test('time crossing local midnight and DST changes splits into per-day totals that add up exactly', async () => {
  const utcCompany = await company();
  const utcWorker = await person(utcCompany, 'member');
  const utcProject = await project(utcCompany, [utcWorker.id]);
  const midnight = await expectStatus(await addEntry(utcWorker, { projectId: utcProject.id, workDate: '2026-10-06', startedAt: '2026-10-06T23:00:00Z', endedAt: '2026-10-07T01:00:00Z' }), 201);
  assert.deepEqual(midnight.map((item) => [item.workDate, item.seconds]), [['2026-10-06', 3600], ['2026-10-07', 3600]]);

  // America/New_York falls back on 1 November 2026: 23:30 EDT to 02:30 EST is four real hours.
  const nyCompany = await company({ timezone: 'America/New_York' });
  const nyWorker = await person(nyCompany, 'member');
  const nyProject = await project(nyCompany, [nyWorker.id]);
  const timer = await expectStatus(await call(timerRoute.POST, nyWorker, '/api/timer', { body: { projectId: nyProject.id, clientRequestId: randomUUID() } }), 201);
  await pool.query('UPDATE timers SET started_at=$2 WHERE id=$1', [timer.id, '2026-11-01T03:30:00Z']);
  const stopped = await expectStatus(await call(timerRoute.POST, nyWorker, '/api/timer', { body: { action: 'stop', stopRequestId: randomUUID(), endedAt: '2026-11-01T07:30:00Z' } }), 200);
  assert.deepEqual(stopped.entries.map((item) => [item.workDate, item.seconds]), [['2026-10-31', 1800], ['2026-11-01', 12600]]);
  assert.equal((await dbTotals(nyCompany, '2026-10-31', '2026-11-01')).seconds, 14400);

  // Europe/London springs forward on 29 March 2026: the person's own timezone decides the split.
  const londonWorker = await person(utcCompany, 'member', { timezone: 'Europe/London' });
  await pool.query('INSERT INTO project_members (company_id, project_id, member_id) VALUES ($1,$2,$3)', [utcCompany, utcProject.id, londonWorker.id]);
  const spring = await expectStatus(await addEntry(londonWorker, { projectId: utcProject.id, workDate: '2026-03-28', startedAt: '2026-03-28T23:00:00Z', endedAt: '2026-03-29T02:00:00Z' }), 201);
  assert.deepEqual(spring.map((item) => [item.workDate, item.seconds]), [['2026-03-28', 3600], ['2026-03-29', 7200]]);
  assert.equal((await dbTotals(utcCompany, '2026-03-28', '2026-03-29', [londonWorker.id])).seconds, 10800);
});

test('an interval extending past the target member’s date window creates no time entries', async (t) => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const worker = await person(companyId, 'member', { timezone: 'America/New_York' });
  const target = await project(companyId, [worker.id]);
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-01-10T02:00:00Z') });

  const error = await expectStatus(await addEntry(admin, {
    memberId: worker.id,
    projectId: target.id,
    workDate: '2026-01-10',
    startedAt: '2026-01-11T04:30:00Z',
    endedAt: '2026-01-11T05:30:00Z',
  }), 400);
  assert.equal(error.error, 'This day is still to come. Time can be added up to tomorrow.');
  assert.equal(await count('SELECT count(*)::int AS n FROM time_entries WHERE company_id=$1', [companyId]), 0);
});

test('both CSV exports reconcile exactly with the database across people and approved weeks', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const workers = [await person(companyId, 'member'), await person(companyId, 'member'), await person(companyId, 'member')];
  const target = await project(companyId, workers.map((worker) => worker.id));
  const weeks = ['2026-06-01', '2026-06-08', '2026-06-15'];
  const plan = [];
  for (const [w, worker] of workers.entries()) {
    for (const [k, week] of weeks.entries()) {
      for (let day = 0; day < 3; day += 1) {
        const date = new Date(`${week}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + day);
        await entry(worker, target.id, date.toISOString().slice(0, 10), 600 * (w + 1) + 37 * k + day, { billable: (w + k + day) % 2 === 0 });
      }
      // The last week of the last person stays submitted: it is exported as entries but not as approved.
      const sheet = await submit(worker, week);
      if (!(w === 2 && k === 2)) { await approve(admin, sheet); plan.push({ worker, week }); }
    }
  }

  const approvedRows = parseCsv(await exportText(await call(exportRoute.GET, admin, '/api/exports?kind=approved', { method: 'GET' })));
  assert.deepEqual(approvedRows[0], ['timesheet_id', 'person', 'email', 'week_start', 'revision', 'sha256', 'snapshot', 'total_seconds', 'billable_seconds']);
  const body = approvedRows.slice(1, -1);
  assert.equal(body.length, plan.length);
  let approvedSeconds = 0; let approvedBillable = 0;
  for (const row of body) {
    const { rows: [sheet] } = await pool.query('SELECT member_id, to_char(week_start_date, \'YYYY-MM-DD\') AS week FROM timesheets WHERE id=$1', [row[0]]);
    const end = new Date(`${sheet.week}T00:00:00Z`); end.setUTCDate(end.getUTCDate() + 6);
    const totals = await dbTotals(companyId, sheet.week, end.toISOString().slice(0, 10), [sheet.member_id]);
    assert.deepEqual([Number(row[7]), Number(row[8])], [totals.seconds, totals.billable]);
    assert.deepEqual(JSON.parse(row[6]).totals, { totalSeconds: totals.seconds, billableSeconds: totals.billable });
    approvedSeconds += totals.seconds; approvedBillable += totals.billable;
  }
  assert.deepEqual(approvedRows.at(-1), ['TOTAL', '', '', '', '', '', '', String(approvedSeconds), String(approvedBillable)]);

  const entryRows = entryCsv(await exportText(await call(exportRoute.GET, admin, '/api/exports?kind=entries&from=2026-06-01&to=2026-06-21', { method: 'GET' })));
  const totals = await dbTotals(companyId, '2026-06-01', '2026-06-21');
  assert.equal(entryRows.length - 2, totals.rows);
  assert.equal(entryRows.slice(1, -1).reduce((sum, row) => sum + Number(row[8]), 0), totals.seconds);
  assert.deepEqual([entryRows.at(-1)[0], Number(entryRows.at(-1)[8]), Number(entryRows.at(-1)[13])], ['TOTAL', totals.seconds, totals.billable]);
  assert.equal(totals.rows, 27);
});

test('imports are idempotent per key and file, and a re-sent file cannot create duplicate entries', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const worker = await person(companyId, 'member');
  const target = await project(companyId, [worker.id]);
  const csv = `email,date,client,project,seconds,notes\n${worker.email},2026-07-06,Client,${target.name},1800,One\n${worker.email},2026-07-07,Client,${target.name},2400,Two\n`;
  const send = (idempotencyKey, file, dryRun = false) => call(importRoute.POST, admin, '/api/imports', { body: { kind: 'time', dryRun, idempotencyKey, csv: file } });
  const key = randomUUID();
  const first = await expectStatus(await send(key, csv), 200);
  assert.deepEqual([first.applied, first.errors], [2, []]);
  const again = await expectStatus(await send(key, csv), 200);
  assert.equal(again.batch.id, first.batch.id);
  assert.equal(await count('SELECT count(*)::int AS n FROM time_entries WHERE company_id=$1', [companyId]), 2);
  await expectStatus(await send(key, csv.replace('2400', '2500')), 409);
  const resent = await expectStatus(await send(randomUUID(), csv), 200);
  assert.equal(resent.applied, 0);
  assert.deepEqual(resent.errors.map((error) => error.error), ['The same time is already there.', 'The same time is already there.']);
  const preview = await expectStatus(await send(randomUUID(), csv, true), 200);
  assert.equal(preview.errors.length, 2);
  assert.equal(await count('SELECT count(*)::int AS n FROM time_entries WHERE company_id=$1', [companyId]), 2);
  assert.equal(await count('SELECT count(*)::int AS n FROM import_batches WHERE company_id=$1', [companyId]), 3);
});

test('stored imports remain retryable after CSV validation changes and key conflicts take precedence', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const idempotencyKey = randomUUID();
  const csv = 'client,project,legacy\nStudio,Draft,archived';
  const data = { client: 'Studio', project: 'Draft', legacy: 'archived' };
  const digest = (value) => createHash('sha256').update(value).digest('hex');
  const { rows: [{ id: batchId }] } = await pool.query(
    `INSERT INTO import_batches (company_id, kind, file_sha256, idempotency_key, dry_run, result)
     VALUES ($1, 'projects', $2, $3, true, $4) RETURNING id`,
    [companyId, digest(csv), idempotencyKey, { total: 1, errors: [] }],
  );
  await pool.query(
    `INSERT INTO import_rows (company_id, batch_id, row_number, data, row_hash, status)
     VALUES ($1, $2, 2, $3, $4, 'pending')`,
    [companyId, batchId, data, digest(JSON.stringify(data))],
  );
  const send = (file, dryRun) => call(importRoute.POST, admin, '/api/imports', {
    body: { kind: 'projects', csv: file, dryRun, idempotencyKey },
  });

  const preview = await expectStatus(await send(csv, true), 200);
  assert.equal(preview.batch.id, batchId);
  assert.deepEqual(preview.preview, [{ row: 2, data, error: null }]);
  assert.deepEqual(preview.errors, []);
  assert.deepEqual(await expectStatus(await send(csv.replace('Draft', 'Revision'), true), 409), {
    error: 'The idempotency key is already used for a different CSV or import kind.',
  });
  const applied = await expectStatus(await send(csv, false), 200);
  assert.equal(applied.batch.id, batchId);
  assert.deepEqual([applied.applied, applied.errors], [1, []]);
  assert.equal(await count('SELECT count(*)::int AS n FROM import_batches WHERE company_id=$1', [companyId]), 1);
  assert.equal(await count('SELECT count(*)::int AS n FROM import_rows WHERE company_id=$1', [companyId]), 1);
  assert.equal(await count('SELECT count(*)::int AS n FROM projects WHERE company_id=$1 AND name=$2', [companyId, data.project]), 1);
});

test('CSV import rejects invalid headers and dimensions before saving a preview', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const send = (kind, csv) => call(importRoute.POST, admin, '/api/imports', { body: { kind, csv, dryRun: true, idempotencyKey: randomUUID() } });
  const header = 'client,project,code,billable,task,TaskBillable';
  const row = '"Studio, North",Draft,P,true,Research,false';
  const atLimit = [header, ...Array(1_000).fill(row)].join('\r\n');

  for (const [kind, csv, error] of [
    ['people', 'email,Email\nmember@tempo.test,member@tempo.test', 'The first line names one column twice.'],
    ['time', 'email,date,seconds,code,timezone\nmember@tempo.test,2026-07-06,120,P,UTC', 'The first line names a column the app does not know.'],
    ['people', 'role,timezone\nmember,UTC', 'CSV header must include email.'],
    ['time', 'date,seconds,code\n2026-07-06,120,P', 'CSV header must include email.'],
    ['projects', `client,project\n${row}`, 'One line has more columns than the first line.'],
    ['projects', `${atLimit}\r\n${row}`, 'CSV must contain at most 1000 data rows.'],
  ]) {
    assert.ok(Buffer.byteLength(csv) < 128_000);
    assert.deepEqual(await expectStatus(await send(kind, csv), 400), { error });
  }
  assert.equal(await count('SELECT count(*)::int AS n FROM import_batches WHERE company_id=$1', [companyId]), 0);
  assert.equal(await count('SELECT count(*)::int AS n FROM import_rows WHERE company_id=$1', [companyId]), 0);

  const preview = await expectStatus(await send('projects', atLimit), 200);
  assert.deepEqual(preview.errors, []);
  assert.equal(preview.preview.length, 1_000);
  assert.deepEqual(preview.preview.at(-1), {
    row: 1_001,
    data: { client: 'Studio, North', project: 'Draft', code: 'P', billable: 'true', task: 'Research', taskBillable: 'false' },
    error: null,
  });
});

test('people import dry-run rejects addresses without a Tempo account before apply', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const missing = `missing-${randomUUID()}@tempo.test`;
  const key = randomUUID();
  const csv = `email,role\n${missing},member`;
  const preview = await expectStatus(await call(importRoute.POST, admin, '/api/imports', { body: { kind: 'people', dryRun: true, idempotencyKey: key, csv } }), 200);
  assert.deepEqual(preview.errors, [{ row: 2, error: 'This person has no account yet. Invite them under People.' }]);
  const applied = await expectStatus(await call(importRoute.POST, admin, '/api/imports', { body: { kind: 'people', dryRun: false, idempotencyKey: key, csv } }), 200);
  assert.deepEqual(applied.errors, [{ row: 2, error: 'This person has no account yet. Invite them under People.' }]);
  assert.equal(await count('SELECT count(*)::int AS n FROM members WHERE company_id=$1', [companyId]), 1);
});

test('project imports preserve task billability and time imports validate assignment, archive, future and locked weeks', async () => {
  const companyId = await company(); const admin = await person(companyId, 'admin'); const worker = await person(companyId, 'member');
  const label = `Imported ${randomUUID()}`; const code = `IMP-${randomUUID().slice(0, 8)}`;
  const created = await expectStatus(await call(importRoute.POST, admin, '/api/imports', { body: { kind: 'projects', dryRun: false, idempotencyKey: randomUUID(), csv: `client,project,code,task,taskBillable\n${label},Migration work,${code},Research,false` } }), 200);
  assert.equal(created.applied, 1);
  const task = (await pool.query('SELECT billable FROM tasks WHERE company_id=$1 AND name=$2', [companyId, 'Research'])).rows[0]; assert.equal(task.billable, false);
  const projectRow = (await pool.query('SELECT id FROM projects WHERE company_id=$1 AND code=$2', [companyId, code])).rows[0];
  await pool.query('INSERT INTO project_members (company_id, project_id, member_id) VALUES ($1,$2,$3)', [companyId, projectRow.id, worker.id]);
  const codeMatch = await expectStatus(await call(importRoute.POST, admin, '/api/imports', { body: { kind: 'time', dryRun: true, idempotencyKey: randomUUID(), csv: `email,date,code,seconds\n${worker.email},2026-07-06,${code},120` } }), 200);
  assert.equal(codeMatch.errors.length, 0);
  const other = await person(companyId, 'member'); const otherEmail = other.email;
  const validation = await expectStatus(await call(importRoute.POST, admin, '/api/imports', { body: { kind: 'time', dryRun: true, idempotencyKey: randomUUID(), csv: `email,date,code,seconds\n${otherEmail},2026-07-06,${code},120\n${worker.email},2099-01-01,${code},120` } }), 200);
  assert.deepEqual(validation.errors.map((item) => item.error), ['This person is not on the project. Add them to it first.', 'This day is still to come. Time can be added up to tomorrow.']);
  await pool.query('UPDATE projects SET archived_at=now() WHERE id=$1', [projectRow.id]);
  const archived = await expectStatus(await call(importRoute.POST, admin, '/api/imports', { body: { kind: 'time', dryRun: true, idempotencyKey: randomUUID(), csv: `email,date,code,seconds\n${worker.email},2026-07-06,${code},120` } }), 200);
  assert.equal(archived.errors[0].error, 'This project is archived. Choose another one.');
});

test('company reminder weekdays and minute-precision times are saved and reminder scheduling uses them', async () => {
  const companyId = await company(); const admin = await person(companyId, 'admin');
  const saved = await expectStatus(await call(companyRoute.PATCH, admin, '/api/company', { body: { reminderSubmitWeekday: 5, reminderSubmitHour: 16, reminderSubmitMinute: 35, reminderReviewWeekday: 2, reminderReviewHour: 8, reminderReviewMinute: 10 } }), 200);
  assert.deepEqual([saved.reminderSubmitWeekday, saved.reminderSubmitHour, saved.reminderSubmitMinute, saved.reminderReviewWeekday, saved.reminderReviewHour, saved.reminderReviewMinute], [5, 16, 35, 2, 8, 10]);
  const { reminderDueAt } = await import('../app/lib/jobs.ts');
  assert.equal(reminderDueAt('2026-11-23', 1, 5, 16, 'UTC', 35).toISOString(), '2026-11-27T16:35:00.000Z');
  const invalid = await call(companyRoute.PATCH, admin, '/api/company', { body: { reminderSubmitMinute: 60 } }); assert.equal(invalid.status, 400);
});

test('clients and projects can be restored after archiving while their existing time history remains', async () => {
  const companyId = await company(); const admin = await person(companyId, 'admin'); const worker = await person(companyId, 'member'); const target = await project(companyId, [worker.id]);
  await entry(worker, target.id, '2026-11-03', 900);
  const refused = await expectStatus(await call(clientRoute.PATCH, admin, '/api/clients', { body: { id: target.clientId, archived: true } }), 409);
  assert.match(refused.error, /still has an active project/);
  await expectStatus(await call((await import('../app/api/projects/route.ts')).PATCH, admin, '/api/projects', { body: { id: target.id, archived: true } }), 200);
  await expectStatus(await call(clientRoute.PATCH, admin, '/api/clients', { body: { id: target.clientId, archived: true } }), 200);
  const clientRestored = await expectStatus(await call(clientRoute.PATCH, admin, '/api/clients', { body: { id: target.clientId, archived: false } }), 200);
  assert.equal(clientRestored.archivedAt, null);
  const archived = await expectStatus(await call((await import('../app/api/projects/route.ts')).PATCH, admin, '/api/projects', { body: { id: target.id, archived: true } }), 200);
  assert.ok(archived.archivedAt);
  const restored = await expectStatus(await call((await import('../app/api/projects/route.ts')).PATCH, admin, '/api/projects', { body: { id: target.id, restore: true } }), 200);
  assert.equal(restored.archivedAt, null);
  assert.equal(await count('SELECT count(*)::int AS n FROM time_entries WHERE company_id=$1 AND project_id=$2 AND deleted_at IS NULL', [companyId, target.id]), 1);
});

test('manager invitations require mailbox proof for enrollment and the invited session for acceptance', async () => {
  const companyId = await company();
  const manager = await person(companyId, 'manager');
  const email = `${randomUUID()}@tempo.test`;
  const create = async (actor) => {
    const acknowledgment = await expectStatus(await call(invitationRoute.POST, actor, '/api/invitations', { body: { email } }), 202);
    assert.deepEqual(acknowledgment, { message: 'Invitation request received.', emailReady: mailConfigured() });
    const { rows: [job] } = await pool.query(`
      SELECT j.payload FROM company_invitations i JOIN delivery_jobs j
        ON j.company_id=i.company_id AND j.event_key='invitation:' || i.id
      WHERE i.company_id=$1 AND i.email=$2`, [actor.companyId, email]);
    return unseal(job.payload);
  };
  const mail = await create(manager);
  const token = new URL(mail.link).pathname.split('/').at(-1);
  const proof = new URLSearchParams(new URL(mail.link).hash.slice(1)).get('proof');
  assert.equal(mail.to, email);
  assert.match(proof, /^[A-Za-z0-9_-]{43}$/);

  const guest = { cookie: '', companyId };
  const enroll = (proof) => call(authHttp.POST, guest, '/api/auth/sign-up/email', {
    body: { name: 'Invited teammate', email, password: randomUUID(), token, proof },
  });
  const accept = (actor, token) => call(invitationRoute.POST, actor, '/api/invitations', { body: { action: 'accept', token } });
  for (const credential of [undefined, token]) {
    const denied = await enroll(credential);
    await expectStatus(denied, 403);
    assert.equal(denied.headers.get('set-cookie'), null);
  }
  await expectStatus(await accept(guest, token), 401);
  await expectStatus(await accept(manager, token), 403);
  assert.equal(await count('SELECT count(*)::int AS n FROM "user" WHERE email=$1', [email]), 0);
  assert.equal(await count('SELECT count(*)::int AS n FROM members WHERE company_id=$1', [companyId]), 1);

  const enrolled = await enroll(proof);
  const { user } = await expectStatus(enrolled, 200);
  trackUser(user.id);
  const recipient = { ...guest, cookie: enrolled.headers.get('set-cookie').split(';')[0] };
  const replay = await enroll(proof);
  await expectStatus(replay, 403);
  assert.equal(replay.headers.get('set-cookie'), null);
  const { member } = await expectStatus(await accept(recipient, token), 201);
  assert.deepEqual([member.companyId, member.userId, member.role, member.managerId], [companyId, user.id, 'member', manager.id]);
  await expectStatus(await accept(recipient, token), 410);

  const otherCompany = await company();
  const otherManager = await person(otherCompany, 'manager');
  const otherMail = await create(otherManager);
  const existing = await expectStatus(await accept(recipient, new URL(otherMail.link).pathname.split('/').at(-1)), 201);
  assert.deepEqual([existing.member.companyId, existing.member.userId, existing.member.role], [otherCompany, user.id, 'member']);
});

test('a busy invitation returns promptly while its first enrollment commits one account and session', async (t) => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const unrelatedAdmin = await person(await company(), 'admin');
  const email = `${randomUUID()}@tempo.test`;
  const { invitation, token } = await expectStatus(
    await call(invitationRoute.POST, admin, '/api/invitations', { body: { email } }), 201,
  );
  const { rows: [job] } = await pool.query('SELECT payload FROM delivery_jobs WHERE event_key=$1', [`invitation:${invitation.id}`]);
  const proof = new URLSearchParams(new URL(unseal(job.payload).link).hash.slice(1)).get('proof');
  const guest = { cookie: '', companyId };
  const enroll = (mailboxProof) => call(authHttp.POST, guest, '/api/auth/sign-up/email', {
    body: { name: 'Invited teammate', email, password: randomUUID(), token, proof: mailboxProof },
  });

  const { promise: paused, resolve: markPaused } = Promise.withResolvers();
  const { promise: released, resolve: resume } = Promise.withResolvers();
  const fetch = globalThis.fetch;
  const interceptor = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (new URL(url).pathname === '/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword'
        && JSON.parse(options.body).email === email) {
      interceptor.mock.restore();
      markPaused();
      await released;
    }
    return fetch(url, options);
  });

  const winner = enroll(proof);
  const requests = [];
  const deadline = new AbortController();
  let enrolled;
  let user;
  try {
    await Promise.race([paused, winner.then((response) => {
      assert.fail(`Expected enrollment to pause at identity verification, received ${response.status}`);
    })]);
    requests.push(
      enroll(proof),
      enroll(randomBytes(32).toString('base64url')),
      call(meRoute.GET, unrelatedAdmin, '/api/me', { method: 'GET' }),
    );
    const [busy, invalid, unrelated] = await Promise.race([
      Promise.all(requests),
      delay(2000, undefined, { signal: deadline.signal, ref: false }).then(() => {
        assert.fail('Requests did not finish while identity enrollment was paused');
      }),
    ]);
    await expectStatus(busy, 503);
    assert.equal(busy.headers.get('retry-after'), '1');
    assert.equal(busy.headers.get('set-cookie'), null);
    await expectStatus(invalid, 403);
    assert.equal(invalid.headers.get('set-cookie'), null);
    assert.equal((await expectStatus(unrelated, 200)).member.id, unrelatedAdmin.id);
  } finally {
    deadline.abort();
    resume();
    await Promise.allSettled(requests);
    enrolled = await winner;
    if (enrolled.ok) {
      ({ user } = await enrolled.json());
      trackUser(user.id);
    }
  }
  assert.equal(enrolled.status, 200);
  assert.ok(enrolled.headers.get('set-cookie'));
  await expectStatus(await enroll(proof), 403);
  assert.equal(await count('SELECT count(*)::int AS n FROM "user" WHERE email=$1', [email]), 1);
  assert.equal(await count('SELECT count(*)::int AS n FROM session WHERE user_id=$1', [user.id]), 1);
  assert.equal(await count("SELECT count(*)::int AS n FROM verification WHERE id=$1 AND identifier='tempo-invite:consumed'", [`tempo-invite:${invitation.id}`]), 1);
});

test('a manager can send a pending invitation again until it is used, without changing its assignment', async () => {
  const companyId = await company();
  const manager = await person(companyId, 'manager');
  const otherManager = await person(companyId, 'manager');
  const foreignAdmin = await person(await company(), 'admin');
  const teamId = await team(companyId, 'Design');
  const email = `${randomUUID()}@tempo.test`;
  const oldToken = createHash('sha256').update(randomUUID()).digest('base64url');
  const { rows: [{ id }] } = await pool.query(
    `INSERT INTO company_invitations (company_id, email, role, manager_id, team_id, token_hash, expires_at)
     VALUES ($1, $2, 'member', $3, $4, $5, now() + interval '1 day') RETURNING id`,
    [companyId, email, manager.id, teamId, createHash('sha256').update(oldToken).digest('hex')],
  );
  const list = () => call(invitationRoute.GET, manager, '/api/invitations', { method: 'GET' });
  const replace = (actor, invitationId = id) => call(invitationRoute.POST, actor, '/api/invitations', {
    body: { action: 'replace', invitationId, email: otherManager.email, role: 'admin', managerId: otherManager.id, teamId: null },
  });
  assert.equal((await expectStatus(await list(), 200)).find(item => item.id === id).canReplace, true);
  await expectStatus(await replace(otherManager), 404);
  await expectStatus(await replace(foreignAdmin), 404);
  const results = await Promise.all([replace(manager), replace(manager)]);
  assert.deepEqual(results.map(response => response.status).sort(), [201, 409]);
  const created = await expectStatus(results.find(response => response.status === 201), 201);
  const { invitation, token } = created;
  assert.notEqual(invitation.id, id);
  assert.notEqual(token, oldToken);
  assert.deepEqual([invitation.email, invitation.role, invitation.managerId, invitation.teamId], [email, 'member', manager.id, teamId]);
  const invitations = await expectStatus(await list(), 200);
  assert.equal(invitations.find(item => item.id === id).status, 'revoked');
  assert.equal(invitations.find(item => item.id === invitation.id).canReplace, true);
  const { rows: [job] } = await pool.query('SELECT company_id, payload FROM delivery_jobs WHERE event_key=$1', [`invitation:${invitation.id}`]);
  const mail = unseal(job.payload);
  const mailLink = new URL(mail.link);
  const proof = new URLSearchParams(mailLink.hash.slice(1)).get('proof');
  assert.equal(job.company_id, companyId);
  assert.equal(mail.to, email);
  assert.equal(mailLink.pathname, created.acceptPath);
  assert.match(proof, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(!JSON.stringify(created).includes(proof));

  const guest = { cookie: '', companyId };
  const enroll = (token, proof) => call(authHttp.POST, guest, '/api/auth/sign-up/email', {
    body: { name: 'Legacy invitee', email, password: randomUUID(), token, proof },
  });
  const oldLink = await enroll(oldToken);
  await expectStatus(oldLink, 403);
  assert.equal(oldLink.headers.get('set-cookie'), null);
  const enrolled = await enroll(token, proof);
  const { user } = await expectStatus(enrolled, 200);
  trackUser(user.id);
  const replay = await enroll(token, proof);
  await expectStatus(replay, 403);
  assert.equal(replay.headers.get('set-cookie'), null);
  const recipient = { ...guest, cookie: enrolled.headers.get('set-cookie').split(';')[0] };
  const accept = (token) => call(invitationRoute.POST, recipient, '/api/invitations', { body: { action: 'accept', token } });
  await expectStatus(await accept(oldToken), 410);
  const { member } = await expectStatus(await accept(token), 201);
  assert.deepEqual([member.companyId, member.userId, member.role, member.managerId, member.teamId], [companyId, user.id, 'member', manager.id, teamId]);
  await expectStatus(await replace(manager, invitation.id), 409);
  await expectStatus(await accept(token), 410);

  // A signed-in recipient can still use an unchanged legacy link to join another workspace.
  const existingCompany = await company();
  const existingToken = createHash('sha256').update(randomUUID()).digest('base64url');
  await pool.query(
    `INSERT INTO company_invitations (company_id, email, role, token_hash, expires_at)
     VALUES ($1, $2, 'member', $3, now() + interval '1 day')`,
    [existingCompany, email, createHash('sha256').update(existingToken).digest('hex')],
  );
  const existing = await expectStatus(await accept(existingToken), 201);
  assert.deepEqual([existing.member.companyId, existing.member.userId], [existingCompany, user.id]);
});

test('invitation responses omit company and token hashes while managers only see their invitations', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const otherManager = await person(companyId, 'manager');
  const member = await person(companyId, 'member');
  const create = (actor, email, managerId) => call(invitationRoute.POST, actor, '/api/invitations', { body: { email, ...(managerId ? { managerId } : {}) } });
  const managerInvite = await expectStatus(await create(admin, `${randomUUID()}@tempo.test`, manager.id), 201);
  const otherManagerInvite = await expectStatus(await create(admin, `${randomUUID()}@tempo.test`, otherManager.id), 201);
  const adminInvite = await expectStatus(await create(admin, `${randomUUID()}@tempo.test`, null), 201);
  const managerEmail = `${randomUUID()}@tempo.test`;
  await expectStatus(await create(manager, managerEmail), 202);
  const otherCompanyId = await company();
  const otherCompanyAdmin = await person(otherCompanyId, 'admin');
  const foreignInvite = await expectStatus(await create(otherCompanyAdmin, `${randomUUID()}@tempo.test`), 201);

  for (const created of [managerInvite, otherManagerInvite, adminInvite, foreignInvite]) {
    assert.ok(created.token);
    assert.equal(created.acceptPath, `/invite/${created.token}`);
    assert.equal(Object.hasOwn(created.invitation, 'companyId'), false);
    assert.equal(Object.hasOwn(created.invitation, 'tokenHash'), false);
    assert.equal(Object.hasOwn(created.invitation, 'token_hash'), false);
  }

  const adminList = await expectStatus(await call(invitationRoute.GET, admin, '/api/invitations', { method: 'GET' }), 200);
  assert.equal(adminList.length, 4);
  assert.ok(adminList.some((invite) => invite.id === managerInvite.invitation.id));
  assert.ok(adminList.some((invite) => invite.id === otherManagerInvite.invitation.id));
  assert.ok(adminList.some((invite) => invite.id === adminInvite.invitation.id));
  assert.ok(adminList.some((invite) => invite.email === managerEmail));

  const managerList = await expectStatus(await call(invitationRoute.GET, manager, '/api/invitations', { method: 'GET' }), 200);
  assert.deepEqual(managerList.map((invite) => invite.id), [managerInvite.invitation.id]);
  assert.ok(managerList.every((invite) => invite.managerId === manager.id));
  for (const invite of [...adminList, ...managerList]) {
    assert.equal(Object.hasOwn(invite, 'companyId'), false);
    assert.equal(Object.hasOwn(invite, 'tokenHash'), false);
    assert.equal(Object.hasOwn(invite, 'token_hash'), false);
  }
  assert.ok(!managerList.some((invite) => [otherManagerInvite.invitation.id, adminInvite.invitation.id, foreignInvite.invitation.id].includes(invite.id)));
  await expectStatus(await call(invitationRoute.GET, member, '/api/invitations', { method: 'GET' }), 403);
});

test('pending invitation conflicts log only safe metadata and manager submissions keep pending state private', async (t) => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const otherManager = await person(companyId, 'manager');
  const pending = `${randomUUID()}@tempo.test`;
  const fresh = `${randomUUID()}@tempo.test`;
  const create = (actor, email, assignment = {}) => call(invitationRoute.POST, actor, '/api/invitations', { body: { email, ...assignment } });
  const list = () => call(invitationRoute.GET, manager, '/api/invitations', { method: 'GET' });
  await expectStatus(await create(admin, pending, { managerId: otherManager.id }), 201);
  const baseline = await expectStatus(await list(), 200);
  const log = t.mock.method(console, 'error', () => {});

  const accepted = await create(manager, fresh);
  const conflict = await create(manager, pending);
  assert.deepEqual([...accepted.headers], [...conflict.headers]);
  assert.deepEqual(await expectStatus(accepted, 202), { message: 'Invitation request received.', emailReady: mailConfigured() });
  assert.deepEqual(await expectStatus(conflict, 202), { message: 'Invitation request received.', emailReady: mailConfigured() });
  assert.deepEqual(await expectStatus(await list(), 200), baseline);

  const badTeam = { teamId: await team(await company(), 'Other company') };
  const invalid = { error: 'Something chosen here no longer exists. Load the page again.' };
  assert.deepEqual(await expectStatus(await create(manager, `${randomUUID()}@tempo.test`, badTeam), 400), invalid);
  assert.deepEqual(await expectStatus(await create(manager, pending, badTeam), 400), invalid);

  const duplicate = await create(admin, pending);
  assert.deepEqual(await expectStatus(duplicate, 409), { error: 'This person already has an open invitation.' });
  assert.equal(log.mock.callCount(), 2);
  for (const { arguments: args } of log.mock.calls) {
    const [event, metadata] = args;
    assert.deepEqual(args, ['route_error', { category: 'database', sqlState: '23505', errorId: metadata.errorId }]);
    assert.match(metadata.errorId, /^[0-9a-f-]{36}$/);
    assert.ok(!JSON.stringify([event, metadata]).includes(pending));
  }
  assert.equal(duplicate.headers.get('x-error-id'), log.mock.calls[1].arguments[1].errorId);
  assert.equal(await count('SELECT count(*)::int AS n FROM company_invitations WHERE company_id=$1', [companyId]), 2);
  assert.equal(await count("SELECT count(*)::int AS n FROM delivery_jobs WHERE company_id=$1 AND kind='invitation'", [companyId]), 2);
});

test('unexpected route errors keep exception messages out of response and logs', async (t) => {
  const { runRoute } = await import('../app/lib/api.ts');
  const log = t.mock.method(console, 'error', () => {});
  const response = await runRoute(async () => { throw new Error('Private fixture', { cause: { code: 'PRIVATE' } }); });
  assert.deepEqual(await expectStatus(response, 500), { error: 'Something went wrong on our side. Try again.' });
  const errorId = response.headers.get('x-error-id');
  assert.match(errorId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [['route_error', { category: 'unexpected', sqlState: null, errorId }]]);
});

test('every API route and method refuses another company: header switching is denied and foreign ids are never reachable', async () => {
  // Company B holds the records an attacker from company A tries to reach.
  const bCompany = await company({ name: `Bravo ${randomUUID()}` });
  const bAdmin = await person(bCompany, 'admin');
  const bTeam = await team(bCompany, `Bravo team ${randomUUID()}`);
  const bWorker = await person(bCompany, 'member', { managerId: bAdmin.id, teamId: bTeam });
  const bProject = await project(bCompany, [bWorker.id], { clientName: `Bravo client ${randomUUID()}` });
  const bTaskName = `Bravo task ${randomUUID()}`;
  const bTask = (await pool.query('INSERT INTO tasks (company_id, project_id, name, billable) VALUES ($1,$2,$3,true) RETURNING id', [bCompany, bProject.id, bTaskName])).rows[0].id;
  const bEntry = await entry(bWorker, bProject.id, '2026-11-03', 3600);
  const bSheet = await submit(bWorker, '2026-11-02');
  const bTimer = await expectStatus(await call(timerRoute.POST, bWorker, '/api/timer', { body: { projectId: bProject.id, clientRequestId: randomUUID() } }), 201);
  const bInvite = await expectStatus(await call(invitationRoute.POST, bAdmin, '/api/invitations', { body: { email: `${randomUUID()}@tempo.test` } }), 201);
  const bJob = (await pool.query('SELECT id FROM delivery_jobs WHERE event_key=$1', [`invitation:${bInvite.invitation.id}`])).rows[0].id;
  const bSession = { id: randomUUID(), token: randomUUID() };
  await pool.query("INSERT INTO session (id, token, user_id, expires_at) VALUES ($1,$2,$3, now() + interval '1 day')", [bSession.id, bSession.token, bAdmin.userId]);
  const { rows: [{ name: bCompanyName }] } = await pool.query('SELECT name FROM companies WHERE id=$1', [bCompany]);
  const { rows: [{ name: bClientName }] } = await pool.query('SELECT name FROM clients WHERE id=$1', [bProject.clientId]);
  const { rows: [{ name: bTeamName }] } = await pool.query('SELECT name FROM teams WHERE id=$1', [bTeam]);
  const secrets = [bCompany, bCompanyName, bAdmin.id, bAdmin.userId, bAdmin.email, bWorker.id, bWorker.userId, bWorker.email, bTeam, bTeamName, bProject.id, bProject.name,
    bProject.clientId, bClientName, bTask, bTaskName, bEntry, bSheet.id, bTimer.id, bInvite.invitation.id, bInvite.invitation.email, bInvite.token, bJob, bSession.id, bSession.token];

  const companyTables = ['audit_events', 'delivery_attempts', 'delivery_jobs', 'company_invitations', 'import_rows', 'import_batches', 'timesheet_revisions', 'timesheets', 'time_entries', 'timers', 'project_members', 'tasks', 'projects', 'clients', 'members', 'teams'];
  const snapshotB = async () => {
    const parts = {};
    for (const table of companyTables) parts[table] = (await pool.query(`SELECT count(*)::int AS n, coalesce(md5(string_agg(t::text, '|' ORDER BY t::text)), '') AS h FROM ${table} t WHERE company_id=$1`, [bCompany])).rows[0];
    parts.company = (await pool.query('SELECT md5(t::text) AS h FROM companies t WHERE id=$1', [bCompany])).rows[0];
    parts.sessions = (await pool.query("SELECT count(*)::int AS n, coalesce(md5(string_agg(t.id || t.token, '|' ORDER BY t.id)), '') AS h FROM session t WHERE user_id=ANY($1::text[])", [[bAdmin.userId, bWorker.userId]])).rows[0];
    return parts;
  };
  const before = await snapshotB();

  // Company A: the attacker is A's admin, acting on A's own records where a route needs one.
  const aCompany = await company();
  const aAdmin = await person(aCompany, 'admin');
  const aTeam = await team(aCompany, 'Alpha team');
  const aWorker = await person(aCompany, 'member', { managerId: aAdmin.id });
  const aProject = await project(aCompany, [aWorker.id]);
  const day = '2026-11-03'; const week = '2026-11-02';
  const uuid = () => randomUUID();
  const email = () => `${randomUUID()}@tempo.test`;
  const anyClientError = (status) => status >= 400 && status < 500;
  const anyHandled = (status) => status < 500;
  const total = (expected) => (json) => assert.equal(json.total, expected);

  // One entry per discovered route and method: B's ids are sent with A's company header.
  const cases = {
    'GET /api/audit': [{ path: '/api/audit' }],
    'GET /api/backups': [{ path: '/api/backups', expect: [405] }],
    'POST /api/backups': [
      { path: '/api/backups', headers: { origin }, body: { action: 'create' } },
      { path: '/api/backups', body: { backup: { company: { name: bCompanyName, timezone: 'UTC', weekStart: 1 }, members: [{ id: bAdmin.id, userId: bAdmin.userId, role: 'admin', active: true }] }, sha256: '0'.repeat(64) }, expect: [400] },
    ],
    'GET /api/clients': [{ path: '/api/clients' }, { path: '/api/clients?archived=true' }],
    'POST /api/clients': [{ path: '/api/clients', body: { name: `Alpha client ${uuid()}` }, expect: [201] }],
    'PATCH /api/clients': [{ path: '/api/clients', body: { id: bProject.clientId, name: 'Taken over' }, expect: [404] }],
    'GET /api/companies': [{ path: '/api/companies' }],
    'GET /api/company': [{ path: '/api/company' }],
    'PATCH /api/company': [{ path: '/api/company', body: { fallbackApproverId: bWorker.id }, expect: [400] }],
    'GET /api/exports': [{ path: '/api/exports?kind=entries&from=2026-01-01&to=2026-12-31' }, { path: '/api/exports?kind=approved' }],
    'GET /api/health': [{ path: '/api/health' }],
    'POST /api/imports': [
      { path: '/api/imports', body: { kind: 'time', dryRun: false, idempotencyKey: uuid(), csv: `email,date,project,seconds,notes\n${bWorker.email},${day},${bProject.name},1800,x\n` }, check: (json) => assert.equal(json.applied, 0) },
      { path: '/api/imports', body: { kind: 'projects', dryRun: true, idempotencyKey: uuid(), csv: `client,project\n${bClientName},${bProject.name}\n` }, check: (json) => assert.deepEqual(json.errors, []) },
    ],
    'GET /api/invitations': [{ path: '/api/invitations' }],
    'POST /api/invitations': [
      { path: '/api/invitations', body: { email: email(), managerId: bAdmin.id }, expect: [400] },
      { path: '/api/invitations', body: { email: email(), teamId: bTeam }, expect: [400] },
      { path: '/api/invitations', body: { action: 'accept', token: bInvite.token }, expect: [403] },
      ...['replace', 'link', 'cancel'].map((action) => ({ path: '/api/invitations', body: { action, invitationId: bInvite.invitation.id }, expect: [404] })),
    ],
    'GET /api/jobs': [{ path: '/api/jobs' }],
    'POST /api/jobs': [{ path: '/api/jobs', body: { id: bJob }, expect: [404] }],
    // The scheduler tick takes only the Bearer JOB_TICK_SECRET; a signed-in admin is not enough.
    'POST /api/jobs/tick': [{ path: '/api/jobs/tick', expect: [401] }],
    'GET /api/me': [{ path: '/api/me' }],
    'PATCH /api/me': [{ path: '/api/me', body: { name: '  ' }, expect: [400] }],
    'GET /api/members': [{ path: '/api/members' }],
    'PATCH /api/members': [
      { path: '/api/members', body: { id: bWorker.id, role: 'admin' }, expect: [404] },
      { path: '/api/members', body: { id: aWorker.id, managerId: bAdmin.id }, expect: [400] },
      { path: '/api/members', body: { id: aWorker.id, teamId: bTeam }, expect: [400, 404] },
    ],
    'GET /api/projects': [{ path: '/api/projects' }],
    'POST /api/projects': [
      { path: '/api/projects', body: { name: `Alpha ${uuid()}`, code: 'A', clientId: bProject.clientId }, expect: [400, 404] },
      { path: '/api/projects', body: { name: `Alpha ${uuid()}`, code: 'A', memberIds: [bWorker.id] }, expect: [400, 404] },
    ],
    'PATCH /api/projects': [
      { path: '/api/projects', body: { id: bProject.id, name: 'Taken over' }, expect: [404] },
      { path: '/api/projects', body: { id: aProject.id, clientId: bProject.clientId }, expect: [400, 404] },
      { path: '/api/projects', body: { id: aProject.id, memberIds: [bWorker.id] }, expect: [400, 404] },
    ],
    'GET /api/reports': [{ path: '/api/reports?from=2026-01-01&to=2026-12-31' }],
    'GET /api/review': [
      { path: `/api/review?state=submitted&memberId=${bWorker.id}`, check: total(0) },
      { path: `/api/review?state=missing&projectId=${bProject.id}&from=2026-10-05&to=2026-11-08`, check: total(0) },
      { path: `/api/review?state=submitted&clientId=${bProject.clientId}&teamId=${bTeam}`, check: total(0) },
    ],
    'GET /api/sessions': [{ path: '/api/sessions' }],
    'POST /api/sessions': [{ path: '/api/sessions', body: { sessionId: bSession.id }, check: (json) => assert.equal(json.count, 0) }],
    'POST /api/setup': [{ path: '/api/setup', body: { name: bCompanyName, timezone: 'UTC', weekStart: 1, code: 'guess' }, expect: [400, 401, 403, 503] }],
    'GET /api/setup/status': [{ path: '/api/setup/status', expect: [200] }],
    'GET /api/tasks': [{ path: `/api/tasks?projectId=${bProject.id}`, expect: [404] }],
    'POST /api/tasks': [{ path: '/api/tasks', body: { projectId: bProject.id, name: 'Taken over', billable: true }, expect: [404] }],
    'PATCH /api/tasks': [{ path: '/api/tasks', body: { id: bTask, name: 'Taken over' }, expect: [404] }],
    'GET /api/teams': [{ path: '/api/teams' }],
    'POST /api/teams': [{ path: '/api/teams', body: { name: `Alpha ${uuid()}`, managerId: bAdmin.id }, expect: [400, 404] }],
    'DELETE /api/teams': [{ path: '/api/teams', body: { id: bTeam }, expect: [404] }],
    // A logo is addressed by its fingerprint and carries no company data.
    'GET /api/logo/[sha256]': [{ path: `/api/logo/${'0'.repeat(64)}`, params: { sha256: '0'.repeat(64) }, expect: [404] }],
    'PATCH /api/teams': [
      { path: '/api/teams', body: { id: bTeam, name: 'Taken over' }, expect: [404] },
      { path: '/api/teams', body: { id: aTeam, managerId: bAdmin.id }, expect: [400, 404] },
    ],
    'GET /api/time-entries': [{ path: `/api/time-entries?memberId=${bWorker.id}`, expect: [403] }],
    'POST /api/time-entries': [
      { path: '/api/time-entries', body: { projectId: bProject.id, workDate: day, seconds: 60 }, expect: [404] },
      { path: '/api/time-entries', body: { memberId: bWorker.id, projectId: aProject.id, workDate: day, seconds: 60 }, expect: [403] },
      { path: '/api/time-entries', body: { projectId: aProject.id, taskId: bTask, workDate: day, seconds: 60 }, expect: [400] },
    ],
    'PATCH /api/time-entries': [{ path: '/api/time-entries', body: { id: bEntry, expectedVersion: 1, notes: 'Taken over' }, expect: [404] }],
    'DELETE /api/time-entries': [{ path: '/api/time-entries', body: { id: bEntry, expectedVersion: 1 }, expect: [404] }],
    'GET /api/timer': [{ path: '/api/timer' }],
    'POST /api/timer': [
      { path: '/api/timer', body: { projectId: bProject.id, clientRequestId: uuid() }, expect: [404] },
      { path: '/api/timer', body: { action: 'stop', stopRequestId: uuid() }, expect: [404] },
      { path: '/api/timer', body: { action: 'discard', timerId: bTimer.id, stopRequestId: uuid() }, expect: [404] },
    ],
    'GET /api/timesheets/notices': [{ path: '/api/timesheets/notices' }],
    'GET /api/timesheets': [{ path: `/api/timesheets?memberId=${bWorker.id}&weekStartDate=${week}`, expect: [403] }],
    'POST /api/timesheets': [
      { path: '/api/timesheets', body: { action: 'approve', memberId: bWorker.id, weekStartDate: week, expectedVersion: bSheet.version }, expect: [403] },
      { path: '/api/timesheets', body: { action: 'return', memberId: bWorker.id, weekStartDate: week, expectedVersion: bSheet.version, comment: 'x' }, expect: [403] },
    ],
    'PATCH /api/timesheets': [{ path: '/api/timesheets', body: { action: 'approve', memberId: bWorker.id, weekStartDate: week, expectedVersion: bSheet.version }, expect: [403] }],
    // Better Auth serves sign-in and session endpoints; none of them carries company data.
    'GET /api/auth/[...all]': [{ path: '/api/auth/get-session', expect: anyHandled }],
    'POST /api/auth/[...all]': [{ path: '/api/auth/sign-in/email', body: { email: bAdmin.email, password: 'not-the-password' }, expect: anyClientError }],
    'PATCH /api/auth/[...all]': [{ path: '/api/auth/get-session', body: {}, expect: anyHandled }],
    'PUT /api/auth/[...all]': [{ path: '/api/auth/get-session', body: {}, expect: anyHandled }],
    'DELETE /api/auth/[...all]': [{ path: '/api/auth/get-session', expect: anyHandled }],
  };
  // These routes do not select a company from the request, so a foreign x-company-id has nothing to switch.
  const companyIndependent = new Set(['GET /api/health', 'GET /api/logo/[sha256]', 'POST /api/jobs/tick', 'GET /api/companies', 'POST /api/setup', 'GET /api/setup/status', 'GET /api/auth/[...all]', 'POST /api/auth/[...all]', 'PATCH /api/auth/[...all]', 'PUT /api/auth/[...all]', 'DELETE /api/auth/[...all]']);

  // Discover every route module and exported method so a new route without a case fails this test.
  const apiRoot = fileURLToPath(new URL('../app/api/', import.meta.url));
  const discovered = {};
  for (const file of readdirSync(apiRoot, { recursive: true }).filter((name) => name.endsWith(`${sep}route.ts`) || name === 'route.ts').sort()) {
    const route = `/api/${relative(apiRoot, join(apiRoot, file, '..')).split(sep).join('/')}`;
    const routeModule = await import(pathToFileURL(join(apiRoot, file)).href);
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) if (typeof routeModule[method] === 'function') discovered[`${method} ${route}`] = routeModule[method];
  }
  assert.deepEqual(sorted(Object.keys(cases)), sorted(Object.keys(discovered)));
  assert.ok(Object.keys(discovered).length >= 40);

  const send = async (label, handler, actor, method, request) => {
    const response = await call(request.params ? (incoming) => handler(incoming, { params: Promise.resolve(request.params) }) : handler, actor, request.path, { method, headers: request.headers, body: request.body ?? (method === 'GET' || method === 'DELETE' ? undefined : {}) });
    const text = await exportText(response);
    // A record id the attacker already supplied is not a disclosure; everything else from B must stay out.
    const sent = request.path + JSON.stringify(request.body ?? {});
    for (const secret of secrets) if (!sent.includes(secret)) assert.ok(!text.includes(secret), `${label} disclosed ${secret}: ${text.slice(0, 300)}`);
    return { status: response.status, text };
  };
  for (const [key, requests] of Object.entries(cases)) {
    const [method] = key.split(' ');
    for (const [index, request] of requests.entries()) {
      const label = `${key} #${index + 1}`;
      const { status, text } = await send(label, discovered[key], aAdmin, method, request);
      const expected = request.expect ?? [200];
      assert.ok(typeof expected === 'function' ? expected(status) : expected.includes(status), `${label}: status ${status} ${text.slice(0, 300)}`);
      if (request.check) request.check(JSON.parse(text));
    }
    // The same request with company B in the header: A's admin has no membership there.
    const { status, text } = await send(`${key} as B`, discovered[key], { ...aAdmin, companyId: bCompany }, method, requests[0]);
    if (companyIndependent.has(key)) assert.ok(status < 500, `${key} as B: ${status} ${text.slice(0, 300)}`);
    else assert.equal(status, 403, `${key} as B: ${text.slice(0, 300)}`);
  }

  // Nothing in company B changed, its sessions survive, and no B person was attached to A's records.
  assert.deepEqual(await snapshotB(), before);
  assert.equal(await count('SELECT count(*)::int AS n FROM project_members WHERE company_id=$1 AND member_id=ANY($2::uuid[])', [aCompany, [bAdmin.id, bWorker.id]]), 0);
});

const cookieDigest = cookie => createHash('sha256').update(cookie.split('=')[1]).digest('hex');

test('a revoked Tempo session gets 401 on the next request', async () => {
  const companyId = await company();
  const email = `${randomUUID()}@tempo.test`;
  const password = `Pw-${randomUUID()}`;
  const sessionCookie = (headers) => {
    const cookie = headers.getSetCookie().find((value) => value.startsWith('tempo.session_token='));
    assert.ok(cookie, 'sign-in sets the session cookie');
    return cookie.split(';')[0];
  };
  const signUp = await auth.api.signUpEmail({ body: { email, password, name: 'Session owner' }, returnHeaders: true });
  const userId = signUp.response.user.id;
  trackUser(userId);
  const first = { cookie: sessionCookie(signUp.headers), companyId };
  const signIn = await auth.api.signInEmail({ body: { email, password }, returnHeaders: true });
  const second = { cookie: sessionCookie(signIn.headers), companyId };
  await pool.query("INSERT INTO members (company_id, user_id, role) VALUES ($1, $2, 'member')", [companyId, userId]);

  for (const actor of [first, second]) assert.equal((await expectStatus(await call(meRoute.GET, actor, '/api/me', { method: 'GET' }), 200)).session.user.id, userId);
  const listed = await expectStatus(await call(sessionRoute.GET, first, '/api/sessions', { method: 'GET' }), 200);
  const sessions = (await pool.query('SELECT id, token FROM session WHERE user_id=$1', [userId])).rows;
  assert.equal(sessions.length, 2);
  const secondId = sessions.find((row) => cookieDigest(second.cookie) === row.token).id;
  const firstId = sessions.find((row) => cookieDigest(first.cookie) === row.token).id;
  assert.ok(JSON.stringify(listed).includes(secondId));

  await expectStatus(await call(sessionRoute.POST, first, '/api/sessions', { body: { sessionId: firstId } }), 409);
  const revoked = await expectStatus(await call(sessionRoute.POST, first, '/api/sessions', { body: { sessionId: secondId } }), 200);
  assert.deepEqual(revoked, { revoked: [secondId], count: 1 });
  await expectStatus(await call(meRoute.GET, second, '/api/me', { method: 'GET' }), 401);
  await expectStatus(await call(timesheetRoute.GET, second, '/api/timesheets', { method: 'GET' }), 401);
  await expectStatus(await call(meRoute.GET, first, '/api/me', { method: 'GET' }), 200);
  assert.equal(await count("SELECT count(*)::int AS n FROM audit_events WHERE company_id=$1 AND action='session_revoked'", [companyId]), 1);
});

test('password reset accepts a live token once, rejects expired and reused tokens, and revokes old sessions', async () => {
  const companyId = await company();
  const email = `${randomUUID()}@tempo.test`;
  const password = `Pw-${randomUUID()}`;
  const signUp = await auth.api.signUpEmail({ body: { email, password, name: 'Reset owner' }, returnHeaders: true });
  const userId = signUp.response.user.id;
  trackUser(userId);
  const cookie = signUp.headers.getSetCookie().find((value) => value.startsWith('tempo.session_token=')).split(';')[0];
  const actor = { cookie, companyId };
  await pool.query("INSERT INTO members (company_id, user_id, role) VALUES ($1, $2, 'member')", [companyId, userId]);
  const validToken = randomUUID();
  await pool.query('INSERT INTO verification (id, identifier, value, expires_at) VALUES ($1,$2,$3,now() + interval \'1 hour\')', [randomUUID(), `reset-password:${validToken}`, userId]);
  const newPassword = `New-${randomUUID()}-password`;
  await auth.api.resetPassword({ body: { token: validToken, newPassword } });
  await assert.rejects(auth.api.resetPassword({ body: { token: validToken, newPassword: `Again-${randomUUID()}-password` } }));
  const expiredToken = randomUUID();
  await pool.query('INSERT INTO verification (id, identifier, value, expires_at) VALUES ($1,$2,$3,$4)', [randomUUID(), `reset-password:${expiredToken}`, userId, new Date(0)]);
  await assert.rejects(auth.api.resetPassword({ body: { token: expiredToken, newPassword } }));
  await expectStatus(await call(meRoute.GET, actor, '/api/me', { method: 'GET' }), 401);
  await auth.api.signInEmail({ body: { email, password: newPassword } });
});

test('password reset HTTP request queues a public reset link and completes the reset flow', async () => {
  const companyId = await company();
  const email = `${randomUUID()}@tempo.test`;
  const oldPassword = `Old-${randomUUID()}-password`;
  const signUp = await auth.api.signUpEmail({ body: { email, password: oldPassword, name: 'HTTP reset owner' }, returnHeaders: true });
  const userId = signUp.response.user.id;
  trackUser(userId);
  await pool.query("INSERT INTO members (company_id, user_id, role) VALUES ($1, $2, 'member')", [companyId, userId]);
  const sessionCookies = [signUp.headers.getSetCookie().find((value) => value.startsWith('tempo.session_token=')).split(';')[0], (await auth.api.signInEmail({ body: { email, password: oldPassword }, returnHeaders: true })).headers.getSetCookie().find((value) => value.startsWith('tempo.session_token=')).split(';')[0]];
  const publicOrigin = new URL(process.env.BETTER_AUTH_URL ?? process.env.APP_ORIGIN ?? 'http://localhost:3000').origin;
  const request = (path, body) => authHttp.POST(new Request(`${publicOrigin}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: publicOrigin }, body: JSON.stringify(body) }));
  const resetPath = passwordResetRequestPath;
  assert.equal(resetPath, '/api/auth/request-password-reset');
  const known = await request(resetPath, { email, redirectTo: '/reset-password' });
  assert.equal(known.status, 200, await known.clone().text());
  const knownBody = await known.json();
  const unknown = await request(resetPath, { email: `${randomUUID()}@tempo.test`, redirectTo: '/reset-password' });
  assert.equal(unknown.status, 200, await unknown.clone().text());
  assert.equal((await unknown.json()).message, knownBody.message);

  const jobs = (await pool.query("SELECT kind, payload FROM delivery_jobs WHERE kind='password_reset' AND payload IS NOT NULL ORDER BY created_at DESC LIMIT 1")).rows;
  assert.equal(jobs.length, 1);
  const delivery = unseal(jobs[0].payload);
  assert.equal(delivery.to, email);
  const emailedLink = new URL(delivery.link);
  assert.equal(emailedLink.origin, publicOrigin);
  assert.match(emailedLink.pathname, /^\/api\/auth\/reset-password\//);
  const landed = await authHttp.GET(new Request(delivery.link, { redirect: 'manual' }));
  assert.equal(landed.status, 302);
  const landing = new URL(landed.headers.get('location'));
  assert.equal(landing.origin, publicOrigin);
  assert.equal(landing.pathname, '/reset-password');
  const token = landing.searchParams.get('token');
  assert.ok(token);

  for (const length of [11, 129]) {
    const rejected = await request('/api/auth/reset-password', { token, newPassword: 'x'.repeat(length) });
    assert.equal(rejected.status, 400);
    assert.match(await rejected.text(), /Choose a password with 12 to 128 characters\./);
  }
  const nextPassword = randomUUID().repeat(4).slice(0, 128);
  const changed = await request('/api/auth/reset-password', { token, newPassword: nextPassword });
  assert.equal(changed.status, 200, await changed.clone().text());
  await assert.rejects(auth.api.resetPassword({ body: { token, newPassword: `Replay-${randomUUID()}-password` } }));
  for (const cookie of sessionCookies) {
    const response = await authHttp.GET(new Request(`${publicOrigin}/api/auth/get-session`, { headers: { cookie } }));
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'null');
  }
  await assert.rejects(auth.api.signInEmail({ body: { email, password: oldPassword } }));
  await auth.api.signInEmail({ body: { email, password: nextPassword } });

  const expiredToken = randomUUID();
  await pool.query('INSERT INTO verification (id, identifier, value, expires_at) VALUES ($1,$2,$3,$4)', [randomUUID(), `reset-password:${expiredToken}`, userId, new Date(0)]);
  const expired = await request('/api/auth/reset-password', { token: expiredToken, newPassword: `Expired-${randomUUID()}-password` });
  assert.ok(expired.status >= 400, await expired.text());
  assert.equal(await count("SELECT count(*)::int AS n FROM delivery_jobs WHERE kind='password_reset'", []), 1);
});

test('timer start and stop require explicit confirmation before withdrawing a submitted week', async () => {
  const companyId = await company({ timezone: 'UTC', weekStart: 1 });
  const worker = await person(companyId, 'member');
  const workProject = await project(companyId, [worker.id]);
  const today = new Date().toISOString().slice(0, 10);
  const weekStart = new Date(`${today}T00:00:00Z`);
  weekStart.setUTCDate(weekStart.getUTCDate() - ((weekStart.getUTCDay() + 6) % 7));
  const startDate = weekStart.toISOString().slice(0, 10);
  await submit(worker, startDate);
  const startBody = { projectId: workProject.id, clientRequestId: randomUUID() };
  const refusedStart = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: startBody }), 409);
  assert.equal(refusedStart.code, 'SUBMITTED_WEEK_CONFIRMATION_REQUIRED');
  assert.deepEqual(refusedStart.weekStarts, [startDate]);
  assert.equal(await count('SELECT count(*)::int AS n FROM timers WHERE company_id=$1 AND member_id=$2 AND stopped_at IS NULL', [companyId, worker.id]), 0);
  const timer = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { ...startBody, confirmWithdrawSubmitted: true } }), 201);
  await pool.query("UPDATE timers SET started_at=now() - interval '1 minute' WHERE id=$1", [timer.id]);
  const beforeRefused = await Promise.all([
    count('SELECT count(*)::int AS n FROM time_entries WHERE company_id=$1 AND member_id=$2', [companyId, worker.id]),
    count('SELECT count(*)::int AS n FROM timesheet_revisions WHERE company_id=$1', [companyId]),
    count('SELECT count(*)::int AS n FROM audit_events WHERE company_id=$1', [companyId]),
  ]);
  const stopRequestId = randomUUID();
  const refusedStop = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { action: 'stop', stopRequestId } }), 409);
  assert.equal(refusedStop.code, 'SUBMITTED_WEEK_CONFIRMATION_REQUIRED');
  assert.deepEqual(refusedStop.weekStarts, [startDate]);
  assert.equal((await pool.query('SELECT stopped_at, stop_request_id FROM timers WHERE id=$1', [timer.id])).rows[0].stopped_at, null);
  assert.equal((await pool.query('SELECT state FROM timesheets WHERE company_id=$1 AND member_id=$2 AND week_start_date=$3', [companyId, worker.id, startDate])).rows[0].state, 'submitted');
  assert.deepEqual(await Promise.all([
    count('SELECT count(*)::int AS n FROM time_entries WHERE company_id=$1 AND member_id=$2', [companyId, worker.id]),
    count('SELECT count(*)::int AS n FROM timesheet_revisions WHERE company_id=$1', [companyId]),
    count('SELECT count(*)::int AS n FROM audit_events WHERE company_id=$1', [companyId]),
  ]), beforeRefused);
  await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: {
    action: 'discard', timerId: timer.id, stopRequestId: randomUUID(),
  } }), 200);
  const active = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: {
    ...startBody, clientRequestId: randomUUID(), confirmWithdrawSubmitted: true,
  } }), 201);
  await pool.query("UPDATE timers SET started_at=now() - interval '1 minute' WHERE id=$1", [active.id]);
  await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: {
    action: 'stop', stopRequestId, confirmWithdrawSubmitted: true,
  } }), 409);
  assert.equal((await pool.query('SELECT stopped_at FROM timers WHERE id=$1', [active.id])).rows[0].stopped_at, null);
  assert.equal((await pool.query('SELECT state FROM timesheets WHERE company_id=$1 AND member_id=$2 AND week_start_date=$3',
    [companyId, worker.id, startDate])).rows[0].state, 'submitted');
  assert.equal(await count('SELECT count(*)::int AS n FROM time_entries WHERE company_id=$1 AND member_id=$2',
    [companyId, worker.id]), beforeRefused[0]);
  const saved = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: {
    action: 'stop', timerId: active.id, stopRequestId, confirmWithdrawSubmitted: true,
  } }), 200);
  assert.equal(saved.timer.stopRequestId, stopRequestId);
  assert.equal((await pool.query('SELECT state FROM timesheets WHERE company_id=$1 AND member_id=$2 AND week_start_date=$3', [companyId, worker.id, startDate])).rows[0].state, 'draft');
  const replay = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: {
    action: 'stop', stopRequestId, confirmWithdrawSubmitted: true,
  } }), 200);
  assert.deepEqual(replay.entries.map((row) => row.id), saved.entries.map((row) => row.id));
});

test('an overdue capped timer stop still requires confirmation for a submitted week', async () => {
  const companyId = await company({ timezone: 'UTC', weekStart: 1 });
  const worker = await person(companyId, 'member');
  const workProject = await project(companyId, [worker.id]);
  const timer = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { projectId: workProject.id, clientRequestId: randomUUID(), confirmWithdrawSubmitted: true } }), 201);
  const startedAt = new Date(Date.now() - 30 * 60 * 60 * 1000);
  await pool.query('UPDATE timers SET started_at=$2 WHERE id=$1', [timer.id, startedAt]);
  const stopRequestId = randomUUID();
  const endedAt = new Date(startedAt.getTime() + 86_400_000).toISOString();
  const monday = new Date(`${endedAt.slice(0, 10)}T00:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  await submit(worker, monday.toISOString().slice(0, 10));
  const required = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { action: 'stop', stopRequestId, endedAt } }), 409);
  assert.equal(required.code, 'SUBMITTED_WEEK_CONFIRMATION_REQUIRED');
  const saved = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { action: 'stop', timerId: timer.id, stopRequestId, endedAt, confirmWithdrawSubmitted: true } }), 200);
  assert.equal(saved.timer.stoppedAt, endedAt);
});

test('timer stop protects a submitted week created after start and reports only submitted weeks across a boundary', async () => {
  const companyId = await company({ timezone: 'UTC', weekStart: 1 });
  const worker = await person(companyId, 'member');
  const workProject = await project(companyId, [worker.id]);
  const timer = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { projectId: workProject.id, clientRequestId: randomUUID() } }), 201);
  await pool.query('UPDATE timers SET started_at=$2 WHERE id=$1', [timer.id, '2026-10-25T23:30:00Z']);
  await submit(worker, '2026-10-26');
  const stopRequestId = randomUUID();
  const refused = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { action: 'stop', stopRequestId, endedAt: '2026-10-26T00:30:00Z' } }), 409);
  assert.equal(refused.code, 'SUBMITTED_WEEK_CONFIRMATION_REQUIRED');
  assert.deepEqual(refused.weekStarts, ['2026-10-26']);
  assert.equal((await pool.query('SELECT stopped_at FROM timers WHERE id=$1', [timer.id])).rows[0].stopped_at, null);
  const confirmed = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { action: 'stop', timerId: timer.id, stopRequestId, endedAt: '2026-10-26T00:30:00Z', confirmWithdrawSubmitted: true } }), 200);
  assert.equal(confirmed.entries.length, 2);
  assert.equal((await pool.query("SELECT state FROM timesheets WHERE company_id=$1 AND member_id=$2 AND week_start_date='2026-10-26'", [companyId, worker.id])).rows[0].state, 'draft');
});

test('session revocation only reaches the caller\'s own sessions, and allOther signs out every other session but the current one', async () => {
  const companyId = await company();
  const email = `${randomUUID()}@tempo.test`;
  const password = `Pw-${randomUUID()}`;
  const sessionCookie = (headers) => headers.getSetCookie().find((value) => value.startsWith('tempo.session_token=')).split(';')[0];
  const signUp = await auth.api.signUpEmail({ body: { email, password, name: 'Session owner' }, returnHeaders: true });
  const userId = signUp.response.user.id;
  trackUser(userId);
  const current = { cookie: sessionCookie(signUp.headers), companyId };
  const others = [];
  for (let index = 0; index < 2; index += 1) others.push({ cookie: sessionCookie((await auth.api.signInEmail({ body: { email, password }, returnHeaders: true })).headers), companyId });
  // The owner is an admin, yet a colleague's session in the same company is still out of reach.
  await pool.query("INSERT INTO members (company_id, user_id, role) VALUES ($1, $2, 'admin')", [companyId, userId]);
  const colleague = await person(companyId, 'member');
  const colleagueSession = { id: randomUUID(), token: randomUUID() };
  await pool.query("INSERT INTO session (id, token, user_id, expires_at) VALUES ($1,$2,$3, now() + interval '1 day')", [colleagueSession.id, colleagueSession.token, colleague.userId]);
  const revoke = async (body, status = 200) => expectStatus(await call(sessionRoute.POST, current, '/api/sessions', { body }), status);
  const ownSessions = async () => (await pool.query('SELECT id, token FROM session WHERE user_id=$1', [userId])).rows;

  assert.equal((await ownSessions()).length, 3);
  const listed = await expectStatus(await call(sessionRoute.GET, current, '/api/sessions', { method: 'GET' }), 200);
  assert.ok(!JSON.stringify(listed).includes(colleagueSession.id));
  assert.equal(listed.items.length, 3);
  await revoke({}, 400);
  assert.deepEqual(await revoke({ sessionId: colleagueSession.id }), { revoked: [], count: 0 });
  assert.equal(await count('SELECT count(*)::int AS n FROM session WHERE id=$1', [colleagueSession.id]), 1);

  const otherIds = (await ownSessions()).filter((row) => cookieDigest(current.cookie) !== row.token).map((row) => row.id);
  const revoked = await revoke({ allOther: true });
  assert.deepEqual([sorted(revoked.revoked), revoked.count], [sorted(otherIds), 2]);
  for (const actor of others) await expectStatus(await call(meRoute.GET, actor, '/api/me', { method: 'GET' }), 401);
  await expectStatus(await call(meRoute.GET, current, '/api/me', { method: 'GET' }), 200);
  assert.equal((await ownSessions()).length, 1);
  assert.equal(await count('SELECT count(*)::int AS n FROM session WHERE id=$1', [colleagueSession.id]), 1);
  assert.equal(await count("SELECT count(*)::int AS n FROM audit_events WHERE company_id=$1 AND action='sessions_revoked'", [companyId]), 1);
});

test('a refused timer stop can be retried with the same stopRequestId once the cause is fixed, and a later retry replays the result', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const worker = await person(companyId, 'member', { managerId: manager.id });
  const target = await project(companyId, [worker.id]);
  const week = '2026-09-14';
  await entry(worker, target.id, '2026-09-14', 3600);
  const approved = await approve(manager, await submit(worker, week));
  const timer = await expectStatus(await call(timerRoute.POST, worker, '/api/timer', { body: { projectId: target.id, clientRequestId: randomUUID() } }), 201);
  await pool.query('UPDATE timers SET started_at=$2 WHERE id=$1', [timer.id, '2026-09-16T09:00:00Z']);
  const stopRequestId = randomUUID();
  const stop = () => call(timerRoute.POST, worker, '/api/timer', { body: { action: 'stop', stopRequestId, endedAt: '2026-09-16T10:30:00Z' } });

  // The approved week refuses the stop; the timer keeps running and nothing is remembered under the request id.
  assert.equal(await expectStatus(await stop(), 409), 'This week is approved, so nothing in it can change. Ask an admin to open it again.');
  const running = await expectStatus(await call(timerRoute.GET, worker, '/api/timer', { method: 'GET' }), 200);
  assert.deepEqual([running.id, running.stoppedAt, running.stopRequestId], [timer.id, null, null]);

  // Once an admin reopens the week, the same stop request succeeds, and a later retry replays it.
  await expectStatus(await transition(admin, { action: 'reopen', memberId: worker.id, weekStartDate: week, expectedVersion: approved.version, reason: 'Timer left running' }), 200);
  const stopped = await expectStatus(await stop(), 200);
  assert.deepEqual([stopped.timer.id, stopped.timer.stopRequestId], [timer.id, stopRequestId]);
  assert.deepEqual(stopped.entries.map((item) => [item.workDate, item.seconds]), [['2026-09-16', 5400]]);
  const entriesAfterStop = await count('SELECT count(*)::int AS n FROM time_entries WHERE company_id=$1 AND deleted_at IS NULL', [companyId]);
  const replayed = await expectStatus(await stop(), 200);
  assert.deepEqual(sorted(replayed.entries.map((item) => item.id)), sorted(stopped.entries.map((item) => item.id)));
  assert.equal(await count('SELECT count(*)::int AS n FROM time_entries WHERE company_id=$1 AND deleted_at IS NULL', [companyId]), entriesAfterStop);
  assert.equal(entriesAfterStop, 2);
});

test('manual date corrections move daily totals within and across weeks without changing entry details', async () => {
  const companyId = await company();
  const worker = await person(companyId, 'member');
  const target = await project(companyId, [worker.id]);
  const taskId = (await pool.query("INSERT INTO tasks(company_id,project_id,name,billable) VALUES($1,$2,'Date correction',true) RETURNING id", [companyId, target.id])).rows[0].id;
  let saved = await expectStatus(await addEntry(worker, { projectId: target.id, taskId, workDate: '2026-10-06', seconds: 3601, billable: false, notes: 'Keep every detail' }), 201);
  const original = saved;
  const patch = (workDate, extra = {}) => call(entryRoute.PATCH, worker, '/api/time-entries', {
    method: 'PATCH', body: { id: saved.id, expectedVersion: saved.version, workDate, ...extra },
  });
  const daily = async (date, ids, seconds) => {
    const rows = await expectStatus(await call(entryRoute.GET, worker, `/api/time-entries?from=${date}&to=${date}`, { method: 'GET' }), 200);
    assert.deepEqual(sorted(rows.map(row => row.id)), sorted(ids));
    assert.equal(rows.reduce((sum, row) => sum + row.seconds, 0), seconds);
    const report = await expectStatus(await call(reportRoute.GET, worker, `/api/reports?from=${date}&to=${date}`, { method: 'GET' }), 200);
    assert.equal(report.totals.seconds, seconds);
  };
  for (const destination of ['2026-10-07', '2026-10-13']) {
    const source = saved.workDate;
    // Match the edit form payload, including unchanged project, task, duration and notes.
    saved = await expectStatus(await patch(destination, { projectId: saved.projectId, taskId: saved.taskId, duration: '1:00:01', notes: saved.notes }), 200);
    const details = row => Object.fromEntries(Object.entries(row).filter(([key]) => !['workDate', 'version', 'updatedAt'].includes(key)));
    assert.deepEqual(details(saved), details(original), 'Identity, billable override, ownership, task, duration and notes stay intact');
    assert.equal(saved.workDate, destination);
    assert.ok(saved.version > original.version);
    await daily(source, [], 0);
    await daily(destination, [saved.id], 3601);
  }
  const fullDay = await entry(worker, target.id, '2026-10-14', 82800);
  const before = (await pool.query('SELECT * FROM time_entries WHERE id=$1', [saved.id])).rows;
  await expectStatus(await patch('2026-10-14'), 409);
  assert.deepEqual((await pool.query('SELECT * FROM time_entries WHERE id=$1', [saved.id])).rows, before);
  await daily('2026-10-13', [saved.id], 3601);
  await daily('2026-10-14', [fullDay], 82800);
  await pool.query('UPDATE time_entries SET seconds=82799 WHERE id=$1', [fullDay]);
  saved = await expectStatus(await patch('2026-10-14'), 200);
  await daily('2026-10-13', [], 0);
  await daily('2026-10-14', [fullDay, saved.id], 86400);
});

for (const lockedSide of ['source', 'destination']) {
  for (const state of ['submitted', 'approved', 'cutoff']) {
    test(`date-only corrections respect ${state} locks on the ${lockedSide}`, async () => {
      const companyId = await company();
      const worker = await person(companyId, 'member');
      const target = await project(companyId, [worker.id]);
      const source = lockedSide === 'source' ? '2026-10-06' : '2026-10-13';
      const destination = lockedSide === 'source' ? '2026-10-13' : '2026-10-06';
      const id = await entry(worker, target.id, source, 1800);
      if (state === 'cutoff') {
        await pool.query("UPDATE companies SET cutoff_lock_date='2026-10-11' WHERE id=$1", [companyId]);
      } else {
        await pool.query('INSERT INTO timesheets(company_id,member_id,week_start_date,state) VALUES($1,$2,$3,$4)', [companyId, worker.id, '2026-10-05', state]);
      }
      const readState = async () => Promise.all(['time_entries', 'timesheets', 'timesheet_revisions', 'audit_events'].map(async table =>
        (await pool.query(`SELECT * FROM ${table} WHERE company_id=$1 ORDER BY id`, [companyId])).rows));
      const before = await readState();
      await expectStatus(await call(entryRoute.PATCH, worker, '/api/time-entries', { method: 'PATCH', body: { id, expectedVersion: 1, workDate: destination } }), 409);
      assert.deepEqual(await readState(), before, 'Rejected moves leave the entry, totals, week state and history intact');
    });
  }
}

test('date-only corrections cannot move timer or captured interval entries', async () => {
  const companyId = await company();
  const worker = await person(companyId, 'member');
  const target = await project(companyId, [worker.id]);
  const timerId = await entry(worker, target.id, '2026-10-06', 1800);
  await pool.query("UPDATE time_entries SET source='timer' WHERE id=$1", [timerId]);
  const captured = await expectStatus(await addEntry(worker, { projectId: target.id, workDate: '2026-10-07', startedAt: '2026-10-07T09:00:00Z', endedAt: '2026-10-07T09:30:00Z' }), 201);
  for (const id of [timerId, captured[0].id]) {
    const before = (await pool.query('SELECT * FROM time_entries WHERE id=$1', [id])).rows;
    for (const changes of [{ workDate: '2026-10-13' }, { workDate: '2026-10-13', notes: 'date move with notes', seconds: 60 }]) {
      const response = await expectStatus(await call(entryRoute.PATCH, worker, '/api/time-entries', { method: 'PATCH', body: { id, expectedVersion: 1, ...changes } }), 409);
      assert.match(response.error, /it stays on its day/);
      assert.deepEqual((await pool.query('SELECT * FROM time_entries WHERE id=$1', [id])).rows, before);
    }
  }
});
