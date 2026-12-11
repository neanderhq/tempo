import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { auth } from '../app/lib/auth.ts';
import { pool, trackCompany, trackUser } from './support/fixtures.mjs';
import { GET as status } from '../app/api/setup/status/route.ts';
import { POST as setup } from '../app/api/setup/route.ts';
import { startPublisherFixture, findPublisherLink } from '../scripts/identity-fixture.mjs';

const origin = 'http://localhost:3000';
const postSetup = (body) => setup(new Request(`${origin}/api/setup`, {
  method: 'POST', headers: { origin, 'content-type': 'application/json' }, duplex: 'half',
  body: ReadableStream.from([new TextEncoder().encode(JSON.stringify(body))]),
}));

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
  assert.equal((await postSetup({...payload,code:'expired'})).status,401);
  assert.equal((await postSetup({...payload,account:{...payload.account,email:'other@tempo.test'}})).status,403);
  const competing=await Promise.all([postSetup(payload),postSetup(payload)]);
  assert.deepEqual(competing.map(response=>response.status).sort(),[201,409]);
  const first=competing.find(response=>response.status===201);
  assert.match(first.headers.get('set-cookie'),/^tempo\.session_token=/);
  const result=await first.json();
  trackCompany(result.company.id);
  const {response:{user}}=await auth.api.signInEmail({body:{email,password}});
  trackUser(user.id);
  assert.equal(user.emailVerified,true);
  assert.equal(result.company.name,'First run company');
  assert.equal(result.company.timezone,'Europe/Rome');
  assert.equal(result.company.weekStart,1);
  assert.equal(result.member.role,'admin');
  assert.equal(result.member.companyId,result.company.id);
  assert.equal((await postSetup(payload)).status,409);
  assert.deepEqual(await (await status()).json(),{setupOpen:false});
});
