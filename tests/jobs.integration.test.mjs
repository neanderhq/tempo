import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { after, before, mock, test } from 'node:test';
import { startManagedEmailFixture } from '../scripts/managed-email-fixture.mjs';
import { call, company, db, expectStatus, origin, person, pool } from './support/fixtures.mjs';

// The jobs runner sees the whole database, so scripts/run-tests.mjs runs this file separately.
const { queueMail, runJobs, unseal } = await import('../app/lib/jobs.ts');
const jobsRoute = await import('../app/api/jobs/route.ts');
const tickRoute = await import('../app/api/jobs/tick/route.ts');
const invitationRoute = await import('../app/api/invitations/route.ts');
let mail;
before(async () => {
  mail = await startManagedEmailFixture();
  Object.assign(process.env, mail.environment);
});
after(async () => { await mail.close(); });

const monday = new Date('2026-11-30T09:00:00Z');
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

test('queueMail dedupes on event_key and stores the payload encrypted', async () => {
  const companyId = await company();
  const eventKey = await queued(companyId);
  assert.equal(await queueMail(db, { companyId, kind: 'invitation', eventKey, payload: { to: 'other@example.com', subject: 'Again', text: 'Again' } }), false);
  const rows = (await pool.query('SELECT * FROM delivery_jobs WHERE event_key=$1', [eventKey])).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'pending');
  assert.ok(rows[0].payload.startsWith('v1.'));
  assert.ok(!rows[0].payload.includes('person@example.invalid'));
  assert.equal(unseal(rows[0].payload).templateVersion, 2);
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
  assert.ok(post.body.html.includes(`${origin}/invite/${token}`));
  assert.ok(post.body.text.includes(`${origin}/invite/${token}`));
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
  const eventKey = `reminder:member:${member.id}:submission_due:2026-11-30`;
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
    mail.advance(119);
    assert.equal(mail.attempt(record.id, 'after-acceptance'), false);
    if (late) {
      mail.advance(1);
      assert.equal(mail.attempt(record.id, 'after-acceptance'), true);
    }
    mail.feedback(record.id, 0);
    if (late) mail.feedback(record.id, 1);
    await dueNow(record.id);
    await run();
    assert.equal((await job(record.event_key)).provider_id, mail.jobs.get(record.id).submissions[0]);
    assert.equal((await job(record.event_key)).status, 'provider_accepted');
    assert.equal(mail.jobs.get(record.id).submissions.length, late ? 2 : 1);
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
