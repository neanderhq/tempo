import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { arch, cpus, release, tmpdir, totalmem, type } from 'node:os';
import { join } from 'node:path';
import { mock } from 'node:test';
import { performance } from 'node:perf_hooks';
import { requireLocalSeedDatabase } from './seed.mjs';
import { FIRST_WEEK } from './seed-data.mjs';

// Benchmarks the real route handlers in-process against the 200-person synthetic seed (scripts/seed-data.mjs).
// Like scripts/run-tests.mjs it starts a throwaway PostgreSQL cluster unless TEST_DATABASE_URL names a loopback database.
const root = process.cwd();
const env = { ...process.env, LC_ALL: 'C', LANG: 'C' };
const WARMUP = 2;
const RUNS = 10;
const LAST_DATE = '2026-11-22';
const LAST_WEEK = '2026-11-16';
let dataDir;
let started = false;
let pool;
const port = env.TEST_DATABASE_URL ? null : 5434;

function run(command, args, options = {}) {
  return execFileSync(command, args, { cwd: root, env, stdio: 'inherit', ...options });
}

function percentile(sorted, p) {
  // Nearest-rank: with 10 runs, p95 is the slowest run.
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];
}

const round = (value) => Math.round(value * 10) / 10;

try {
  if (!env.TEST_DATABASE_URL) {
    const postgres = spawnSync('sh', ['-lc', 'command -v postgres'], { encoding: 'utf8' }).stdout.trim();
    if (!postgres) throw new Error('TEST_DATABASE_URL is not set and a local postgres executable was not found. Start .neander/compose.local.yaml or set TEST_DATABASE_URL.');
    dataDir = mkdtempSync(join(tmpdir(), 'tempo-perf-postgres-'));
    run('initdb', ['-D', dataDir, '--no-locale', '--encoding=UTF8', '-A', 'trust', '-U', 'tempo'], { stdio: 'ignore' });
    const startupLog = join(dataDir, 'postgres-startup.log');
    const startup = spawnSync('pg_ctl', ['-D', dataDir, '-o', `-p ${port} -h 127.0.0.1`, '-l', startupLog, '-w', 'start'], { cwd: root, env, encoding: 'utf8' });
    if (startup.error || startup.status !== 0) {
      const log = existsSync(startupLog) ? readFileSync(startupLog, 'utf8') : '(PostgreSQL did not create a startup log.)';
      throw new Error(`PostgreSQL perf server failed to start.\npg_ctl stderr:\n${startup.stderr ?? ''}\npg_ctl stdout:\n${startup.stdout ?? ''}\nPostgreSQL startup log:\n${log}`);
    }
    started = true;
    run('createdb', ['-h', '127.0.0.1', '-p', String(port), '-U', 'tempo', 'tempo_perf'], { stdio: 'ignore' });
    env.TEST_DATABASE_URL = `postgres://tempo@127.0.0.1:${port}/tempo_perf`;
  }
  requireLocalSeedDatabase(env.TEST_DATABASE_URL, env.NODE_ENV);
  env.DATABASE_URL = env.TEST_DATABASE_URL;
  env.BETTER_AUTH_SECRET ||= randomBytes(32).toString('hex');
  env.TEMPO_SEED_PASSWORD = randomBytes(24).toString('hex');
  run(process.execPath, ['.neander/migrate.mjs']);
  run(process.execPath, ['scripts/seed.mjs'], { stdio: ['ignore', 'ignore', 'inherit'] });

  // The app modules read these at import time, and resolve-app.mjs must be registered before they load.
  process.env.DATABASE_URL = env.DATABASE_URL;
  process.env.BETTER_AUTH_SECRET = env.BETTER_AUTH_SECRET;
  await import('../tests/support/resolve-app.mjs');
  const { auth } = await import('../app/lib/auth.ts');
  const { getDatabase } = await import('../app/db/index.ts');
  ({ pool } = getDatabase());
  // A freshly bulk-loaded database has no planner statistics until autovacuum runs (about a minute later); without them
  // the entries export picks a plan ~20x slower. Gather them now so every scenario measures a steady-state database.
  await pool.query('ANALYZE');
  const timesheetRoute = await import('../app/api/timesheets/route.ts');
  const reviewRoute = await import('../app/api/review/route.ts');
  const reportRoute = await import('../app/api/reports/route.ts');
  const exportRoute = await import('../app/api/exports/route.ts');
  const importRoute = await import('../app/api/imports/route.ts');

  // Fixture sessions as in tests/support/fixtures.mjs: only the session lookup is replaced.
  const sessions = new Map();
  mock.method(auth.api, 'getSession', async (context) => {
    const user = sessions.get(context.headers.get('cookie') ?? '');
    return user ? { user } : null;
  });
  const actorFor = async (email) => {
    const { rows: [row] } = await pool.query('SELECT u.id AS user_id, u.name, u.email, m.id AS member_id, m.company_id, m.team_id FROM "user" u JOIN members m ON m.user_id = u.id WHERE u.email = $1', [email]);
    if (!row) throw new Error(`Seeded person ${email} not found.`);
    const cookie = `perf-session=${row.user_id}`;
    sessions.set(cookie, { id: row.user_id, name: row.name, email: row.email });
    return { email, cookie, companyId: row.company_id, memberId: row.member_id, teamId: row.team_id };
  };
  const admin = await actorFor('admin@northwind.test');
  const manager = await actorFor('manager-001@northwind.test');
  const member = await actorFor('member-001@northwind.test');
  const companyId = admin.companyId;

  const call = async (handler, actor, path, { method = 'GET', body } = {}) => {
    const response = await handler(new Request(`http://localhost:3000${path}`, {
      method,
      headers: { cookie: actor.cookie, 'x-company-id': actor.companyId, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
    // Timing includes reading the whole body, so streamed exports are measured end to end.
    const text = await response.text();
    if (response.status !== 200) throw new Error(`${method} ${path} returned ${response.status}: ${text.slice(0, 300)}`);
    return text;
  };

  const results = [];
  const measure = async (name, actor, request, size) => {
    let last;
    for (let index = 0; index < WARMUP; index += 1) last = await request();
    const samples = [];
    for (let index = 0; index < RUNS; index += 1) {
      const start = performance.now();
      last = await request();
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    const result = { name, actor: actor.email, size: size(last), medianMs: round((samples[4] + samples[5]) / 2), p95Ms: round(percentile(samples, 0.95)), minMs: round(samples[0]), maxMs: round(samples.at(-1)) };
    results.push(result);
    console.error(`  ${name} (${actor.email}): median ${result.medianMs} ms`);
    return last;
  };

  // Filter targets: member-001, who reports to manager-001, and that person's team, first project and its client.
  const { rows: [target] } = await pool.query('SELECT pm.project_id, p.name AS project_name, p.client_id FROM project_members pm JOIN projects p ON p.id = pm.project_id WHERE pm.member_id = $1 ORDER BY p.name LIMIT 1', [member.memberId]);
  const range = `from=${FIRST_WEEK}&to=${LAST_DATE}`;
  console.error('Measuring route handlers...');

  await measure('Weekly timesheet GET', member, () => call(timesheetRoute.GET, member, `/api/timesheets?weekStartDate=${LAST_WEEK}`), (text) => `${JSON.parse(text).snapshot.entries.length} entries`);

  const pageSize = 25;
  for (const reviewer of [manager, admin]) {
    for (const state of ['missing', 'submitted', 'changes_requested', 'approved']) {
      const queue = (query) => () => call(reviewRoute.GET, reviewer, `/api/review?state=${state}&pageSize=${pageSize}&${query}`);
      const items = (text) => { const body = JSON.parse(text); return `${body.items.length} of ${body.total}`; };
      const first = JSON.parse(await measure(`Review ${state}: page 1`, reviewer, queue(`${range}&page=1`), items));
      const lastPage = Math.max(2, Math.ceil(first.total / pageSize));
      await measure(`Review ${state}: page ${lastPage}`, reviewer, queue(`${range}&page=${lastPage}`), items);
      await measure(`Review ${state}: person filter`, reviewer, queue(`${range}&memberId=${member.memberId}`), items);
      await measure(`Review ${state}: team filter`, reviewer, queue(`${range}&teamId=${member.teamId}`), items);
      await measure(`Review ${state}: project filter`, reviewer, queue(`${range}&projectId=${target.project_id}`), items);
      await measure(`Review ${state}: client filter`, reviewer, queue(`${range}&clientId=${target.client_id}`), items);
      await measure(`Review ${state}: date range (2 weeks)`, reviewer, queue('from=2026-10-26&to=2026-11-08'), items);
    }
  }

  for (const reader of [manager, admin]) {
    await measure('Reports GET (full range)', reader, () => call(reportRoute.GET, reader, `/api/reports?${range}`), (text) => `${JSON.parse(text).totals.seconds} s total`);
  }

  const csvRows = (text) => text.split('\r\n').filter(Boolean).length - 2;
  const exportRows = {};
  await measure('Entries CSV export (full range)', admin, () => call(exportRoute.GET, admin, `/api/exports?kind=entries&${range}`), (text) => `${exportRows.entries = csvRows(text)} rows`);
  // Approved snapshots hold quoted JSON with no line breaks, so CRLF still separates rows.
  await measure('Approved CSV export', admin, () => call(exportRoute.GET, admin, '/api/exports?kind=approved'), (text) => `${exportRows.approved = csvRows(text)} rows`);

  // 1,000 valid rows: seeded people on their own projects inside the seeded range, with notes no seeded entry uses.
  const { rows: people } = await pool.query("SELECT u.email, p.name AS project FROM members m JOIN \"user\" u ON u.id = m.user_id JOIN project_members pm ON pm.member_id = m.id JOIN projects p ON p.id = pm.project_id WHERE m.company_id = $1 AND m.role = 'member' ORDER BY u.email, p.name", [companyId]);
  const lines = ['email,date,project,seconds,notes'];
  for (let index = 0; index < 1000; index += 1) {
    const pick = people[index % people.length];
    const date = new Date(`${FIRST_WEEK}T00:00:00Z`); date.setUTCDate(date.getUTCDate() + (index % 56));
    lines.push(`${pick.email},${date.toISOString().slice(0, 10)},${pick.project},${900 + (index % 8) * 300},Perf import ${index + 1}`);
  }
  const csv = `${lines.join('\n')}\n`;
  await measure('Time import dry-run (1,000 rows)', admin, () => call(importRoute.POST, admin, '/api/imports', { method: 'POST', body: { kind: 'time', dryRun: true, idempotencyKey: randomUUID(), csv } }), (text) => {
    const body = JSON.parse(text);
    if (body.preview.length !== 1000 || body.errors.length) throw new Error(`Import dry-run expected 1,000 valid rows: ${JSON.stringify(body.errors.slice(0, 3))}`);
    return `${body.preview.length} rows, ${body.errors.length} errors`;
  });

  const scalar = async (query, values = []) => (await pool.query(query, values)).rows[0].n;
  const dataset = {
    companies: await scalar('SELECT count(*)::int AS n FROM companies'),
    people: await scalar('SELECT count(*)::int AS n FROM members'),
    northwindPeople: await scalar('SELECT count(*)::int AS n FROM members WHERE company_id = $1', [companyId]),
    projects: await scalar('SELECT count(*)::int AS n FROM projects'),
    timeEntries: await scalar('SELECT count(*)::int AS n FROM time_entries WHERE deleted_at IS NULL'),
    timesheets: await scalar('SELECT count(*)::int AS n FROM timesheets'),
    seededRange: `${FIRST_WEEK} to ${LAST_DATE}`,
    entriesExportRows: exportRows.entries,
    approvedExportRows: exportRows.approved,
  };
  const machine = {
    node: process.version,
    os: `${type()} ${release()} ${arch()}`,
    cpu: `${cpus()[0]?.model ?? 'unknown'} (${cpus().length} cores)`,
    memoryGb: round(totalmem() / 1024 ** 3),
    postgres: (await pool.query('SHOW server_version')).rows[0].server_version,
  };

  const output = [
    '## Tempo performance (200-person seed)',
    '',
    `Generated ${new Date().toISOString()} · ${WARMUP} warm-up + ${RUNS} timed runs per scenario · route handlers called in-process (no HTTP or browser) · p95 is nearest-rank, so with ${RUNS} runs it is the slowest run.`,
    '',
    `**Machine:** Node ${machine.node} · ${machine.os} · ${machine.cpu} · ${machine.memoryGb} GB RAM · PostgreSQL ${machine.postgres}`,
    '',
    `**Dataset:** ${dataset.companies} companies · ${dataset.people} people (${dataset.northwindPeople} in Northwind Studio) · ${dataset.projects} projects · ${dataset.timeEntries} time entries · ${dataset.timesheets} timesheets · ${dataset.seededRange} · entries export ${dataset.entriesExportRows} rows · approved export ${dataset.approvedExportRows} rows`,
    '',
    '| Scenario | As | Result | Median ms | p95 ms |',
    '| --- | --- | --- | ---: | ---: |',
    ...results.map((result) => `| ${result.name} | ${result.actor} | ${result.size} | ${result.medianMs} | ${result.p95Ms} |`),
  ].join('\n');
  console.log(output);
  writeFileSync(join(root, 'perf-results.json'), `${JSON.stringify({ generatedAt: new Date().toISOString(), warmupRuns: WARMUP, timedRuns: RUNS, machine, dataset, results }, null, 2)}\n`);
  console.error('\nWrote perf-results.json');
} catch (error) {
  console.error(error.stack ?? error.message);
  process.exitCode = 1;
} finally {
  mock.restoreAll();
  await pool?.end().catch(() => {});
  if (started) spawnSync('pg_ctl', ['-D', dataDir, '-m', 'immediate', 'stop'], { cwd: root, stdio: 'ignore' });
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
}
