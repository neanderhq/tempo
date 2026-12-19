import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { chromium } from '@playwright/test';
import { galleryDate } from './gallery-clock.mjs';
import { startAuthEmulator } from './identity-fixture.mjs';
import { reviewTemplateScreens } from './template-screens.mjs';
import { freePort, waitReady } from './test-server.mjs';

const exec = promisify(execFile);
const output = resolve(process.argv[2] ?? '.neander/screenshots');
const work = await mkdtemp(join(tmpdir(), 'tempo-gallery-'));
const captures = join(work, 'captures');
const data = join(work, 'postgres');
const browserAgent = 'Chromium on Linux';
const password = randomBytes(24).toString('base64url');
const cancellation = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => cancellation.abort(new Error(`Gallery interrupted by ${signal}`)));
}

const port = await freePort();
const dbPort = await freePort();
const origin = `http://127.0.0.1:${port}`;
// Use only local fixture configuration. Do not load the project's .env files.
const env = {
  PATH: process.env.PATH,
  HOME: work,
  TMPDIR: work,
  CI: 'true',
  TZ: 'UTC',
  LC_ALL: 'C',
  NEXT_TELEMETRY_DISABLED: '1',
  NODE_ENV: 'production',
  PORT: String(port),
  HOSTNAME: '127.0.0.1',
  DATABASE_URL: `postgres://tempo@127.0.0.1:${dbPort}/postgres`,
  BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
  BETTER_AUTH_URL: origin,
  APP_ORIGIN: origin,
};

async function postgresPath() {
  const standard = '/usr/lib/postgresql';
  const versions = await readdir(standard).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const bins = versions.filter(version => /^\d+$/.test(version))
    .sort((a, b) => Number(b) - Number(a)).map(version => join(standard, version, 'bin'));
  return [env.PATH, ...bins].join(delimiter);
}

async function run(file, args, options = {}) {
  await exec(file, args, { env, signal: cancellation.signal, timeout: 240_000, ...options });
}

let server, browser, identity, databaseStarted = false;
try {
  // Next reads .env files implicitly during build. The gallery only accepts a clean checkout.
  const localEnv = (await readdir('.')).find(name => /^\.env(?:$|\.local$|\.production(?:\.local)?$)/.test(name));
  assert.ok(!localEnv, `Run the gallery in a clean checkout without ${localEnv}`);
  console.info('Building Tempo for the gallery');
  await run('pnpm', ['build']);
  env.PATH = await postgresPath();
  await run('initdb', ['-D', data, '--no-locale', '--encoding=UTF8', '-A', 'trust', '-U', 'tempo']);
  await exec('pg_ctl', ['-D', data, '-o', `-p ${dbPort} -h 127.0.0.1 -k "${work}"`, '-l', join(work, 'postgres.log'), '-w', 'start'], { env, timeout: 30_000 });
  databaseStarted = true;
  await run(process.execPath, ['.neander/migrate.mjs']);
  const clock = new URL('./gallery-clock.mjs', import.meta.url);
  Object.assign(env, { NODE_OPTIONS: `--import=${clock.href}`, TEMPO_GALLERY_CLOCK: '1' });
  await run(process.execPath, ['scripts/seed-template.mjs'], { env: { ...env, DEMO_PASSWORD: password } });
  identity = await startAuthEmulator({ env });
  cancellation.signal.throwIfAborted();
  server = spawn(process.execPath, ['.next/standalone/server.js'], {
    env: { ...env, ...identity.environment }, stdio: ['ignore', 'ignore', 'inherit'],
  });
  await waitReady(origin, () => server.exitCode !== null);
  browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1500, height: 1000 },
    deviceScaleFactor: 1, locale: 'en-US', timezoneId: 'UTC',
    colorScheme: 'light', reducedMotion: 'reduce', userAgent: browserAgent,
  });
  // All resources must be served by the disposable app. This also blocks remote fonts.
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  const login = await context.request.post(origin + '/api/auth/sign-in/email', {
    headers: { origin }, data: { email: 'admin@tempo.test', password },
  });
  assert.equal(login.status(), 200, 'Fictional gallery administrator could not sign in');
  const page = await context.newPage();
  const browserErrors = [];
  page.on('pageerror', error => browserErrors.push(error.message));
  page.on('response', response => {
    if (response.status() >= 400) browserErrors.push(new URL(response.url()).pathname + ' ' + response.status());
  });
  await page.clock.setFixedTime(new Date(galleryDate));
  await page.addInitScript(() => {
    // Scope deterministic randomness to the capture browser. Test credentials stay random.
    let state = 0x1c783d;
    Math.random = () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 2 ** 32;
    };
  });
  await reviewTemplateScreens(page, origin, captures, { gallery: true });
  assert.deepEqual(browserErrors, [], 'Gallery browser reported errors');
  cancellation.signal.throwIfAborted();
  await mkdir(output, { recursive: true });
  for (const file of await readdir(captures)) await copyFile(join(captures, file), join(output, file));
  console.info('Captured populated Timesheet, Review, Reports and Settings views');
} catch (error) {
  console.error(error.stderr || error.message || error);
  process.exitCode = 1;
} finally {
  const cleanup = await Promise.allSettled([
    browser?.close(),
    identity?.close(),
    (async () => {
      if (server && server.exitCode === null && server.signalCode === null) {
        const exit = once(server, 'exit');
        server.kill();
        await exit;
      }
    })(),
  ]);
  for (const result of cleanup) {
    if (result.status === 'rejected') {
      console.error('Gallery process cleanup failed:', result.reason.message);
      process.exitCode = 1;
    }
  }
  try {
    if (databaseStarted) await exec('pg_ctl', ['-D', data, '-m', 'immediate', '-w', 'stop'], { env, timeout: 30_000 });
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
