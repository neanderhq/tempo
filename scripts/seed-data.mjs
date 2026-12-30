import { createHash } from 'node:crypto';

export const SEED_VERSION = 'tempo-synthetic-v1';
export const FIRST_WEEK = '2026-09-28';
export const REOPEN_REASON = 'Two hours belong to another project. Please correct them and submit again.';

export function seedId(key) {
  const digest = createHash('sha256').update(`${SEED_VERSION}:${key}`).digest('hex');
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}

function dateAfter(date, days) {
  const result = new Date(`${date}T00:00:00Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

// The sample company: older weeks are approved, last week is in review, and this week has the days that are over.
const lastWeek = ['submitted', 'submitted', 'changes_requested', 'approved', 'draft', 'submitted'];
const templateState = (person, week) => week < 3 ? 'approved' : week === 3 ? lastWeek[person] : 'draft';
const templateDays = [
  [[0, 5400, 'Kickoff call with the client'], [1, 7200, 'Page layout for the home page'], [0, 9000, 'First design draft'], [2, 3600, 'Team meeting'], [1, 3600, 'Feedback round']],
  [[1, 10800, 'Built the product pages'], [0, 7200, 'Icon set'], [2, 1800, 'Planning'], [1, 9000, 'Fixed layout on phones']],
  [[0, 12600, 'Design review and changes'], [1, 9000, 'Prepared the launch'], [2, 2700, 'One-on-one'], [1, 4500, 'Answered client questions']],
  [[1, 14400, 'Checkout and forms'], [0, 5400, 'Photo selection'], [2, 3600, 'Workshop preparation'], [0, 5400, 'Style guide']],
  [[1, 9000, 'Testing with three customers'], [2, 5400, 'Weekly wrap-up'], [0, 9900, 'Changes after the test'], [1, 2700, 'Handover notes']],
];

export function createSeedFixture({ template = false, firstWeek = FIRST_WEEK, today = '9999-12-31' } = {}) {
  const weeks = template ? 5 : 8;
  const rows = Object.fromEntries(['companies', 'user', 'account', 'members', 'teams', 'clients', 'projects', 'tasks', 'project_members', 'time_entries', 'timesheets', 'timesheet_revisions', 'audit_events'].map((table) => [table, []]));
  const reports = [];
  let reopened;
  for (const config of template ? [
    { key: 'tempo', name: 'Northstar Studio', people: 6, managers: 1, teams: 2, clients: 2, projects: 4 },
  ] : [
    { key: 'northwind', name: 'Northwind Studio', people: 200, managers: 12, teams: 8, clients: 25, projects: 60 },
    { key: 'harbor', name: 'Harbor Labs', people: 4, managers: 1, teams: 1, clients: 2, projects: 3 },
  ]) {
    const id = (key) => seedId(`${config.key}:${key}`);
    const projectName = index => template ? ['Website refresh', 'Brand launch', 'Mobile experience', 'Studio operations'][index] : `Project ${String(index + 1).padStart(3, '0')}`;
    const clientName = index => template ? ['Pine & Co', 'Harbor Market'][index] : `Client ${String(index + 1).padStart(3, '0')}`;
    const companyId = id('company');
    const adminId = id('member:0');
    const stamp = `${firstWeek}T08:00:00.000Z`;
    rows.companies.push({ id: companyId, name: config.name, timezone: 'Europe/Rome', week_start: 1, cutoff_lock_date: null, reminder_submit_weekday: 5, reminder_submit_hour: 17, reminder_review_weekday: 1, reminder_review_hour: 9, fallback_approver_id: adminId });
    for (let person = 0; person < config.people; person++) {
      const role = person === 0 ? 'admin' : person <= config.managers ? 'manager' : 'member';
      const label = role === 'admin' ? 'admin' : `${role}-${String(role === 'manager' ? person : person - config.managers).padStart(3, '0')}`;
      const userId = id(`user:${person}`);
      const memberId = id(`member:${person}`);
      rows.user.push({ id: userId, name: template ? ['Avery Chen', 'Maya Singh', 'Jordan Lee', 'Sam Rivera', 'Alex Morgan', 'Noor Patel'][person] : `${config.name} ${label}`, email: `${label}@${config.key}.test`, email_verified: true, image: null, created_at: stamp, updated_at: stamp });
      rows.account.push({ id: id(`account:${person}`), account_id: userId, provider_id: 'credential', user_id: userId, created_at: stamp, updated_at: stamp });
      rows.members.push({ id: memberId, company_id: companyId, user_id: userId, role, manager_id: role === 'admin' ? null : role === 'manager' ? adminId : id(`member:${1 + (person - config.managers - 1) % config.managers}`), team_id: id(`team:${person % config.teams}`), timezone: null, active: true, invited_at: stamp, deactivated_at: null });
      const projectIndexes = Array.from({ length: 3 }, (_, offset) => (person * 3 + offset) % config.projects);
      for (const projectIndex of projectIndexes) rows.project_members.push({ company_id: companyId, project_id: id(`project:${projectIndex}`), member_id: memberId });
      for (let week = 0; week < weeks; week++) {
        const weekStartDate = dateAfter(firstWeek, week * 7);
        const timesheetId = id(`sheet:${person}:${week}`);
        const isReopened = config.key === 'northwind' && person === 13 && week === 6;
        const state = isReopened ? 'approved' : role === 'admin' && !template ? 'draft' : template ? templateState(person, week) : ['draft', 'submitted', 'changes_requested', 'approved'][(person - 1 + week) % 4];
        const reviewerId = role !== 'member' ? adminId : id(`member:${1 + (person - config.managers - 1) % config.managers}`);
        const entries = [];
        for (let day = 0; day < 5; day++) {
          const plan = template ? templateDays[(day + week + person * 2) % 5] : [0, 2, 1, 2, 0].map((task, slot) => [task, [3600, 5400, 7200, 5400, 7200][slot], null]);
          if (template && dateAfter(weekStartDate, day) >= today) continue;
          for (let slot = 0; slot < plan.length; slot++) {
            const projectIndex = projectIndexes[(week + day + slot) % 3];
            const taskIndex = plan[slot][0];
            const workDate = dateAfter(weekStartDate, day);
            const entry = { id: id(`entry:${person}:${week}:${day}:${slot}`), company_id: companyId, member_id: memberId, project_id: id(`project:${projectIndex}`), task_id: id(`task:${projectIndex}:${taskIndex}`), work_date: workDate, seconds: plan[slot][1], started_at: null, ended_at: null, notes: template ? plan[slot][2] : `Synthetic work ${day + 1}.${slot + 1}`, billable: taskIndex !== 2, source: 'manual', timer_id: null, version: 1, created_by: memberId, updated_at: `${workDate}T17:00:00.000Z`, deleted_at: null };
            rows.time_entries.push(entry);
            entries.push({ id: entry.id, workDate, projectId: entry.project_id, project: projectName(projectIndex), client: clientName(projectIndex % config.clients), taskId: entry.task_id, task: ['Design', 'Delivery', 'Internal'][taskIndex], billable: entry.billable, seconds: entry.seconds, notes: entry.notes });
          }
        }
        entries.sort((left, right) => left.workDate.localeCompare(right.workDate) || left.id.localeCompare(right.id));
        const totals = { totalSeconds: entries.reduce((sum, entry) => sum + entry.seconds, 0), billableSeconds: entries.reduce((sum, entry) => sum + (entry.billable ? entry.seconds : 0), 0) };
        const snapshot = { weekStartDate, entries, totals };
        const sha256 = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
        const submittedAt = `${dateAfter(weekStartDate, 4)}T18:00:00.000Z`;
        const reviewedAt = `${dateAfter(weekStartDate, 5)}T10:00:00.000Z`;
        const reopenedAt = `${dateAfter(weekStartDate, 6)}T10:00:00.000Z`;
        const history = state === 'draft' && !isReopened ? [] : [{ state: 'submitted', action: 'submit', actor: memberId, comment: template ? null : 'submitted', at: submittedAt }];
        if (state === 'changes_requested') history.push({ state, action: 'return', actor: reviewerId, comment: template ? 'Tuesday is all on one project. Was part of it internal? Please check.' : 'Please check which project these hours belong to.', at: reviewedAt });
        if (state === 'approved' || isReopened) history.push({ state: 'approved', action: 'approve', actor: reviewerId, comment: template ? null : 'approved', at: reviewedAt });
        if (isReopened) history.push({ state: 'draft', action: 'reopen', actor: adminId, comment: REOPEN_REASON, at: reopenedAt });
        for (const [index, event] of history.entries()) {
          const revision = index + 1;
          rows.timesheet_revisions.push({ id: id(`revision:${person}:${week}:${revision}`), company_id: companyId, timesheet_id: timesheetId, revision, state: event.state, snapshot, totals, sha256, actor_id: event.actor, comment: event.comment, created_at: event.at });
          rows.audit_events.push({ id: id(`audit:${person}:${week}:${revision}`), company_id: companyId, actor_id: event.actor, action: event.action, subject: timesheetId, details: { revision, weekStartDate, ...(event.action === 'reopen' ? { reason: event.comment } : { comment: event.comment }), ...(event.action === 'approve' && event.actor === memberId ? { ownWeek: true } : {}) }, created_at: event.at });
        }
        rows.timesheets.push({ id: timesheetId, company_id: companyId, member_id: memberId, week_start_date: weekStartDate, state: isReopened ? 'draft' : state, revision: Math.max(1, history.length), submitted_at: state === 'draft' || isReopened ? null : submittedAt, submitted_revision: state === 'draft' || isReopened ? null : 1, reviewer_id: ['approved', 'changes_requested'].includes(state) && !isReopened ? reviewerId : null, reviewed_at: ['approved', 'changes_requested'].includes(state) && !isReopened ? reviewedAt : null, version: history.length + 1 });
        if (isReopened) reopened = { companyId, timesheetId, memberId, adminId, weekStartDate, reason: REOPEN_REASON };
      }
    }
    for (let team = 0; team < config.teams; team++) rows.teams.push({ id: id(`team:${team}`), company_id: companyId, name: template ? ['Design', 'Development'][team] : `Team ${team + 1}`, manager_id: id(`member:${1 + team % config.managers}`) });
    for (let client = 0; client < config.clients; client++) rows.clients.push({ id: id(`client:${client}`), company_id: companyId, name: clientName(client), archived_at: null });
    for (let project = 0; project < config.projects; project++) {
      rows.projects.push({ id: id(`project:${project}`), company_id: companyId, client_id: id(`client:${project % config.clients}`), name: projectName(project), code: template ? ['WEB', 'BRAND', 'APP', 'STUDIO'][project] : `${config.key.toUpperCase()}-${String(project + 1).padStart(3, '0')}`, billable_default: true, archived_at: null });
      for (const [task, name] of ['Design', 'Delivery', 'Internal'].entries()) rows.tasks.push({ id: id(`task:${project}:${task}`), company_id: companyId, project_id: id(`project:${project}`), name, billable: task !== 2, archived_at: null });
    }
    rows.audit_events.push({ id: id('manifest'), company_id: companyId, actor_id: adminId, action: SEED_VERSION, subject: companyId, details: { synthetic: true, firstWeek, weeks }, created_at: stamp });
    const scoped = (table) => rows[table].filter((row) => row.company_id === companyId);
    const entries = scoped('time_entries');
    const sheets = scoped('timesheets');
    const approved = sheets.filter((row) => row.state === 'approved');
    const approvedWeeks = new Set(approved.map((row) => row.member_id + row.week_start_date));
    const weekOf = (date) => dateAfter(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
    reports.push({ company: config.name, companyId, people: config.people, roles: { admin: 1, manager: config.managers, member: config.people - config.managers - 1 }, teams: config.teams, clients: config.clients, projects: config.projects, tasks: scoped('tasks').length, projectMemberships: scoped('project_members').length, weeks, firstWeek, lastDate: dateAfter(firstWeek, weeks * 7 - 1), entries: entries.length, totalSeconds: entries.reduce((total, entry) => total + entry.seconds, 0), billableSeconds: entries.reduce((total, entry) => total + (entry.billable ? entry.seconds : 0), 0), timesheets: sheets.length, states: Object.fromEntries(['draft', 'submitted', 'changes_requested', 'approved'].map((state) => [state, sheets.filter((row) => row.state === state).length])), approvedSeconds: entries.filter((entry) => approvedWeeks.has(entry.member_id + weekOf(entry.work_date))).reduce((total, entry) => total + entry.seconds, 0), approvedBillableSeconds: entries.filter((entry) => entry.billable && approvedWeeks.has(entry.member_id + weekOf(entry.work_date))).reduce((total, entry) => total + entry.seconds, 0), revisions: scoped('timesheet_revisions').length, auditEvents: scoped('audit_events').length, reopened: config.key === 'northwind' ? 1 : 0 });
  }
  return { rows, reports, reopened };
}
