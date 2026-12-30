import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { after, before, mock, test } from 'node:test';
import { startManagedEmailFixture } from '../scripts/managed-email-fixture.mjs';
import { call, company, db, entry, expectStatus, origin, person, pool, project } from './support/fixtures.mjs';

// The jobs runner sees the whole database, so scripts/run-tests.mjs runs this file separately.
const { queueMail, runJobs, unseal } = await import('../app/lib/jobs.ts');
const jobsRoute = await import('../app/api/jobs/route.ts');
const tickRoute = await import('../app/api/jobs/tick/route.ts');
const invitationRoute = await import('../app/api/invitations/route.ts');
const authRoute = await import('../app/api/auth/[...all]/route.ts');
const timesheetRoute = await import('../app/api/timesheets/route.ts');
const memberRoute = await import('../app/api/members/route.ts');
let mail;
before(async () => {
  mail = await startManagedEmailFixture();
  Object.assign(process.env, mail.environment);
});
after(async () => { await mail.close(); });

const monday = new Date('2026-11-30T09:00:00Z');
// Weeks handed in on the Friday, not today: a late one gives the reviewer another day.
const onTime = (id) => pool.query("UPDATE timesheets SET submitted_at='2026-11-27T16:00:00Z' WHERE id=$1", [id]);
const options = { now: monday, limit: 1 };
const run = (more) => runJobs({ ...options, ...more });
async function queued(companyId, eventKey = `test:${randomUUID()}`, to = 'person@example.invalid') {
  assert.equal(await queueMail(db, { companyId, kind: 'invitation', eventKey, payload: { to, subject: 'Hello Tempo', text: 'Hello from Tempo' } }), true);
  return eventKey;
}
const job = async (eventKey) => (await pool.query('SELECT * FROM delivery_jobs WHERE event_key=$1', [eventKey])).rows[0];
const attempts = async (jobId) => (await pool.query('SELECT status, detail FROM delivery_attempts WHERE job_id=$1 ORDER BY created_at, id', [jobId])).rows;
const dueNow = (id) => pool.query("UPDATE delivery_jobs SET next_at = now() - interval '1 hour' WHERE id=$1", [id]);
const providerCalls = (id) => mail.calls.filter((call) => call.key === id);

async function invite(admin) {
  const created = await expectStatus(await call(invitationRoute.POST, admin, '/api/invitations', {
    body: { email: `${randomUUID()}@example.invalid` },
  }), 201);
  return { ...created, record: await job(`invitation:${created.invitation.id}`) };
}

test('concurrent password resets share the last admission across companies', async (t) => {
  const firstCompany = await company();
  const secondCompany = await company();
  const earlierRecipients = [];
  for (let index = 0; index < 9; index++) earlierRecipients.push(await person(firstCompany, 'member'));
  const contenders = [await person(firstCompany, 'member'), await person(secondCompany, 'member')];
  const recipientIds = [...earlierRecipients, ...contenders].map(({ userId }) => userId);
  t.after(async () => {
    await pool.query("DELETE FROM verification WHERE value=ANY($1::text[]) AND identifier LIKE 'tempo-reset:%'", [recipientIds]);
    await pool.query("DELETE FROM delivery_jobs WHERE company_id=ANY($1::uuid[]) AND kind='password_reset'", [[firstCompany, secondCompany]]);
  });

  const request = async (email) => expectStatus(await authRoute.POST(new Request(origin + '/api/auth/request-password-reset', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  })), 200);
  const generic = await request(`${randomUUID()}@tempo.test`);
  for (const { email } of earlierRecipients) assert.deepEqual(await request(email), generic);

  const admissions = async (recipients) => {
    const ids = recipients.map(({ userId }) => userId);
    const { rows } = await pool.query(`SELECT
      (SELECT count(*)::int FROM verification WHERE value=ANY($1::text[]) AND identifier LIKE 'tempo-reset:%') AS verification,
      (SELECT count(*)::int FROM audit_events WHERE subject=ANY($1::text[]) AND action='password_reset_requested') AS audit,
      (SELECT count(*)::int FROM delivery_jobs WHERE kind='password_reset' AND split_part(event_key, ':', 2)=ANY($1::text[])) AS jobs`, [ids]);
    return rows[0];
  };
  assert.deepEqual(await admissions(earlierRecipients), { verification: 9, audit: 9, jobs: 9 });

  const blocker = await pool.connect();
  let requests;
  let overlapping = false;
  try {
    await blocker.query('BEGIN');
    // Pause the winner before it writes anything. Without serialization both requests reach the insert.
    await blocker.query('LOCK TABLE verification IN SHARE MODE');
    const { rows: [{ pid }] } = await blocker.query('SELECT pg_backend_pid() AS pid');
    requests = Promise.allSettled(contenders.map(({ email }) => request(email)));
    for (let attempt = 0; attempt < 250 && !overlapping; attempt++) {
      const { rows: [{ waiting }] } = await pool.query(`WITH first_waiters AS (
        SELECT pid FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))
      )
      SELECT count(*)::int AS waiting FROM pg_stat_activity
      WHERE pid IN (SELECT pid FROM first_waiters)
        OR pg_blocking_pids(pid) && ARRAY(SELECT pid FROM first_waiters)`, [pid]);
      overlapping = waiting === 2;
      if (!overlapping) await delay(20);
    }
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
    await requests;
  }
  assert.ok(overlapping, 'Both reset requests overlapped before the first write');
  assert.deepEqual(await requests, [
    { status: 'fulfilled', value: generic },
    { status: 'fulfilled', value: generic },
  ]);
  assert.deepEqual(await admissions(contenders), { verification: 1, audit: 1, jobs: 1 });
});

