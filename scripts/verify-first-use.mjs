import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { Client } from 'pg';
import { freePort, waitReady } from './test-server.mjs';
import { startAuthEmulator, findPublisherLink } from './identity-fixture.mjs';
import { startManagedEmailFixture } from './managed-email-fixture.mjs';
import { handler as scheduleHandler } from '../lambda/jobs.mjs';

const capture = process.env.TEMPO_FIRST_USE_CAPTURE;
const port = await freePort(), dbPort = await freePort();
const dir = mkdtempSync(join(tmpdir(), 'tempo-first-use-'));
const dataDir = join(dir, 'postgres');
const origin = `http://127.0.0.1:${port}`;
const testServer = process.env.TEST_DATABASE_URL;
const testDatabaseName = 'tempo_first_use_' + randomBytes(8).toString('hex');
const databaseURL = new URL(testServer || `postgres://tempo@127.0.0.1:${dbPort}/postgres`);
if (!['127.0.0.1', 'localhost', '[::1]'].includes(databaseURL.hostname)) {
  throw new Error('First-use verification requires an owned loopback database server');
}
if (testServer) databaseURL.pathname = '/' + testDatabaseName;
const database = databaseURL.toString();
const tickKey = randomBytes(32).toString('hex');
const password = 'Local-tempo-fictional-only';
const publisherEmail = 'avery@tempo.test';
const env = {
  ...process.env, NODE_ENV: 'production', LC_ALL: 'C', LANG: 'C',
  PORT: String(port), HOSTNAME: '127.0.0.1', DATABASE_URL: database,
  APP_ORIGIN: origin, BETTER_AUTH_URL: origin,
  BETTER_AUTH_SECRET: randomBytes(32).toString('hex'), JOB_TICK_SECRET: tickKey,
};
let server, browser, databaseStarted = false, identity, mail, scheduler, db, databaseAdmin, testDatabaseCreated = false;
const scheduled = [];
const errors = [];

async function startApp() {
  server = spawn(process.execPath, ['.next/standalone/server.js'], { env, stdio: ['ignore', 'ignore', 'inherit'] });
  await waitReady(origin, () => server.exitCode !== null);
}

async function stopApp() {
  if (server && server.exitCode === null) {
    const exit = once(server, 'exit');
    server.kill();
    await exit;
  }
}

async function pageFor(actor) {
  const context = await browser.newContext({
    viewport: { width: 375, height: 844 }, timezoneId: 'UTC',
    ...(capture ? { recordVideo: { dir: join(capture, 'raw', actor), size: { width: 375, height: 844 } } } : {}),
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(actor + ': ' + error.message));
  return page;
}

async function press(locator) {
  await expect(locator).toBeEnabled();
  await locator.focus();
  await locator.press('Enter');
}

async function checkpoint(page, name) {
  assert.equal(await page.evaluate(() => innerWidth), 375);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name + ' fits at 375 px');
  if (capture) {
    await page.screenshot({ path: join(capture, name + '.png'), animations: 'disabled' });
    await page.waitForTimeout(800);
  }
}

// Our own lists open below their field.
async function pick(page, field, name) {
  await press(field);
  await page.getByRole('option', { name }).first().click();
}

