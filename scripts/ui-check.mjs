import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from '@playwright/test';
import pg from 'pg';
import { freePort, waitReady } from './test-server.mjs';
import { startAuthEmulator, startPublisherFixture, findPublisherLink } from './identity-fixture.mjs';

// Real-browser walk through every screen as an admin, a manager and a member, on desktop and at 375 px:
// the built app (pnpm build) against a throwaway database. It checks "... · Neander Time Tracking" titles, that no page
// overflows sideways or hides a control, that refusals show a message and keep what was typed, and it presses the
// buttons of the timesheet, approvals, projects and settings.
if (!existsSync('.next/standalone/server.js')) throw new Error('Run pnpm build first.');
const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
let dataDir; let server; let browser; let pool; let identity; let publisher;
const desktop = { width: 1280, height: 800 }; const phone = { width: 375, height: 844 };

async function startDatabase() {
  if (env.TEST_DATABASE_URL) return;
  const port = await freePort();
  dataDir = mkdtempSync(join(tmpdir(), 'tempo-ui-postgres-'));
  execFileSync('initdb', ['-D', dataDir, '--no-locale', '--encoding=UTF8', '-A', 'trust', '-U', 'tempo'], { env, stdio: 'ignore' });
  execFileSync('pg_ctl', ['-D', dataDir, '-o', `-p ${port} -h 127.0.0.1`, '-l', join(dataDir, 'log'), '-w', 'start'], { env, stdio: 'ignore' });
  execFileSync('createdb', ['-h', '127.0.0.1', '-p', String(port), '-U', 'tempo', 'tempo_ui'], { env, stdio: 'ignore' });
  env.TEST_DATABASE_URL = `postgres://tempo@127.0.0.1:${port}/tempo_ui`;
}

const today = new Date().toISOString().slice(0, 10);
const password = `ui-${randomBytes(9).toString('hex')}`;
const people = Object.fromEntries(['admin', 'manager', 'member'].map((role) => [role, { role, name: `UI ${role[0].toUpperCase()}${role.slice(1)}`, email: `ui-${role}-${randomUUID().slice(0, 8)}@tempo.test` }]));

// The page never scrolls sideways, and every visible control outside a horizontal scroller is on screen.
async function assertFits(page, label) {
  const problems = await page.evaluate(() => {
    const out = [];
    if (document.documentElement.scrollWidth > innerWidth) {
      const wide = [...document.querySelectorAll('body *')].filter((node) => node.getBoundingClientRect().right > innerWidth + 1);
      out.push(`page is ${document.documentElement.scrollWidth}px wide: ${wide.slice(0, 10).map((node) => `${node.tagName.toLowerCase()}.${node.className}`).join(', ')}`);
    }
    for (const element of document.querySelectorAll('button, input, select, textarea, a')) {
      const box = element.getBoundingClientRect();
      if (!box.width || !box.height || element.closest('[data-table-scroll], [data-slide-track], nav')) continue;
      if (box.left < -1 || box.right > innerWidth + 1) out.push(`${element.tagName.toLowerCase()} "${(element.textContent || element.getAttribute('aria-label') || '').trim().slice(0, 30)}" spans ${Math.round(box.left)}-${Math.round(box.right)}`);
    }
    return out;
  });
  assert.deepEqual(problems, [], label);
}

async function visit(page, path, heading) {
  await page.goto(origin + path);
  await page.getByRole('heading', { name: heading, exact: true }).first().waitFor();
  await page.waitForLoadState('networkidle');
}
const button = (scope, name) => scope.getByRole('button', { name, exact: typeof name === 'string' }).first();
const window_ = (page, name) => page.getByRole('dialog', { name });
const asked = (page, name) => page.getByRole('alertdialog', { name });
const said = (page, text) => page.locator('[data-toast-place]').getByText(text).first().waitFor();
const row = (page, text) => page.locator('main tbody tr').filter({ hasText: text });
// Our own lists open below their field; a long one can be searched.
async function pick(page, field, label) {
  await field.click();
  await page.getByRole('option', { name: label }).or(page.getByRole('menuitemradio', { name: label })).first().click();
}
async function more(page, scope, name, action) {
  await scope.getByRole('button', { name }).first().click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}
async function rename(page, scope, label, value) {
  await scope.getByRole('button', { name: new RegExp(`(Edit|Change).*${label}`, 'i') }).first().click();
  const field = scope.getByRole('textbox', { name: label, exact: true });
  await field.fill(value);
  await field.press('Enter');
  await field.waitFor({ state: 'detached' });
}