test('queueMail dedupes on event_key and stores the payload encrypted', async () => {
  const companyId = await company();
  const eventKey = await queued(companyId);
  assert.equal(await queueMail(db, { companyId, kind: 'invitation', eventKey, payload: { to: 'other@example.com', subject: 'Again', text: 'Again' } }), false);
  const rows = (await pool.query('SELECT * FROM delivery_jobs WHERE event_key=$1', [eventKey])).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'pending');
  assert.ok(rows[0].payload.startsWith('v1.'));
  assert.ok(!rows[0].payload.includes('person@example.invalid'));
  assert.equal(unseal(rows[0].payload).templateVersion, 3);
});

test('a revoked invitation and a reserved address never reach the managed API', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const { invitation, record, token } = await invite(admin);
  assert.equal(record.company_id, companyId);
  assert.ok(!record.payload.includes(token));
  await pool.query("UPDATE company_invitations SET status='revoked' WHERE id=$1", [invitation.id]);
  const reservedKey = await queued(companyId, undefined, 'person@tempo.TEST');
  for (const [key, status] of [[record.event_key, 'cancelled'], [reservedKey, 'qa_blocked']]) {
    const { id } = await job(key);
    await dueNow(id);
    await run();
    assert.equal((await job(key)).status, status);
    assert.equal(providerCalls(id).length, 0);
  }
});

