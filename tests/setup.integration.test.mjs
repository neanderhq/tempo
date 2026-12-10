import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { auth } from '../app/lib/auth.ts';
import { pool, trackCompany, trackUser } from './support/fixtures.mjs';
import { GET as status } from '../app/api/setup/status/route.ts';
import { POST as setup } from '../app/api/setup/route.ts';

const origin = 'http://localhost:3000';
const cookieFrom = (headers) => {
  const cookie = headers.getSetCookie().find((value) => value.startsWith('tempo.session_token='));
  assert.ok(cookie, 'sign-up establishes a real session');
  return cookie.split(';')[0];
};
const postSetup = (cookie, setupKey) => setup(new Request(`${origin}/api/setup`, {
  method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' },
  duplex: 'half',
  body: ReadableStream.from([new TextEncoder().encode(JSON.stringify({ name: 'First run company', timezone: 'Europe/Rome', weekStart: 1, setupKey }))]),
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

test('first-run setup opens once, creates an admin company, then closes', async () => {
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM companies')).rows[0].count, 0, 'integration database starts empty');
  assert.deepEqual(await (await status()).json(), { setupOpen: true });

  const bad = await auth.api.signUpEmail({ body: { name: 'Wrong key user', email: `${randomUUID()}@tempo.test`, password: `A-${randomUUID()}-password` }, returnHeaders: true });
  trackUser(bad.response.user.id);
  assert.equal((await postSetup(cookieFrom(bad.headers), 'wrong-key')).status, 403);
  assert.equal((await pool.query('SELECT count(*)::int AS count FROM companies')).rows[0].count, 0, 'wrong key creates no company');

  const created = await auth.api.signUpEmail({ body: { name: 'First Admin', email: `${randomUUID()}@tempo.test`, password: `B-${randomUUID()}-password` }, returnHeaders: true });
  trackUser(created.response.user.id);
  const first = await postSetup(cookieFrom(created.headers), process.env.COMPANY_SETUP_KEY);
  assert.equal(first.status, 201, await first.clone().text());
  const result = await first.json();
  trackCompany(result.company.id);
  assert.equal(result.company.name, 'First run company');
  assert.equal(result.company.timezone, 'Europe/Rome');
  assert.equal(result.company.weekStart, 1);
  assert.equal(result.member.role, 'admin');
  assert.equal(result.member.companyId, result.company.id);

  assert.equal((await postSetup(cookieFrom(created.headers), process.env.COMPANY_SETUP_KEY)).status, 409);
  assert.deepEqual(await (await status()).json(), { setupOpen: false });
});