async function signIn(context, person, { wrongFirst = false } = {}) {
  const page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(`${person.role}: ${error.message}`));
  await page.goto(`${origin}/login`);
  await page.waitForFunction(() => document.title === 'Sign in · Neander Time Tracking');
  await page.getByLabel('Email address').fill(person.email);
  const secret = page.locator('input[autocomplete="current-password"]');
  if (wrongFirst) {
    await secret.fill(`${password}-wrong`);
    await button(page, 'Sign in').click();
    await page.getByRole('alert').filter({ hasText: 'do not match' }).waitFor();
    assert.equal(await page.getByLabel('Email address').inputValue(), person.email);
  }
  await secret.fill(password);
  // Sign-in allows three attempts per 10 seconds; when the limit is reached the page says so and a later retry works.
  for (let attempt = 0; ; attempt += 1) {
    await button(page, 'Sign in').click();
    const workspace = page.getByRole('heading', { name: 'Timesheet', exact: true }), limited = page.getByRole('alert').filter({ hasText: /Wait|many/ });
    await workspace.or(limited).first().waitFor();
    if (await workspace.isVisible()) return page;
    assert.ok(attempt < 2, 'sign-in stayed rate limited');
    await page.waitForTimeout(11_000);
  }
}

const pageErrors = [];
let origin;
let setupEmail;
const settings = (parts) => parts.map(([part, title]) => [`/settings/${part}`, title, `${title} · Neander Time Tracking`]);
const screens = {
  member: [['/', 'Timesheet', 'Timesheet · Neander Time Tracking'], ['/reports', 'Reports', 'Reports · Neander Time Tracking'], ...settings([['profile', 'Profile'], ['password', 'Password'], ['devices', 'Devices'], ['notifications', 'Notifications'], ['appearance', 'Appearance']])],
  manager: [['/approvals', 'Approvals', 'Approvals · Neander Time Tracking'], ['/projects', 'Projects', 'Projects · Neander Time Tracking'], ...settings([['people', 'People']])],
  admin: settings([['general', 'General'], ['teams', 'Teams'], ['reminders', 'Reminders & lock'], ['import', 'Import'], ['email', 'Email delivery'], ['audit', 'Audit log'], ['backup', 'Backup']]),
};

