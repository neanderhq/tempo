import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';

const connectionString = process.env.TEST_DATABASE_URL;

test('database constraints isolate related companies and prevent two running timers', { skip: !connectionString }, async () => {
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