async function invite(admin, email, role, managerName) {
  await admin.goto(origin + '/settings/people');
  await press(admin.getByRole('main').getByRole('button', { name: 'Invite person' }));
  const form = admin.getByRole('dialog', { name: 'Invite person' });
  await form.locator('#invite-email').fill(email);
  await pick(admin, form.locator('#invite-role'), role === 'manager' ? 'Manager' : 'Member');
  if (managerName) await pick(admin, form.locator('#invite-manager'), managerName);
  await press(form.getByRole('button', { name: 'Send invitation' }));
  await form.waitFor({ state: 'detached' });
  await admin.goto(origin + '/settings/people?tab=invitations');
  const row = admin.locator('main tbody tr').filter({ hasText: email });
  await row.getByText('Email on its way').first().waitFor();
  await checkpoint(admin, role + '-invite');
  const tick = () => scheduleHandler(JSON.parse(scheduled.at(-1).body.Target.Input));
  const messages = () => mail.calls.filter(call => call.method === 'POST' && call.body.to === email
    && /invit/i.test(call.body.subject));
  await tick();
  const first = messages()[0];
  assert.ok(first, 'The scheduled callback dispatched a signed managed email invitation request');
  if (role === 'manager') {
    mail.finish(first.key, 'rejected');
    await db.query("UPDATE delivery_jobs SET next_at = now() WHERE id=$1", [first.key]);
    await tick();
    await admin.reload();
    await row.getByText('Email not sent').first().waitFor();
    await checkpoint(admin, 'invitation-rejected');
    await press(row.getByRole('button', { name: /^Actions for/ }));
    await admin.getByRole('menuitem', { name: 'Send again' }).click();
    await row.getByText('Email on its way').first().waitFor();
    await tick();
    assert.equal(messages().length, 2);
    assert.notEqual(messages()[1].key, first.key);
  }
  const message = messages().at(-1);
  assert.equal(mail.attempt(message.key, 'accepted'), true);
  const delivered = mail.inbox.find(({ to, key }) => to === email && key === message.key);
  assert.ok(delivered, 'The signed managed email reached the disposable inbox');
  const link = delivered.text.match(/https?:\/\/[^\s]+\/invite\/[A-Za-z0-9_-]+#proof=[A-Za-z0-9_-]+/)?.[0];
  assert.ok(link?.startsWith(origin + '/invite/'));
  return link;
}

async function joinFromMail(page, link, name, email) {
  await page.goto(link);
  await expect(page.getByLabel('Email address')).toHaveValue(email);
  await page.getByLabel('Your name').fill(name);
  await page.locator('input[autocomplete=new-password]').first().fill(password);
  await press(page.getByRole('button', { name: 'Create account and join' }));
  await page.getByRole('heading', { name: 'Timesheet', exact: true }).waitFor();
  await checkpoint(page, name.toLowerCase().replace(' ', '-') + '-joined');
}

try {
  if (capture) mkdirSync(capture, { recursive: true });
  if (testServer) {
    databaseAdmin = new Client({ connectionString: testServer });
    await databaseAdmin.connect();
    await databaseAdmin.query('CREATE DATABASE ' + testDatabaseName);
    testDatabaseCreated = true;
  } else {
    execFileSync('initdb', ['-D', dataDir, '--no-locale', '--encoding=UTF8', '-A', 'trust', '-U', 'tempo'], { env, stdio: 'ignore' });
    execFileSync('pg_ctl', ['-D', dataDir, '-o', `-p ${dbPort} -h 127.0.0.1`, '-l', join(dir, 'postgres.log'), '-w', 'start'], { env, stdio: 'ignore' });
    databaseStarted = true;
  }
  execFileSync(process.execPath, ['.neander/migrate.mjs'], { env, stdio: 'inherit' });
  db = new Client({ connectionString: database });
  await db.connect();
  assert.equal((await db.query('SELECT count(*)::int AS count FROM companies')).rows[0].count, 0);
  identity = await startAuthEmulator();
  // Verify the standalone server loads the Preview adapter from outside its bundle.
  const previewHelper = join(dir, 'preview-owner.cjs');
  writeFileSync(previewHelper, "exports.requestPreviewOwner = async () => 'avery@tempo.test';\n");
  delete env.NEANDER_AUTH_FIRST_PUBLISHER_URL;
  env.NEANDER_PREVIEW_ACCOUNT_LINK_HELPER = previewHelper;
  mail = await startManagedEmailFixture();
  scheduler = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    scheduled.push({ method: request.method, path: request.url, authorization: request.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString()) });
    const conflict = scheduled.length > 1 && request.method === 'POST';
    response.writeHead(conflict ? 409 : 200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(conflict ? { message: 'Already exists', __type: 'ConflictException' } : { ScheduleArn: 'arn:aws:scheduler:us-east-1:000000000000:schedule/tempo-test/tempo' }));
  });
  scheduler.listen(0, '127.0.0.1');
  await once(scheduler, 'listening');
  Object.assign(env, identity.environment, mail.environment, {
    AWS_ENDPOINT_URL_SCHEDULER: `http://127.0.0.1:${scheduler.address().port}`,
    AWS_SCHEDULER_GROUP: 'tempo-test',
    AWS_SCHEDULER_EXECUTION_ROLE_ARN: 'arn:aws:iam::000000000000:role/tempo-test',
    TEMPO_JOBS_FUNCTION_ARN: 'arn:aws:lambda:us-east-1:000000000000:function:tempo-test',
  });
  process.env.TEMPO_JOBS_URL = origin + '/api/jobs/tick';

  await startApp();
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].body.ScheduleExpression, 'rate(1 minute)');
  assert.match(scheduled[0].authorization, /^AWS4-HMAC-SHA256 Credential=tempo-test-key/);
  browser = await chromium.launch();
  const admin = await pageFor('admin');
  await admin.goto(origin);
  await admin.getByRole('heading', { name: 'Set up the app' }).waitFor();
  await checkpoint(admin, 'normal-entry');
  await admin.getByLabel('Email address').fill(publisherEmail);
  await press(admin.getByRole('button', { name: 'Send link' }));
  await admin.getByRole('status').filter({hasText:'on its way'}).waitFor();
  const { oobCode } = await findPublisherLink(publisherEmail,identity.environment);
  await admin.goto(origin+'/setup?oobCode='+encodeURIComponent(oobCode));
  await admin.getByLabel('Your name').fill('Avery Finch');
  await admin.getByLabel('Company name',{exact:true}).fill('Willow Signal Studio');
  await admin.getByLabel('Email address').fill('wrong@tempo.test');
  const passwords = async () => {
    for (const input of await admin.locator('input[autocomplete=new-password]').all()) await input.fill(password);
  };
  await passwords();
  await press(admin.getByRole('button',{name:'Create company'}));
  await admin.getByRole('alert').filter({hasText:'published with in Neander'}).waitFor();
  assert.equal((await db.query('SELECT count(*)::int AS count FROM "user"')).rows[0].count,0);
  await checkpoint(admin,'setup-recovery');
  await admin.getByLabel('Email address').fill(publisherEmail);
  await passwords();
  await press(admin.getByRole('button',{name:'Create company'}));
  await admin.getByText('Start with your first project').waitFor();
  await checkpoint(admin, 'workspace-empty');
  await press(admin.getByRole('link', { name: 'Open Projects' }));
  await press(admin.getByRole('main').getByRole('button', { name: 'Add project' }).first());
  const newProject = admin.getByRole('dialog', { name: 'Add project' });
  await newProject.getByLabel('Project name').fill('Portal rollout');
  await newProject.getByLabel('Client name').fill('Cedar Harbor');
  await press(newProject.getByRole('button', { name: 'Add project' }));
  const project = admin.getByRole('dialog', { name: 'Portal rollout' });
  await project.getByLabel('New task').fill('Design review');
  await press(project.getByRole('button', { name: 'Add task' }));
  await project.getByRole('listitem').filter({ hasText: 'Design review' }).waitFor();
  await checkpoint(admin, 'project-created');

  const noInvitation = await admin.request.post(origin + '/api/auth/sign-up/email', {
    headers: { origin }, data: { name: 'Uninvited', email: 'uninvited@tempo.test', password },
  });
  assert.equal(noInvitation.status(), 403);
  const manager = await pageFor('manager');
  const managerEmail = 'morgan@tempo.example.invalid';
  const managerLink = await invite(admin, managerEmail, 'manager');
  const mismatched = await admin.request.post(origin + '/api/auth/sign-up/email', {
    headers: { origin }, data: { name: 'Uninvited', email: 'uninvited@tempo.test', password, token: new URL(managerLink).pathname.split('/').at(-1), proof: new URLSearchParams(new URL(managerLink).hash.slice(1)).get('proof') },
  });
  assert.equal(mismatched.status(), 403);
  await joinFromMail(manager, managerLink, 'Morgan Reed', managerEmail);
  const member = await pageFor('member');
  const memberEmail = 'robin@tempo.example.invalid';
  await joinFromMail(member, await invite(admin, memberEmail, 'member', 'Morgan Reed'), 'Robin Vale', memberEmail);

  await admin.goto(origin + '/settings#clients-projects');
  await admin.waitForURL(origin + '/projects');
  await press(admin.getByRole('main').getByRole('button', { name: 'Portal rollout', exact: true }));
  await pick(admin, project.getByRole('combobox', { name: 'Add a person' }).or(project.getByRole('button', { name: 'Add a person' })).first(), 'Robin Vale');
  await project.getByRole('button', { name: 'Take Robin Vale off this project' }).waitFor();
  await checkpoint(admin, 'member-assigned');

  await member.reload();
  const add = member.getByRole('form', { name: 'Add time' });
  await expect(add.locator('#add-project')).toContainText('Portal rollout');
  await pick(member, add.locator('#add-task'), 'Design review');
  await add.getByLabel('Time', { exact: true }).fill('bad');
  await add.getByLabel('Notes').fill('Reviewed the launch checklist');
  await press(add.getByRole('button', { name: 'Add time' }));
  await add.getByRole('alert').filter({ hasText: 'Enter the time like' }).waitFor();
  assert.equal(await add.getByLabel('Notes').inputValue(), 'Reviewed the launch checklist');
  await checkpoint(member, 'member-validation');
  await add.getByLabel('Time', { exact: true }).fill('1:15');
  await press(add.getByRole('button', { name: 'Add time' }));
  const entry = member.locator('main tbody tr').filter({ hasText: 'Reviewed the launch checklist' }).filter({ hasText: '1h 15m' });
  await entry.waitFor();
  await press(member.getByRole('button', { name: 'Submit week' }));
  await member.getByRole('button', { name: 'Take back' }).waitFor();
  await checkpoint(member, 'member-submitted');
  assert.equal((await member.request.get(origin + '/api/backups')).status(), 403);

  await manager.goto(origin + '/review');
  await manager.waitForURL(origin + '/approvals');
  const row = manager.locator('main tbody tr').filter({ hasText: 'Robin Vale' });
  await row.filter({ hasText: '1h 15m' }).waitFor();
  await checkpoint(manager, 'manager-review');
  await press(row.getByRole('button', { name: /^Robin Vale, week of/ }));
  await press(manager.getByRole('dialog', { name: /^Week of/ }).getByRole('button', { name: 'Approve week' }));
  await row.waitFor({state:'detached'});
  await press(manager.getByRole('tab', { name: /^Approved/ }));
  await row.filter({ hasText: '1h 15m' }).waitFor();
  await checkpoint(manager, 'manager-approved');

  await stopApp();
  await startApp();
  assert.equal(scheduled.at(-1).method, 'PUT', 'Existing schedule is updated instead of duplicated');
  await scheduleHandler(JSON.parse(scheduled.at(-1).body.Target.Input));
  await member.reload();
  await member.getByText('This week is approved').first().waitFor();
  await entry.waitFor();
  await entry.scrollIntoViewIfNeeded();
  assert.ok(await add.getByRole('button', { name: 'Add time' }).isDisabled());
  await checkpoint(member, 'member-reopened-after-restart');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM time_entries WHERE seconds=4500')).rows[0].n, 1);
  assert.deepEqual(errors, []);
  console.log('PASS: standalone Preview owner lookup and corrected admin setup, native identity, first client/project/task, scheduled invitations, keyboard entry and approval at 375 CSS px, no member backup access, and exact saved time after restart.');
} catch (error) {
  if (capture && browser) for (const [index, page] of browser.contexts().flatMap(context => context.pages()).entries()) await page.screenshot({ path: join(capture, `failed-${index}.png`) }).catch(() => {});
  throw error;
} finally {
  if (browser) {
    for (const context of browser.contexts()) await context.close();
    await browser.close();
  }
  await stopApp();
  await db?.end();
  if (databaseAdmin) {
    if (testDatabaseCreated) await databaseAdmin.query('DROP DATABASE ' + testDatabaseName);
    await databaseAdmin.end();
  }
  await identity?.close();
  await mail?.close();
  if (scheduler?.listening) await new Promise(resolve => scheduler.close(resolve));
  if (databaseStarted) spawnSync('pg_ctl', ['-D', dataDir, '-m', 'immediate', 'stop'], { env, stdio: 'ignore' });
  rmSync(dir, { recursive: true, force: true });
}
