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

async function mailRequest(path, { token, method = 'GET', body, status = 200 } = {}) {
  const response = await fetch(new URL(path, 'https://api.mail.tm'), {
    method, redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: JSON.stringify(body),
  });
  assert.equal(response.status, status, `Disposable mailbox ${method} returned the expected status`);
  return status === 204 ? undefined : response.json();
}

async function waitForInvitation(recipient, acceptPath) {
  const inspected = new Set();
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    for (const listed of (await mailRequest('/messages', recipient))['hydra:member']) {
      if (inspected.has(listed.id) || listed.subject !== 'You have been invited to Neander Time Tracking') continue;
      inspected.add(listed.id);
      const message = await mailRequest(`/messages/${encodeURIComponent(listed.id)}`, recipient);
      if (!message.to.some(item => item.address === recipient.address)) continue;
      for (const raw of message.text?.match(/https:\/\/[^\s<>]+/g) || []) {
        const link = URL.parse(raw);
        if (link?.origin !== origin.origin || link.pathname !== acceptPath || link.search) continue;
        const proof = /^#proof=([A-Za-z0-9_-]{43})$/.exec(link.hash)?.[1];
        if (proof) return { messageId: message.id, token: link.pathname.split('/').at(-1), proof };
      }
    }
    await pause(3_000);
  }
  throw new Error('No matching email arrived from this deployment');
}

