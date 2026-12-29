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
// overflows sideways or hides a control, and that 400/403/409 refusals show a message and keep typed input.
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
      if (!box.width || !box.height || element.closest('.scroll-x, nav')) continue;
      if (box.left < -1 || box.right > innerWidth + 1) out.push(`${element.tagName.toLowerCase()} "${(element.textContent || element.getAttribute('aria-label') || '').trim().slice(0, 30)}" spans ${Math.round(box.left)}-${Math.round(box.right)}`);
    }
    return out;
  });
  assert.deepEqual(problems, [], label);
}

async function visit(page, path, heading) {
  await page.goto(origin + path);
  await page.locator('.topbar h1, .auth-card h1').filter({ hasText: heading }).waitFor();
  await page.waitForLoadState('networkidle');
}

async function signIn(context, person, { wrongFirst = false } = {}) {
  const page = await context.newPage();
  page.on('pageerror', (error) => pageErrors.push(`${person.role}: ${error.message}`));
  await page.goto(`${origin}/login`);
  assert.equal(await page.title(), 'Sign in · Neander Time Tracking');
  await page.getByLabel('Email').fill(person.email);
  if (wrongFirst) {
    await page.getByLabel('Password').fill(`${password}-wrong`);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('alert').filter({ hasText: 'do not match an account' }).waitFor();
  }
  await page.getByLabel('Password').fill(password);
  // Sign-in allows three attempts per 10 seconds; when the limit is reached the page says so and a later retry works.
  for (let attempt = 0; ; attempt += 1) {
    await page.getByRole('button', { name: 'Sign in' }).click();
    const workspace = page.locator('.topbar h1', { hasText: 'Weekly timesheet' });
    const limited = page.getByRole('alert').filter({ hasText: 'Too many requests' });
    await workspace.or(limited).first().waitFor();
    if (await workspace.isVisible()) return page;
    assert.ok(attempt < 2, 'sign-in stayed rate limited');
    assert.equal(await page.getByLabel('Password').inputValue(), password);
    await page.waitForTimeout(11_000);
  }
}

