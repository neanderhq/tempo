import assert from 'node:assert/strict';
import { test } from 'node:test';
import { call, company, entry, expectStatus, origin, person, pool, project, trackCompany } from './support/fixtures.mjs';

// Backup and isolated restore against the real test database: admin-only access, a manifest that catches
// tampering, a restore into a new company that leaves the source untouched, and audit rows for each step.
const backupRoute = await import('../app/api/backups/route.ts');
const companyRoute = await import('../app/api/company/route.ts');
const invitationRoute = await import('../app/api/invitations/route.ts');
const membersRoute = await import('../app/api/members/route.ts');
const timesheetRoute = await import('../app/api/timesheets/route.ts');
const { backupTables, tableSha256 } = await import('../app/lib/backup.ts');

const create = (actor, headers) => call(backupRoute.POST, actor, '/api/backups', { body: { action: 'create' }, headers });
const restore = (actor, backup) => call(backupRoute.POST, actor, '/api/backups', { body: { backup } });
// Other test files create companies in parallel, so count only copies of this test's company.
const copies = async () => Number((await pool.query("SELECT count(*) FROM companies WHERE name LIKE 'Backup source (restored%'")).rows[0].count);

async function snapshot(companyId) {
  const tables = {};
  for (const { table } of backupTables) {
    const column = table === 'companies' ? 'id' : 'company_id';
    tables[table] = (await pool.query(`SELECT to_jsonb(t) AS row FROM ${table} t WHERE ${column}=$1 ORDER BY to_jsonb(t)::text`, [companyId])).rows.map((item) => item.row);
  }
  return tables;
}

test('every company table and every reference between company rows is covered by the backup', async () => {
  const listed = backupTables.map((spec) => spec.table);
  const { rows } = await pool.query("SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND column_name='company_id' ORDER BY table_name");
  assert.deepEqual(rows.map((row) => row.table_name), listed.filter((table) => table !== 'companies').sort(), 'a table with company_id is missing from backupTables in app/lib/backup.ts');

  const { rows: keys } = await pool.query(`
    SELECT c.conrelid::regclass::text AS "table", c.confrelid::regclass::text AS target,
      array(SELECT a.attname FROM unnest(c.conkey) k JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k)::text[] AS columns
    FROM pg_constraint c WHERE c.contype='f' AND c.connamespace='public'::regnamespace`);
  const found = keys.filter((key) => listed.includes(key.table) && key.target !== 'companies')
    .flatMap((key) => key.columns.filter((column) => column !== 'company_id' && !(key.table === 'companies' && column === 'id')).map((column) => `${key.table}.${column} -> ${key.target}`));
  const declared = backupTables.flatMap(({ table, refs = {} }) => Object.entries(refs).map(([column, target]) => `${table}.${column} -> ${target}`));
  assert.deepEqual([...new Set(found)].sort(), declared.sort(), 'a foreign key between company rows is missing from backupTables refs');
});