test('concurrent workers claim an invitation once and capture the matching HTML and text', async () => {
  const companyId = await company({ name: 'Copper Finch Studio' });
  const admin = await person(companyId, 'admin');
  const { record, token } = await invite(admin);
  await dueNow(record.id);
  await Promise.all([run(), run()]);
  const waiting = await job(record.event_key);
  assert.equal(waiting.status, 'queued');
  assert.equal(waiting.attempts, 1);
  assert.match(waiting.managed_request, /^v1\./);
  assert.ok(!waiting.managed_request.includes(token));
  const [post] = providerCalls(record.id);
  assert.equal(providerCalls(record.id).length, 1);
  assert.match(post.body.html, /Copper Finch Studio/);
  const link = unseal(record.payload).link;
  assert.equal(new URL(link).pathname, `/invite/${token}`);
  assert.match(new URL(link).hash, /^#proof=[A-Za-z0-9_-]{43}$/);
  assert.ok(post.body.html.includes(link));
  assert.ok(post.body.text.includes(link));
  assert.match(post.body.text, /expires in 7 days/);
  assert.equal(mail.attempt(record.id, 'accepted'), true);
  await dueNow(record.id);
  await Promise.all([run(), run()]);
  const accepted = await job(record.event_key);
  assert.equal(accepted.status, 'provider_accepted');
  assert.equal(accepted.attempts, 1);
  assert.match(accepted.provider_id, /^ses-fixture-/);
  assert.deepEqual(providerCalls(record.id).map(({ method }) => method), ['POST', 'GET']);
  assert.deepEqual((await attempts(record.id)).map(({ status }) => status), ['queued', 'provider_accepted']);
});

for (const fault of ['before-save', 'after-save']) {
  test(`lost managed POST ${fault} replays the encrypted bytes and same job ID after a worker restart`, async () => {
    const companyId = await company({ name: 'Workspace Before Rename' });
    const admin = await person(companyId, 'admin');
    const { record } = await invite(admin);
    await dueNow(record.id);
    mail.failNext('POST', fault);
    await run();
    const uncertain = await job(record.event_key);
    assert.equal(uncertain.status, 'uncertain');
    assert.equal(uncertain.provider_id, null);
    assert.equal(mail.jobs.has(record.id), fault === 'after-save');
    assert.equal(unseal(uncertain.managed_request).body, providerCalls(record.id)[0].rawBody);
    await pool.query("UPDATE companies SET name='Workspace After Rename' WHERE id=$1", [companyId]);
    await pool.query("UPDATE delivery_jobs SET status='processing' WHERE id=$1", [record.id]);
    await dueNow(record.id);
    await promisify(execFile)(process.execPath, ['--import', './tests/support/resolve-app.mjs', '--input-type=module', '-e', `
      import { runJobs } from './app/lib/jobs.ts';
      import { getDatabase } from './app/db/index.ts';
      try { await runJobs({ now: new Date(${JSON.stringify(monday.toISOString())}), limit: 1 }); }
      finally { await getDatabase().pool.end(); }
    `], { timeout: 25_000 });
    assert.deepEqual(providerCalls(record.id).map(({ method }) => method), ['POST', 'POST']);
    assert.equal(providerCalls(record.id)[0].rawBody, providerCalls(record.id)[1].rawBody);
    assert.match(providerCalls(record.id)[1].body.html, /Workspace Before Rename/);
    assert.equal(mail.jobs.get(record.id).submissions.length, 0);
    assert.equal(mail.attempt(record.id, 'accepted'), true);
    await dueNow(record.id);
    await run();
    assert.deepEqual(providerCalls(record.id).map(({ method }) => method), ['POST', 'POST', 'GET']);
    assert.equal((await job(record.event_key)).status, 'provider_accepted');
    assert.equal(mail.jobs.get(record.id).submissions.length, 1);
  });
}

test('a scheduled reminder recovers a failure before SES acceptance through receipt polling', async () => {
  const companyId = await company();
  const member = await person(companyId, 'member');
  const recipient = 'reminder-member@example.invalid';
  await pool.query('UPDATE "user" SET email=$1 WHERE id=$2', [recipient, member.userId]);
  const eventKey = `reminder:member:${member.id}:submission_due:2026-11-23`;
  const now = new Date('2026-11-30T18:00:00Z');
  await run({ now, limit: 0 });
  const record = await job(eventKey);
  assert.ok(record, 'the scheduler enqueues the due weekday reminder');
  await dueNow(record.id);
  await run({ now });
  assert.equal((await job(eventKey)).status, 'queued');
  assert.equal(providerCalls(record.id)[0].body.to, recipient);
  assert.match(providerCalls(record.id)[0].body.subject, /timesheet is due/);
  assert.equal(mail.attempt(record.id, 'before-acceptance'), false);
  assert.equal(mail.jobs.get(record.id).submissions.length, 0);
  await dueNow(record.id);
  await run({ now });
  assert.equal((await job(eventKey)).status, 'queued');
  mail.advance(60);
  assert.equal(mail.attempt(record.id, 'accepted'), true);
  await dueNow(record.id);
  await run({ now });
  assert.equal((await job(eventKey)).status, 'provider_accepted');
  assert.equal(mail.jobs.get(record.id).submissions.length, 1);
  assert.deepEqual(providerCalls(record.id).map(({ method }) => method), ['POST', 'GET', 'GET']);
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM delivery_jobs WHERE event_key=$1', [eventKey])).rows[0].count, 1);
});

for (const change of ['reassignment', 'deactivation', 'demotion']) {
  test(`review reminders cancel stale recipients after ${change} and still check submitted requests`, async () => {
    const companyId = await company();
    const reviewer = await person(companyId, 'manager');
    const member = await person(companyId, 'member', { managerId: reviewer.id });
    const recipient = `${randomUUID()}@example.invalid`;
    await pool.query('UPDATE "user" SET email=$1 WHERE id=$2', [recipient, reviewer.userId]);
    const sheets = [];
    for (const week of ['2026-11-16', '2026-11-23']) {
      const sheet = await expectStatus(await call(timesheetRoute.POST, member, '/api/timesheets', { body: { action: 'submit', weekStartDate: week } }), 200);
      sheets.push(sheet);
      await onTime(sheet.id);
    }
    const reviewJobs = async () => (await pool.query("SELECT * FROM delivery_jobs WHERE company_id=$1 AND kind='review_due'", [companyId])).rows;
    await run({ limit: 0 });
    const initialJobs = await reviewJobs();
    assert.equal(initialJobs.length, sheets.length);
    const [first, pending] = sheets.map(sheet => initialJobs.find(record => unseal(record.payload).timesheetId === sheet.id));
    assert.ok(first && pending);

    // Simulate a job persisted before the scheduler began using recipient-specific keys.
    const legacyKey = `reminder:timesheet:${sheets[0].id}:review_due:${sheets[0].submittedRevision}`;
    await pool.query('UPDATE delivery_jobs SET event_key=$1 WHERE id=$2', [legacyKey, first.id]);
    const submitted = await job(legacyKey);
    await run({ limit: 0 });
    assert.equal((await reviewJobs()).length, sheets.length);

    await dueNow(submitted.id);
    if (change === 'reassignment') mail.failNext('POST', 'after-save');
    await run();
    assert.equal((await job(submitted.event_key)).status, change === 'reassignment' ? 'uncertain' : 'queued');
    assert.equal(providerCalls(submitted.id)[0].body.to, recipient);

    let replacementRecipient;
    if (change === 'reassignment') {
      const replacement = await person(companyId, 'manager');
      replacementRecipient = `${randomUUID()}@example.invalid`;
      await pool.query('UPDATE "user" SET email=$1 WHERE id=$2', [replacementRecipient, replacement.userId]);
      await pool.query('UPDATE members SET manager_id=$1 WHERE id=$2', [replacement.id, member.id]);
    } else if (change === 'demotion') {
      const admin = await person(companyId, 'admin');
      const fallback = await person(companyId, 'member');
      replacementRecipient = `${randomUUID()}@example.invalid`;
      await pool.query('UPDATE "user" SET email=$1 WHERE id=$2', [replacementRecipient, fallback.userId]);
      await pool.query('UPDATE companies SET fallback_approver_id=$1 WHERE id=$2', [fallback.id, companyId]);
      const demoted = await expectStatus(await call(memberRoute.PATCH, admin, '/api/members', {
        method: 'PATCH', body: { id: reviewer.id, role: 'member' },
      }), 200);
      assert.equal(demoted.active, true);
      assert.equal((await pool.query('SELECT manager_id FROM members WHERE id=$1',[member.id])).rows[0].manager_id, reviewer.id);
    } else {
      await pool.query('UPDATE members SET active=false WHERE id=$1', [reviewer.id]);
    }
    await dueNow(pending.id);
    await run();
    assert.equal((await job(pending.event_key)).status, 'cancelled');
    assert.deepEqual(providerCalls(pending.id), []);

    assert.equal(mail.attempt(submitted.id, 'accepted'), true);
    await dueNow(submitted.id);
    await run();
    assert.equal((await job(submitted.event_key)).status, 'provider_accepted');
    assert.deepEqual(providerCalls(submitted.id).map(({ method }) => method), ['POST', 'GET']);

    if (replacementRecipient) {
      const replacements = (await reviewJobs()).filter(record => unseal(record.payload).to === replacementRecipient);
      assert.deepEqual(replacements.map(record => unseal(record.payload).timesheetId).sort(), sheets.map(sheet => sheet.id).sort());
      for (const replacement of replacements) {
        await dueNow(replacement.id);
        await run();
        assert.equal((await job(replacement.event_key)).status, 'queued');
      }
      await run({ limit: 0 });
      assert.equal((await reviewJobs()).length, initialJobs.length + replacements.length);
      const posts = mail.calls.filter(call => call.method === 'POST' && call.body.to === replacementRecipient);
      assert.deepEqual(posts.map(({ key }) => key).sort(), replacements.map(({ id }) => id).sort());
    }
  });
}

test('a reviewer deactivated after mail preparation receives no reminder submission', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const reviewer = await person(companyId, 'manager');
  const member = await person(companyId, 'member', { managerId: reviewer.id });
  await pool.query('UPDATE "user" SET email=$1 WHERE id=$2', [`${randomUUID()}@example.invalid`, reviewer.userId]);
  const sheet = await expectStatus(await call(timesheetRoute.POST, member, '/api/timesheets', {
    body: { action: 'submit', weekStartDate: '2026-11-23' },
  }), 200);
  await onTime(sheet.id);
  await run({ limit: 0 });
  const { rows } = await pool.query("SELECT * FROM delivery_jobs WHERE company_id=$1 AND kind='review_due'", [companyId]);
  const pending = rows.find(record => unseal(record.payload).timesheetId === sheet.id);
  assert.ok(pending);
  await pool.query("UPDATE delivery_jobs SET next_at=now()-interval '1 day' WHERE id=$1", [pending.id]);
  const blocker = await pool.connect();
  const lock = 77376041;
  let worker;
  try {
    const { rows: [{ pid }] } = await blocker.query('SELECT pg_backend_pid() AS pid');
    await blocker.query('SELECT pg_advisory_lock($1)', [lock]);
    await pool.query(`CREATE FUNCTION hold_prepared_review() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.id::text = TG_ARGV[0] AND OLD.managed_request IS NULL AND NEW.managed_request IS NOT NULL THEN
          PERFORM pg_advisory_xact_lock(TG_ARGV[1]::bigint);
        END IF;
        RETURN NEW;
      END $$`);
    await pool.query(`CREATE TRIGGER hold_prepared_review BEFORE UPDATE OF managed_request ON delivery_jobs
      FOR EACH ROW EXECUTE FUNCTION hold_prepared_review('${pending.id}', '${lock}')`);
    worker = run();
    let waiting = false;
    for (let attempt = 0; attempt < 250 && !waiting; attempt++) {
      const blocked = await pool.query(`SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
        AND query ILIKE '%update "delivery_jobs"%' AND $1=ANY(pg_blocking_pids(pid))`, [pid]);
      waiting = blocked.rowCount > 0;
      if (!waiting) await delay(20);
    }
    assert.ok(waiting, 'The worker prepared the request and is waiting to persist it');
    await expectStatus(await call(memberRoute.PATCH, admin, '/api/members', { method: 'PATCH', body: { id: reviewer.id, active: false } }), 200);
  } finally {
    await blocker.query('SELECT pg_advisory_unlock($1)', [lock]);
    blocker.release();
    try { await worker; }
    finally {
      await pool.query('DROP TRIGGER IF EXISTS hold_prepared_review ON delivery_jobs');
      await pool.query('DROP FUNCTION IF EXISTS hold_prepared_review()');
    }
  }
  assert.deepEqual(providerCalls(pending.id), []);
  const cancelled = await job(pending.event_key);
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.managed_request, null);
});