try {
  identity = await startAuthEmulator();
  setupEmail = `ui-setup-${randomUUID().slice(0, 8)}@tempo.test`;
  publisher = await startPublisherFixture(setupEmail);
  Object.assign(env, identity.environment, { NEANDER_AUTH_FIRST_PUBLISHER_URL: publisher.url });
  await startDatabase();
  execFileSync(process.execPath, ['.neander/migrate.mjs'], { env: { ...env, DATABASE_URL: env.TEST_DATABASE_URL }, stdio: 'inherit' });
  const port = await freePort(); origin = `http://127.0.0.1:${port}`;
  let exited = false;
  server = spawn(process.execPath, ['.next/standalone/server.js'], { env: { ...env, NODE_ENV: 'production', PORT: String(port), HOSTNAME: '127.0.0.1', DATABASE_URL: env.TEST_DATABASE_URL, APP_ORIGIN: origin, BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: randomBytes(32).toString('hex') }, stdio: ['ignore', 'ignore', 'inherit'] });
  server.on('exit', () => { exited = true; });
  await waitReady(origin, () => exited);

  browser = await chromium.launch({ headless: true });
  const setupPage = await browser.newPage({ viewport: phone, timezoneId: 'Europe/Rome' });
  setupPage.on('pageerror', (error) => pageErrors.push(`setup: ${error.message}`));
  await setupPage.goto(origin);
  await setupPage.getByRole('heading', { name: 'Set up the app' }).waitFor();
  await setupPage.getByLabel('Email address').fill(setupEmail);
  await button(setupPage, 'Send link').click();
  await setupPage.getByRole('status').filter({ hasText: 'on its way' }).waitFor();
  const { oobCode } = await findPublisherLink(setupEmail, identity.environment);
  await setupPage.goto(`${origin}/setup?oobCode=${encodeURIComponent(oobCode)}`);
  await setupPage.getByRole('heading', { name: 'Set up your company' }).waitFor();
  assert.equal(new URL(setupPage.url()).search, '', 'the code leaves the address');
  assert.match(await setupPage.locator('#zone').innerText(), /Rome/);
  await setupPage.getByLabel('Your name').fill('UI Admin');
  await setupPage.getByLabel('Email address').fill('different@tempo.test');
  const secrets = setupPage.locator('input[autocomplete="new-password"]');
  await secrets.nth(0).fill(password);
  await secrets.nth(1).fill(`${password}x`);
  await setupPage.getByLabel('Company name').fill('UI Setup Company');
  await button(setupPage, 'Create company').click();
  await setupPage.getByRole('alert').filter({ hasText: 'not the same' }).waitFor();
  await secrets.nth(1).fill(password);
  await button(setupPage, 'Create company').click();
  await setupPage.getByRole('alert').filter({ hasText: 'published with' }).waitFor();
  assert.deepEqual([await setupPage.getByLabel('Your name').inputValue(), await setupPage.getByLabel('Company name').inputValue(), await setupPage.getByLabel('Email address').inputValue(), await secrets.nth(0).inputValue()], ['UI Admin', 'UI Setup Company', 'different@tempo.test', password], 'a refusal keeps everything');
  await assertFits(setupPage, '/setup at 375px');
  assert.equal(await (await setupPage.request.get(`${origin}/api/auth/get-session`)).json(), null, 'A different email gets no session');
  await setupPage.close();

  // Accounts go through real sign-up; the company and its roles are arranged directly in the database.
  pool = new pg.Pool({ connectionString: env.TEST_DATABASE_URL });
  people.admin.email = setupEmail;
  const longEmail = `${'longaddress'.repeat(4)}${randomUUID().slice(0, 8)}@tempo.test`;
  people.member.email = longEmail;
  assert.equal((await pool.query('SELECT id FROM "user" WHERE email=$1', [setupEmail])).rowCount, 0);
  const companyId = (await pool.query("INSERT INTO companies (name, timezone, week_start) VALUES ('Tempo UI Check', 'UTC', 1) RETURNING id")).rows[0].id;
  for (const person of Object.values(people)) {
    const token = randomBytes(32).toString('base64url');
    const proof = randomBytes(32).toString('base64url');
    const hash = createHash('sha256').update(token).digest('hex');
    const { rows: [invitation] } = await pool.query("INSERT INTO company_invitations (company_id,email,role,token_hash,expires_at) VALUES ($1,$2,$3,$4,now()+interval '1 day') RETURNING id, expires_at", [companyId, person.email, person.role, hash]);
    await pool.query('INSERT INTO verification (id, identifier, value, expires_at) VALUES ($1,$2,$3,$4)', [
      `tempo-invite:${invitation.id}`, 'tempo-invite:' + createHash('sha256').update(proof).digest('hex'), invitation.id, invitation.expires_at,
    ]);
    const response = await fetch(`${origin}/api/auth/sign-up/email`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify({ name: person.name, email: person.email, password, token, proof }) });
    assert.equal(response.status, 200, await response.clone().text());
    person.userId = (await response.json()).user.id;
  }
  const member = async (person, managerId = null) => (person.id = (await pool.query('INSERT INTO members (company_id, user_id, role, manager_id) VALUES ($1,$2,$3,$4) RETURNING id', [companyId, person.userId, person.role, managerId])).rows[0].id);
  await member(people.admin); await member(people.manager); await member(people.member, people.manager.id);
  const week = (() => { const date = new Date(`${today}T00:00:00Z`); date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7); return date.toISOString().slice(0, 10); })();
  const sum = async () => (await pool.query('SELECT coalesce(sum(seconds),0)::int AS n FROM time_entries WHERE company_id=$1 AND deleted_at IS NULL', [companyId])).rows[0].n;

  const contexts = {}, pages = {};
  for (const role of ['member', 'manager', 'admin']) {
    contexts[role] = await browser.newContext({ viewport: desktop, timezoneId: 'UTC', acceptDownloads: true, colorScheme: role === 'manager' ? 'dark' : 'light' });
    pages[role] = await signIn(contexts[role], people[role], { wrongFirst: role === 'member' });
    pages[role].setDefaultTimeout(10_000);
  }
  const { member: m, manager: g, admin: a } = pages;

  // Projects, tasks and people, by the admin. An empty company says where to begin.
  await a.getByText('Start with your first project').waitFor();
  await a.getByRole('link', { name: 'Open Projects' }).click();
  await button(a.locator('main'), 'Add project').click();
  const newProject = window_(a, 'Add project');
  await button(newProject, 'Add project').click();
  await newProject.getByRole('alert').filter({ hasText: 'Enter a name for the project' }).waitFor();
  await newProject.getByLabel('Project name').fill('Website rebuild');
  await newProject.getByLabel('Client name').fill('Acme');
  await button(newProject, 'Add project').click();
  const record = window_(a, 'Website rebuild');
  await record.getByLabel('New task').fill('Discovery');
  await button(record, 'Add task').click();
  await record.getByRole('listitem').filter({ hasText: 'Discovery' }).waitFor();
  await record.getByLabel('New task').fill('discovery');
  await button(record, 'Add task').click();
  await record.getByRole('alert').filter({ hasText: 'already a task' }).waitFor();
  await button(record, 'Add everybody').click();
  await record.getByText(people.member.email).waitFor();
  await a.keyboard.press('Escape');
  await record.waitFor({ state: 'detached' });
  const projectId = (await pool.query("SELECT id FROM projects WHERE company_id=$1", [companyId])).rows[0].id;

  // Every screen each role can open: title, no sideways overflow and reachable controls, at both widths.
  const captures = process.env.TEMPO_UI_CAPTURE;
  if (captures) mkdirSync(captures, { recursive: true });
  for (const role of ['member', 'manager', 'admin']) {
    const visible = [...screens.member, ...(role === 'member' ? [] : screens.manager), ...(role === 'admin' ? screens.admin : [])];
    for (const size of [desktop, phone]) {
      await pages[role].setViewportSize(size);
      for (const [path, heading, title] of visible) {
        await visit(pages[role], path, heading);
        assert.equal(await pages[role].title(), title, `${role} ${path}`);
        await assertFits(pages[role], `${role} ${path} at ${size.width}px`);
        if (captures) await pages[role].screenshot({ path: resolve(captures, `${role}-${path === '/' ? 'timesheet' : path.slice(1).replace('/', '-')}-${size.width}.png`), animations: 'disabled' });
      }
    }
    await pages[role].setViewportSize(desktop);
  }
  await m.setViewportSize({ width: 320, height: 640 });
  await visit(m, '/', 'Timesheet');
  await assertFits(m, 'timesheet at 320px');
  const card = m.getByRole('form', { name: 'Add time' });
  const bounds = await card.boundingBox();
  for (const field of [card.locator('#add-day'), card.getByLabel('Time', { exact: true }), card.getByLabel('Notes')]) {
    await field.focus();
    const box = await field.boundingBox();
    assert.ok(box.x >= bounds.x && box.x + box.width <= bounds.x + bounds.width, 'Entry field stays inside the card');
    assert.ok(await field.evaluate(el => parseFloat(getComputedStyle(el).fontSize) >= 16), 'Readable phone field size');
  }
  await visit(m, '/settings/profile', 'Profile');
  await m.getByText(longEmail).last().waitFor();
  await assertFits(m, 'a long email at 320px');
  await m.setViewportSize(desktop);
  // Old addresses lead to the new places, and a member is told whom to ask instead of seeing somebody else's page.
  for (const [from, to] of [['/review', '/approvals'], ['/invitations', '/settings/people?tab=invitations'], ['/imports', '/settings/import'], ['/jobs', '/settings/email'], ['/audit', '/settings/audit'], ['/backups', '/settings/backup'], ['/settings#clients-projects', '/projects']]) {
    await a.goto(origin + from);
    await a.waitForURL(origin + to);
  }
  await m.goto(`${origin}/approvals`);
  await m.getByText('Approvals are for managers and admins').waitFor();
  assert.ok(!(await m.locator('nav').allInnerTexts()).some((text) => /Approvals|Projects|Audit|Backup/.test(text)));

  // The timesheet: what cannot be right is refused with everything typed still there.
  await visit(m, '/', 'Timesheet');
  const add = m.getByRole('form', { name: 'Add time' }), time = add.getByLabel('Time', { exact: true }), notes = add.getByLabel('Notes');
  await time.fill('abc'); await notes.fill('Design review');
  await pick(m, add.locator('#add-task'), 'Discovery');
  await button(add, 'Add time').click();
  await add.getByRole('alert').filter({ hasText: 'Enter the time like' }).waitFor();
  assert.deepEqual([await time.inputValue(), await notes.inputValue()], ['abc', 'Design review']);
  await pool.query('UPDATE companies SET cutoff_lock_date=$2 WHERE id=$1', [companyId, today]);
  await time.fill('1:30');
  await button(add, 'Add time').click();
  await add.getByRole('alert').filter({ hasText: 'locked' }).waitFor();
  assert.deepEqual([await time.inputValue(), await notes.inputValue()], ['1:30', 'Design review']);
  await pool.query('UPDATE companies SET cutoff_lock_date=NULL WHERE id=$1', [companyId]);
  // Leaving the page with typed text asks first; another page of the app keeps it.
  await m.getByRole('link', { name: 'Reports' }).click();
  await m.getByRole('heading', { name: 'Reports', exact: true }).waitFor();
  await m.getByRole('link', { name: 'Timesheet' }).click();
  assert.equal(await time.inputValue(), '1:30');
  const question = m.waitForEvent('dialog').then((dialog) => { const kind = dialog.type(); return dialog.dismiss().then(() => kind); });
  await m.evaluate(() => { location.reload(); });
  assert.equal(await question, 'beforeunload');
  await button(add, 'Add time').click();
  await add.getByRole('status').filter({ hasText: '1h 30m added on' }).waitFor();
  assert.deepEqual([await time.inputValue(), await notes.inputValue()], ['', '']);
  for (const [typed, note] of [['1h 15m', 'Hours and minutes'], ['0,5', 'With a comma'], ['45m', 'Short call']]) {
    await time.fill(typed); await notes.fill(note);
    await time.press('Enter');
    await row(m, note).waitFor();
  }
  assert.equal(await sum(), 5400 + 4500 + 1800 + 2700);

  // Correcting, moving to another day and deleting, each with its question.
  const earlier = new Date(`${today}T00:00:00Z`); earlier.setUTCDate(earlier.getUTCDate() + (today === week ? 1 : -1));
  const other = earlier.toISOString().slice(0, 10), dayText = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  await more(m, row(m, 'Short call'), /^Actions for/, 'Edit');
  const edit = window_(m, 'Edit time');
  await pick(m, edit.locator('#edit-day'), dayText(other));
  await edit.getByLabel('Time', { exact: true }).fill('1h');
  await m.keyboard.press('Escape');
  await button(asked(m, 'Leave without saving?'), 'Keep editing').click();
  await edit.waitFor();
  await button(edit, 'Save').click();
  await edit.waitFor({ state: 'detached' });
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM time_entries WHERE company_id=$1 AND work_date=$2 AND seconds=3600", [companyId, other])).rows[0].n, 1);
  await m.getByRole('button', { name: new RegExp(`^${dayText(other)}, 1h 00m`) }).click();
  assert.equal(await m.locator('main tbody tr').count(), 1);
  await button(m, 'Whole week').click();
  await more(m, row(m, 'With a comma'), /^Actions for/, 'Delete');
  await button(asked(m, 'Delete this time?'), 'Cancel').click();
  await row(m, 'With a comma').waitFor();
  await more(m, row(m, 'With a comma'), /^Actions for/, 'Delete');
  await button(asked(m, 'Delete this time?'), 'Delete').click();
  await row(m, 'With a comma').waitFor({ state: 'detached' });

  // The timer: still there after a reload, stops on a project archived meanwhile, and its length can be corrected.
  await notes.fill('Client call');
  await button(add, 'Start timer').click();
  const running = m.getByRole('region', { name: 'Running timer' });
  await running.waitFor();
  await m.reload();
  await running.getByText('Website rebuild').waitFor();
  // It is in the header of every page, and it can be stopped there.
  await visit(m, '/reports', 'Reports');
  await running.getByText('Website rebuild').waitFor();
  await button(running, 'Stop timer').waitFor();
  await assertFits(m, 'reports with a running timer');
  await visit(m, '/', 'Timesheet');
  const project = (values) => g.request.patch(`${origin}/api/projects`, { headers: { origin }, data: { id: projectId, ...values } });
  assert.equal((await project({ archived: true })).status(), 200);
  await pool.query("UPDATE timers SET started_at=now() - interval '2 seconds' WHERE company_id=$1 AND stopped_at IS NULL", [companyId]);
  await button(running, 'Stop timer').click();
  await running.waitFor({ state: 'detached' });
  await m.getByText('(archived)').first().waitFor();
  assert.equal((await project({ archived: false })).status(), 200);
  await m.reload();
  await button(add, 'Start timer').click();
  await more(m, running, 'More for this timer', 'I stopped earlier');
  const end = window_(m, 'When did you stop?');
  await end.getByLabel('Time').fill('99');
  await button(end, 'Save time').click();
  await end.getByRole('alert').waitFor();
  await m.keyboard.press('Escape');
  await button(asked(m, 'Leave without saving?'), 'Leave').click();
  await end.waitFor({ state: 'detached' });
  await more(m, running, 'More for this timer', 'Discard timer');
  await button(asked(m, 'Discard this timer?'), 'Discard timer').click();
  await running.waitFor({ state: 'detached' });
  // A timer forgotten for more than a day is ended by the person, who picks the time.
  await button(add, 'Start timer').click();
  await running.waitFor();
  await pool.query("UPDATE timers SET started_at=now() - interval '26 hours' WHERE company_id=$1 AND stopped_at IS NULL", [companyId]);
  await m.reload();
  const before = await sum();
  await button(running, 'Stop timer').click();
  await end.getByText('more than a day').waitFor();
  const began = new Date(Date.now() - 26 * 3600_000 + 45 * 60_000);
  await end.getByLabel('Time').fill(began.toISOString().slice(11, 16));
  if (began.toISOString().slice(0, 10) !== new Date(Date.now() - 26 * 3600_000).toISOString().slice(0, 10)) await pick(m, end.locator('#end-day'), dayText(began.toISOString().slice(0, 10)));
  await end.getByRole('button', { name: /^Save 0h 4[45]m$/ }).click();
  await end.waitFor({ state: 'detached' });
  await running.waitFor({ state: 'detached' });
  const added = await sum() - before;
  assert.ok(added > 2600 && added <= 2700, `only the time until the chosen end is saved, not ${added} seconds`);

  // Record time: one press on any page, no project needed. The project is added while it runs, from the message, or before the week is submitted.
  const recording = m.locator('[data-app-shell] > aside').getByRole('group', { name: 'Recording' }), told = m.locator('[data-toast]');
  await visit(m, '/reports', 'Reports');
  await button(recording, 'Record time').dblclick();
  await button(recording, 'Add project').click();
  await m.getByRole('listbox', { name: 'Project' }).getByRole('option', { name: /^Website rebuild/ }).click();
  await m.getByRole('dialog', { name: 'Add project' }).waitFor({ state: 'detached' });
  await recording.getByText('Website rebuild').waitFor();
  await running.getByText('Website rebuild').waitFor();
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM timers WHERE company_id=$1 AND stopped_at IS NULL', [companyId])).rows[0].n, 1, 'a double press starts one timer');
  await button(recording, 'Stop').click();
  await running.waitFor({ state: 'detached' });
  await told.getByText('saved on Website rebuild').waitFor();
  await button(recording, 'Record time').click();
  await button(recording, 'Add project').waitFor();
  await button(recording, 'Stop').click();
  await button(told, 'Add project').click();
  await m.getByRole('dialog', { name: 'Add project' }).getByRole('button', { name: 'Cancel' }).click();
  await visit(m, '/', 'Timesheet');
  await m.locator('main').getByRole('button', { name: /^Add project to/ }).waitFor();
  await button(m, 'Submit week').click();
  await m.getByRole('dialog', { name: '1 entry without a project' }).getByRole('button', { name: 'Cancel' }).click();
  await pool.query("DELETE FROM time_entries WHERE company_id=$1 AND source='timer' AND started_at > now() - interval '5 minutes' AND seconds < 60 AND (project_id IS NULL OR notes='')", [companyId]);
  await visit(m, '/', 'Timesheet');

  // Submitting, taking back, and another week in the address.
  await button(m, 'Previous week').click();
  await m.waitForURL(/\?week=/);
  await m.reload();
  await button(m, 'This week').click();
  await m.waitForURL(`${origin}/`);
  await button(m, 'Submit week').click();
  await said(m, 'Your week is submitted');
  assert.ok(await button(add, 'Add time').isDisabled());
  await button(m, 'Take back').click();
  await button(asked(m, 'Take this week back?'), 'Take back').click();
  await button(m, 'Submit week').waitFor();
  await button(m, 'Submit week').click();
  await button(m, 'Take back').waitFor();

  // The manager sends it back: a lost permission and a changed week keep the comment.
  await visit(g, '/approvals', 'Approvals');
  await g.getByRole('button', { name: new RegExp(`^${people.member.name}, week of`) }).click();
  const review = g.getByRole('dialog', { name: /^Week of/ });
  await button(review, 'Send back…').click();
  await button(review, 'Send back').click();
  await review.getByRole('alert').filter({ hasText: 'Write what needs to change' }).waitFor();
  const comment = review.getByLabel('What needs to change?');
  await comment.fill('Split Tuesday by project');
  await pool.query("UPDATE members SET role='member' WHERE id=$1", [people.manager.id]);
  await button(review, 'Send back').click();
  await review.getByRole('alert').waitFor();
  assert.equal(await comment.inputValue(), 'Split Tuesday by project');
  await pool.query("UPDATE members SET role='manager' WHERE id=$1", [people.manager.id]);
  await pool.query('UPDATE timesheets SET version=version+1 WHERE member_id=$1', [people.member.id]);
  await Promise.all([g.waitForResponse((response) => response.request().method() === 'GET' && response.url().includes('/api/timesheets?')), button(review, 'Send back').click()]);
  await review.getByRole('alert').filter({ hasText: 'changed' }).waitFor();
  assert.equal(await comment.inputValue(), 'Split Tuesday by project');
  await g.waitForTimeout(300);
  await button(review, 'Send back').click();
  await said(g, 'is sent back to');
  await m.reload();
  await m.getByText('“Split Tuesday by project”').first().waitFor();
  await button(m, 'Submit again').click();
  await button(m, 'Take back').waitFor();
  await g.reload();
  await g.getByRole('button', { name: new RegExp(`^${people.member.name}, week of`) }).click();
  await button(review, 'Approve week').click();
  await said(g, 'week is approved');
  for (const name of ['Sent back', 'Approved', 'Missing']) { await g.getByRole('tab', { name: new RegExp(`^${name}`) }).click(); await g.waitForLoadState('networkidle'); await assertFits(g, `approvals ${name}`); }
  await m.reload();
  await m.getByText('This week is approved').first().waitFor();

  // Reports and their two files.
  await visit(g, '/reports', 'Reports');
  await g.getByRole('region', { name: 'People' }).getByText(people.member.name).waitFor();
  for (const [name, filename] of [['Entries of this period (CSV)', 'tempo-entries.csv'], ['All approved weeks (CSV)', 'tempo-approved-timesheets.csv']]) {
    const [download] = await Promise.all([g.waitForEvent('download'), more(g, g.locator('main'), 'Export', name)]);
    assert.equal(download.suggestedFilename(), filename);
    await g.waitForTimeout(400);
  }
  for (const span of ['This week', 'Last week', 'Last month', 'This month']) { await pick(g, g.getByRole('combobox', { name: 'Period' }), span); await g.waitForLoadState('networkidle'); }

  // The admin opens the approved week again, with a reason.
  await visit(a, '/approvals', 'Approvals');
  await a.getByRole('tab', { name: /^Approved/ }).click();
  await a.getByRole('button', { name: new RegExp(`^${people.member.name}, week of`) }).click();
  const again = a.getByRole('dialog', { name: /^Week of/ });
  await button(again, 'Open again…').click();
  await again.getByLabel('Why do you open this week again?').fill('Client asked for a correction');
  await button(again, 'Open week again').click();
  await said(a, 'is open again');

  // Projects and clients: rename, doubles, archive and open again.
  await visit(a, '/projects', 'Projects');
  await more(a, row(a, 'Website rebuild'), /^Actions for/, 'Archive');
  await button(asked(a, 'Archive Website rebuild?'), 'Archive project').click();
  await said(a, 'is archived');
  await pick(a, a.getByRole('combobox', { name: 'Status' }), 'Archived');
  await more(a, row(a, 'Website rebuild'), /^Actions for/, 'Open again');
  await said(a, 'is open again');
  await pick(a, a.getByRole('combobox', { name: 'Status' }), 'Open');
  await button(a, 'Add client').click();
  await window_(a, 'Add client').getByLabel('Name').fill('acme');
  await button(window_(a, 'Add client'), 'Add client').click();
  await window_(a, 'Add client').getByRole('alert').filter({ hasText: 'already a client' }).waitFor();
  await window_(a, 'Add client').getByLabel('Name').fill('Birch & Son');
  await button(window_(a, 'Add client'), 'Add client').click();
  await a.getByRole('tab', { name: 'Clients' }).click();
  await more(a, row(a, 'Birch & Son'), /^Actions for/, 'Rename');
  await window_(a, 'Rename client').getByLabel('Name').fill('Birch & Daughters');
  await button(window_(a, 'Rename client'), 'Save').click();
  await more(a, row(a, 'Birch & Daughters'), /^Actions for/, 'Archive');
  await button(asked(a, 'Archive Birch & Daughters?'), 'Archive client').click();
  await said(a, 'is archived');

  // People: the only admin stays admin, an invitation without email gives a private link that works once.
  await visit(a, '/settings/people', 'People');
  await a.getByRole('button', { name: new RegExp(people.admin.name) }).last().click();
  await pick(a, a.getByRole('dialog').locator('#person-role'), 'Member');
  await a.getByRole('dialog').getByRole('alert').filter({ hasText: 'admin' }).waitFor();
  await a.keyboard.press('Escape');
  const inviteeEmail = `ui-invitee-${randomUUID().slice(0, 8)}@tempo.test`;
  await button(a.locator('main'), 'Invite person').click();
  const invite = window_(a, 'Invite person');
  await invite.locator('#invite-email').fill('nobody');
  await button(invite, 'Send invitation').click();
  await invite.getByRole('alert').filter({ hasText: 'Enter an email address' }).waitFor();
  await invite.locator('#invite-email').fill(inviteeEmail);
  await button(invite, 'Send invitation').click();
  const share = a.getByRole('dialog', { name: /^Private link for/ });
  const link = await share.locator('#private-link').inputValue();
  await share.getByText('Nothing was sent by email').waitFor();
  await a.keyboard.press('Escape');
  const guest = await browser.newContext({ viewport: phone, timezoneId: 'UTC' }), join = await guest.newPage();
  join.on('pageerror', (error) => pageErrors.push(`invitee: ${error.message}`));
  await join.goto(link);
  assert.equal(new URL(join.url()).origin, origin);
  await join.getByText(inviteeEmail).or(join.locator(`input[value="${inviteeEmail}"]`)).first().waitFor();
  await assertFits(join, 'invitation at 375px');
  await join.getByLabel('Your name').fill('Robin Vale');
  await join.locator('input[autocomplete="new-password"]').first().fill(password);
  await join.locator('form button[type="submit"]').click();
  await join.getByText('You are not on a project yet').waitFor();
  await guest.close();
  const late = await browser.newPage();
  await late.goto(link);
  await late.getByText(/already used/).first().waitFor();
  await late.close();

  // Settings that save by themselves, teams, theme and the menu of the person.
  await visit(a, '/settings/teams', 'Teams');
  await button(a.locator('main'), 'Add team').click();
  await window_(a, 'Add team').getByLabel('Name').fill('Design');
  await button(window_(a, 'Add team'), 'Add team').click();
  await more(a, row(a, 'Design'), /^Actions for/, 'Delete');
  await button(asked(a, 'Delete Design?'), 'Delete team').click();
  await said(a, 'Design is deleted');
  await visit(a, '/settings/reminders', 'Reminders & lock');
  await Promise.all([a.waitForResponse((answer) => answer.url().endsWith('/api/company') && answer.request().method() === 'PATCH'), a.getByRole('switch').first().click()]);
  assert.equal((await pool.query('SELECT reminder_submit_enabled AS on FROM companies WHERE id=$1', [companyId])).rows[0].on, false);
  await visit(a, '/settings/general', 'General');
  await rename(a, a.locator('main'), 'Company name', 'Tempo UI Check Ltd');
  assert.equal((await pool.query('SELECT name FROM companies WHERE id=$1', [companyId])).rows[0].name, 'Tempo UI Check Ltd');
  // The logo itself is the button: it adds one, then offers to change or remove it.
  const picture = Buffer.from(await a.evaluate(() => { const canvas = document.createElement('canvas'); canvas.width = canvas.height = 64; canvas.getContext('2d').fillRect(8, 8, 48, 48); return canvas.toDataURL().split(',')[1]; }), 'base64');
  const [chooser] = await Promise.all([a.waitForEvent('filechooser'), button(a.locator('main'), 'Add logo').click()]);
  await chooser.setFiles({ name: 'logo.png', mimeType: 'image/png', buffer: picture });
  await button(a.locator('main'), 'Change logo').click();
  await a.getByRole('menuitem', { name: 'Choose another' }).waitFor();
  await a.getByRole('menuitem', { name: 'Remove logo' }).click();
  await button(a.locator('main'), 'Add logo').waitFor();
  assert.equal((await pool.query('SELECT 1 FROM company_logos WHERE company_id=$1', [companyId])).rowCount, 0);
  await visit(a, '/settings/backup', 'Backup');
  const [backup] = await Promise.all([a.waitForEvent('download'), button(a.locator('main'), 'Download').click()]);
  assert.match(backup.suggestedFilename(), /\.json$/);
  await visit(m, '/settings/password', 'Password');
  const fresh = `${password}-new`;
  await m.locator('#password-now').fill(`${password}-wrong`); await m.locator('#password-next').fill(fresh); await m.locator('#password-again').fill(fresh);
  await button(m.locator('main'), 'Change password').click();
  await m.getByRole('alert').filter({ hasText: /./ }).first().waitFor();
  await m.locator('#password-now').fill(password); await m.locator('#password-next').fill(fresh); await m.locator('#password-again').fill(fresh);
  await button(m.locator('main'), 'Change password').click();
  await said(m, 'Your password is changed');
  await visit(m, '/settings/appearance', 'Appearance');
  await m.getByRole('radio', { name: /Dark/ }).or(m.getByRole('button', { name: /Dark/ })).first().click();
  await m.waitForFunction(() => document.documentElement.classList.contains('dark') || document.documentElement.dataset.theme === 'dark');
  await m.getByRole('button', { name: new RegExp(people.member.name) }).first().click();
  await m.getByRole('menuitem', { name: 'Sign out' }).click();
  await m.waitForURL(/\/login/);

  mkdirSync('test-results', { recursive: true });
  await a.screenshot({ path: 'test-results/ui-admin.png', fullPage: true });
  await g.screenshot({ path: 'test-results/ui-manager.png', fullPage: true });
  assert.deepEqual(pageErrors, []);
  console.log('PASS: setup, sign-in, every screen of admin, manager and member at 1280 and 375 px, old addresses, adding and correcting time, timer, submit, send back, approve, open again, reports, projects, clients, people, a private invitation link, teams, settings, password and theme.');
} catch (error) {
  if (process.env.TEMPO_UI_CAPTURE && browser) for (const [index, page] of browser.contexts().flatMap((context) => context.pages()).entries()) await page.screenshot({ path: resolve(process.env.TEMPO_UI_CAPTURE, `failed-${index}.png`) }).catch(() => {});
  throw error;
} finally {
  publisher?.close();
  await identity?.close();
  await browser?.close();
  await pool?.end();
  server?.kill();
  if (dataDir) { spawnSync('pg_ctl', ['-D', dataDir, '-m', 'immediate', 'stop'], { stdio: 'ignore' }); rmSync(dataDir, { recursive: true, force: true }); }
}
