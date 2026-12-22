import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { managedEmail } from '../app/lib/email.ts';
import { renderEmail } from '../app/lib/email-template.ts';
import { startManagedEmailFixture } from '../scripts/managed-email-fixture.mjs';

const message = { to: 'person@example.invalid', subject: 'Reset your Neander Time Tracking password', text: 'Plain', html: '<p>Html</p>' };
let fixture;
before(async () => {
  fixture = await startManagedEmailFixture();
  Object.assign(process.env, fixture.environment);
});
after(async () => { await fixture.close(); });

test('managed sender signs the actual POST and receipt lookup for execute-api', async () => {
  const key = 'password_reset:user-1:abc';
  const body = JSON.stringify(message);
  assert.deepEqual(await managedEmail(key, body), { receipt: { status: 'queued' } });
  assert.deepEqual(await managedEmail(key), { receipt: { status: 'queued' } });
  const [post, get] = fixture.calls;
  assert.equal(post.method, 'POST');
  assert.equal(post.path, '/v1/send');
  assert.equal(post.key, key);
  assert.deepEqual(post.body, message);
  assert.equal(get.method, 'GET');
  assert.equal(get.path, '/v1/send/' + encodeURIComponent(key));
  assert.equal(get.rawBody, '');
  for (const { authorization } of [post, get]) {
    assert.match(authorization, /^AWS4-HMAC-SHA256 Credential=tempo-test-key\/\d{8}\/us-east-1\/execute-api\/aws4_request/);
    assert.match(authorization, /SignedHeaders=[^,]*x-amz-security-token/);
  }
  assert.match(post.authorization, /SignedHeaders=[^,]*idempotency-key/);
});

test('managed sender distinguishes the provisioned binding and protocol errors', async () => {
  const body = JSON.stringify(message);
  const count = fixture.calls.length;
  for (const key of ['AWS_REGION', 'NEANDER_EMAIL_API_URL']) {
    delete process.env[key];
    try { assert.deepEqual(await managedEmail('binding', body), { error: 'not_configured' }); }
    finally { process.env[key] = fixture.environment[key]; }
  }
  assert.equal(fixture.calls.length, count);
  assert.deepEqual(await managedEmail('unknown'), { error: 'unknown_key' });
  for (const [mode, error] of [['denied', 'not_configured'], ['unavailable', 'unavailable'], ['bad-receipt', 'unavailable'], ['invalid', 'invalid_request']]) {
    fixture.failNext('POST', mode);
    assert.deepEqual(await managedEmail('protocol-error', body), { error }, mode);
  }
  await managedEmail('conflict', body);
  assert.deepEqual(await managedEmail('conflict', JSON.stringify({ ...message, subject: 'Different' })), { error: 'key_conflict' });
});

test('renderEmail escapes user content in HTML and keeps a plain-text version', () => {
  const { html, text } = renderEmail({ kind: 'invitation', subject: 'Invite <b>', text: 'Join "Acme & Co" <script>', link: 'https://tempo.example.com/invite/abc?x=1&y=2', company: '<Acme>' });
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('Join &quot;Acme &amp; Co&quot; &lt;script&gt;'));
  assert.ok(html.includes('on behalf of &lt;Acme&gt;'));
  assert.ok(html.includes('href="https://tempo.example.com/invite/abc?x=1&amp;y=2"'));
  assert.ok(text.startsWith('Neander Time Tracking\n'));
  assert.ok(text.includes('Accept invitation: https://tempo.example.com/invite/abc?x=1&y=2'));
  assert.ok(!renderEmail({ kind: 'invitation', subject: 's', text: 't', link: 'javascript:alert(1)' }).html.includes('javascript:'));
});

test('each current template sends matching context and one explicit action in both alternatives', async () => {
  const kinds = [
    ['invitation', '/invite/fictional', 'Accept invitation'],
    ['password_reset', '/api/auth/reset-password/fictional', 'Choose a new password'],
    ['submission_due', '/', 'Open Neander Time Tracking'],
    ['review_due', '/review', 'Review timesheets'],
  ];
  for (const [kind, path, action] of kinds) {
    const link = `https://tempo.example.invalid${path}`;
    const company = 'Mélice 東京 🪴 <strong>Studio</strong> https://other.example.invalid';
    const text = 'An update from your Tempo workspace.';
    const rendered = renderEmail({ kind, subject: message.subject, text, company, link, templateVersion: 2 });
    const body = JSON.stringify({ ...message, ...rendered });
    assert.deepEqual(await managedEmail(`template:${kind}`, body), { receipt: { status: 'queued' } });
    const payload = fixture.calls.at(-1).body;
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

test('every queued email names Neander Time Tracking in its subject and body', async () => {
  const { readFile } = await import('node:fs/promises');
  const sources = ['app/lib/auth.ts', 'app/lib/jobs.ts', 'app/api/invitations/route.ts'];
  const found = [];
  for (const file of sources) {
    const source = await readFile(new URL(`../${file}`, import.meta.url), 'utf8');
    for (const match of source.matchAll(/subject: '([^']+)', text: [`']([^`']+)[`']/g)) found.push({ file, subject: match[1], text: match[2] });
  }
  assert.equal(found.length, 4, JSON.stringify(found));
  for (const mail of found) {
    assert.match(mail.subject, /\bTime Tracking\b/, `${mail.file}: ${mail.subject}`);
    assert.match(renderEmail({ kind: 'review_due', subject: mail.subject, text: mail.text }).html, /Time Tracking/);
  }
});
