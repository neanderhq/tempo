import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { after, mock, test } from 'node:test';

if (!process.env.TEST_DATABASE_URL) throw new Error('TEST_DATABASE_URL is required; run pnpm test for an isolated database.');
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

// Resolve the app's bundler-style imports when executing real route handlers in Node.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') return nextResolve('next/server.js', context);
    if (specifier.startsWith('.') && context.parentURL?.includes('/app/')) {
      for (const suffix of ['.ts', '/index.ts']) {
        const url = new URL(specifier + suffix, context.parentURL);
        if (existsSync(url)) return nextResolve(url.href, context);
      }
    }
    return nextResolve(specifier, context);
  },
});

const { auth } = await import('../app/lib/auth.ts');
const { getDatabase } = await import('../app/db/index.ts');
const { POST } = await import('../app/api/timesheets/route.ts');
const { GET: exportApproved } = await import('../app/api/exports/route.ts');
const { pool } = getDatabase();
// Authentication adapter validation is outside D1; keep session lookup isolated.
// Membership authorization and all route/database behavior remain real.
const sessions = new Map();
mock.method(auth.api, 'getSession', async ({ headers }) => {
  const user = sessions.get(headers.get('cookie'));
  return user ? { user } : null;
});
after(async () => { mock.restoreAll(); await pool.end(); });
const origin = 'http://localhost:3000';

async function account(name) {
  const user = { id: randomUUID(), name, email: `${randomUUID()}@tempo.test` };
  await pool.query('INSERT INTO "user" (id, name, email) VALUES ($1,$2,$3)', [user.id, user.name, user.email]);
  const cookie = `d1-session=${user.id}`;
  sessions.set(cookie, user);
  return { user, cookie };
}

function expectedCsv(rows) {
  return '\uFEFF' + rows.map((row) => row.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(',')).join('\r\n') + '\r\n';
}

