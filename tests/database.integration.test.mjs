import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error('TEST_DATABASE_URL is required; run pnpm test to provision an isolated database.');

test('database constraints isolate related companies and prevent two running timers', async () => {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query('BEGIN');
    const company = await client.query("INSERT INTO companies (name, timezone, week_start) VALUES ('Test A', 'UTC', 1), ('Test B', 'UTC', 1) RETURNING id");
    const [companyA, companyB] = company.rows.map((row) => row.id);
    const member = await client.query("INSERT INTO members (company_id, user_id, role) VALUES ($1, 'test-user', 'member') RETURNING id", [companyA]);
    const clientRow = await client.query("INSERT INTO clients (company_id, name) VALUES ($1, 'Client') RETURNING id", [companyA]);
    const project = await client.query("INSERT INTO projects (company_id, client_id, name, code, billable_default) VALUES ($1, $2, 'Project', 'P', true) RETURNING id", [companyA, clientRow.rows[0].id]);
    const values = [companyA, member.rows[0].id, project.rows[0].id];
    await client.query("INSERT INTO timers (company_id, member_id, project_id, started_at, client_request_id) VALUES ($1, $2, $3, now(), 'one')", values);
    await client.query('SAVEPOINT constraint_test');
    await assert.rejects(client.query("INSERT INTO timers (company_id, member_id, project_id, started_at, client_request_id) VALUES ($1, $2, $3, now(), 'two')", values), { code: '23505', constraint: 'timers_one_running_per_member' });
    await client.query('ROLLBACK TO SAVEPOINT constraint_test');
    await assert.rejects(client.query("INSERT INTO project_members (company_id, member_id, project_id) VALUES ($1, $2, $3)", [companyB, member.rows[0].id, project.rows[0].id]), { code: '23503' });
    await client.query('ROLLBACK TO SAVEPOINT constraint_test');
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
});

test('import rows require a batch in their company and retain row and request uniqueness', async () => {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query('BEGIN');
    const companies = await client.query("INSERT INTO companies (name, timezone, week_start) VALUES ('Import A', 'UTC', 1), ('Import B', 'UTC', 1) RETURNING id");
    const [companyA, companyB] = companies.rows.map((row) => row.id);
    const batch = await client.query("INSERT INTO import_batches (company_id, kind, file_sha256, idempotency_key) VALUES ($1, 'people', 'test-sha256', 'request-1') RETURNING id", [companyA]);
    const batchId = batch.rows[0].id;
    await client.query("INSERT INTO import_rows (company_id, batch_id, row_number, data, row_hash) VALUES ($1, $2, 1, '{}', 'row-1')", [companyA, batchId]);
    await client.query('SAVEPOINT import_constraint_test');
    await assert.rejects(client.query("INSERT INTO import_rows (company_id, batch_id, row_number, data, row_hash) VALUES ($1, $2, 2, '{}', 'cross-company')", [companyB, batchId]), { code: '23503', constraint: 'import_rows_batch_company_fk' });
    await client.query('ROLLBACK TO SAVEPOINT import_constraint_test');
    await assert.rejects(client.query("INSERT INTO import_rows (company_id, batch_id, row_number, data, row_hash) VALUES ($1, gen_random_uuid(), 2, '{}', 'missing-batch')", [companyA]), { code: '23503', constraint: 'import_rows_batch_company_fk' });
    await client.query('ROLLBACK TO SAVEPOINT import_constraint_test');
    await assert.rejects(client.query("INSERT INTO import_rows (company_id, batch_id, row_number, data, row_hash) VALUES ($1, $2, 1, '{}', 'duplicate-row')", [companyA, batchId]), { code: '23505', constraint: 'import_rows_batch_row_unique' });
    await client.query('ROLLBACK TO SAVEPOINT import_constraint_test');
    await assert.rejects(client.query("INSERT INTO import_batches (company_id, kind, file_sha256, idempotency_key) VALUES ($1, 'people', 'test-sha256', 'request-1')", [companyA]), { code: '23505', constraint: 'import_batches_company_idempotency_unique' });
    await client.query('ROLLBACK TO SAVEPOINT import_constraint_test');
    await client.query("INSERT INTO import_batches (company_id, kind, file_sha256, idempotency_key) VALUES ($1, 'people', 'test-sha256', 'request-1')", [companyB]);
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
});
