import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { mock, test } from 'node:test';
import { call, company, db, expectStatus, origin, person, pool } from './support/fixtures.mjs';

// Durable email delivery against the real database. The runner processes every company's queue, so
// scripts/run-tests.mjs runs this file alone after the parallel batch. The provider is always a fake transport.
const { queueMail, runJobs, seal, unseal } = await import('../app/lib/jobs.ts');
const jobsRoute = await import('../app/api/jobs/route.ts');
const tickRoute = await import('../app/api/jobs/tick/route.ts');
const invitationRoute = await import('../app/api/invitations/route.ts');

Object.assign(process.env, { RESEND_API_KEY: 're_test_key', EMAIL_FROM: 'noreply@example.com', EMAIL_DISPATCH_ENABLED: '1' });

// Records the provider calls made for this file's event keys; anything else in the queue is ignored.
function provider(respond) {
  const calls = [];
  const transport = async (url, init) => {
    calls.push({ url, key: init.headers['Idempotency-Key'], body: init.body });
    return respond(calls.length);
  };
  return { calls, transport, sentFor: (key) => calls.filter((item) => item.key === key).length };
}
const accepted = () => new Response(JSON.stringify({ id: `re_${randomUUID()}` }), { status: 200 });

async function queued(companyId, eventKey = `test:${randomUUID()}`) {
  assert.equal(await queueMail(db, { companyId, kind: 'invitation', eventKey, payload: { to: 'person@example.com', subject: 'Hello', text: 'Hello from Tempo' } }), true);
  return eventKey;
}
const job = async (eventKey) => (await pool.query('SELECT * FROM delivery_jobs WHERE event_key=$1', [eventKey])).rows[0];
const attempts = async (jobId) => (await pool.query('SELECT status, detail FROM delivery_attempts WHERE job_id=$1 ORDER BY created_at, id', [jobId])).rows;
// Puts a job at the front of the queue, skipping its backoff wait.
const dueNow = (id) => pool.query("UPDATE delivery_jobs SET next_at = now() - interval '1 hour' WHERE id=$1", [id]);

test('queueMail dedupes on event_key and stores the payload encrypted', async () => {
  const companyId = await company();
  const eventKey = await queued(companyId);
  assert.equal(await queueMail(db, { companyId, kind: 'invitation', eventKey, payload: { to: 'other@example.com', subject: 'Again', text: 'Again' } }), false);
  const rows = (await pool.query('SELECT * FROM delivery_jobs WHERE event_key=$1', [eventKey])).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'pending');
  assert.ok(rows[0].payload.startsWith('v1.'));
  assert.ok(!rows[0].payload.includes('person@example.com'));
  assert.equal(unseal(rows[0].payload).templateVersion, 2);
});

test('a stored pre-upgrade retry uses the same Resend key and original request bytes', async () => {
  const companyId = await company();
  const eventKey = `legacy:${randomUUID()}`;
  const payload = seal({ to: 'old-invite@example.invalid', subject: 'You have been invited to Tempo', text: 'A saved invitation.', link: `${origin}/invite/fictional` });
  await pool.query("INSERT INTO delivery_jobs (company_id,kind,event_key,payload,status,attempts) VALUES ($1,'invitation',$2,$3,'retry',1)", [companyId, eventKey, payload]);
  const fake = provider(async () => { await sleep(50); return accepted(); });
  await Promise.all([runJobs({ transport: fake.transport }), runJobs({ transport: fake.transport })]);
  const calls = fake.calls.filter((call) => call.key === eventKey);
  assert.equal(calls.length, 1);
  // Captured from the pre-upgrade renderer and sender with this exact fictional payload.
  assert.equal(createHash('sha256').update(calls[0].body).digest('hex'), '8070dfad765d1b305bed872e87e054e0844e34e227f32975d05b4a7bda5085f0');
  const record = await job(eventKey);
  assert.equal(record.payload, payload);
  assert.equal(record.status, 'provider_accepted');
  assert.equal(record.attempts, 2);
});

test('an invitation is queued with its invitation, its link stays encrypted, and it is cancelled once revoked', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const created = await expectStatus(await call(invitationRoute.POST, admin, '/api/invitations', { body: { email: `${randomUUID()}@example.com` } }), 201);
  const row = await job(`invitation:${created.invitation.id}`);
  assert.equal(row.company_id, companyId);
  assert.ok(!row.payload.includes(created.token));
  await pool.query("UPDATE company_invitations SET status='revoked' WHERE id=$1", [created.invitation.id]);
  await dueNow(row.id);
  const fake = provider(accepted);
  await runJobs({ transport: fake.transport });
  assert.equal((await job(row.event_key)).status, 'cancelled');
  assert.equal(fake.sentFor(row.event_key), 0);
});

