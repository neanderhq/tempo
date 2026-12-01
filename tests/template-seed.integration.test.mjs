import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from 'pg';
import { verifyPassword } from 'better-auth/crypto';
import { seedTemplate, templateFixture } from '../scripts/seed-template.mjs';
test('template initializes fictional roles and preserves edits and credential hashes on retry', async () => {
  const client = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  await client.connect();
  try {
    await client.query('BEGIN');
    const password = 'template-test-only-generated-password';
    assert.equal(await seedTemplate(client, password), 'initialized');
    const fixture = templateFixture();
    const people = (await client.query('SELECT id,email FROM "user" WHERE id=ANY($1::text[])', [fixture.rows.user.map(row => row.id)])).rows;
    assert.equal(people.length, 6); assert.ok(people.every(person => person.email.endsWith('@tempo.test')));
    const credential = (await client.query('SELECT password FROM account WHERE user_id=$1', [people[0].id])).rows[0].password;
    assert.equal(await verifyPassword({ hash: credential, password }), true);
    await client.query("UPDATE companies SET name='Edited company' WHERE id=$1", [fixture.reports[0].companyId]);
    await client.query("UPDATE projects SET name='Edited project' WHERE id=$1", [fixture.rows.projects[0].id]);
    assert.equal(await seedTemplate(client, 'a-different-password-must-not-replace-the-existing-one'), 'already_initialized');
    assert.equal((await client.query('SELECT name FROM companies WHERE id=$1', [fixture.reports[0].companyId])).rows[0].name, 'Edited company');
    assert.equal((await client.query('SELECT name FROM projects WHERE id=$1', [fixture.rows.projects[0].id])).rows[0].name, 'Edited project');
    assert.equal((await client.query('SELECT password FROM account WHERE user_id=$1', [people[0].id])).rows[0].password, credential);
  } finally { await client.query('ROLLBACK'); await client.end(); }
});