const pageErrors = [];
let origin;
let setupEmail;
const screens = {
  member: [['/', 'Weekly timesheet', 'Timesheet · Neander Time Tracking'], ['/reports', 'Reports', 'Reports · Neander Time Tracking'], ['/settings', 'Settings', 'Settings · Neander Time Tracking']],
  manager: [['/review', 'Review queues', 'Review queues · Neander Time Tracking'], ['/invitations', 'Invitations', 'Invitations · Neander Time Tracking']],
  admin: [['/jobs', 'Email & jobs', 'Email & jobs · Neander Time Tracking'], ['/audit', 'Audit log', 'Audit log · Neander Time Tracking'], ['/backups', 'Backup & restore', 'Backup & restore · Neander Time Tracking']],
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
  await setupPage.goto(origin);
  await setupPage.getByRole('link', { name: 'Set up Neander Time Tracking', exact: true }).press('Enter');
  setupPage.on('pageerror', (error) => pageErrors.push(`setup: ${error.message}`));
  await setupPage.getByRole('heading', { name: 'Set up Neander Time Tracking' }).waitFor();
  await setupPage.getByLabel('Email',{exact:true}).fill(setupEmail);
  await setupPage.getByRole('button',{name:'Send sign-in link'}).click();
  await setupPage.getByRole('status').filter({hasText:'check your email'}).waitFor();
  const { oobCode } = await findPublisherLink(setupEmail,identity.environment);
  await setupPage.goto(origin+'/setup?oobCode='+encodeURIComponent(oobCode));
  for (const label of ['Full name', 'Email', 'Confirm password', 'Company name', 'Timezone (IANA)', 'Week starts on']) await setupPage.getByLabel(label).waitFor();
  assert.equal(await setupPage.locator('input[autocomplete="new-password"]').count(),2);
  assert.equal(await setupPage.getByLabel('Timezone (IANA)').inputValue(),'Europe/Rome');
  assert.equal(await setupPage.getByLabel('Week starts on').inputValue(),'1');
  await setupPage.getByLabel('Full name').fill('UI Admin');
  await setupPage.getByLabel('Email').fill('different@tempo.test');
  await setupPage.locator('input[autocomplete="new-password"]').nth(0).fill(password);
  await setupPage.getByLabel('Confirm password').fill(password);
  await setupPage.getByLabel('Company name').fill('UI Setup Company');
  await setupPage.getByRole('button',{name:'Create company'}).click();
  await setupPage.getByRole('alert').filter({hasText:'published with in Neander'}).waitFor();
  assert.equal(await setupPage.getByLabel('Full name').inputValue(),'UI Admin');
  assert.equal(await setupPage.getByLabel('Company name').inputValue(),'UI Setup Company');
  assert.equal(await setupPage.getByLabel('Email').inputValue(),'different@tempo.test');
  assert.deepEqual(await setupPage.locator('input[autocomplete="new-password"]').evaluateAll(fields=>fields.map(field=>field.value)),['','']);
  await assertFits(setupPage,'/setup at 375px');
  const rejectedUser=await setupPage.request.get(origin+'/api/auth/get-session');
  assert.equal(await rejectedUser.json(),null,'A different email gets no session');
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
  const clientId = (await pool.query("INSERT INTO clients (company_id, name) VALUES ($1, 'Acme') RETURNING id", [companyId])).rows[0].id;
  const projectId = (await pool.query("INSERT INTO projects (company_id, client_id, name, code, billable_default) VALUES ($1,$2,'Website rebuild','WEB',true) RETURNING id", [companyId, clientId])).rows[0].id;
  const timerTask = (await pool.query("INSERT INTO tasks (company_id, project_id, name, billable) VALUES ($1,$2,'Discovery',true) RETURNING id", [companyId, projectId])).rows[0].id;
  for (const person of Object.values(people)) await pool.query('INSERT INTO project_members (company_id, project_id, member_id) VALUES ($1,$2,$3)', [companyId, projectId, person.id]);

  const contexts = {};
  const pages = {};
  for (const role of ['member', 'manager', 'admin']) {
    contexts[role] = await browser.newContext({ viewport: phone, timezoneId: 'UTC', acceptDownloads: true });
    pages[role] = await signIn(contexts[role], people[role], { wrongFirst: role === 'member' });
  }

  // Every screen each role can open: title, no sideways overflow and reachable controls, at both widths.
  const captures = process.env.TEMPO_UI_CAPTURE;
  if (captures) mkdirSync(captures, { recursive: true });
  for (const role of ['member', 'manager', 'admin']) {
    const visible = role === 'member' ? screens.member : role === 'manager' ? [...screens.member, ...screens.manager] : [...screens.member, ...screens.manager, ...screens.admin];
    for (const size of [desktop, phone]) {
      await pages[role].setViewportSize(size);
      for (const [path, heading, title] of visible) {
        await visit(pages[role], path, heading);
        assert.equal(await pages[role].title(), title, `${role} ${path}`);
        await assertFits(pages[role], `${role} ${path} at ${size.width}px`);
        if (captures) {
          const screen = path === '/' ? 'timesheet' : path.slice(1);
          await pages[role].screenshot({ path: resolve(captures, `${role}-${screen}-${size.width}.png`), animations: 'disabled' });
        }
      }
    }
  }
  // A long email with no spaces or hyphens has nowhere to wrap. It must still stay inside its card on a small phone.
  await pages.member.setViewportSize({ width: 320, height: 640 });
  await visit(pages.member, '/settings', 'Settings');
  const emailLine = pages.member.locator('.panel > .muted', { hasText: longEmail });
  await emailLine.waitFor();
  assert.ok(await emailLine.evaluate((node) => node.scrollWidth <= node.clientWidth), 'long email stays inside its card at 320px');
  await assertFits(pages.member, 'member /settings with a long email at 320px');
  await pages.member.setViewportSize(phone);
  const memberNav = await pages.member.locator('nav[aria-label="Main"] a').allTextContents();
  assert.ok(!memberNav.some((label) => /Review|Invitations|Audit|Backup/.test(label)), `member sees only their screens: ${memberNav}`);

  // Member at 375 px: a bad duration (400) and a locked date (409) both keep what was typed.
  const m = pages.member;
  await visit(m, '/', 'Weekly timesheet');
  // iPhone Safari zooms in on fields smaller than 16px, and its own date control ignores the card's width.
  for (const size of [{ width: 320, height: 640 }, phone]) {
    await m.setViewportSize(size);
    for (const label of ['Entry project', 'Entry task', 'Work date', 'Duration', 'Notes']) {
      const field = await m.getByLabel(label, { exact: true }).evaluate((node) => {
        const box = node.getBoundingClientRect(); const form = node.form.getBoundingClientRect(); const style = getComputedStyle(node);
        return { fits: box.left >= form.left - 1 && box.right <= form.right + 1, fontSize: parseFloat(style.fontSize), appearance: style.appearance };
      });
      assert.ok(field.fits, `${label} stays inside its card at ${size.width}px`);
      assert.ok(field.fontSize >= 16, `${label} uses at least 16px text at ${size.width}px`);
      if (label === 'Work date') assert.equal(field.appearance, 'none', 'the date field uses the card styling');
    }
  }
  const submitWeek = m.getByRole('button', { name: 'Submit week' });
  // Check the real controls at the start of the read-back, after the write succeeded.
  async function checkProgress(button, pending, done, { failRefresh = false } = {}) {
    const writes = [];
    const countWrites = request => {
      if (['POST', 'PATCH'].includes(request.method())) writes.push(request.method());
    };
    m.on('request', countWrites);
    const readBack = '**/api/timer';
    const { promise, resolve } = Promise.withResolvers();
    const inspectRefresh = async route => {
      try {
        const active = m.getByRole('button', { name: pending, exact: true });
        assert.ok(await active.isDisabled({ timeout: 3000 }));
        assert.ok(await m.getByRole('status').filter({ hasText: pending }).isVisible());
        assert.ok(await m.getByRole('button', { name: 'Start timer' }).isDisabled());
        assert.ok(await m.getByLabel('Duration', { exact: true }).isDisabled());
        await active.evaluate(node => node.click());
        resolve(null);
      } catch (error) { resolve(error); }
      if (failRefresh) await route.fulfill({ status: 503, json: { error: 'Service unavailable' } });
      else await route.continue();
    };
    try {
      await m.route(readBack, inspectRefresh, { times: 1 });
      await Promise.all([m.waitForRequest(readBack), button.click()]);
      assert.ifError(await promise);
      if (failRefresh) {
        await m.getByRole('alert').filter({ hasText: 'The week could not be refreshed' }).waitFor();
        assert.ok(await button.isDisabled());
        await m.getByRole('button', { name: 'Refresh week' }).click();
      }
      await m.getByRole('status').filter({ hasText: done }).waitFor();
      assert.equal(writes.length, 1, `${done} must only write once`);
    } finally {
      m.off('request', countWrites);
      await m.unroute(readBack, inspectRefresh);
    }
  }
  const buttonStyle = () => submitWeek.evaluate((node) => { const style = getComputedStyle(node); return { cursor: style.cursor, opacity: Number(style.opacity) }; });
  await m.getByLabel('Duration').fill('abc');
  await m.getByLabel('Notes').fill('Design review');
  await m.getByLabel('Entry task').selectOption(timerTask);
  await m.getByRole('button', { name: 'Add entry' }).click();
  await m.getByRole('alert').filter({ hasText: 'Please check your input' }).waitFor();
  assert.equal(await m.getByLabel('Duration').inputValue(), 'abc');
  assert.equal(await m.getByLabel('Notes').inputValue(), 'Design review');
  await pool.query('UPDATE companies SET cutoff_lock_date=$2 WHERE id=$1', [companyId, today]);
  await m.getByLabel('Duration').fill('1:30');
  await m.getByRole('button', { name: 'Add entry' }).click();
  await m.getByRole('alert').filter({ hasText: 'conflicts with the latest data' }).filter({ hasText: 'Your unsent input is still here' }).waitFor();
  assert.equal(await m.getByLabel('Duration').inputValue(), '1:30');
  assert.equal(await m.getByLabel('Notes').inputValue(), 'Design review');
  await assertFits(m, 'member error at 375px');
  await pool.query('UPDATE companies SET cutoff_lock_date=NULL WHERE id=$1', [companyId]);
  await checkProgress(m.getByRole('button', { name: 'Add entry' }), 'Adding entry…', 'Entry added.', { failRefresh: true });
  await m.locator('.entry-row', { hasText: 'Design review' }).filter({ hasText: '1h 30m' }).waitFor();
  assert.equal(await m.getByLabel('Duration').inputValue(), '');
  // Editing keeps its date and other values on cancellation and rejected saves, then refreshes both days.
  const addedEntry = (await pool.query('SELECT * FROM time_entries WHERE company_id=$1 AND member_id=$2', [companyId, people.member.id])).rows[0];
  const weekDates = await m.locator('.day-label').allTextContents();
  const sourceIndex = await m.getByLabel('Work date', { exact: true }).evaluate(node => {
    const start = new Date(node.min + 'T00:00:00Z');
    return Math.round((new Date(node.value + 'T00:00:00Z') - start) / 86400000);
  });
  const destinationDate = new Date(today + 'T00:00:00Z');
  destinationDate.setUTCDate(destinationDate.getUTCDate() + (sourceIndex === 0 ? 1 : -1));
  const destination = destinationDate.toISOString().slice(0, 10);
  const destinationIndex = sourceIndex === 0 ? 1 : sourceIndex - 1;
  const openEdit = () => m.getByRole('button', { name: `Edit entry for Website rebuild on ${today}`, exact: true }).click();
  await openEdit();
  const editForm = m.getByRole('form', { name: 'Edit time entry' });
  assert.equal(await editForm.getByLabel('Edit work date').inputValue(), today);
  assert.ok(await editForm.getByLabel('Edit work date').evaluate(node => node.required));
  await editForm.getByLabel('Edit work date').fill(destination);
  await editForm.getByRole('button', { name: 'Cancel', exact: true }).click();
  await openEdit();
  assert.equal(await editForm.getByLabel('Edit work date').inputValue(), today);
  await editForm.getByLabel('Edit work date').fill(destination);
  for (const size of [{ width: 320, height: 640 }, phone, desktop]) {
    await m.setViewportSize(size);
    await assertFits(m, `edit time entry at ${size.width}px`);
    const dateStyle = await editForm.getByLabel('Edit work date').evaluate(node => {
      const box = node.getBoundingClientRect(); const form = node.form.getBoundingClientRect();
      return { fits: box.left >= form.left - 1 && box.right <= form.right + 1, fontSize: parseFloat(getComputedStyle(node).fontSize), appearance: getComputedStyle(node).appearance };
    });
    assert.ok(dateStyle.fits, 'edit date stays inside its form');
    if (size.width < 769) {
      assert.ok(dateStyle.fontSize >= 16, 'edit date avoids mobile zoom');
      assert.equal(dateStyle.appearance, 'none');
    }
  }
  await m.setViewportSize(phone);
  await pool.query('UPDATE companies SET cutoff_lock_date=$2 WHERE id=$1', [companyId, destination < today ? destination : today]);
  await editForm.getByRole('button', { name: 'Save changes' }).click();
  await m.getByRole('alert').filter({ hasText: 'Your unsent input is still here' }).waitFor();
  assert.equal(await editForm.getByLabel('Edit work date').inputValue(), destination);
  assert.equal(await editForm.getByLabel('Edit notes').inputValue(), 'Design review');
  assert.equal(await editForm.getByLabel('Edit duration').inputValue(), '1:30');
  await pool.query('UPDATE companies SET cutoff_lock_date=NULL WHERE id=$1', [companyId]);
  await checkProgress(editForm.getByRole('button', { name: 'Save changes' }), 'Saving changes…', 'Changes saved.');
  await editForm.waitFor({ state: 'hidden' });
  await m.getByRole('button', { name: `Edit entry for Website rebuild on ${destination}`, exact: true }).waitFor();
  const dailyTotals = await m.locator('.day-column strong').allTextContents();
  assert.equal(dailyTotals[sourceIndex], '0h 00m', `source daily total (${weekDates[sourceIndex]}) refreshes`);
  assert.equal(dailyTotals[destinationIndex], '1h 30m', `destination daily total (${weekDates[destinationIndex]}) refreshes`);
  await m.reload({ waitUntil: 'networkidle' });
  await m.getByRole('button', { name: `Edit entry for Website rebuild on ${destination}`, exact: true }).waitFor();
  assert.equal(await m.locator('.entry-row').count(), 1);
  assert.deepEqual(await m.locator('.day-column strong').allTextContents(), dailyTotals);
  assert.equal(await m.locator('.metric-row strong').first().innerText(), '1h 30m');
  const movedEntry = (await pool.query('SELECT * FROM time_entries WHERE id=$1', [addedEntry.id])).rows[0];
  for (const key of Object.keys(addedEntry).filter(key => !['work_date', 'version', 'updated_at'].includes(key))) {
    assert.deepEqual(movedEntry[key], addedEntry[key], `date edit preserves ${key}`);
  }
  assert.equal((await pool.query('SELECT work_date::text AS date FROM time_entries WHERE id=$1', [addedEntry.id])).rows[0].date, destination);

  // The day cards describe the week, including today. They never select a subset of rows.
  await m.getByLabel('Duration', { exact: true }).fill('0:15');
  await m.getByLabel('Notes', { exact: true }).fill('Planning call');
  await m.getByRole('button', { name: 'Add entry' }).click();
  await m.locator('.entry-row', { hasText: 'Planning call' }).waitFor();
  const totals = m.getByRole('region', { name: 'Daily totals' });
  const currentDay = totals.locator('time[aria-current="date"]');
  assert.equal(await totals.getAttribute('aria-describedby'), 'week-scope');
  assert.match(await m.locator('#week-scope').innerText(), /full week/);
  assert.equal(await totals.getByRole('button').count(), 0);
  assert.equal(await currentDay.getAttribute('datetime'), today);
  assert.match(await currentDay.innerText(), /Today/);
  assert.ok(await totals.locator('.day-column strong').evaluateAll(labels => labels.every(label => {
    const range = document.createRange();
    range.selectNodeContents(label);
    return range.getClientRects().length === 1;
  })), 'each daily total fits on one line at 375px');
  for (const index of [sourceIndex, destinationIndex]) {
    await totals.locator('.day-column').nth(index).click();
    assert.equal(await currentDay.getAttribute('datetime'), today);
    assert.equal(await m.locator('.entry-row:visible').count(), 2);
    assert.equal(await m.locator('.metric-row strong').first().innerText(), '1h 45m');
  }
  await m.getByRole('button', { name: 'Previous week' }).click();
  await m.getByText('No time entries for this week yet.').waitFor();
  assert.equal(await currentDay.count(), 0);
  await m.getByRole('button', { name: 'This week', exact: true }).click();
  await currentDay.waitFor();
  assert.equal(await m.locator('.entry-row').count(), 2);
  await m.getByRole('button', { name: 'Start timer' }).click();
  await m.getByRole('heading', { name: 'Timer is running' }).waitFor();
  await assertFits(m, 'member timer at 375px');
  await m.waitForTimeout(1500);
  await m.getByRole('button', { name: 'Stop timer' }).click();
  await m.getByRole('heading', { name: 'Ready when you are' }).waitFor();
  const replacement = (await pool.query("INSERT INTO projects (company_id, client_id, name, code, billable_default) VALUES ($1,$2,'Planning','PLAN',true) RETURNING id", [companyId, clientId])).rows[0].id;
  await pool.query('INSERT INTO project_members(company_id,project_id,member_id) VALUES($1,$2,$3)', [companyId, replacement, people.member.id]);
  const planningTask = (await pool.query("INSERT INTO tasks(company_id, project_id, name, billable) VALUES ($1,$2,'Estimate',true) RETURNING id", [companyId, replacement])).rows[0].id;
  const editProject = editForm.getByLabel('Edit project');
  const editTask = editForm.getByLabel('Edit task');
  const saveEdit = editForm.getByRole('button', { name: 'Save changes' });
  const checkAssignment = async (project, task) => {
    await m.reload({ waitUntil: 'networkidle' });
    await m.locator('.entry-row', { hasText: 'Design review' }).getByRole('button', { name: /Edit entry/ }).click();
    assert.equal(await editProject.inputValue(), project);
    assert.equal(await editTask.locator('option:checked').textContent(), task);
  };
  await checkAssignment(projectId, 'Discovery');
  await editProject.selectOption(replacement);
  const reset = editForm.getByRole('status').filter({ hasText: 'cleared the previous task' });
  await reset.waitFor();
  assert.equal(await editTask.getAttribute('aria-describedby'), await reset.getAttribute('id'));
  assert.equal(await editTask.inputValue(), '');
  assert.ok(await saveEdit.isDisabled());
  assert.equal(await editTask.locator(`option[value="${timerTask}"]`).count(), 0);
  await assertFits(m, 'task reset at 375px');
  await editForm.getByRole('button', { name: 'Cancel' }).click();
  await checkAssignment(projectId, 'Discovery');
  await editProject.selectOption(replacement);
  await editTask.selectOption(planningTask);
  await reset.waitFor({ state: 'hidden' });
  await saveEdit.click();
  await editForm.waitFor({ state: 'hidden' });
  await checkAssignment(replacement, 'Estimate');
  await editProject.selectOption(projectId);
  await editTask.selectOption({ label: 'No task' });
  await saveEdit.click();
  await editForm.waitFor({ state: 'hidden' });
  await checkAssignment(projectId, 'No task');
  await editForm.getByRole('button', { name: 'Cancel' }).click();
  await m.getByLabel('Timer project').selectOption(projectId);
  await m.getByLabel('Timer task').selectOption(timerTask);
  await m.getByRole('button', { name: 'Start timer' }).click();
  await m.getByRole('heading', { name: 'Timer is running' }).waitFor();
  const managerPage = pages.manager;
  assert.equal((await managerPage.request.patch(origin + '/api/projects', { headers: { origin }, data: { id: projectId, archived: true } })).status(), 200);
  await m.waitForTimeout(1500);
  const [archiveConflict] = await Promise.all([
    m.waitForResponse(response => new URL(response.url()).pathname === '/api/timer' && response.request().method() === 'POST'),
    m.getByRole('button', { name: 'Stop timer' }).click(),
  ]);
  assert.equal(archiveConflict.status(), 409, await archiveConflict.text());
  await m.getByRole('alert').filter({ hasText: 'Archived projects cannot receive new time.' }).waitFor();
  await m.getByRole('button', { name: 'Discard timer' }).click();
  await m.getByRole('heading', { name: 'Ready when you are' }).waitFor();
  await m.getByLabel('Timer project').selectOption(replacement);
  assert.equal(await m.getByLabel('Timer task').inputValue(), '');
  await m.getByRole('button', { name: 'Start timer' }).click();
  await m.getByRole('heading', { name: 'Timer is running' }).waitFor();
  await m.getByRole('button', { name: 'Discard timer' }).click();
  await m.getByRole('heading', { name: 'Ready when you are' }).waitFor();
  assert.equal((await managerPage.request.patch(origin + '/api/projects', { headers: { origin }, data: { id: projectId, archived: false } })).status(), 200);
  assert.ok(await submitWeek.isEnabled());
  assert.deepEqual(await buttonStyle(), { cursor: 'pointer', opacity: 1 });
  await m.route('**/api/timesheets', route => route.fulfill({ status: 503, json: { error: 'Service unavailable' } }), { times: 1 });
  await submitWeek.click();
  await m.getByRole('alert').filter({ hasText: 'Try again in a moment' }).waitFor();
  assert.equal(await m.locator('.state-text').innerText(), 'Draft');
  assert.ok(await submitWeek.isEnabled());
  await checkProgress(submitWeek, 'Submitting week…', 'Week submitted.');
  await m.locator('.state-text', { hasText: 'Submitted' }).waitFor();
  assert.ok(await submitWeek.isDisabled());
  const disabledStyle = await buttonStyle();
  assert.equal(disabledStyle.cursor, 'not-allowed');
  assert.ok(disabledStyle.opacity < 1, 'a submitted week shows Submit week as unavailable');

  const startFixtureTimer = async () => {
    const response = await m.request.post(origin + '/api/timer', {
      headers: { origin }, data: { projectId: replacement, clientRequestId: randomUUID(), confirmWithdrawSubmitted: true },
    });
    assert.equal(response.status(), 201, await response.text());
    return response.json();
  };
  const originalTimer = await startFixtureTimer();
  await visit(m, '/', 'Weekly timesheet');
  await m.getByRole('heading', { name: 'Timer is running' }).waitFor();
  await m.waitForTimeout(1_200);
  await m.getByRole('button', { name: 'Stop timer' }).click();
  const timerDialog = m.getByRole('alertdialog', { name: 'Keep this week submitted?' });
  await timerDialog.waitFor();
  const secondTab = await m.context().newPage();
  try {
    await visit(secondTab, '/', 'Weekly timesheet');
    await secondTab.getByRole('button', { name: 'Discard timer' }).click();
    await secondTab.getByRole('heading', { name: 'Ready when you are' }).waitFor();
    assert.equal((await secondTab.request.get(origin + '/api/timer')).status(), 200);
    const replacementTimer = await startFixtureTimer();
    assert.notEqual(replacementTimer.id, originalTimer.id);
    await timerDialog.getByRole('button', { name: 'Discard timer' }).click();
    await timerDialog.waitFor({ state: 'hidden' });
    await m.getByRole('heading', { name: 'Timer is running' }).waitFor();
    const liveTimer = await (await m.request.get(origin + '/api/timer')).json();
    assert.equal(liveTimer.id, replacementTimer.id);
    const cleanup = await m.request.post(origin + '/api/timer', {
      headers: { origin }, data: { action: 'discard', timerId: replacementTimer.id, stopRequestId: randomUUID() },
    });
    assert.equal(cleanup.status(), 200, await cleanup.text());
  } finally {
    await secondTab.close();
  }

  // Manager at 375 px: a lost permission (403) and a changed week (409) keep the return comment.
  const g = pages.manager;
  await visit(g, '/review', 'Review queues');
  const row = g.locator('.review-row', { hasText: people.member.name });
  await row.getByRole('button', { name: 'Return…' }).click();
  await row.getByLabel('What needs to change?').fill('Split Tuesday by project');
  await pool.query("UPDATE members SET role='member' WHERE id=$1", [people.manager.id]);
  await row.getByRole('button', { name: 'Send back' }).click();
  await g.getByRole('alert').filter({ hasText: "You don't have permission to do that" }).waitFor();
  assert.equal(await row.getByLabel('What needs to change?').inputValue(), 'Split Tuesday by project');
  await pool.query("UPDATE members SET role='manager' WHERE id=$1", [people.manager.id]);
  await pool.query('UPDATE timesheets SET version=version+1 WHERE member_id=$1', [people.member.id]);
  await row.getByRole('button', { name: 'Send back' }).click();
  await g.getByRole('alert').filter({ hasText: 'conflicts with the latest data' }).waitFor();
  assert.equal(await row.getByLabel('What needs to change?').inputValue(), 'Split Tuesday by project');
  await assertFits(g, 'manager review error at 375px');
  // The queue reloaded the new version, so sending again succeeds without retyping.
  await row.getByRole('button', { name: 'Send back' }).click();
  await row.waitFor({ state: 'detached' });

  await visit(m, '/', 'Weekly timesheet');
  await m.getByText('Your reviewer returned this week: “Split Tuesday by project”').waitFor();
  await m.getByRole('button', { name: 'Resubmit week' }).click();
  await m.locator('.state-text', { hasText: 'Submitted' }).waitFor();
  await visit(g, '/review', 'Review queues');
  await row.getByRole('button', { name: 'Approve' }).click();
  await row.waitFor({ state: 'detached' });
  await g.getByRole('tab', { name: /Approved/ }).click();
  await g.locator('.review-row', { hasText: people.member.name }).waitFor();

  await visit(g, '/reports', 'Reports');
  await g.locator('table', { hasText: people.member.name }).first().waitFor();
  for (const [button, filename] of [['Export entries (CSV)', 'tempo-entries.csv'], ['Export approved timesheets (CSV)', 'tempo-approved-timesheets.csv']]) {
    const [download] = await Promise.all([g.waitForEvent('download'), g.getByRole('button', { name: button }).click()]);
    assert.equal(download.suggestedFilename(), filename);
  }

  const inviteeEmail = `ui-invitee-${randomUUID().slice(0, 8)}@tempo.test`;
  await visit(g, '/invitations', 'Invitations');
  await g.getByLabel('Email').fill(inviteeEmail);
  await g.getByRole('button', { name: 'Send invitation' }).click();
  await g.getByRole('status').filter({ hasText: 'Invitation request received.' }).waitFor();
  assert.equal(await g.getByLabel('Invitation link').count(), 0);
  assert.equal(await g.locator('.entry-row', { hasText: inviteeEmail }).count(), 0);
  await assertFits(g, 'manager invitation at 375px');

  const a = pages.admin;
  await visit(a, '/invitations', 'Invitations');
  await a.getByLabel('Email').fill(`ui-invitee-${randomUUID().slice(0, 8)}@tempo.test`);
  await a.getByRole('button', { name: 'Send invitation' }).click();
  const link = await a.getByLabel('Invitation link').inputValue();
  assert.match(link, new RegExp(`^${origin}/invite/`));
  const guest = await browser.newContext({ viewport: phone, timezoneId: 'UTC' });
  const join = await guest.newPage();
  join.on('pageerror', (error) => pageErrors.push(`invitee: ${error.message}`));
  await join.goto(link);
  assert.equal(await join.title(), 'Accept invitation · Neander Time Tracking');
  await join.getByText('Open the link sent to your invited email address to create an account.').waitFor();
  assert.equal(await join.getByRole('button', { name: 'Create account and join' }).count(), 0);
  await assertFits(join, 'shared invitation at 375px');
  await guest.close();

  // Admin at 375 px: demoting the only admin is refused (409) and the unsaved choice stays selected.
  await visit(a, '/settings', 'Settings');
  await a.getByLabel(`Role for ${people.admin.name}`).selectOption('member');
  await a.locator('tr', { hasText: people.admin.email }).getByRole('button', { name: 'Save' }).click();
  await a.getByRole('alert').filter({ hasText: 'keep one active admin' }).waitFor();
  assert.equal(await a.getByLabel(`Role for ${people.admin.name}`).inputValue(), 'member');
  await assertFits(a, 'admin people error at 375px');
  await a.getByLabel('Name', { exact: true }).fill('Tempo UI Check Ltd');
  await a.getByRole('button', { name: 'Save company settings' }).click();
  await a.getByRole('status').filter({ hasText: /saved/i }).first().waitFor();
  assert.equal((await pool.query('SELECT name FROM companies WHERE id=$1', [companyId])).rows[0].name, 'Tempo UI Check Ltd');
  await visit(a, '/review', 'Review queues');
  await a.getByRole('tab', { name: /Approved/ }).click();
  const approved = a.locator('.review-row', { hasText: people.member.name });
  await approved.getByRole('button', { name: 'Reopen…' }).click();
  await approved.getByLabel('Reason for reopening').fill('Client asked for a correction');
  await approved.getByRole('button', { name: 'Confirm reopen' }).click();
  await approved.waitFor({ state: 'detached' });

  mkdirSync('test-results', { recursive: true });
  await m.screenshot({ path: 'test-results/ui-member-375.png', fullPage: true });
  await g.screenshot({ path: 'test-results/ui-manager-375.png', fullPage: true });
  assert.deepEqual(pageErrors, []);
  console.log('PASS: /setup at 375 px including publisher mismatch handling and retained fields; admin, manager and member screens at 1280 px and 375 px including admin Backup & restore; titles, overflow, entry/timer/submit/return/approve/reopen, exports, invitations and 400/403/409 messages with input kept.');
} finally {
  publisher?.close();
  await identity?.close();
  await browser?.close();
  await pool?.end();
  server?.kill();
  if (dataDir) { spawnSync('pg_ctl', ['-D', dataDir, '-m', 'immediate', 'stop'], { stdio: 'ignore' }); rmSync(dataDir, { recursive: true, force: true }); }
}
