import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.cwd();
const testFiles = ['tests/database.integration.test.mjs', 'tests/health.test.mjs', 'tests/permissions.integration.test.mjs', 'tests/time.test.mjs', 'tests/timer.integration.test.mjs', 'tests/timer.test.mjs'];
const env = { ...process.env };
let dataDir;
let started = false;
const port = env.TEST_DATABASE_URL ? null : 5433;

function run(command, args, options = {}) {
  return execFileSync(command, args, { cwd: root, env, stdio: 'inherit', ...options });
}

try {
  if (!env.TEST_DATABASE_URL) {
    const postgres = spawnSync('sh', ['-lc', 'command -v postgres'], { encoding: 'utf8' }).stdout.trim();
    if (!postgres) throw new Error('TEST_DATABASE_URL is not set and a local postgres executable was not found. Start .neander/compose.local.yaml or set TEST_DATABASE_URL.');
    dataDir = mkdtempSync(join(tmpdir(), 'tempo-postgres-'));
    run('initdb', ['-D', dataDir, '--no-locale', '--encoding=UTF8', '-A', 'trust', '-U', 'tempo'], { stdio: 'ignore' });
    run('pg_ctl', ['-D', dataDir, '-o', `-p ${port} -h 127.0.0.1`, '-w', 'start'], { stdio: 'ignore' });
    started = true;
    run('createdb', ['-h', '127.0.0.1', '-p', String(port), '-U', 'tempo', 'tempo_test'], { stdio: 'ignore' });
    env.TEST_DATABASE_URL = `postgres://tempo@127.0.0.1:${port}/tempo_test`;
  }
  env.DATABASE_URL = env.TEST_DATABASE_URL;
  run(process.execPath, ['scripts/migrate.mjs']);
  const result = spawnSync(process.execPath, ['--test', ...testFiles], { cwd: root, env, stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
} finally {
  if (started) spawnSync('pg_ctl', ['-D', dataDir, '-m', 'immediate', 'stop'], { cwd: root, stdio: 'ignore' });
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
}
