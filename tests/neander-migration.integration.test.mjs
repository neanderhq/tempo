import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import pg from 'pg';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required; run pnpm test for an isolated database.');

test('Neander migration runner creates the complete schema in an empty database', { timeout: 120_000 }, async () => {
  const databaseName = `tempo_migration_${randomBytes(8).toString('hex')}`;
  const admin = new pg.Client({ connectionString });
  let databaseCreated = false;
  try {
    await admin.connect();
    await admin.query(`CREATE DATABASE "${databaseName}"`);
    databaseCreated = true;

    const databaseUrl = new URL(connectionString);
    databaseUrl.pathname = `/${databaseName}`;
    const migration = spawnSync(process.execPath, ['.neander/migrate.mjs'], {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: databaseUrl.toString() },
      encoding: 'utf8',
      timeout: 90_000,
    });
    assert.equal(migration.status, 0, migration.stderr || migration.stdout || 'Migration runner failed');

    const fresh = new pg.Client({ connectionString: databaseUrl.toString() });
    await fresh.connect();
    try {
      const expectedTables = Object.keys(JSON.parse(readFileSync('drizzle/meta/0010_snapshot.json', 'utf8')).tables)
        .map((table) => table.slice('public.'.length)).sort();
      const actualTables = await fresh.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename");
      assert.deepEqual(actualTables.rows.map((row) => row.tablename), expectedTables);

      const journal = JSON.parse(readFileSync('drizzle/meta/_journal.json', 'utf8'));
      const applied = await fresh.query('SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations');
      assert.equal(applied.rows[0].count, journal.entries.length);
    } finally {
      await fresh.end();
    }
  } finally {
    if (databaseCreated) await admin.query(`DROP DATABASE "${databaseName}" WITH (FORCE)`);
    await admin.end();
  }
});