const mailbox = (path) => mailRequest(path, { token: mailToken });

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
let correctedEntryId;
const recipient = { address: process.env.NEANDER_CERTIFICATION_EDITOR_INBOX, token: process.env.NEANDER_CERTIFICATION_EDITOR_MAIL_TOKEN };
assert.ok(recipient.address && recipient.token && recipient.address !== inbox, 'Require the certifier’s separate invitee inbox');
let recipientSession;
try {
  const creation = await app('/api/invitations', {
    status: 201, method: 'POST', body: { email: recipient.address, role: 'member' },
  });
  const creationBody = await creation.text();
  const invitation = JSON.parse(creationBody);
  invitationId = invitation.invitation.id;
  assert.ok(invitationId && /^\/invite\/[\w-]+$/.test(invitation.acceptPath));
  const listing = await app('/api/invitations');
  const listingBody = await listing.text();
  const loaded = JSON.parse(listingBody);
  assert.ok(loaded.some(item => item.id === invitationId && item.status === 'pending'));
  const delivered = await waitForInvitation(recipient, invitation.acceptPath);
  messageId = delivered.messageId;
  const jobs = await app('/api/jobs');
  const jobsBody = await jobs.text();
  assert.ok(JSON.parse(jobsBody).items.some(item => item.kind === 'invitation' && item.to === recipient.address));
  for (const [response, body] of [[creation, creationBody], [listing, listingBody], [jobs, jobsBody]]) {
    assert.ok(!body.includes(delivered.proof) && !JSON.stringify([...response.headers]).includes(delivered.proof),
      'Inviter-visible responses omit the mailbox proof');
  }
  const enrollment = await app('/api/auth/sign-up/email', {
    method: 'POST', anonymous: true,
    body: {
      name: 'Fictional Tempo invitee', email: recipient.address, password: `Tempo-${randomUUID()}`,
      token: delivered.token, proof: delivered.proof,
    },
  });
  recipientSession = session(enrollment);
  const joined = await (await app('/api/invitations', {
    status: 201, method: 'POST', anonymous: true, headers: { Cookie: recipientSession },
    body: { action: 'accept', token: delivered.token },
  })).json();
  assert.equal(joined.member.role, 'member');
  assert.equal(joined.member.companyId, actor.member.companyId);
  const invitee = await (await app('/api/me', { anonymous: true, headers: { Cookie: recipientSession } })).json();
  assert.ok(invitee.member.id && invitee.member.id === joined.member.id, 'The invitee session can access its new membership');

  const post = async (path, body) => (await app(path, { method: 'POST', status: 201, body })).json();
  const memberApp = (path, options) => app(path, { ...options, headers: { Cookie: recipientSession } });
  const client = await post('/api/clients', { name: 'Fictional certification client' });
  const original = await post('/api/projects', { clientId: client.id, name: 'Fictional Discovery', code: 'DISC', memberIds: [invitee.member.id] });
  const destination = await post('/api/projects', { clientId: client.id, name: 'Fictional Design', code: 'DSGN', memberIds: [invitee.member.id] });
  const originalTask = await post('/api/tasks', { projectId: original.id, name: 'Discovery workshop' });
  const destinationTask = await post('/api/tasks', { projectId: destination.id, name: 'Interface design', billable: false });
  const notes = 'Corrected project allocation';
  const correction = { projectId: destination.id, taskId: destinationTask.id, duration: '1:15', notes };

  let created;
  // The runner mounts /certification-browser/probe.mjs for this browser journey.
  if (process.env.NEANDER_CERTIFICATION_BROWSER_PROFILE) {
    const { checkTimesheet } = await import('/clone-browser.mjs');
    created = await checkTimesheet(origin.origin, recipientSession, { reviewerCookie: cookie, original, originalTask, destination, destinationTask, notes });
  } else {
    const workDate = new Date().toISOString().slice(0, 10);
    created = await (await memberApp('/api/time-entries', {
      method: 'POST', status: 201, body: { projectId: original.id, taskId: originalTask.id, workDate, duration: '0:30' },
    })).json();
    const saved = await (await memberApp('/api/time-entries', {
      method: 'PATCH', body: { id: created.id, expectedVersion: created.version, ...correction },
    })).json();
    assert.equal(saved.id, created.id, 'The edit preserves the saved entry ID');
  }

  const range = `from=${created.workDate}&to=${created.workDate}`;
  const [rows, report] = await Promise.all([
    memberApp(`/api/time-entries?${range}`).then(response => response.json()),
    memberApp(`/api/reports?${range}`).then(response => response.json()),
  ]);
  const expected = [created.id, destination.id, destinationTask.id, 4500, notes];
  const fields = ({ id, projectId, taskId, seconds, notes }) => [id, projectId, taskId, seconds, notes];
  assert.deepEqual(rows.map(fields), [expected], 'Reload returns one corrected row and the daily total is 4,500 seconds');
  assert.deepEqual(report.totals, { seconds: 4500, billableSeconds: 0 });
  assert.deepEqual(report.byProject.map(row => [row.projectId, Number(row.seconds), Number(row.billableSeconds)]), [[destination.id, 4500, 0]],
    'The project report counts the correction only under the destination project');

  const day = `workDate=${created.workDate}`;
  if (!process.env.NEANDER_CERTIFICATION_BROWSER_PROFILE) {
    const draft = await (await memberApp(`/api/timesheets?${day}`)).json();
    assert.equal(draft.totals.totalSeconds, 4500, 'The draft week totals 4,500 seconds');
    await memberApp('/api/timesheets', {
      method: 'POST', body: { action: 'submit', workDate: created.workDate, expectedVersion: draft.timesheet.version },
    });
  }
  const review = await (await app(`/api/timesheets?memberId=${invitee.member.id}&${day}`)).json();
  assert.equal(review.timesheet.state, 'submitted');
  assert.deepEqual(review.totals, { totalSeconds: 4500, billableSeconds: 0 });
  assert.deepEqual(review.snapshot.entries.map(fields), [expected], 'The reviewer sees the corrected entry exactly once');
  await memberApp('/api/time-entries', {
    method: 'PATCH', status: 409, body: { id: created.id, expectedVersion: rows[0].version, projectId: original.id, taskId: originalTask.id },
  });
  correctedEntryId = created.id;
} finally {
  await Promise.all([
    app('/api/auth/sign-out', { method: 'POST', body: {} }),
    recipientSession && app('/api/auth/sign-out', { method: 'POST', anonymous: true, headers: { Cookie: recipientSession }, body: {} }),
  ]);
}

await writeFile(process.argv[2], JSON.stringify({
  auth: { status: 'passed', reference: `member:${actor.member.id}` },
  database: { status: 'passed', reference: `corrected-time-entry:${correctedEntryId}` },
  email: { status: 'passed', reference: `message:${messageId}` },
  scheduling: { status: 'passed', reference: `scheduled-invitation:${messageId}` },
  functions: { status: 'passed', reference: `tempo-jobs-delivery:${messageId}` },
}));
