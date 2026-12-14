import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';

const origin = new URL(process.env.NEANDER_CERTIFICATION_ORIGIN);
const inbox = process.env.NEANDER_CERTIFICATION_INBOX;
const mailToken = process.env.NEANDER_CERTIFICATION_MAIL_TOKEN;
assert.equal(origin.href, `${origin.origin}/`);
assert.equal(origin.protocol, 'https:');
assert.ok(inbox && mailToken, 'Require the disposable staging inbox');

let cookie;
async function app(path, { status = 200, method = 'GET', body, headers = {}, anonymous = false } = {}) {
  const response = await fetch(new URL(path, origin), {
    method, redirect: 'error', signal: AbortSignal.timeout(20_000),
    headers: {
      Origin: origin.origin,
      ...(!anonymous && cookie ? { Cookie: cookie } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, status, `${method} ${path}`);
  return response;
}

function session(response) {
  const value = response.headers.getSetCookie().map(part => part.split(';', 1)[0]).join('; ');
  assert.ok(value, 'Sign-in establishes a session');
  return value;
}

async function mailbox(path) {
  const response = await fetch(new URL(path, 'https://api.mail.tm'), {
    headers: { Authorization: `Bearer ${mailToken}` }, redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, 200, 'Read the disposable mailbox');
  return response.json();
}

async function waitForMail(subject, link, timeout = 180_000) {
  const inspected = new Set();
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    for (const listed of (await mailbox('/messages'))['hydra:member']) {
      if (inspected.has(listed.id) || !subject.test(listed.subject)) continue;
      const message = await mailbox(`/messages/${encodeURIComponent(listed.id)}`);
      const content = [message.text, ...(message.html || [])].join('\n');
      if (message.to.some(item => item.address === inbox) && content.includes(origin.origin + link)) return message.id;
      inspected.add(listed.id);
    }
    await pause(3_000);
  }
  throw new Error('No matching email arrived from this deployment');
}

const ready = await app('/ready');
assert.equal(await ready.text(), '');
assert.equal(ready.headers.has('set-cookie'), false);

const seen = new Set((await mailbox('/messages'))['hydra:member'].map(message => message.id));
await app('/api/setup', { method: 'POST', body: { action: 'send-link', email: inbox } });
const deadline = Date.now() + 150_000;
let code;
while (!code && Date.now() < deadline) {
  for (const listed of (await mailbox('/messages'))['hydra:member']) {
    if (seen.has(listed.id)) continue;
    const message = await mailbox(`/messages/${encodeURIComponent(listed.id)}`);
    seen.add(listed.id);
    if (!message.to.some(item => item.address === inbox)) continue;
    for (const raw of message.text?.match(/https:\/\/[^\s<>]+/g) || []) {
      const url = URL.parse(raw);
      const link = url && URL.parse(url.searchParams.get('link') ?? raw);
      const next = link && URL.parse(link.searchParams.get('continueUrl') ?? '');
      if (next?.origin !== origin.origin || next.pathname !== '/setup') continue;
      code = link.searchParams.get('oobCode');
      if (code) break;
    }
    if (code) break;
  }
  if (!code) await pause(3_000);
}
assert.ok(code, 'The verified publisher receives the staging sign-in link');
await app('/api/me', { status: 401 });
const setup = {
  name: 'Fictional staging time team', timezone: 'UTC', code,
};
const account = { name: 'Fictional Tempo administrator', email: inbox };
for (const length of [11, 129]) {
  const rejected = await app('/api/setup', { status: 400, method: 'POST', body: {
    ...setup, account: { ...account, password: 'x'.repeat(length) },
  } });
  assert.match(await rejected.text(), /Choose a password with 12 to 128 characters\./);
}
const claim = await app('/api/setup', { status: 201, method: 'POST', body: {
  ...setup, account: { ...account, password: `Tempo-${randomUUID()}` },
} });
cookie = session(claim);
const actor = await (await app('/api/me')).json();
assert.equal(actor.member.role, 'admin');
assert.ok(actor.member.id);

let invitationId;
let messageId;
try {
  if (process.env.NEANDER_CERTIFICATION_BROWSER_PROFILE) {
    const { checkTimesheet } = await import('/clone-browser.mjs');
    await checkTimesheet(origin.origin, cookie);
  }
  const created = await (await app('/api/invitations', {
    status: 201, method: 'POST', body: { email: inbox, role: 'member' },
  })).json();
  invitationId = created.invitation.id;
  assert.ok(invitationId && /^\/invite\/[\w-]+$/.test(created.acceptPath));
  const loaded = await (await app('/api/invitations')).json();
  assert.ok(loaded.some(item => item.id === invitationId && item.status === 'pending'));
  messageId = await waitForMail(/^You have been invited to Tempo$/, created.acceptPath);
} finally {
  await app('/api/auth/sign-out', { method: 'POST', body: {} });
}

await writeFile(process.argv[2], JSON.stringify({
  auth: { status: 'passed', reference: `member:${actor.member.id}` },
  database: { status: 'passed', reference: `invitation:${invitationId}` },
  email: { status: 'passed', reference: `message:${messageId}` },
  scheduling: { status: 'passed', reference: `scheduled-invitation:${messageId}` },
  functions: { status: 'passed', reference: `tempo-jobs-delivery:${messageId}` },
}));
