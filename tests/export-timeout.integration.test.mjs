import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { call, company, entry, person, pool, project } from './support/fixtures.mjs';

const exportRoute = await import('../app/api/exports/route.ts');

// This locks the whole tasks table, so it runs alone: a long backup test beside it can hold that table past the limit.
test('PostgreSQL ends an export transaction when a batch runs past the remaining snapshot budget', { timeout: 10_000 }, async (t) => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const { id: projectId } = await project(companyId, [admin.id]);
  await entry(admin, projectId, '2026-01-01', 60);

  // Keep the JavaScript timer on real time so only the database can stop this batch.
  let snapshotClock = 0;
  t.mock.method(performance, 'now', () => snapshotClock);
  const response = await call(exportRoute.GET, admin, '/api/exports?kind=entries&from=2026-01-01&to=2026-01-01', { method: 'GET' });
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const blocker = await pool.connect();
  try {
    const { rows: [{ pid: blockerPid }] } = await blocker.query('SELECT pg_backend_pid() AS pid');
    await blocker.query('BEGIN');
    // The batch joins tasks. Authorization and the count query have already finished.
    await blocker.query('LOCK TABLE tasks IN ACCESS EXCLUSIVE MODE');
    snapshotClock = 58_000;
    const outcome = reader.read().then(() => null, (error) => error);

    let exportPid;
    for (let i = 0; i < 50 && !exportPid; i++) {
      const { rows } = await pool.query('SELECT pid FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid)) AND query LIKE \'%"time_entries"%\'', [blockerPid]);
      exportPid = rows[0]?.pid;
      if (!exportPid) await delay(20);
    }
    assert.ok(exportPid, 'the export batch reached PostgreSQL and was waiting on the fixture lock');
    const error = await Promise.race([outcome, delay(4000, null, { ref: false })]);
    assert.equal(error?.cause?.code, '57014', 'PostgreSQL must cancel the export statement while the fixture lock is held');
    const { rows: [session] } = await pool.query('SELECT xact_start FROM pg_stat_activity WHERE pid = $1', [exportPid]);
    assert.equal(session?.xact_start ?? null, null, 'the server no longer holds the export transaction');
  } finally {
    try { await blocker.query('ROLLBACK'); } finally { blocker.release(); }
    await reader.cancel().catch(() => undefined);
  }
});
