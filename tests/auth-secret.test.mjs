import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { authSecret, requireAuthSecretAtStartup } from '../app/lib/auth-secret.ts';

test('a production server refuses to start without BETTER_AUTH_SECRET', () => {
  assert.throws(() => authSecret({ NODE_ENV: 'production' }), /BETTER_AUTH_SECRET is required in production/);
  assert.throws(() => authSecret({ NODE_ENV: 'production', BETTER_AUTH_SECRET: '   ' }), /BETTER_AUTH_SECRET is required/);
  assert.equal(authSecret({ NODE_ENV: 'production', BETTER_AUTH_SECRET: 'configured-secret' }), 'configured-secret');
  // `next build` evaluates route modules without runtime secrets; the started server is checked instead.
  assert.equal(authSecret({ NODE_ENV: 'production', NEXT_PHASE: 'phase-production-build' }), undefined);
  assert.equal(authSecret({ NODE_ENV: 'development' }), undefined);
});

test('server startup exits with status 1 when the production secret is missing', (t) => {
  t.mock.method(console, 'error', () => {});
  const exits = [];
  requireAuthSecretAtStartup({ NODE_ENV: 'production' }, (code) => exits.push(code));
  assert.deepEqual(exits, [1]);
  requireAuthSecretAtStartup({ NODE_ENV: 'production', BETTER_AUTH_SECRET: 'configured-secret' }, (code) => exits.push(code));
  assert.deepEqual(exits, [1]);
});

test('the auth configuration has no hard-coded fallback secret and startup checks it', () => {
  const source = readFileSync(new URL('../app/lib/auth.ts', import.meta.url), 'utf8');
  assert.match(source, /createHmac\('sha256', authSecret\(\)!\)/);
  assert.doesNotMatch(source, /BETTER_AUTH_SECRET\s*\?\?|secret:\s*['"`]/);
  const instrumentation = readFileSync(new URL('../instrumentation.ts', import.meta.url), 'utf8');
  assert.match(instrumentation, /export async function register\(\)[\s\S]*requireAuthSecretAtStartup\(\)/);
});