for (const late of [false, true]) {
  test(`after SES acceptance with ${late ? 'late' : 'timely'} feedback, Tempo polls and the fixture permits ${late ? 'two copies' : 'one copy'}`, async () => {
    const companyId = await company();
    const admin = await person(companyId, 'admin');
    const { record } = await invite(admin);
    await dueNow(record.id);
    await run();
    assert.equal(mail.attempt(record.id, 'after-acceptance'), true);
    await dueNow(record.id);
    await run();
    const waiting = await job(record.event_key);
    assert.equal(waiting.status, 'uncertain');
    assert.equal(waiting.provider_id, null);
    const retry = await call(jobsRoute.POST, admin, '/api/jobs', { body: { id: record.id } });
    await expectStatus(retry, 409);
    await expectStatus(await call(jobsRoute.POST, admin, '/api/jobs', { body: { id: record.id, action: 'reissue' } }), 409);
    mail.advance(119);
    assert.equal(mail.attempt(record.id, 'after-acceptance'), false);
    if (late) {
      mail.advance(1);
      assert.equal(mail.attempt(record.id, 'after-acceptance'), true);
      mail.advance(120);
      assert.equal(mail.attempt(record.id, 'after-acceptance'), false, 'another timeout cannot authorize a third submission');
    }
    mail.feedback(record.id, 0);
    if (late) mail.feedback(record.id, 1);
    await dueNow(record.id);
    await run();
    assert.equal((await job(record.event_key)).provider_id, mail.jobs.get(record.id).submissions[0]);
    assert.equal((await job(record.event_key)).status, 'provider_accepted');
    assert.equal(mail.jobs.get(record.id).submissions.length, late ? 2 : 1);
    assert.equal(mail.inbox.filter(({ key }) => key === record.id).length, late ? 2 : 1);
    mail.advance(3600);
    assert.equal(mail.attempt(record.id, 'after-acceptance'), false);
    assert.deepEqual(providerCalls(record.id).map(({ method }) => method), ['POST', 'GET', 'GET']);
  });
}

