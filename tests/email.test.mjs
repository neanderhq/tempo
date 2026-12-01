import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mailConfigured, providerSend } from '../app/lib/email.ts';
import { renderEmail } from '../app/lib/email-template.ts';

const configured = { RESEND_API_KEY: 're_test_key', EMAIL_FROM: 'Billing <noreply@example.com>', EMAIL_DISPATCH_ENABLED: '1' };
const message = { to: 'person@example.com', subject: 'Reset your Tempo password', text: 'Plain', html: '<p>Html</p>', key: 'password_reset:user-1:abc' };

function fakeTransport(response) {
  const calls = [];
  const transport = async (url, init) => {
    calls.push({ url, init });
    if (response instanceof Error) throw response;
    return response;
  };
  return { calls, transport };
}

test('providerSend posts to Resend with the bearer key, the event key as Idempotency-Key, a timeout and no redirects', async () => {
  const { calls, transport } = fakeTransport(new Response(JSON.stringify({ id: 're_123' }), { status: 200 }));
  const result = await providerSend(message, transport, configured);
  assert.deepEqual(result, { status: 'provider_accepted', detail: 'Accepted by provider; inbox delivery unverified', providerId: 're_123' });
  assert.equal(calls.length, 1);
  const [{ url, init }] = calls;
  assert.equal(url, 'https://api.resend.com/emails');
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'error');
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(init.headers.Authorization, 'Bearer re_test_key');
  assert.equal(init.headers['Idempotency-Key'], message.key);
  const body = JSON.parse(init.body);
  assert.equal(body.from, 'Tempo <noreply@example.com>');
  assert.deepEqual(body.to, ['person@example.com']);
  assert.equal(body.text, 'Plain');
  assert.equal(body.html, '<p>Html</p>');
});

test('providerSend reports not_configured without calling the provider when any setting is missing', async () => {
  for (const missing of ['RESEND_API_KEY', 'EMAIL_FROM', 'EMAIL_DISPATCH_ENABLED']) {
    const { calls, transport } = fakeTransport(new Response('{}'));
    const env = { ...configured, [missing]: undefined };
    assert.equal(mailConfigured(env), false, missing);
    assert.equal((await providerSend(message, transport, env)).status, 'not_configured', missing);
    assert.equal(calls.length, 0, missing);
  }
  const { calls, transport } = fakeTransport(new Response('{}'));
  assert.equal((await providerSend(message, transport, { ...configured, EMAIL_DISPATCH_ENABLED: '0' })).status, 'not_configured');
  assert.equal((await providerSend(message, transport, { ...configured, EMAIL_FROM: 'not an address' })).status, 'not_configured');
  assert.equal(calls.length, 0);
});

test('providerSend never sends to a .test address, even when fully configured', async () => {
  const { calls, transport } = fakeTransport(new Response(JSON.stringify({ id: 're_1' })));
  assert.equal((await providerSend({ ...message, to: 'Someone@Tempo.TEST' }, transport, configured)).status, 'qa_blocked');
  assert.equal(calls.length, 0);
});

test('providerSend asks for a retry on provider errors and network failures, and fails on a rejected request', async () => {
  for (const status of [409, 429, 500, 503]) {
    const { transport } = fakeTransport(new Response('busy', { status }));
    assert.deepEqual(await providerSend(message, transport, configured), { status: 'retry', detail: `Provider HTTP ${status}` });
  }
  assert.equal((await providerSend(message, fakeTransport(new TypeError('fetch failed')).transport, configured)).status, 'retry');
  assert.deepEqual(await providerSend(message, fakeTransport(new Response('bad', { status: 422 })).transport, configured), { status: 'failed', detail: 'Provider HTTP 422' });
  assert.equal((await providerSend(message, fakeTransport(new Response('{}', { status: 200 })).transport, configured)).status, 'uncertain');
});

test('renderEmail escapes user content in HTML and keeps a plain-text version', () => {
  const { html, text } = renderEmail({ kind: 'invitation', subject: 'Invite <b>', text: 'Join "Acme & Co" <script>', link: 'https://tempo.example.com/invite/abc?x=1&y=2', company: '<Acme>' });
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('Join &quot;Acme &amp; Co&quot; &lt;script&gt;'));
  assert.ok(html.includes('on behalf of &lt;Acme&gt;'));
  assert.ok(html.includes('href="https://tempo.example.com/invite/abc?x=1&amp;y=2"'));
  assert.ok(text.startsWith('Tempo\n'));
  assert.ok(text.includes('Accept invitation: https://tempo.example.com/invite/abc?x=1&y=2'));
  assert.ok(!renderEmail({ kind: 'invitation', subject: 's', text: 't', link: 'javascript:alert(1)' }).html.includes('javascript:'));
});

test('each current template sends matching context and one explicit action in both alternatives', async () => {
  const kinds = [
    ['invitation', '/invite/fictional', 'Accept invitation'],
    ['password_reset', '/api/auth/reset-password/fictional', 'Choose a new password'],
    ['submission_due', '/', 'Open Tempo'],
    ['review_due', '/review', 'Review timesheets'],
  ];
  for (const [kind, path, action] of kinds) {
    const link = `https://tempo.example.invalid${path}`;
    const company = 'Mélice 東京 🪴 <strong>Studio</strong> https://other.example.invalid';
    const text = 'An update from your Tempo workspace.';
    const rendered = renderEmail({ kind, subject: message.subject, text, company, link, templateVersion: 2 });
    const { calls, transport } = fakeTransport(new Response('{"id":"fixture-accepted"}'));
    assert.equal((await providerSend({ ...message, ...rendered }, transport, configured)).status, 'provider_accepted');
    const payload = JSON.parse(calls[0].init.body);
    assert.match(payload.html, /<html lang="en">/);
    assert.match(payload.html, /data-preview[^>]+>An update from your Tempo workspace\./);
    assert.deepEqual([...payload.html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]), [link]);
    assert.ok(payload.html.includes('&lt;strong&gt;Studio&lt;/strong&gt;'));
    assert.ok(payload.html.includes(`>${action}</a>`));
    assert.ok(payload.text.includes(`${action}: ${link}`));
    assert.ok(payload.text.includes(company));
    assert.ok(payload.text.includes(text));
  }
});

test('current attribution bounds oversized company names without splitting a grapheme', () => {
  const prefix = 'W'.repeat(118);
  const company = prefix + 'e\u0301' + 'W'.repeat(127_869);
  const rendered = renderEmail({ kind: 'invitation', subject: message.subject, text: 'A message.', company, templateVersion: 2 });
  for (const body of [rendered.html, rendered.text]) {
    assert.ok(body.includes(`${prefix}…`));
    assert.ok(!body.includes(`${prefix}e`));
  }
});

test('every queued email names Tempo in its subject and body', async () => {
  const { readFile } = await import('node:fs/promises');
  const sources = ['app/lib/auth.ts', 'app/lib/jobs.ts', 'app/api/invitations/route.ts'];
  const found = [];
  for (const file of sources) {
    const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
    for (const match of source.matchAll(/subject: '([^']+)', text: [`']([^`']+)[`']/g)) found.push({ file, subject: match[1], text: match[2] });
  }
  assert.equal(found.length, 4, JSON.stringify(found));
  for (const mail of found) {
    assert.match(mail.subject, /\bTempo\b/, `${mail.file}: ${mail.subject}`);
    assert.match(renderEmail({ kind: 'review_due', subject: mail.subject, text: mail.text }).html, /Tempo/);
  }
});