test('an admin backup restores into a new company with every row and total, and the source stays unchanged', async () => {
  const companyId = await company({ name: 'Backup source' });
  const admin = await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const teamId = (await pool.query('INSERT INTO teams (company_id, name, manager_id) VALUES ($1, $2, $3) RETURNING id', [companyId, 'Delivery', manager.id])).rows[0].id;
  const member = await person(companyId, 'member', { managerId: manager.id, teamId });
  await pool.query('UPDATE companies SET fallback_approver_id=$2 WHERE id=$1', [companyId, manager.id]);
  const alpha = await project(companyId, [member.id, manager.id], { clientName: 'Acme' });
  const beta = await project(companyId, [member.id, manager.id], { clientName: 'Globex' });
  const taskId = (await pool.query("INSERT INTO tasks (company_id, project_id, name, billable) VALUES ($1, $2, 'Design', true) RETURNING id", [companyId, alpha.id])).rows[0].id;
  const timerId = (await pool.query("INSERT INTO timers (company_id, member_id, project_id, task_id, started_at, stopped_at, client_request_id, stop_request_id) VALUES ($1,$2,$3,$4,'2026-10-06T09:00Z','2026-10-06T10:00Z','start-1','stop-1') RETURNING id", [companyId, member.id, alpha.id, taskId])).rows[0].id;
  await pool.query("INSERT INTO time_entries (company_id, member_id, project_id, task_id, timer_id, work_date, seconds, billable, created_by, source) VALUES ($1,$2,$3,$4,$5,'2026-10-06',3600,true,$2,'timer')", [companyId, member.id, alpha.id, taskId, timerId]);
  await entry(member, alpha.id, '2026-10-07', 1800, { billable: false });
  const deleted = await entry(member, alpha.id, '2026-10-07', 900);
  await pool.query('UPDATE time_entries SET deleted_at=now() WHERE id=$1', [deleted]);
  await entry(member, beta.id, '2026-10-08', 5400);
  await entry(manager, beta.id, '2026-10-08', 7200);
  const week = '2026-10-05';
  const submitted = await expectStatus(await call(timesheetRoute.POST, member, '/api/timesheets', { body: { action: 'submit', weekStartDate: week } }), 200);
  await expectStatus(await call(timesheetRoute.POST, manager, '/api/timesheets', { body: { action: 'approve', memberId: member.id, weekStartDate: week, expectedVersion: submitted.version } }), 200);
  await pool.query(`INSERT INTO company_invitations (company_id, email, role, manager_id, team_id, token_hash, expires_at, mailbox_only)
    VALUES ($1, 'legacy@tempo.test', 'member', $2, $3, $4, now() + interval '7 days', false),
           ($1, 'new@tempo.test', 'member', $2, $3, $5, now() + interval '7 days', true)`,
    [companyId, manager.id, teamId, `legacy-${companyId}`, `hash-${companyId}`]);
  const batchId = (await pool.query("INSERT INTO import_batches (company_id, kind, file_sha256, idempotency_key, dry_run) VALUES ($1, 'time', 'abc', 'import-1', true) RETURNING id", [companyId])).rows[0].id;
  await pool.query("INSERT INTO import_rows (company_id, batch_id, row_number, data, row_hash) VALUES ($1, $2, 1, '{\"hours\":2}', 'row-1')", [companyId, batchId]);
  const jobId = (await pool.query("INSERT INTO delivery_jobs (company_id, kind, event_key, status, payload) VALUES ($1, 'reminder', $2, 'pending', 'sealed') RETURNING id", [companyId, `event-${companyId}`])).rows[0].id;
  await pool.query("INSERT INTO delivery_attempts (company_id, job_id, status, detail) VALUES ($1, $2, 'retry', 'timeout')", [companyId, jobId]);
  for (const status of ['queued', 'uncertain', 'failed']) {
    await pool.query("INSERT INTO delivery_jobs (company_id,kind,event_key,status,payload,managed_request) VALUES ($1,'invitation',$2,$3,'sealed','sealed-managed-request')", [companyId, `managed-${status}-${companyId}`, status]);
  }


  // Only admins can back up or restore.
  for (const actor of [manager, member]) {
    assert.equal(await expectStatus(await create(actor, { origin }), 403), 'Your role does not allow this. Ask an admin.');
    assert.equal(await expectStatus(await restore(actor, {}), 403), 'Your role does not allow this. Ask an admin.');
  }

  await expectStatus(await call(backupRoute.GET, admin, '/api/backups', { method: 'GET' }), 405);
  await expectStatus(await create(admin, { origin: 'https://other.example.test' }), 403);
  await expectStatus(await create(admin), 403);
  const response = await create(admin, { origin });
  assert.match(response.headers.get('content-disposition'), /^attachment; filename="tempo-backup-\d{4}-\d{2}-\d{2}\.json"$/);
  const backup = await expectStatus(response, 200);
  assert.deepEqual(backup.manifest.map((item) => item.table), backupTables.map((spec) => spec.table));
  for (const item of backup.manifest) {
    assert.equal(item.count, backup.tables[item.table].length, item.table);
    assert.match(item.sha256, /^[0-9a-f]{64}$/);
  }
  const counts = Object.fromEntries(backup.manifest.map((item) => [item.table, item.count]));
  assert.equal(counts.companies, 1);
  assert.equal(counts.members, 3);
  assert.equal(counts.time_entries, 5);
  assert.ok(counts.timesheet_revisions >= 2 && counts.audit_events >= 2, 'submit and approve leave revisions and audit rows');
  for (const table of ['teams', 'tasks', 'timers', 'company_invitations', 'import_batches', 'import_rows', 'delivery_jobs', 'delivery_attempts']) assert.ok(counts[table] >= 1, table);
  const before = await snapshot(companyId);
  assert.equal(before.backups.length, 1);

  // Tampering is refused before anything is written: a changed row, a changed count, a dropped table.
    const changedRow = structuredClone(backup);
  changedRow.tables.time_entries[0].seconds += 60;
  const rejected = await expectStatus(await restore(admin, changedRow), 400);
  assert.match(rejected.error, /changed or damaged: time_entries/);
  assert.deepEqual(rejected.sha256.filter((check) => !check.ok).map((check) => check.table), ['time_entries']);
  const changedCount = structuredClone(backup);
  changedCount.manifest.find((item) => item.table === 'projects').count += 1;
  assert.match((await expectStatus(await restore(admin, changedCount), 400)).error, /projects/);
  const dropped = structuredClone(backup);
  delete dropped.tables.timers;
  assert.match((await expectStatus(await restore(admin, dropped), 400)).error, /missing: timers/);
  assert.equal(await copies(), 0, 'a rejected backup creates no company');

  // An older backup can omit the column, and a present privacy flag survives restore.
  const restoreFile = structuredClone(backup);
  const invitations = restoreFile.tables.company_invitations;
  delete invitations.find((row) => row.email === 'legacy@tempo.test').mailbox_only;
  restoreFile.manifest.find((item) => item.table === 'company_invitations').sha256 = tableSha256(invitations);
  const report = await expectStatus(await restore(admin, restoreFile), 201);
  trackCompany(report.restoredCompanyId);
  assert.equal(report.ok, true);
  assert.equal(report.isolated, true);
  assert.equal(report.sourceCompanyId, companyId);
  assert.notEqual(report.restoredCompanyId, companyId);
  assert.ok(report.sha256.every((check) => check.ok && check.expected === check.actual));
  assert.deepEqual(report.tables.map((item) => [item.table, item.restored]), backup.manifest.map((item) => [item.table, item.count]));
  const totals = Object.fromEntries(report.projects.map((item) => [item.projectId, item]));
  assert.deepEqual(totals[alpha.id].backup, { entries: 2, seconds: 5400, minutes: 90, billableSeconds: 3600 });
  assert.deepEqual(totals[beta.id].backup, { entries: 2, seconds: 12600, minutes: 210, billableSeconds: 12600 });
  for (const item of report.projects) assert.deepEqual(item.restored, item.backup);
  assert.equal(totals[alpha.id].restoredProjectId, report.idMap[alpha.id]);

  // The source company is exactly as it was, apart from the audit trail of this backup and restore.
  const after = await snapshot(companyId);
  for (const { table } of backupTables) if (!['audit_events', 'backups'].includes(table)) assert.deepEqual(after[table], before[table], table);
  const beforeAudit = new Set(before.audit_events.map((row) => row.id));
  assert.deepEqual(after.audit_events.filter((row) => !beforeAudit.has(row.id)).map((row) => row.action).sort(), ['backup_restore_rejected', 'backup_restore_rejected', 'backup_restore_rejected', 'backup_restored']);
  const exported = before.audit_events.filter((row) => row.action === 'backup_exported');
  assert.equal(exported.length, 1);
  assert.equal(exported[0].actor_id, admin.id);
  assert.equal(exported[0].details.manifestSha256, before.backups[0].sha256);
  const restoredAudit = after.audit_events.find((row) => row.action === 'backup_restored');
  assert.equal(restoredAudit.details.restoredCompanyId, report.restoredCompanyId);

  // The copy is a separate company: new ids everywhere, references inside the copy, nobody emailed from it.
  const copy = await snapshot(report.restoredCompanyId);
  assert.deepEqual(Object.fromEntries(copy.company_invitations.map(row => [row.email, row.mailbox_only])), {
    'legacy@tempo.test': false,
    'new@tempo.test': true,
  });
  const sourceIds = new Set(Object.values(before).flat().map((row) => row.id).filter(Boolean));
  for (const { table, refs = {} } of backupTables) {
    const copyIds = copy[table].map((row) => row.id).filter(Boolean);
    for (const row of copy[table]) {
      assert.ok(!sourceIds.has(row.id), `${table} reuses a source id`);
      if (table !== 'companies') assert.equal(row.company_id, report.restoredCompanyId, table);
      for (const [column, target] of Object.entries(refs)) {
        if (row[column] == null) continue;
        assert.ok(copy[target].some((item) => item.id === row[column]), `${table}.${column} points outside the copy`);
      }
    }
    assert.equal(new Set(copyIds).size, copyIds.length, `${table} ids are unique`);
  }
  assert.equal(copy.companies[0].fallback_approver_id, report.idMap[manager.id]);
  assert.equal(copy.members.find((row) => row.id === report.idMap[member.id]).manager_id, report.idMap[manager.id]);
  assert.equal(copy.members.find((row) => row.id === report.idMap[member.id]).team_id, report.idMap[teamId]);
  assert.deepEqual(copy.members.filter((row) => row.active).map((row) => [row.user_id, row.role]), [[admin.userId, 'admin']]);
  assert.ok(copy.delivery_jobs.length && copy.delivery_jobs.every((row) => row.status === 'cancelled' || !['pending', 'retry', 'processing'].includes(row.status)));
  assert.equal(copy.delivery_jobs.find((row) => row.event_key.startsWith(`event-${companyId}`)).status, 'cancelled');
  for (const [original, expected] of [['queued', 'cancelled'], ['uncertain', 'uncertain'], ['failed', 'cancelled']]) {
    const restored = copy.delivery_jobs.find((row) => row.event_key.startsWith(`managed-${original}-`));
    assert.equal(restored.status, expected);
    assert.equal(restored.managed_request, null);
  }
  assert.deepEqual(copy.audit_events.filter((row) => row.action === 'backup_restored').map((row) => row.actor_id), [report.idMap[admin.id]]);
});