test('receipt states survive transient lookup failure and definitively rejected or expired jobs are terminal', async () => {
  for (const status of ['rejected', 'expired']) {
    const companyId = await company();
    const eventKey = await queued(companyId);
    const { id } = await job(eventKey);
    await dueNow(id);
    await run();
    mail.failNext('GET', 'unavailable');
    await dueNow(id);
    await run();
    assert.equal((await job(eventKey)).status, 'queued');
    mail.finish(id, status);
    await dueNow(id);
    await run();
    assert.equal((await job(eventKey)).status, status);
    await dueNow(id);
    await run();
    assert.deepEqual(providerCalls(id).map(({ method }) => method), ['POST', 'GET', 'GET']);
  }
});

test('only an administrator can reissue a definitive new job and concurrent clicks create one replacement', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const foreign = await person(await company(), 'admin');
  const reissue = (actor, id) => call(jobsRoute.POST, actor, '/api/jobs', { body: { id, action: 'reissue' } });
  for (const status of ['rejected', 'expired']) {
    const { invitation, record } = await invite(admin);
    await dueNow(record.id);
    await run();
    await expectStatus(await reissue(admin, record.id), 409);
    mail.finish(record.id, status);
    await dueNow(record.id);
    await run();
    await expectStatus(await reissue(manager, record.id), 403);
    await expectStatus(await reissue(foreign, record.id), 404);
    const list = await expectStatus(await call(jobsRoute.GET, admin, '/api/jobs', { method: 'GET' }), 200);
    assert.equal(list.items.find(({ id }) => id === record.id).reissuable, true);
    if (status === 'expired') {
      await pool.query("UPDATE company_invitations SET status='revoked' WHERE id=$1", [invitation.id]);
      await expectStatus(await reissue(admin, record.id), 409);
      assert.equal(await job(`reissue:${record.id}`), undefined);
      continue;
    }
    const replacements = await Promise.all([reissue(admin, record.id), reissue(admin, record.id)]);
    const [first, second] = await Promise.all(replacements.map(response => expectStatus(response, 200)));
    assert.equal(first.id, second.id);
    assert.notEqual(first.id, record.id);
    assert.equal(first.managedRequest, undefined);
    const replacement = await job(`reissue:${record.id}`);
    assert.equal(replacement.payload, record.payload);
    assert.equal((await job(record.event_key)).status, status);
    const audit = await pool.query("SELECT details FROM audit_events WHERE subject=$1 AND action='delivery_reissued'", [record.id]);
    assert.deepEqual(audit.rows.map(row => row.details.replacementId), [replacement.id]);
    await dueNow(replacement.id);
    await run();
    assert.equal(mail.attempt(replacement.id, 'accepted'), true);
    await dueNow(replacement.id);
    await run();
    assert.equal((await job(replacement.event_key)).status, 'provider_accepted');
    assert.equal(mail.jobs.get(record.id).submissions.length, 0);
    assert.deepEqual(providerCalls(replacement.id).map(({ method }) => method), ['POST', 'GET']);
  }
});

test('a conflict never binds this job to someone else’s receipt or exposes its saved request', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const eventKey = await queued(companyId);
  const { id } = await job(eventKey);
  await dueNow(id);
  mail.failNext('POST', 'conflict');
  await run();
  const failed = await job(eventKey);
  assert.equal(failed.status, 'failed');
  assert.match(failed.last_error, /conflicting request/);
  await expectStatus(await call(jobsRoute.POST, admin, '/api/jobs', { body: { id } }), 409);
  const listed = await expectStatus(await call(jobsRoute.GET, admin, '/api/jobs', { method: 'GET' }), 200);
  assert.equal(listed.items[0].retryable, false);
  assert.equal(listed.items[0].payload, undefined);
  assert.equal(listed.items[0].managedRequest, undefined);
  await dueNow(id);
  await run();
  assert.deepEqual(providerCalls(id).map(({ method }) => method), ['POST']);
});

