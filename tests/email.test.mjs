import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { providerSend } from '../app/lib/email.ts';
import { renderEmail } from '../app/lib/email-template.ts';
import { startSesFixture } from '../scripts/ses-fixture.mjs';

const message = { to: 'person@example.invalid', subject: 'Reset your Tempo password', text: 'Plain', html: '<p>Html</p>', key: 'password_reset:user-1:abc' };
let fixture;
before(async () => {
  fixture = await startSesFixture();
  Object.assign(process.env, fixture.environment);
});
after(async () => { await fixture.close(); });

test('providerSend uses the signed SES v2 request and the provisioned sender and configuration set', async () => {
  assert.deepEqual(await providerSend(message), {
    status: 'provider_accepted', detail: 'Accepted by SES. Inbox delivery is unconfirmed.', providerId: 'ses-fixture-1',
  });
  assert.equal(fixture.calls.length, 1);
  const [{ method, path, authorization, body }] = fixture.calls;
  assert.equal(method, 'POST');
  assert.equal(path, '/v2/email/outbound-emails');
  assert.match(authorization, /^AWS4-HMAC-SHA256 Credential=tempo-test-key/);
  assert.equal(body.FromEmailAddress, 'Tempo <tempo@example.invalid>');
  assert.equal(body.ConfigurationSetName, 'tempo-fixture');
  assert.deepEqual(body.Destination.ToAddresses, [message.to]);
  assert.equal(body.Content.Simple.Body.Text.Data, message.text);
  assert.equal(body.Content.Simple.Body.Html.Data, message.html);
});

test('providerSend refuses missing configuration and fictional .test addresses without a provider call', async () => {
  const count = fixture.calls.length;
  for (const key of ['AWS_REGION', 'NEANDER_EMAIL_FROM', 'AWS_SES_CONFIGURATION_SET']) {
    delete process.env[key];
    try { assert.equal((await providerSend(message)).status, 'not_configured', key); }
    finally { process.env[key] = fixture.environment[key]; }
  }
  assert.equal((await providerSend({ ...message, to: 'Someone@Tempo.TEST' })).status, 'qa_blocked');
  assert.equal(fixture.calls.length, count);
});

test('providerSend retries only a definite throttle and does not replay a lost reply', async () => {
  for (const [mode, expected] of [['throttle', 'retry'], ['reject', 'failed'], ['server-error', 'uncertain'], ['lost-reply', 'uncertain'], ['missing-receipt', 'uncertain']]) {
    const count = fixture.calls.length;
    fixture.setMode(mode);
    assert.equal((await providerSend(message)).status, expected, mode);
    assert.equal(fixture.calls.length, count + 1, mode);
  }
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