test('a restored mailbox-only invitation stays hidden from its manager after admin replacement until acceptance', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  const manager = await person(companyId, 'manager');
  const recipient = await person(await company(), 'member');
  const path = '/api/invitations';
  const list = async (actor) => expectStatus(await call(invitationRoute.GET, actor, path, { method: 'GET' }), 200);

  await expectStatus(await call(invitationRoute.POST, manager, path, { body: { email: recipient.email } }), 202);
  const backup = await expectStatus(await create(admin, { origin }), 200);
  const report = await expectStatus(await restore(admin, backup), 201);
  trackCompany(report.restoredCompanyId);
  const restoredAdmin = { ...admin, companyId: report.restoredCompanyId };
  const restoredManager = { ...manager, companyId: report.restoredCompanyId, id: report.idMap[manager.id] };
  await expectStatus(await call(membersRoute.PATCH, restoredAdmin, '/api/members', {
    method: 'PATCH', body: { id: restoredManager.id, active: true },
  }), 200);

  const [previous] = await list(restoredAdmin);
  assert.equal(previous.email, recipient.email);
  assert.equal(previous.canReplace, true);
  assert.deepEqual(await list(restoredManager), []);

  const { invitation, token, acceptPath } = await expectStatus(await call(invitationRoute.POST, restoredAdmin, path, {
    body: { action: 'replace', invitationId: previous.id },
  }), 201);
  assert.notEqual(invitation.id, previous.id);
  assert.equal(invitation.email, recipient.email);
  assert.equal(invitation.managerId, restoredManager.id);
  assert.equal(invitation.status, 'pending');
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(acceptPath, `/invite/${token}`);
  assert.deepEqual(await list(restoredManager), []);

  const { member } = await expectStatus(await call(invitationRoute.POST, recipient, path, {
    body: { action: 'accept', token },
  }), 201);
  assert.equal(member.companyId, report.restoredCompanyId);
  const visible = await list(restoredManager);
  assert.deepEqual(visible.map(({ id, status }) => [id, status]), [[invitation.id, 'accepted']]);
});

