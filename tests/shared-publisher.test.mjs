import assert from 'node:assert/strict';
import Module, { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
const hook = registerHooks({ resolve(specifier, context, next) {
  if (specifier === './identity' && context.parentURL === new URL('../app/lib/publisher.ts', import.meta.url).href) {
    return { url: 'data:text/javascript,' + encodeURIComponent("export function managedAuth() { throw new Error(\"Unexpected native identity call\"); } export function managedAuthConfiguration() { throw new Error(\"Unexpected native identity call\"); } export function authenticateIdentity() { throw new Error(\"Unexpected native identity call\"); }"), shortCircuit: true };
  }
  return next(specifier, context);
} });
const { sendPublisherLink } = await import('../app/lib/publisher.ts');
hook.deregister();

test('shared publisher lookup uses only the mounted credential helpers', async t => {
  const original = process.env;
  const runtime = 'https://runtime.example.test';
  process.env = { ...original, NEANDER_AUTH_CREDENTIAL_MODE: 'app-pass',
    NEANDER_PUBLISHED_RUNTIME_URL: runtime,
    NEANDER_AUTH_FIRST_PUBLISHER_URL: runtime + '/cloud/auth/first-publisher' };
  delete process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER;
  t.after(() => { process.env = original; });
  const requestFirstPublisher = t.mock.fn(async () => Response.json({ email: 'publisher@example.test' }));
  const requestPreviewOwner = t.mock.fn(async () => 'publisher@example.test');
  const originalRequire = Module.prototype.require;
  t.mock.method(Module.prototype, 'require', function(name) {
    if (this.filename === '/run/secrets/package.json' && name === './publisher.cjs') return { requestFirstPublisher };
    if (this.filename === '/run/secrets/package.json' && name === '/run/secrets/preview-test.cjs') return { requestPreviewOwner };
    return originalRequire.call(this, name);
  });
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('A nonpublisher must not make a provider request'));
  const lookup = () => sendPublisherLink('other@example.test', 'https://app.example.test');
  await lookup();
  assert.equal(requestFirstPublisher.mock.callCount(), 1);
  process.env.NEANDER_AUTH_CREDENTIAL_MODE = 'google-id-token';
  await assert.rejects(lookup);
  process.env.NEANDER_AUTH_CREDENTIAL_MODE = 'app-pass';
  process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL = 'https://wrong.example.test/cloud/auth/first-publisher';
  await assert.rejects(lookup);
  assert.equal(requestFirstPublisher.mock.callCount(), 1);
  delete process.env.NEANDER_AUTH_FIRST_PUBLISHER_URL;
  delete process.env.NEANDER_AUTH_CREDENTIAL_MODE;
  process.env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER = '/run/secrets/preview-test.cjs';
  await lookup();
  assert.equal(requestPreviewOwner.mock.callCount(), 1);
  assert.equal(fetch.mock.callCount(), 0);
  assert.match(readFileSync('.neander/compose.yaml', 'utf8'), /name: NEANDER_AUTH_CREDENTIAL_MODE/);
});