test('a legacy unknown send and an abandoned legacy claim never submit a managed job', async () => {
  const companyId = await company();
  for (const status of ['uncertain', 'processing']) {
    const eventKey = await queued(companyId);
    const { id } = await job(eventKey);
    await pool.query('UPDATE delivery_jobs SET status=$1, attempts=1 WHERE id=$2', [status, id]);
    await dueNow(id);
    await run();
    assert.equal((await job(eventKey)).status, 'uncertain');
    assert.equal((await job(eventKey)).managed_request, null);
    assert.equal(providerCalls(id).length, 0);
  }
});

test('only an admin can retry, only failed or not_configured jobs, and the retry is audited', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const keys = { uncertain: await queued(companyId), qa_blocked: await queued(companyId), failed: await queued(companyId), not_configured: await queued(companyId), provider_accepted: await queued(companyId), rejected: await queued(companyId), expired: await queued(companyId) };
  for (const [status, eventKey] of Object.entries(keys)) await pool.query('UPDATE delivery_jobs SET status=$1, attempts=5 WHERE event_key=$2', [status, eventKey]);
  const retry = async (actor, eventKey) => call(jobsRoute.POST, actor, '/api/jobs', { body: { id: (await job(eventKey)).id } });

  assert.equal((await retry(manager, keys.failed)).status, 403);
  for (const status of ['uncertain', 'qa_blocked', 'provider_accepted', 'rejected', 'expired']) {
    await expectStatus(await retry(admin, keys[status]), 409);
    assert.equal((await job(keys[status])).status, status);
  }
  for (const status of ['failed', 'not_configured']) {
    const retried = await expectStatus(await retry(admin, keys[status]), 200);
    assert.equal(retried.status, 'pending');
    assert.equal(retried.payload, undefined);
    const row = await job(keys[status]);
    assert.equal(row.status, 'pending');
    assert.equal(row.attempts, 0);
    const audit = (await pool.query("SELECT actor_id, details FROM audit_events WHERE company_id=$1 AND action='delivery_retried' AND subject=$2", [companyId, row.id])).rows;
    assert.deepEqual(audit, [{ actor_id: admin.id, details: { kind: 'invitation', previousStatus: status } }]);
  }
  await expectStatus(await call(jobsRoute.POST, admin, '/api/jobs', { body: { id: randomUUID() } }), 404);

  const listed = await expectStatus(await call(jobsRoute.GET, admin, '/api/jobs?pageSize=2', { method: 'GET' }), 200);
  assert.equal(listed.total, 7);
  assert.equal(listed.items.length, 2);
  for (const item of listed.items) {
    assert.equal(item.payload, undefined);
    assert.equal(item.managedRequest, undefined);
    assert.equal(item.to, 'person@example.invalid');
    assert.ok(Array.isArray(item.history));
  }
  assert.equal((await call(jobsRoute.GET, manager, '/api/jobs', { method: 'GET' })).status, 403);
});

test('ordinary routes and scheduled jobs emit complete matching HTML and text for all four email kinds', async () => {
  const cases = {
    normal: 'Cedar Harbor',
    unicode: 'Mélice 東京 <strong>Studio</strong> https://other.example.invalid ' + 'Ŵ'.repeat(55),
    'max-rename': 'W'.repeat(127_989),
  };
  const captured = {};
  for (const [scenario, name] of Object.entries(cases)) {
    const companyId = await company({ name });
    const admin = await person(companyId, 'admin');
    const manager = await person(companyId, 'manager');
    const member = await person(companyId, 'member', { managerId: manager.id });
    const managerEmail = `review-${scenario}@example.invalid`;
    const adminEmail = `submit-${scenario}@example.invalid`;
    const memberEmail = `reset-${scenario}@example.invalid`;
    for (const [actor, email] of [[admin, adminEmail], [manager, managerEmail], [member, memberEmail]]) {
      await pool.query('UPDATE "user" SET email=$1 WHERE id=$2', [email, actor.userId]);
    }

    const invitation = await invite(admin);
    await expectStatus(await call(authRoute.POST, member, '/api/auth/request-password-reset', {
      body: { email: memberEmail }, headers: { origin },
    }), 200);
    const reset = (await pool.query("SELECT * FROM delivery_jobs WHERE company_id=$1 AND kind='password_reset'", [companyId])).rows[0];
    const work = await project(companyId, [member.id]);
    const week = '2026-11-23';
    await entry(member, work.id, week, 1800);
    await onTime((await expectStatus(await call(timesheetRoute.POST, member, '/api/timesheets', { body: { action: 'submit', weekStartDate: week } }), 200)).id);
    const now = new Date('2026-11-30T18:00:00Z');
    await run({ now, limit: 0 });
    const submit = await job(`reminder:member:${admin.id}:submission_due:${week}`);
    const review = (await pool.query("SELECT * FROM delivery_jobs WHERE company_id=$1 AND kind='review_due'", [companyId])).rows[0];
    assert.ok(submit && review);
    const casesByKind = [
      [invitation.record, invitation.invitation.email, unseal(invitation.record.payload).link.slice(origin.length)],
      [reset, memberEmail, '/api/auth/reset-password/'],
      [submit, adminEmail, `/?week=${week}`],
      [review, managerEmail, '/approvals'],
    ];
    captured[scenario] = {};
    for (const [record, to, path] of casesByKind) {
      assert.ok(path, record.kind);
      await dueNow(record.id);
      await run({ now });
      const post = providerCalls(record.id).find(({ method }) => method === 'POST');
      assert.equal(post.body.to, to);
      assert.match(post.body.subject, /Time Tracking/);
      assert.match(post.body.html, /<html lang="en">/);
      assert.match(post.body.html, /data-preview/);
      assert.ok(!post.body.html.includes('<strong>Studio</strong>'));
      const links = [...post.body.html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
      assert.equal(links.length, 1);
      assert.ok(post.body.text.includes(links[0]));
      if (record.kind === 'password_reset') {
        assert.ok(links[0].startsWith(origin + path));
        const token = links[0].split('/').at(-1);
        const valid = await authRoute.GET(new Request(links[0]));
        assert.equal(valid.status, 302);
        assert.ok(valid.headers.get('location').endsWith(`token=${token}`));
      } else {
        assert.equal(links[0], origin + path);
      }
      if (record.kind === 'invitation') assert.match(post.body.text, /expires in 7 days/);
      assert.equal(mail.attempt(record.id, 'accepted'), true);
      await dueNow(record.id);
      await run({ now });
      assert.equal((await job(record.event_key)).status, 'provider_accepted');
      const delivered = mail.inbox.find(({ key }) => key === record.id);
      assert.equal(delivered.to, to);
      captured[scenario][record.kind] = { ...post.body, expectedAction: links[0] };
    }
  }
  const directory = process.env.TEMPO_EMAIL_CAPTURE_DIR;
  if (directory) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(join(directory, 'sender-payloads.json'), JSON.stringify(captured, null, 2), { mode: 0o600 });
  }
});