test('a backup that is not a Neander Time Tracking backup is refused with 400', async () => {
  const companyId = await company();
  const admin = await person(companyId, 'admin');
  assert.match((await expectStatus(await restore(admin, { company: { name: 'x' } }), 400)).error, /not a Neander Time Tracking backup/);
  assert.match((await expectStatus(await restore(admin, undefined), 400)).error, /not a Neander Time Tracking backup/);
});

test('a backup with an unsupported company timezone creates no restored company', async () => {
  const name = 'Backup timezone fixture';
  const companyId = await company({ name, timezone: 'Invalid/Timezone' });
  const admin = await person(companyId, 'admin');
  const backup = await expectStatus(await create(admin, { origin }), 200);
  const rejected = await expectStatus(await restore(admin, backup), 400);
  assert.match(rejected.error, /invalid timezone/);
  assert.equal(rejected.sha256.length, backupTables.length);
  assert.ok(rejected.sha256.every(({ ok }) => ok));
  const { rowCount } = await pool.query('SELECT id FROM companies WHERE name LIKE $1', [`${name} (restored%`]);
  assert.equal(rowCount, 0);
});

test('a checksum-valid backup with an unsupported timesheet week creates no restored company', async () => {
  const name = 'Backup week fixture';
  const companyId = await company({ name });
  const admin = await person(companyId, 'admin');
  await pool.query('INSERT INTO timesheets (company_id, member_id, week_start_date) VALUES ($1, $2, $3)', [companyId, admin.id, '10000-01-03']);
  const backup = await expectStatus(await create(admin, { origin }), 200);
  const rejected = await expectStatus(await restore(admin, backup), 400);
  assert.match(rejected.error, /unsupported timesheet week date/);
  assert.equal(rejected.sha256.length, backupTables.length);
  assert.ok(rejected.sha256.every(({ ok }) => ok));
  const { rowCount } = await pool.query('SELECT id FROM companies WHERE name LIKE $1', [`${name} (restored%`]);
  assert.equal(rowCount, 0);
});

