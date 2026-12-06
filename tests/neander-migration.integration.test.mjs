import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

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

test('managed email migration retains prior receipts and isolates legacy ambiguous sends', { timeout: 120_000 }, async () => {
  const name = 'tempo_old_mail_' + randomBytes(8).toString('hex');
  const before = mkdtempSync(join(tmpdir(), 'tempo-old-mail-'));
  const admin = new pg.Client({ connectionString });
  let created = false;
  let legacy;
  try {
    await admin.connect();
    await admin.query(`CREATE DATABASE "${name}"`);
    created = true;
    const url = new URL(connectionString);
    url.pathname = '/' + name;
    legacy = new pg.Client({ connectionString: url.toString() });
    await legacy.connect();
    const journal = JSON.parse(readFileSync('drizzle/meta/_journal.json', 'utf8'));
    const baseline = { ...journal, entries: journal.entries.filter((entry) => entry.idx <= 11) };
    mkdirSync(join(before, 'meta'));
    writeFileSync(join(before, 'meta/_journal.json'), JSON.stringify(baseline));
    for (const entry of baseline.entries) copyFileSync(`drizzle/${entry.tag}.sql`, join(before, entry.tag + '.sql'));
    await migrate(drizzle(legacy), { migrationsFolder: before });

    for (const [key, status, count, providerId] of [
      ['untouched', 'pending', 0, null],
      ['reset-by-admin', 'pending', 0, null],
      ['old-retry', 'retry', 1, null],
      ['old-uncertain', 'uncertain', 1, null],
      ['old-accepted', 'provider_accepted', 1, 'prior-provider-receipt'],
      ['never-configured', 'not_configured', 0, null],
    ]) {
      await legacy.query("INSERT INTO delivery_jobs (kind,event_key,payload,status,attempts,provider_id) VALUES ('invitation',$1,'original-sealed-payload',$2,$3,$4)", [key, status, count, providerId]);
    }
    await legacy.query(`INSERT INTO delivery_attempts (job_id,status,detail)
      SELECT id,'retry','original missing provider acknowledgement' FROM delivery_jobs WHERE event_key='reset-by-admin'`);
    for (let pass = 0; pass < 2; pass++) {
      const migration = spawnSync(process.execPath, ['.neander/migrate.mjs'], {
        env: { ...process.env, DATABASE_URL: url.toString() }, encoding: 'utf8', timeout: 45_000,
      });
      assert.equal(migration.status, 0, migration.stderr || migration.stdout || 'Migration runner failed');
    }

    const { rows } = await legacy.query('SELECT event_key,status,payload,managed_request,provider_id FROM delivery_jobs ORDER BY event_key');
    assert.deepEqual(rows.map(({ event_key, status }) => [event_key, status]), [
      ['never-configured', 'not_configured'], ['old-accepted', 'provider_accepted'], ['old-retry', 'uncertain'],
      ['old-uncertain', 'uncertain'], ['reset-by-admin', 'uncertain'], ['untouched', 'pending'],
    ]);
    assert.ok(rows.every((row) => row.payload === 'original-sealed-payload' && row.managed_request === null));
    assert.equal(rows.find((row) => row.event_key === 'old-accepted').provider_id, 'prior-provider-receipt');
    const history = await legacy.query('SELECT status,detail FROM delivery_attempts ORDER BY created_at,status');
    assert.equal(history.rows.length, 3);
    assert.deepEqual(history.rows[0], { status: 'retry', detail: 'original missing provider acknowledgement' });
    assert.ok(history.rows.slice(1).every(({ status }) => status === 'uncertain'));
  } finally {
    await legacy?.end();
    if (created) await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
    await admin.end();
    rmSync(before, { force: true, recursive: true });
  }
});