test('the scheduler tick needs the Bearer JOB_TICK_SECRET', async () => {
  const tick = (authorization) => tickRoute.POST(new Request(`${origin}/api/jobs/tick`, { method: 'POST', headers: authorization ? { authorization } : {} }));
  assert.ok(process.env.JOB_TICK_SECRET.length >= 32);
  assert.equal((await tick()).status, 401);
  assert.equal((await tick(`Bearer ${'x'.repeat(process.env.JOB_TICK_SECRET.length)}`)).status, 401);
  assert.equal((await tick(process.env.JOB_TICK_SECRET)).status, 401);

  // A successful tick must not reach the network: dispatch is off and fetch fails loudly.
  const endpoint = process.env.NEANDER_EMAIL_API_URL;
  delete process.env.NEANDER_EMAIL_API_URL;
  const fetchMock = mock.method(globalThis, 'fetch', async () => { throw new Error('network is disabled in tests'); });
  try {
    const companyId = await company();
    const eventKey = await queued(companyId);
    await dueNow((await job(eventKey)).id);
    const result = await expectStatus(await tick(`Bearer ${process.env.JOB_TICK_SECRET}`), 200);
    assert.equal(typeof result.processed, 'number');
    assert.equal((await job(eventKey)).status, 'not_configured');
    assert.equal(fetchMock.mock.callCount(), 0);
  } finally {
    fetchMock.mock.restore();
    if (endpoint !== undefined) process.env.NEANDER_EMAIL_API_URL = endpoint;
  }

  const saved = process.env.JOB_TICK_SECRET;
  process.env.JOB_TICK_SECRET = 'too-short';
  try { assert.equal((await tick('Bearer too-short')).status, 401); } finally { process.env.JOB_TICK_SECRET = saved; }
});

test('an unsupported company timezone leaves other reminders and pending deliveries eligible', async () => {
  const invalidCompany = await company({ timezone: 'Invalid/Timezone' });
  const invalidMember = await person(invalidCompany, 'member');
  const member = await person(await company(), 'member');
  const pendingKey = await queued(invalidCompany, undefined, 'person@tempo.test');
  await dueNow((await job(pendingKey)).id);

  const now = new Date('2026-11-30T18:00:00Z');
  await run({ now });
  assert.equal((await job(pendingKey)).status, 'qa_blocked');
  const invalidReminderKey = `reminder:member:${invalidMember.id}:submission_due:2026-11-23`;
  assert.equal(await job(invalidReminderKey), undefined, 'the scheduler skips reminders for the invalid timezone');

  const reminderKey = `reminder:member:${member.id}:submission_due:2026-11-23`;
  const reminder = await job(reminderKey);
  assert.ok(reminder);
  await dueNow(reminder.id);
  await run({ now });
  assert.equal((await job(reminderKey)).status, 'qa_blocked');
});

