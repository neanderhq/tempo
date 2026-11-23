import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { verifyPassword } from 'better-auth/crypto';
import { createSeedFixture } from '../scripts/seed-data.mjs';
import { seedInTransaction, validateSeed } from '../scripts/seed.mjs';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required; run pnpm test for an isolated database.');

test('seed inserts, verifies and retries without changes, isolates tenants and detects drift', async () => {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query('BEGIN');
    const fixture = createSeedFixture();
    await client.query('SAVEPOINT before_seed');
    await assert.rejects(seedInTransaction(client, { password: 'short' }), /TEMPO_SEED_PASSWORD/);
    const password = 'Synthetic-test-only-password';
    const created = await seedInTransaction(client, { password });
    assert.equal(created.result, 'created');
    assert.deepEqual(created.companies, fixture.reports);
    const credential = await client.query('SELECT password FROM account WHERE user_id = $1', [fixture.rows.user[0].id]);
    assert.notEqual(credential.rows[0].password, password);
    assert.equal(await verifyPassword({ hash: credential.rows[0].password, password }), true);
    assert.equal((await seedInTransaction(client)).result, 'validated_existing');
    assert.equal((await seedInTransaction(client, { checkOnly: true })).result, 'validated_existing');
    const totals = await client.query('SELECT company_id, count(*)::int AS count, sum(seconds)::bigint AS seconds, sum(CASE WHEN billable THEN seconds ELSE 0 END)::bigint AS billable FROM time_entries WHERE company_id = ANY($1::uuid[]) GROUP BY company_id', [fixture.reports.map((row) => row.companyId)]);
    for (const report of fixture.reports) {
      const actual = totals.rows.find((row) => row.company_id === report.companyId);
      assert.equal(actual.count, report.entries);
      assert.equal(Number(actual.seconds), report.totalSeconds);
      assert.equal(Number(actual.billable), report.billableSeconds);
    }
    await client.query('SAVEPOINT cross_company');
    await assert.rejects(client.query('UPDATE time_entries SET project_id = $1 WHERE id = $2', [fixture.rows.projects.find((row) => row.company_id === fixture.reports[1].companyId).id, fixture.rows.time_entries[0].id]), { code: '23503' });
    await client.query('ROLLBACK TO SAVEPOINT cross_company');
    // Exercise insertion under the upcoming key; no application migration is changed here.
    await client.query('ROLLBACK TO SAVEPOINT before_seed');
    await client.query('ALTER TABLE timesheet_revisions DROP CONSTRAINT timesheet_revisions_unique, ADD CONSTRAINT timesheet_revisions_unique UNIQUE(company_id, timesheet_id, revision, state)');
    assert.equal((await seedInTransaction(client, { password })).result, 'created');
    await validateSeed(client, fixture);
    await client.query('UPDATE time_entries SET seconds = seconds + 1 WHERE id = $1', [fixture.rows.time_entries[0].id]);
    await assert.rejects(seedInTransaction(client), /time_entries differs/);
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
});

test('seed collision never adopts existing companies and a failed attempt can roll back', async () => {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query("INSERT INTO companies (name, timezone, week_start) VALUES ('Harbor Labs', 'UTC', 1)");
    await assert.rejects(seedInTransaction(client, { password: 'Synthetic-test-only-password' }), /collision/);
    const result = await client.query("SELECT count(*)::int AS count FROM companies WHERE name = 'Northwind Studio'");
    assert.equal(result.rows[0].count, 0);
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
});