test('backup restore preserves draft weeks from before a weekday change', async () => {
  const companyId = await company({ weekStart: 1 });
  const admin = await person(companyId, 'admin');
  const week = '2026-11-30';
  await pool.query('INSERT INTO timesheets (company_id, member_id, week_start_date) VALUES ($1, $2, $3)', [companyId, admin.id, week]);
  await expectStatus(await call(companyRoute.PATCH, admin, '/api/company', { method: 'PATCH', body: { weekStart: 0 } }), 200);
  const backup = await expectStatus(await create(admin, { origin }), 200);
  const restored = await expectStatus(await restore(admin, backup), 201);
  trackCompany(restored.restoredCompanyId);
  const copy = await snapshot(restored.restoredCompanyId);
  assert.equal(copy.companies[0].week_start, 0);
  assert.equal(copy.timesheets[0].week_start_date, week);
  assert.equal(copy.timesheets[0].state, 'draft');
});

test('company settings reject a timezone array without changing the stored timezone', async () => {
  const timezone = 'America/New_York';
  const companyId = await company({ timezone });
  const admin = await person(companyId, 'admin');
  const response = await call(companyRoute.PATCH, admin, '/api/company', {
    method: 'PATCH',
    body: { timezone: ['UTC'] },
  });
  assert.equal(await expectStatus(response, 400), 'Choose a time zone from the list, for example Europe/Rome.');
  const { rows } = await pool.query('SELECT timezone FROM companies WHERE id=$1', [companyId]);
  assert.equal(rows[0].timezone, timezone);
});