test('invitation creation, replacement and reissue share a per-company admission budget', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const otherAdmin = await person(await company(), 'admin');
  const { invitation, record } = await invite(admin);
  await pool.query("DELETE FROM verification WHERE id = 'tempo-invite:' || $1", [invitation.id]);
  await pool.query("UPDATE delivery_jobs SET status='rejected', managed_request='fixture' WHERE id=$1", [record.id]);
  for (let index = 0; index < 8; index += 1) await queued(companyId);

  const create = (actor, email = `${randomUUID()}@example.invalid`) => call(invitationRoute.POST, actor, '/api/invitations', {
    body: { email },
  });
  const responses = await Promise.all([create(admin), create(admin)]);
  assert.deepEqual(responses.map(({ status }) => status).sort(), [201, 429]);
  const rateLimited = { error: 'Too many invitations. Try again in a minute.' };
  assert.deepEqual(await expectStatus(await create(manager), 429), rateLimited);
  assert.deepEqual(await expectStatus(await create(manager, invitation.email), 429), rateLimited);
  await expectStatus(await call(invitationRoute.POST, admin, '/api/invitations', {
    body: { action: 'replace', invitationId: invitation.id },
  }), 429);
  await expectStatus(await call(jobsRoute.POST, admin, '/api/jobs', {
    body: { action: 'reissue', id: record.id },
  }), 429);
  const { rows } = await pool.query('SELECT id, status FROM company_invitations WHERE company_id=$1', [companyId]);
  assert.equal(rows.length, 2);
  assert.equal(rows.find(({ id }) => id === invitation.id).status, 'pending');
  const { rowCount } = await pool.query("SELECT id FROM delivery_jobs WHERE company_id=$1 AND kind='invitation'", [companyId]);
  assert.equal(rowCount, 10);
  await expectStatus(await create(otherAdmin), 201);
  await pool.query("UPDATE delivery_jobs SET created_at = now() - interval '2 minutes' WHERE company_id=$1", [companyId]);
  const acknowledgment = { message: 'Invitation request received.', emailReady: true };
  assert.deepEqual(await expectStatus(await create(manager, invitation.email), 202), acknowledgment);
  assert.deepEqual(await expectStatus(await create(manager), 202), acknowledgment);
});

test('a scheduled tick reserves five claims for password resets and keeps the shared limit', async () => {
  const invitationCompany = await company();
  for (let index = 0; index < 20; index += 1) await queued(invitationCompany);
  const invitations = await pool.query("UPDATE delivery_jobs SET next_at=now() - interval '2 hours' WHERE company_id=$1 RETURNING id", [invitationCompany]);
  const recoveryCompany = await company();
  for (let index = 0; index < 6; index += 1) {
    const member = await person(recoveryCompany, 'member');
    // The managed mail fixture captures only fictional recipients.
    const email = `recovery-${randomUUID()}@example.invalid`;
    await pool.query('UPDATE "user" SET email=$1 WHERE id=$2', [email, member.userId]);
    await expectStatus(await call(authRoute.POST, member, '/api/auth/request-password-reset', {
      body: { email }, headers: { origin },
    }), 200);
  }
  const resets = await pool.query("UPDATE delivery_jobs SET next_at=now() - interval '90 minutes' WHERE company_id=$1 AND kind='password_reset' RETURNING id", [recoveryCompany]);
  assert.equal(resets.rowCount, 6);
  const tick = await expectStatus(await tickRoute.POST(new Request(`${origin}/api/jobs/tick`, {
    method: 'POST', headers: { authorization: `Bearer ${process.env.JOB_TICK_SECRET}` },
  })), 200);
  const resetIds = new Set(resets.rows.map(({ id }) => id));
  const invitationIds = new Set(invitations.rows.map(({ id }) => id));
  assert.equal(tick.processed, 20);
  for (const { id, status } of tick.results.slice(0, 5)) {
    assert.ok(resetIds.has(id));
    assert.equal(status, 'queued');
    assert.ok(providerCalls(id).some(({ method }) => method === 'POST'));
  }
  assert.ok(tick.results.slice(5).every(({ id }) => invitationIds.has(id)));
});

test('the scheduler tick skips an unsupported legacy week and still handles reminders and deliveries', async () => {
  const companyId = await company();
  const manager = await person(companyId, 'manager');
  const member = await person(companyId, 'member', { managerId: manager.id });
  const insertSubmittedWeek = async (week) => (await pool.query(
    "INSERT INTO timesheets (company_id, member_id, week_start_date, state) VALUES ($1, $2, $3, 'submitted') RETURNING id",
    [companyId, member.id, week],
  )).rows[0].id;
  const unsupported = await insertSubmittedWeek('10000-01-03');
  const supported = await insertSubmittedWeek('2026-11-30');
  const pendingKey = await queued(await company(), undefined, 'person@tempo.test');
  const pending = await job(pendingKey);
  await dueNow(pending.id);

  const result = await expectStatus(await tickRoute.POST(new Request(`${origin}/api/jobs/tick`, {
    method: 'POST', headers: { authorization: `Bearer ${process.env.JOB_TICK_SECRET}` },
  })), 200);
  assert.ok(result.results.some(({ id, status }) => id === pending.id && status === 'qa_blocked'));
  const { rows } = await pool.query("SELECT payload FROM delivery_jobs WHERE company_id=$1 AND kind='review_due'", [companyId]);
  const remindedSheets = rows.map(({ payload }) => unseal(payload).timesheetId);
  assert.ok(remindedSheets.includes(supported));
  assert.ok(!remindedSheets.includes(unsupported));
});