test('two runners working at the same time deliver a job exactly once', async () => {
  const companyId = await company();
  const eventKey = await queued(companyId);
  const fake = provider(async () => { await sleep(100); return accepted(); });
  await Promise.all([runJobs({ transport: fake.transport }), runJobs({ transport: fake.transport })]);
  assert.equal(fake.sentFor(eventKey), 1);
  const row = await job(eventKey);
  assert.equal(row.status, 'provider_accepted');
  assert.equal(row.attempts, 1);
  assert.match(row.provider_id, /^re_/);
  assert.deepEqual((await attempts(row.id)).map((attempt) => attempt.status), ['provider_accepted']);
  await runJobs({ transport: fake.transport });
  assert.equal(fake.sentFor(eventKey), 1);
});

test('a provider error retries with growing backoff and fails after 5 attempts', async () => {
  const companyId = await company();
  const eventKey = await queued(companyId);
  const fake = provider(() => new Response('unavailable', { status: 503 }));
  const { id } = await job(eventKey);
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    await dueNow(id);
    await runJobs({ transport: fake.transport });
    const row = (await pool.query("SELECT status, attempts, extract(epoch FROM next_at - now()) AS wait FROM delivery_jobs WHERE id=$1", [id])).rows[0];
    assert.equal(row.attempts, attempt);
    if (attempt < 5) {
      assert.equal(row.status, 'retry');
      // 2, 4, 8, 16 minutes.
      assert.ok(Math.abs(Number(row.wait) - 60 * 2 ** attempt) < 30, `attempt ${attempt} waits ${row.wait}s`);
    } else assert.equal(row.status, 'failed');
  }
  assert.equal(fake.sentFor(eventKey), 5);
  const history = await attempts(id);
  assert.deepEqual(history.map((attempt) => attempt.status), ['retry', 'retry', 'retry', 'retry', 'failed']);
  assert.match(history.at(-1).detail, /gave up after 5 attempts/);
  await dueNow(id);
  await runJobs({ transport: fake.transport });
  assert.equal(fake.sentFor(eventKey), 5);
});

test('a job left processing past its lease becomes uncertain and is never sent again automatically', async () => {
  const companyId = await company();
  const eventKey = await queued(companyId);
  await pool.query("UPDATE delivery_jobs SET status='processing', next_at = now() - interval '1 minute' WHERE event_key=$1", [eventKey]);
  const fake = provider(accepted);
  await runJobs({ transport: fake.transport });
  const row = await job(eventKey);
  assert.equal(row.status, 'uncertain');
  assert.deepEqual((await attempts(row.id)).map((attempt) => attempt.status), ['uncertain']);
  await dueNow(row.id);
  await runJobs({ transport: fake.transport });
  assert.equal((await job(eventKey)).status, 'uncertain');
  assert.equal(fake.sentFor(eventKey), 0);
});

test('only an admin can retry, only failed or not_configured jobs, and the retry is audited', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const keys = { uncertain: await queued(companyId), qa_blocked: await queued(companyId), failed: await queued(companyId), not_configured: await queued(companyId), provider_accepted: await queued(companyId) };
  for (const [status, eventKey] of Object.entries(keys)) await pool.query('UPDATE delivery_jobs SET status=$1, attempts=5 WHERE event_key=$2', [status, eventKey]);
  const retry = async (actor, eventKey) => call(jobsRoute.POST, actor, '/api/jobs', { body: { id: (await job(eventKey)).id } });

  assert.equal((await retry(manager, keys.failed)).status, 403);
  for (const status of ['uncertain', 'qa_blocked', 'provider_accepted']) {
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
  assert.equal(listed.total, 5);
  assert.equal(listed.items.length, 2);
  for (const item of listed.items) {
    assert.equal(item.payload, undefined);
    assert.equal(item.to, 'person@example.com');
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
  const dispatch = process.env.EMAIL_DISPATCH_ENABLED;
  delete process.env.EMAIL_DISPATCH_ENABLED;
  const fetchMock = mock.method(globalThis, 'fetch', async () => { throw new Error('network is disabled in tests'); });
  try {
    const companyId = await company();
    const eventKey = await queued(companyId);
    const result = await expectStatus(await tick(`Bearer ${process.env.JOB_TICK_SECRET}`), 200);
    assert.equal(typeof result.processed, 'number');
    assert.equal((await job(eventKey)).status, 'not_configured');
    assert.equal(fetchMock.mock.callCount(), 0);
  } finally {
    fetchMock.mock.restore();
    process.env.EMAIL_DISPATCH_ENABLED = dispatch;
  }

  const saved = process.env.JOB_TICK_SECRET;
  process.env.JOB_TICK_SECRET = 'too-short';
  try { assert.equal((await tick('Bearer too-short')).status, 401); } finally { process.env.JOB_TICK_SECRET = saved; }
});
