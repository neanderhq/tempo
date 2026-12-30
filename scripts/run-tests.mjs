import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { startAuthEmulator } from './identity-fixture.mjs';
import { freePort } from './test-server.mjs';

const root = process.cwd();
const testFiles = ['tests/auth-secret.test.mjs', 'tests/backup.integration.test.mjs', 'tests/client-api.test.mjs', 'tests/contract.integration.test.mjs', 'tests/database.integration.test.mjs', 'tests/defects.integration.test.mjs', 'tests/email.test.mjs', 'tests/health.test.mjs', 'tests/migrations.test.mjs', 'tests/neander-migration.integration.test.mjs', 'tests/next-page.test.mjs', 'tests/permissions.integration.test.mjs', 'tests/publisher.test.mjs', 'tests/record-time.integration.test.mjs', 'tests/screens.integration.test.mjs', 'tests/seed.test.mjs', 'tests/seed.integration.test.mjs', 'tests/steps-that-stop-people.integration.test.mjs', 'tests/tenant-password-enrollment.test.mjs', 'tests/time.test.mjs', 'tests/timesheet.test.mjs', 'tests/timesheet.integration.test.mjs', 'tests/timer.integration.test.mjs', 'tests/timer.test.mjs', 'tests/zone.test.mjs'];
// Initialization requires an empty database; setup and jobs also inspect global company state.
// Run these suites one by one after all parallel fixtures have been cleaned up.
const serialFiles = ['tests/template-seed.integration.test.mjs', 'tests/setup.integration.test.mjs', 'tests/jobs.integration.test.mjs', 'tests/everyday-work.integration.test.mjs', 'tests/export-timeout.integration.test.mjs'];
// Direct route fixtures use localhost:3000, independently of the template image's generated runtime origin.
const env = { ...process.env, LC_ALL: 'C', LANG: 'C', APP_ORIGIN: 'http://localhost:3000', BETTER_AUTH_URL: 'http://localhost:3000' };
// The private template verifier supplies its owned PostgreSQL service through this standard variable.
env.TEST_DATABASE_URL ||= env.NEANDER_TEMPLATE_TEST_DATABASE_URL;
// Tests use a throwaway auth secret generated per run; production requires a real one (see app/lib/auth-secret.ts).
env.BETTER_AUTH_SECRET ||= randomBytes(32).toString('hex');
// Throwaway per-run scheduler secret so POST /api/jobs/tick is exercised.
env.JOB_TICK_SECRET ||= randomBytes(32).toString('hex');
let identity;
let dataDir;
let started = false;
const port = env.TEST_DATABASE_URL ? null : await freePort();

function run(command, args, options = {}) {
  return execFileSync(command, args, { cwd: root, env, stdio: 'inherit', ...options });
}

try {
  identity = await startAuthEmulator();
  Object.assign(env, identity.environment);
  if (!env.TEST_DATABASE_URL) {
    const postgres = spawnSync('sh', ['-lc', 'command -v postgres'], { encoding: 'utf8' }).stdout.trim();
    if (!postgres) throw new Error('TEST_DATABASE_URL is not set and a local postgres executable was not found. Start .neander/compose.local.yaml or set TEST_DATABASE_URL.');
    dataDir = mkdtempSync(join(tmpdir(), 'tempo-postgres-'));
    run('initdb', ['-D', dataDir, '--no-locale', '--encoding=UTF8', '-A', 'trust', '-U', 'tempo'], { stdio: 'ignore' });
    const startupLog = join(dataDir, 'postgres-startup.log');
    const startup = spawnSync('pg_ctl', ['-D', dataDir, '-o', `-p ${port} -h 127.0.0.1 -c max_wal_size=96MB`, '-l', startupLog, '-w', 'start'], { cwd: root, env, encoding: 'utf8' });
    if (startup.error || startup.status !== 0) {
      const log = existsSync(startupLog) ? readFileSync(startupLog, 'utf8') : '(PostgreSQL did not create a startup log.)';
      throw new Error(`PostgreSQL test server failed to start.\npg_ctl stderr:\n${startup.stderr ?? ''}\npg_ctl stdout:\n${startup.stdout ?? ''}\nPostgreSQL startup log:\n${log}`);
    }
    started = true;
    run('createdb', ['-h', '127.0.0.1', '-p', String(port), '-U', 'tempo', 'tempo_test'], { stdio: 'ignore' });
    env.TEST_DATABASE_URL = `postgres://tempo@127.0.0.1:${port}/tempo_test`;
  }
  env.DATABASE_URL = env.TEST_DATABASE_URL;
  run(process.execPath, ['.neander/migrate.mjs']);
  const result = spawnSync(process.execPath, ['--import', './tests/support/resolve-app.mjs', '--test', ...testFiles], { cwd: root, env, stdio: 'inherit' });
  if (result.status !== 0) process.exitCode = result.status ?? 1;
  for (const file of serialFiles) {
    const serial = spawnSync(process.execPath, ['--import', './tests/support/resolve-app.mjs', '--test', '--test-concurrency=1', file], { cwd: root, env, stdio: 'inherit' });
    if (serial.status !== 0) process.exitCode = serial.status ?? 1;
  }
} finally {
  await identity?.close();
  if (started) spawnSync('pg_ctl', ['-D', dataDir, '-m', 'immediate', 'stop'], { cwd: root, stdio: 'ignore' });
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
}
