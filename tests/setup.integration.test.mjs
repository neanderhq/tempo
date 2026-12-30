import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { auth } from '../app/lib/auth.ts';
import { db, pool, trackCompany, trackUser } from './support/fixtures.mjs';
import { GET as status } from '../app/api/setup/status/route.ts';
import { POST as setup } from '../app/api/setup/route.ts';
import { startPublisherFixture, findPublisherLink } from '../scripts/identity-fixture.mjs';

const origin = 'http://localhost:3000';
const postSetup = (body) => setup(new Request(`${origin}/api/setup`, {
  method: 'POST', headers: { origin, 'content-type': 'application/json' }, duplex: 'half',
  body: ReadableStream.from([new TextEncoder().encode(JSON.stringify(body))]),
}));

function pauseIdentityRequest(t, action) {
  const { promise: reached, resolve: markReached } = Promise.withResolvers();
  const { promise: released, resolve: resume } = Promise.withResolvers();
  const fetch = globalThis.fetch;
  const interceptor = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (new URL(url).pathname === `/identitytoolkit.googleapis.com/v1/accounts:${action}`) {
      interceptor.mock.restore();
      markReached();
      await released;
    }
    return fetch(url, options);
  });
  return {
    waitFor: (claim) => Promise.race([reached, claim.then((response) => {
      assert.fail(`Setup returned ${response.status} before reaching ${action}`);
    })]),
    resume,
  };
}

test('setup cancels an oversized stream before authenticating or creating a company', async () => {
  const chunks = ['{}', ' '.repeat(4096)][Symbol.iterator]();
  const encoder = new TextEncoder();
  let cancelled = false;
  const request = new Request(`${origin}/api/setup`, {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, duplex: 'half',
    body: new ReadableStream({
      pull(controller) {
        const { done, value } = chunks.next();
        if (done) controller.close();
        else controller.enqueue(encoder.encode(value));
      },
      cancel() { cancelled = true; },
    }, { highWaterMark: 0 }),
  });
  assert.equal(request.headers.has('content-length'), false);
  const sessionCalls = auth.api.getSession.mock.callCount();
  assert.equal((await setup(request)).status, 413);
  assert.equal(cancelled, true);
  assert.equal(auth.api.getSession.mock.callCount(), sessionCalls);
  assert.deepEqual(await (await status()).json(), { setupOpen: true });
});

test('the verified first publisher can establish one administrator and sign back in', async (t) => {
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM companies')).rows[0].count, 0);
  assert.deepEqual(await (await status()).json(), { setupOpen: true });
  const email = `${randomUUID()}@tempo.test`;
  const publisher = await startPublisherFixture(email);
  t.after(()=>publisher.close());
  assert.equal((await postSetup({action:'send-link',email})).status,503);
  process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL = publisher.url;
  assert.equal((await postSetup({action:'send-link',email:'other@tempo.test'})).status,200);
  assert.equal(await findPublisherLink('other@tempo.test',process.env),undefined);
  assert.equal((await postSetup({action:'send-link',email})).status,200);
  const { oobCode: code } = await findPublisherLink(email,process.env);
  const password=`B-${randomUUID()}-password`;
  const payload={name:'First run company',timezone:'Europe/Rome',weekStart:1,code,account:{name:'First Admin',email,password}};
  const verification = pauseIdentityRequest(t, 'signInWithEmailLink');
  const unverified = postSetup({...payload,code:'expired'});
  try {
    await verification.waitFor(unverified);
    assert.equal(pool.totalCount - pool.idleCount, 0, 'verification leaves all pooled connections idle');
    const { rows: [lock] } = await pool.query('SELECT pg_try_advisory_xact_lock(684921037) AS locked');
    assert.equal(lock.locked, true, 'verification leaves the setup lock available');
  } finally {
    verification.resume();
    assert.equal((await unverified).status,401);
  }
  assert.equal((await postSetup({...payload,account:{...payload.account,email:'other@tempo.test'}})).status,403);

  let passwordUpdates = 0;
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    const pathname = new URL(url instanceof Request ? url.url : url).pathname;
    if (pathname === '/identitytoolkit.googleapis.com/v1/accounts:update') passwordUpdates++;
    return fetch(url, options);
  });
  const update = pauseIdentityRequest(t, 'update');
  const winner = postSetup(payload);
  let first;
  let competitor;
  const { promise: lateReady, resolve: markLateReady } = Promise.withResolvers();
  const { promise: winnerFinished, resolve: releaseLateClaim } = Promise.withResolvers();
  let lateClaim;
  let lateResponse;
  try {
    await update.waitFor(winner);
    assert.equal((await postSetup({action:'send-link',email})).status,200);
    const { oobCode: secondCode } = await findPublisherLink(email,process.env);
    assert.notEqual(secondCode, code);
    competitor = postSetup({...payload,code:secondCode});
    const conflict = await Promise.race([competitor, delay(10000, null, { ref: false })]);
    assert.ok(conflict, 'the competing claim returns while the winning password update is paused');
    assert.equal(conflict.status, 409);
    assert.match((await conflict.json()).error, /setup is already running/);

    assert.equal((await postSetup({action:'send-link',email})).status,200);
    const { oobCode: lateCode } = await findPublisherLink(email, process.env);
    assert.notEqual(lateCode, secondCode);
    // Let the overlapping claim finish verification, then pause before it takes the lock.
    const transaction = db.transaction.bind(db);
    const pause = t.mock.method(db, 'transaction', async (...args) => {
      pause.mock.restore();
      markLateReady();
      await winnerFinished;
      return transaction(...args);
    });
    lateClaim = postSetup({...payload,code:lateCode});
    await Promise.race([lateReady, lateClaim.then((response) => {
      assert.fail(`Setup returned ${response.status} before opening the overlapping transaction`);
    })]);
  } finally {
    update.resume();
    try {
      first = await winner;
    } finally {
      // The route resolves after its transaction commits and releases the lock.
      releaseLateClaim();
    }
    lateResponse = await lateClaim;
    for (const response of [first, await competitor, lateResponse]) {
      if (response?.status !== 201) continue;
      const { company, member } = await response.clone().json();
      trackCompany(company.id);
      const { rows: [admin] } = await pool.query('SELECT user_id FROM members WHERE id = $1', [member.id]);
      trackUser(admin.user_id);
    }
  }
  assert.equal(first.status, 201);
  assert.equal(lateResponse.status, 409);
  assert.deepEqual(await lateResponse.json(), { error: 'Neander Time Tracking is already set up.' });
  assert.equal(passwordUpdates, 1);
  assert.match(first.headers.get('set-cookie'),/^tempo\.session_token=/);
  const result=await first.json();
  const {response:{user}}=await auth.api.signInEmail({body:{email,password}});
  assert.equal(user.emailVerified,true);
  assert.equal(result.company.name,'First run company');
  assert.equal(result.company.timezone,'Europe/Rome');
  assert.equal(result.company.weekStart,1);
  assert.equal(result.member.role,'admin');
  assert.equal(result.member.companyId,result.company.id);
  const { rows: [counts] } = await pool.query(`SELECT
    (SELECT count(*)::int FROM companies) AS companies,
    (SELECT count(*)::int FROM members WHERE role = 'admin') AS admins`);
  assert.deepEqual(counts, { companies: 1, admins: 1 });
  assert.equal((await postSetup(payload)).status,409);
  assert.deepEqual(await (await status()).json(),{setupOpen:false});
});
