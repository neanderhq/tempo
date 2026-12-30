import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextPage } from '../app/lib/next-page.ts';
import { settingsParts } from '../app/frame/settings-menu.ts';

test('signing in leads back to the page somebody wanted, with its filters', () => {
  assert.equal(nextPage(null), '/');
  assert.equal(nextPage('/?week=2026-12-28'), '/?week=2026-12-28');
  assert.equal(nextPage('/approvals?tab=approved&week=a_2026-12-28'), '/approvals?tab=approved&week=a_2026-12-28');
  assert.equal(nextPage('/reports'), '/reports');
  assert.equal(nextPage('/reports?source=email&campaign=weekly%20summary'), '/reports?source=email&campaign=weekly%20summary');
  assert.equal(nextPage('/invite/abc-1_2#proof=x%2By'), '/invite/abc-1_2#proof=x%2By');
  for (const part of Object.keys(settingsParts)) assert.equal(nextPage(`/settings/${part}?tab=a`), `/settings/${part}?tab=a`);
});

test('signing in never leads anywhere but this app', () => {
  for (const asked of ['', 'reports', 'https://other.example', 'javascript:1', '//other.example', '/\\other.example', '/\t/other.example', '/\n/other.example', '/.//other.example', '/reports/..//other.example', '/unknown?x=1', '/api/export', '/invite/a/../../b', '/%2F/other.example']) {
    const next = nextPage(asked);
    assert.equal(new URL(next, 'http://app.test').origin, 'http://app.test', asked);
    assert.match(next, /^\/(b$|$)/, asked);
  }
});
