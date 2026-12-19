// Verify the actual image against a disposable database, through real HTTPS.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, request } from '@playwright/test';
import { Client } from 'pg';
import { templateFixture } from './seed-template.mjs';
import { findPublisherLink, startAuthEmulator } from './identity-fixture.mjs';
import { reviewTemplateScreens } from './template-screens.mjs';
const exec = promisify(execFile);
async function json(response, status = 200) {
  assert.equal(response.status(), status, await response.text());
  return status >= 400 ? undefined : response.json();
}
async function main() {
  const image = process.env.NEANDER_TEMPLATE_IMAGE;
  const database = process.env.NEANDER_TEMPLATE_TEST_DATABASE_URL;
  const password = process.env.DEMO_PASSWORD;
  const secret = process.env.BETTER_AUTH_SECRET;
  assert.ok(image && database && password && secret, 'Supply image, disposable DB and generated credentials');
  assert.ok(['localhost', '127.0.0.1'].includes(new URL(database).hostname), 'Smoke verification requires a disposable loopback DB');
  await exec('pnpm', ['exec', 'playwright', 'install', '--with-deps', 'chromium'], { timeout: 300000, maxBuffer: 4 * 1024 * 1024 });
  const directory = await mkdtemp(join(tmpdir(), 'tempo-template-'));
  const name = 'tempo-template-' + randomUUID().slice(0, 12);
  const db = new Client({ connectionString: database });
  await db.connect();
  const contexts = [];
  const hostPort = Number(new URL(process.env.NEANDER_TEMPLATE_TEST_ORIGIN || 'http://127.0.0.1:8080').port || 8080);
  let identity, browser, proxy, started = false, port = hostPort;
  async function ready(container = name) {
    if (process.platform !== 'linux') port = Number((await exec('docker', ['port', container, '8080/tcp'])).stdout.trim().split(':').at(-1));
    for (let attempt = 0; attempt < 120; attempt++) {
      try { if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) return; } catch {}
      await delay(500);
    }
    throw new Error('Template image did not become ready');
  }
  async function seed() {
    await exec('pnpm', ['db:seed:template'], { env: { ...process.env, DATABASE_URL: database }, timeout: 120000 });
  }
  async function verifyPublishedSetup(origin, writeBundle, networking) {
    const emptyDatabaseName = 'tempo_publish_' + randomBytes(8).toString('hex');
    const emptyDatabase = new URL(database);
    emptyDatabase.pathname = '/' + emptyDatabaseName;
    const runtime = 'https://runtime.example.test';
    const owner = 'published-owner@tempo.test';
    const other = 'other@tempo.test';
    const container = name + '-publish';
    const adapter = join(directory, 'publisher.cjs');
    const bundle = join(directory, 'publish-environment');
    await writeFile(adapter, "exports.requestFirstPublisher = async () => Response.json({ email: 'published-owner@tempo.test' });\n", { mode: 0o644 });
    await writeBundle(bundle, emptyDatabase, {
      NEANDER_AUTH_CREDENTIAL_MODE: 'app-pass',
      NEANDER_AUTH_FIRST_PUBLISHER_URL: runtime + '/cloud/auth/first-publisher',
      NEANDER_PUBLISHED_RUNTIME_URL: runtime,
    });
    await db.query('CREATE DATABASE ' + emptyDatabaseName);
    let started = false;
    let context;
    try {
      await exec(process.execPath, ['.neander/migrate.mjs'], { env: { ...process.env, DATABASE_URL: emptyDatabase.href }, timeout: 120000 });
      await exec('docker', ['run', '--detach', '--rm', '--name', container,
        '--mount', `type=bind,src=${bundle},dst=/run/secrets/neander_environment,readonly`,
        '--mount', `type=bind,src=${adapter},dst=/run/secrets/publisher.cjs,readonly`,
        ...networking, image], { timeout: 60000 });
      started = true;
      await ready(container);
      context = await request.newContext({ baseURL: origin, ignoreHTTPSErrors: true, extraHTTPHeaders: { origin } });
      assert.deepEqual(await json(await context.get('/api/setup/status')), { setupOpen: true });
      const send = (email) => context.post('/api/setup', { data: { action: 'send-link', email } });
      assert.deepEqual(await json(await send(other)), { sent: true });
      assert.equal(await findPublisherLink(other, identity.environment), undefined);
      assert.deepEqual(await json(await send(owner)), { sent: true });
      assert.ok((await findPublisherLink(owner, identity.environment))?.oobCode,
        'The built image must load the mounted publisher adapter and send the owner sign-in link');
      console.info('PASS: empty built image loads the mounted app-pass publisher adapter and sends a sign-in link only to the verified publisher.');
    } finally {
      await context?.dispose();
      if (started) await exec('docker', ['stop', container], { timeout: 30000 });
      await db.query('DROP DATABASE ' + emptyDatabaseName);
    }
  }
  try {
    identity = await startAuthEmulator();
    const key = join(directory, 'key.pem'), cert = join(directory, 'cert.pem');
    await exec('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost'], { timeout: 30000 });
    // Transparent local TLS terminator, no synthetic transport failures.
    proxy = https.createServer({ key: await readFile(key), cert: await readFile(cert) }, (incoming, outgoing) => {
      const forwarded = http.request({ hostname: '127.0.0.1', port, path: incoming.url, method: incoming.method, headers: incoming.headers }, response => { outgoing.writeHead(response.statusCode || 502, response.headers); response.pipe(outgoing); });
      forwarded.on('error', () => { if (!outgoing.headersSent) outgoing.writeHead(502); outgoing.end('Upstream unavailable'); });
      incoming.pipe(forwarded);
    });
    await new Promise((resolve, reject) => { proxy.once('error', reject); proxy.listen(0, '127.0.0.1', resolve); });
    const origin = `https://127.0.0.1:${proxy.address().port}`;
    async function writeBundle(path, databaseUrl, extra = {}) {
      const runtimeDatabase = new URL(databaseUrl);
      if (process.platform === 'darwin') runtimeDatabase.hostname = 'host.docker.internal';
      const values = {
        ...identity.containerEnvironment,
        DATABASE_URL: runtimeDatabase.href,
        BETTER_AUTH_SECRET: secret,
        APP_ORIGIN: origin,
        BETTER_AUTH_URL: origin,
        JOB_TICK_SECRET: process.env.JOB_TICK_SECRET || secret,
        ...extra,
      };
      const lines = Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join('');
      await writeFile(path, lines, { mode: 0o644 });
    }
    // Linux host networking shares the runner's loopback PostgreSQL service.
    // Docker Desktop uses its host gateway and a published container port.
    const networking = process.platform === 'linux'
      ? ['--network', 'host', '--env', `PORT=${hostPort}`]
      : ['--publish', '127.0.0.1::8080'];
    await verifyPublishedSetup(origin, writeBundle, networking);
    const bundle = join(directory, 'environment');
    await writeBundle(bundle, database);
    await exec('docker', ['run', '--detach', '--name', name, '--mount', `type=bind,src=${bundle},dst=/run/secrets/neander_environment,readonly`, ...networking, image], { timeout: 60000 });
    started = true;
    await ready();
    assert.equal((await exec('docker', ['exec', name, 'id', '-u'])).stdout.trim(), '1000', 'Runtime must be unprivileged');
    async function client() {
      const context = await request.newContext({ baseURL: origin, ignoreHTTPSErrors: true, extraHTTPHeaders: { origin } });
      contexts.push(context); return context;
    }
    const fixture = templateFixture(), people = fixture.rows.user;
    const hashes = (await db.query('SELECT id,password FROM account WHERE user_id=ANY($1::text[]) ORDER BY id', [people.map(person => person.id)])).rows;
    assert.equal(hashes.length, 6);
    await seed();
    assert.deepEqual((await db.query('SELECT id,password FROM account WHERE user_id=ANY($1::text[]) ORDER BY id', [people.map(person => person.id)])).rows, hashes);
    const anonymous = await client();
    await json(await anonymous.get('/api/me'), 401);
    const roles = new Map();
    for (const role of ['admin', 'manager', 'member']) {
      const membership = fixture.rows.members.find(member => member.role === role);
      const person = people.find(person => person.id === membership.user_id);
      const context = await client();
      await json(await context.post('/api/auth/sign-in/email', { data: { email: person.email, password } }));
      const actor = await json(await context.get('/api/me'));
      assert.equal(actor.member.role, role);
      assert.equal(actor.company.name, 'Northstar Studio');
      roles.set(role, context);
    }
    const admin = roles.get('admin'), member = roles.get('member');
    const projects = await json(await admin.get('/api/projects'));
    assert.equal(projects.length, 4);
    await json(await member.get('/api/backups'), 403);
    await json(await admin.post('/api/clients', { headers: { origin: 'https://other.apps.neander.ai' }, data: { name: 'Cross-origin must fail' } }), 403);
    browser = await chromium.launch();
    const { session } = await json(await member.get('/api/me'));
    const deepLink = `${origin}/reports?source=email&campaign=weekly%20summary`;
    async function verifyDeepLink(email, signInLink, signInPassword = password) {
      const page = await browser.newPage({ ignoreHTTPSErrors: true });
      try {
        await page.goto(deepLink);
        await page.getByRole('link', { name: signInLink, exact: true }).click();
        await page.getByLabel('Email').fill(email);
        await page.getByLabel('Password').fill(signInPassword);
        await page.getByRole('button', { name: 'Sign in', exact: true }).click();
        await page.getByRole('heading', { name: 'Reports', exact: true }).waitFor();
        assert.equal(page.url(), deepLink, 'Member sign-in must return to the full workspace URL');
      } finally {
        await page.close();
      }
    }
    await verifyDeepLink(session.user.email, 'Sign in');

    // Add a configured workspace and enroll a member through the normal invitation API.
    const email = `${name}@tempo.test`;
    const token = randomBytes(32).toString('base64url');
    const proof = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const { rows: [{ id: companyId }] } = await db.query(
      'INSERT INTO companies (name, timezone, week_start) VALUES ($1, $2, $3) RETURNING id',
      ['Willow Signal Studio', 'UTC', 1],
    );
    try {
      const { rows: [invitation] } = await db.query(
        "INSERT INTO company_invitations (company_id, email, role, token_hash, expires_at) VALUES ($1, $2, 'member', $3, now() + interval '1 day') RETURNING id, expires_at",
        [companyId, email, tokenHash],
      );
      await db.query('INSERT INTO verification (id, identifier, value, expires_at) VALUES ($1,$2,$3,$4)', [
        `tempo-invite:${invitation.id}`, 'tempo-invite:' + createHash('sha256').update(proof).digest('hex'), invitation.id, invitation.expires_at,
      ]);
      const invitee = await client();
      for (const length of [11, 129]) {
        const rejected = await invitee.post('/api/auth/sign-up/email', {
          data: { name: 'Robin Vale', email, password: 'x'.repeat(length), token, proof },
        });
        assert.equal(rejected.status(), 400);
        assert.match(await rejected.text(), /Choose a password with 12 to 128 characters\./);
      }
      const invitePassword = randomBytes(6).toString('hex');
      await json(await invitee.post('/api/auth/sign-up/email', { data: { name: 'Robin Vale', email, password: invitePassword, token, proof } }));
      const { member: enrolled } = await json(await invitee.post('/api/invitations', { data: { action: 'accept', token } }), 201);
      assert.equal(enrolled.companyId, companyId);
      assert.equal(enrolled.role, 'member');
      assert.equal((await json(await anonymous.get('/api/setup/status'))).setupOpen, false);
      await verifyDeepLink(email, 'Open sign in', invitePassword);
    } finally {
      await db.query("DELETE FROM verification WHERE id IN (SELECT 'tempo-invite:' || id FROM company_invitations WHERE company_id=$1)", [companyId]);
      await db.query('DELETE FROM company_invitations WHERE company_id=$1', [companyId]);
      await db.query('DELETE FROM members WHERE company_id=$1', [companyId]);
      await db.query('DELETE FROM companies WHERE id=$1', [companyId]);
      await db.query('DELETE FROM "user" WHERE email=$1', [email]);
    }
    const context = await browser.newContext({ viewport: { width: 1500, height: 1000 }, ignoreHTTPSErrors: true, storageState: await admin.storageState(), timezoneId: 'UTC' });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    await reviewTemplateScreens(page, origin, process.env.TEMPO_CAPTURE_DIRECTORY);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Mobile workspace must fit');
    assert.deepEqual(pageErrors, []);
    await context.close(); await browser.close(); browser = undefined;
    const changed = await json(await admin.patch('/api/projects', { data: { id: projects[0].id, name: 'Persistent template edit' } }));
    assert.equal(changed.name, 'Persistent template edit');
    const enrolledHashes = (await db.query('SELECT id,password FROM account WHERE user_id=ANY($1::text[]) ORDER BY id', [people.map(person => person.id)])).rows;
    assert.equal(enrolledHashes.filter(row => row.password === null).length, 3, 'Only the roles exercised migrated to native auth');
    await seed();
    await exec('docker', ['restart', name], { timeout: 60000 }); await ready();
    assert.equal((await json(await admin.get('/api/projects'))).find(project => project.id === projects[0].id).name, 'Persistent template edit');
    assert.deepEqual((await db.query('SELECT id,password FROM account WHERE user_id=ANY($1::text[]) ORDER BY id', [people.map(person => person.id)])).rows, enrolledHashes);
    console.info('PASS: actual Tempo image/PostgreSQL/TLS, seeded roles, authorization, browser sign-in deep links, retryable seed and persistent edit across restart.');
  } finally {
    await browser?.close(); for (const context of contexts) await context.dispose();
    if (started) await exec('docker', ['rm', '--force', name], { timeout: 30000 });
    if (proxy) await new Promise(resolve => proxy.close(resolve));
    await identity?.close();
    await db.end(); await rm(directory, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
