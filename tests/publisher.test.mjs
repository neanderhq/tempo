import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import Module from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { managedAuth } from '../app/lib/identity.ts';
import { publisherEmail, verifyPublisherClaim } from '../app/lib/publisher.ts';

const owner = 'owner@tempo.test';
const tenant = 'tempo-fixture-tenant';
const runtime = 'https://runtime.example.test';
const path = '/cloud/auth/first-publisher';

function configure(t, overrides = {}) {
  const original = process.env;
  process.env = {
    ...original,
    NEANDER_AUTH_FIRST_PUBLISHER_URL: runtime + path,
    NEANDER_PUBLISHED_RUNTIME_URL: runtime,
    NEANDER_AUTH_CREDENTIAL_MODE: 'app-pass',
    NEANDER_AUTH_PROJECT_ID: 'demo-tempo-publisher',
    NEANDER_AUTH_TENANT_ID: tenant,
    NEANDER_AUTH_API_KEY: 'tempo-fixture-key',
    FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
    ...overrides,
  };
  for (const [name, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[name];
  }
  t.after(() => { process.env = original; });
}

function mockMountedPublisher(t, requestFirstPublisher) {
  const originalRequire = Module.prototype.require;
  return t.mock.method(Module.prototype, 'require', function (name) {
    if (this.filename === '/run/secrets/package.json' && name === './publisher.cjs') {
      return { requestFirstPublisher };
    }
    return originalRequire.call(this, name);
  });
}

test('published app-pass uses the mounted adapter at the trusted HTTPS origin', async (t) => {
  configure(t, { NEANDER_PUBLISHED_RUNTIME_URL: runtime + ':443' });
  const lookup = t.mock.fn(async () => Response.json({ email: owner }));
  mockMountedPublisher(t, lookup);
  const direct = t.mock.method(globalThis, 'fetch', () => assert.fail('The mounted adapter owns the hosted request'));
  assert.equal(await publisherEmail(), owner);
  for (const [origin, endpoint] of [
    [runtime, 'https://other.example.test' + path],
    [runtime + '/nested', runtime + path],
    [runtime, runtime + path + '?'],
    [runtime, runtime + '/cloud/auth/account-link'],
    ['http://127.0.0.1:8042', 'http://127.0.0.1:8042' + path],
    [runtime, ''],
  ]) {
    process.env.NEANDER_PUBLISHED_RUNTIME_URL = origin;
    process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL = endpoint;
    await assert.rejects(publisherEmail, { status: 503 }, endpoint);
  }
  assert.equal(lookup.mock.callCount(), 1);
  assert.equal(direct.mock.callCount(), 0);
});

test('a hosted publisher rejects missing or unsupported modes before loading credentials', async (t) => {
  configure(t);
  const lookup = t.mock.fn();
  mockMountedPublisher(t, lookup);
  const direct = t.mock.method(globalThis, 'fetch', () => assert.fail('Unsupported modes must not make a request'));
  for (const mode of [undefined, 'google-id-token', 'unsupported']) {
    if (mode === undefined) delete process.env.NEANDER_AUTH_CREDENTIAL_MODE;
    else process.env.NEANDER_AUTH_CREDENTIAL_MODE = mode;
    await assert.rejects(publisherEmail, { status: 503 });
  }
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal(direct.mock.callCount(), 0);
});

test('adapter failures fail closed and publisher verification pending stays a conflict', async (t) => {
  configure(t);
  const lookup = t.mock.fn();
  const load = mockMountedPublisher(t, lookup);
  const direct = t.mock.method(globalThis, 'fetch', () => assert.fail('App-pass errors must not fall back'));
  for (const failure of [
    () => { throw new Error('fixture adapter error'); },
    () => new Response(null, { status: 503 }),
    () => new Response('invalid JSON'),
    () => Response.json({ email: '' }),
  ]) {
    lookup.mock.mockImplementation(failure);
    await assert.rejects(publisherEmail, { status: 503 });
  }
  lookup.mock.mockImplementation(() => new Response(null, { status: 409 }));
  await assert.rejects(publisherEmail, { status: 409 });
  load.mock.mockImplementation(() => { throw new Error('fixture mount missing'); });
  await assert.rejects(publisherEmail, { status: 503 });
  assert.equal(direct.mock.callCount(), 0);
});

test('managed Preview loads the mounted owner helper and rejects a null or missing owner', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'tempo-preview-owner-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const helper = join(directory, 'preview.cjs');
  const noOwner = join(directory, 'no-owner.cjs');
  await writeFile(helper, `exports.requestPreviewOwner = async () => ${JSON.stringify(owner)};\n`);
  await writeFile(noOwner, 'exports.requestPreviewOwner = async () => null;\n');
  configure(t, { NEANDER_AUTH_FIRST_PUBLISHER_URL: undefined, NEANDER_PREVIEW_ACCOUNT_LINK_HELPER: helper });
  const direct = t.mock.method(globalThis, 'fetch', () => assert.fail('Preview uses the mounted owner helper'));
  assert.equal(await publisherEmail(), owner);
  process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER = noOwner;
  await assert.rejects(publisherEmail, { status: 403 });
  process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER = join(directory, 'missing.cjs');
  await assert.rejects(publisherEmail, { status: 503 });
  assert.equal(direct.mock.callCount(), 0);
});

test('the mounted publisher cannot authorize an unverified, different, or cross-tenant identity', async (t) => {
  configure(t);
  mockMountedPublisher(t, async () => Response.json({ email: owner }));
  const signIn = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(JSON.parse(options.body).tenantId, tenant);
    return Response.json({ idToken: 'emulator-fixture-result' });
  });
  const claims = { uid: 'fixture-owner', email: owner, email_verified: true, firebase: { tenant } };
  const verify = t.mock.method(managedAuth(), 'verifyIdToken');
  for (const invalid of [
    { ...claims, email_verified: false },
    { ...claims, email: 'other@tempo.test' },
    { ...claims, firebase: { tenant: 'other-tenant' } },
  ]) {
    verify.mock.mockImplementation(async () => invalid);
    await assert.rejects(verifyPublisherClaim(owner, 'fixture-code'), { status: 403 });
  }
  verify.mock.mockImplementation(async () => claims);
  assert.equal((await verifyPublisherClaim(owner, 'fixture-code')).id, claims.uid);
  assert.equal(signIn.mock.callCount(), 4);
});