for (const resubmitAction of ['submit', 'resubmit']) {
  test(`real timesheet routes submit, return, ${resubmitAction} and approve; approved CSV matches the saved snapshot`, async () => {
    const users = [];
    let companyId;
    try {
      const person = await account('D1 Person'); users.push(person.user.id);
      const reviewer = await account('D1 Reviewer'); users.push(reviewer.user.id);
      companyId = (await pool.query("INSERT INTO companies (name, timezone, week_start) VALUES ('D1 Lifecycle', 'UTC', 1) RETURNING id")).rows[0].id;
      const managerId = (await pool.query("INSERT INTO members (company_id, user_id, role) VALUES ($1, $2, 'manager') RETURNING id", [companyId, reviewer.user.id])).rows[0].id;
      const memberId = (await pool.query("INSERT INTO members (company_id, user_id, role, manager_id) VALUES ($1, $2, 'member', $3) RETURNING id", [companyId, person.user.id, managerId])).rows[0].id;
      const clientId = (await pool.query("INSERT INTO clients (company_id, name) VALUES ($1, 'D1 Client') RETURNING id", [companyId])).rows[0].id;
      const projectId = (await pool.query("INSERT INTO projects (company_id, client_id, name, code, billable_default) VALUES ($1, $2, 'D1 Project', 'D1', true) RETURNING id", [companyId, clientId])).rows[0].id;
      const taskId = (await pool.query("INSERT INTO tasks (company_id, project_id, name, billable) VALUES ($1, $2, 'D1 Task', true) RETURNING id", [companyId, projectId])).rows[0].id;
      await pool.query('INSERT INTO project_members (company_id, project_id, member_id) VALUES ($1, $2, $3)', [companyId, projectId, memberId]);
      const entries = [];
      for (const [date, seconds, billable, notes] of [['2026-11-16', 3601, true, 'Client work'], ['2026-11-17', 1799, false, 'Internal, "review"']]) {
        const entry = (await pool.query('INSERT INTO time_entries (company_id, member_id, project_id, task_id, work_date, seconds, billable, notes, created_by, source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$2,\'manual\') RETURNING id', [companyId, memberId, projectId, taskId, date, seconds, billable, notes])).rows[0];
        entries.push({ id: entry.id, workDate: date, projectId, project: 'D1 Project', client: 'D1 Client', taskId, task: 'D1 Task', billable, seconds, notes });
      }
      const totals = { totalSeconds: 5400, billableSeconds: 3601 };
      const snapshot = { weekStartDate: '2026-11-16', entries, totals };
      const sha256 = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
      let version = 1;
      function postAction(action, actor, extra = {}) {
        return POST(new Request(`${origin}/api/timesheets`, {
          method: 'POST', headers: { cookie: actor.cookie, 'x-company-id': companyId, 'content-type': 'application/json' },
          body: JSON.stringify({ action, memberId, weekStartDate: '2026-11-16', expectedVersion: version, ...extra }),
        }));
      }
      async function assertReviewerCannotSubmit(action) {
        const tables = ['timesheets', 'timesheet_revisions', 'audit_events'];
        const readRows = () => Promise.all(tables.map(async (table) =>
          (await pool.query(`SELECT * FROM ${table} WHERE company_id=$1 ORDER BY id`, [companyId])).rows));
        const before = await readRows();
        const response = await postAction(action, reviewer);
        assert.equal(response.status, 403, await response.text());
        assert.deepEqual(await readRows(), before);
      }
      async function transition(action, actor, state, revision, extra = {}) {
        const response = await postAction(action, actor, extra);
        assert.equal(response.status, 200, await response.clone().text());
        const sheet = await response.json();
        assert.equal(sheet.state, state);
        assert.equal(sheet.revision, revision);
        assert.equal(sheet.submittedRevision, revision);
        assert.equal(sheet.version, ++version);
        return sheet;
      }
      await assertReviewerCannotSubmit('submit');
      const submitted = await transition('submit', person, 'submitted', 1);
      const exportRequest = () => new Request(`${origin}/api/exports?kind=approved`, { headers: { cookie: reviewer.cookie, 'x-company-id': companyId } });
      const beforeApproval = await exportApproved(exportRequest());
      assert.equal(beforeApproval.status, 200);
      assert.equal(beforeApproval.headers.get('x-tempo-total'), '0');
      // The export streams from an open read-only snapshot; reading it to the end releases the connection.
      assert.equal(new TextDecoder('utf-8', { ignoreBOM: true }).decode(await beforeApproval.arrayBuffer()), expectedCsv([
        ['timesheet_id', 'person', 'email', 'week_start', 'revision', 'sha256', 'snapshot', 'total_seconds', 'billable_seconds'],
        ['TOTAL', '', '', '', '', '', '', 0, 0],
      ]));
      await transition('return', reviewer, 'changes_requested', 1, { comment: 'Please confirm allocation.' });
      await assertReviewerCannotSubmit(resubmitAction);
      await transition(resubmitAction, person, 'submitted', 2);
      const approved = await transition('approve', reviewer, 'approved', 2);
      assert.equal(approved.id, submitted.id);
      assert.equal(approved.reviewerId, managerId);
      const history = (await pool.query('SELECT revision, state, snapshot, totals, sha256, actor_id, comment FROM timesheet_revisions WHERE company_id=$1 AND timesheet_id=$2 ORDER BY revision, created_at', [companyId, approved.id])).rows;
      assert.deepEqual(history.map(({ revision, state, actor_id, comment }) => [revision, state, actor_id, comment]), [
        [1, 'submitted', memberId, 'submitted'],
        [1, 'changes_requested', managerId, 'Please confirm allocation.'],
        [2, 'submitted', memberId, resubmitAction === 'resubmit' ? 'resubmitted' : 'submitted'],
        [2, 'approved', managerId, 'approved'],
      ]);
      for (const record of history) {
        assert.deepEqual(record.snapshot, snapshot);
        assert.deepEqual(record.totals, totals);
        assert.equal(record.sha256, sha256);
      }
      // The new key still rejects a duplicate state for the same revision.
      await assert.rejects(pool.query('INSERT INTO timesheet_revisions (company_id, timesheet_id, revision, state, snapshot, totals, sha256) SELECT company_id, timesheet_id, revision, state, snapshot, totals, sha256 FROM timesheet_revisions WHERE company_id=$1 AND state=\'approved\'', [companyId]), { code: '23505', constraint: 'timesheet_revisions_unique' });
      const exported = await exportApproved(exportRequest());
      assert.equal(exported.status, 200);
      assert.equal(exported.headers.get('content-type'), 'text/csv; charset=utf-8');
      assert.equal(exported.headers.get('content-disposition'), 'attachment; filename="tempo-approved-timesheets.csv"');
      assert.equal(exported.headers.get('x-tempo-total'), '1');
      // Decode without stripping the BOM and compare every CSV field, including escaped JSON.
      const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await exported.arrayBuffer());
      assert.equal(text, expectedCsv([
        ['timesheet_id', 'person', 'email', 'week_start', 'revision', 'sha256', 'snapshot', 'total_seconds', 'billable_seconds'],
        [approved.id, person.user.name, person.user.email, '2026-11-16', 2, sha256, JSON.stringify(history[3].snapshot), 5400, 3601],
        ['TOTAL', '', '', '', '', '', '', 5400, 3601],
      ]));
    } finally {
      if (companyId) {
        for (const table of ['delivery_attempts', 'delivery_jobs', 'audit_events', 'timesheet_revisions', 'timesheets', 'time_entries', 'project_members', 'tasks', 'projects', 'clients', 'members']) {
          await pool.query(`DELETE FROM ${table} WHERE company_id=$1`, [companyId]);
        }
        await pool.query('DELETE FROM companies WHERE id=$1', [companyId]);
      }
      if (users.length) await pool.query('DELETE FROM "user" WHERE id=ANY($1::text[])', [users]);
    }
  });
}
