import { sql } from 'drizzle-orm';
import { boolean, check, date, foreignKey, index, integer, jsonb, pgEnum, pgTable, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import type { PgTableExtraConfigValue } from 'drizzle-orm/pg-core';

export const memberRole = pgEnum('member_role', ['admin', 'manager', 'member']);
export const entrySource = pgEnum('entry_source', ['manual', 'timer', 'import']);
export const invitationStatus = pgEnum('invitation_status', ['pending', 'accepted', 'revoked']);
export const timesheetState = pgEnum('timesheet_state', ['draft', 'submitted', 'changes_requested', 'approved']);
export const importKind = pgEnum('import_kind', ['people', 'projects', 'time']);

export const authUser = pgTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
});

export const authSession = pgTable('session', {
  id: text('id').primaryKey(),
  expiresAt: timestamp('expires_at').notNull(),
  token: text('token').notNull().unique(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at'),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  userId: text('user_id').notNull().references(() => authUser.id, { onDelete: 'cascade' }),
}, (table) => [index('session_userId_idx').on(table.userId)]);

export const authAccount = pgTable('account', {
  id: text('id').primaryKey(),
  accountId: text('account_id').notNull(),
  providerId: text('provider_id').notNull(),
  userId: text('user_id').notNull().references(() => authUser.id, { onDelete: 'cascade' }),
  accessToken: text('access_token'),
  refreshToken: text('refresh_token'),
  idToken: text('id_token'),
  accessTokenExpiresAt: timestamp('access_token_expires_at'),
  refreshTokenExpiresAt: timestamp('refresh_token_expires_at'),
  scope: text('scope'),
  password: text('password'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
}, (table) => [index('account_userId_idx').on(table.userId)]);

export const authVerification = pgTable('verification', {
  id: text('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamp('expires_at').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
}, (table) => [index('verification_identifier_idx').on(table.identifier)]);

export const companies = pgTable('companies', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  timezone: text('timezone').notNull(),
  weekStart: integer('week_start').notNull(),
  cutoffLockDate: date('cutoff_lock_date'),
  reminderSubmitWeekday: integer('reminder_submit_weekday').notNull().default(1),
  reminderSubmitHour: integer('reminder_submit_hour').notNull().default(17),
  reminderSubmitMinute: integer('reminder_submit_minute').notNull().default(0),
  reminderReviewWeekday: integer('reminder_review_weekday').notNull().default(1),
  reminderReviewHour: integer('reminder_review_hour').notNull().default(9),
  reminderReviewMinute: integer('reminder_review_minute').notNull().default(0),
  fallbackApproverId: uuid('fallback_approver_id'),
  // Reminder emails for the whole company. Off means nobody gets them.
  reminderSubmitEnabled: boolean('reminder_submit_enabled').notNull().default(true),
  reminderReviewEnabled: boolean('reminder_review_enabled').notNull().default(true),
}, (table): PgTableExtraConfigValue[] => [
  check('companies_week_start_check', sql`${table.weekStart} between 0 and 6`),
  check('companies_reminder_submit_weekday_check', sql`${table.reminderSubmitWeekday} between 0 and 6`),
  check('companies_reminder_review_weekday_check', sql`${table.reminderReviewWeekday} between 0 and 6`),
  check('companies_reminder_submit_hour_check', sql`${table.reminderSubmitHour} between 0 and 23`),
  check('companies_reminder_review_hour_check', sql`${table.reminderReviewHour} between 0 and 23`),
  check('companies_reminder_submit_minute_check', sql`${table.reminderSubmitMinute} between 0 and 59`),
  check('companies_reminder_review_minute_check', sql`${table.reminderReviewMinute} between 0 and 59`),
  foreignKey({ name: 'companies_fallback_approver_company_fk', columns: [table.id, table.fallbackApproverId], foreignColumns: [members.companyId, members.id] }),
]);

/** The company's logo, saved as a fresh small picture. Its address changes with it, because the address is its fingerprint. */
export const companyLogos = pgTable('company_logos', {
  companyId: uuid('company_id').primaryKey().references(() => companies.id),
  image: text('image').notNull(),
  sha256: text('sha256').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('company_logos_sha256_index').on(table.sha256)]);

export const members = pgTable('members', {
  id: uuid('id').defaultRandom().primaryKey(),
  companyId: uuid('company_id').notNull().references(() => companies.id),
  userId: text('user_id').notNull(),
  role: memberRole('role').notNull(),
  managerId: uuid('manager_id'),
  teamId: uuid('team_id'),
  timezone: text('timezone'),
  active: boolean('active').notNull().default(true),
  invitedAt: timestamp('invited_at', { withTimezone: true }),
  deactivatedAt: timestamp('deactivated_at', { withTimezone: true }),
  // Which emails this person wants. An email somebody turned off is not sent.
  notifyDue: boolean('notify_due').notNull().default(true),
  notifyReturned: boolean('notify_returned').notNull().default(true),
  notifyReview: boolean('notify_review').notNull().default(true),
}, (table): PgTableExtraConfigValue[] => [
  unique('members_company_id_id_unique').on(table.companyId, table.id),
  unique('members_company_user_unique').on(table.companyId, table.userId),
  foreignKey({ name: 'members_manager_company_fk', columns: [table.companyId, table.managerId], foreignColumns: [table.companyId, table.id] }),
  foreignKey({ name: 'members_team_company_fk', columns: [table.companyId, table.teamId], foreignColumns: [teams.companyId, teams.id] }),
]);

export const teams = pgTable('teams', {
  id: uuid('id').defaultRandom().primaryKey(),
  companyId: uuid('company_id').notNull().references(() => companies.id),
  name: text('name').notNull(),
  managerId: uuid('manager_id'),
}, (table): PgTableExtraConfigValue[] => [
  unique('teams_company_id_id_unique').on(table.companyId, table.id),
  foreignKey({ name: 'teams_manager_company_fk', columns: [table.companyId, table.managerId], foreignColumns: [members.companyId, members.id] }),
]);

export const clients = pgTable('clients', {
  id: uuid('id').defaultRandom().primaryKey(),
  companyId: uuid('company_id').notNull().references(() => companies.id),
  name: text('name').notNull(),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
}, (table) => [unique('clients_company_id_id_unique').on(table.companyId, table.id)]);

export const projects = pgTable('projects', {
  id: uuid('id').defaultRandom().primaryKey(),
  companyId: uuid('company_id').notNull().references(() => companies.id),
  clientId: uuid('client_id').notNull(),
  name: text('name').notNull(),
  code: text('code').notNull(),
  billableDefault: boolean('billable_default').notNull(),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
}, (table) => [
  unique('projects_company_id_id_unique').on(table.companyId, table.id),
  foreignKey({ name: 'projects_client_company_fk', columns: [table.companyId, table.clientId], foreignColumns: [clients.companyId, clients.id] }),
]);

export const tasks = pgTable('tasks', {
  id: uuid('id').defaultRandom().primaryKey(),
  companyId: uuid('company_id').notNull().references(() => companies.id),
  projectId: uuid('project_id'),
  name: text('name').notNull(),
  billable: boolean('billable').notNull(),
  archivedAt: timestamp('archived_at', { withTimezone: true }),
}, (table) => [
  unique('tasks_company_id_id_unique').on(table.companyId, table.id),
  foreignKey({ name: 'tasks_project_company_fk', columns: [table.companyId, table.projectId], foreignColumns: [projects.companyId, projects.id] }),
]);

export const projectMembers = pgTable('project_members', {
  companyId: uuid('company_id').notNull().references(() => companies.id),
  projectId: uuid('project_id').notNull(),
  memberId: uuid('member_id').notNull(),
}, (table) => [
  unique('project_members_unique').on(table.companyId, table.projectId, table.memberId),
  foreignKey({ name: 'project_members_project_company_fk', columns: [table.companyId, table.projectId], foreignColumns: [projects.companyId, projects.id] }),
  foreignKey({ name: 'project_members_member_company_fk', columns: [table.companyId, table.memberId], foreignColumns: [members.companyId, members.id] }),
]);

export const companyInvitations = pgTable('company_invitations', {
  id: uuid('id').defaultRandom().primaryKey(),
  companyId: uuid('company_id').notNull().references(() => companies.id),
  email: text('email').notNull(),
  role: memberRole('role').notNull(),
  managerId: uuid('manager_id'),
  teamId: uuid('team_id'),
  tokenHash: text('token_hash').notNull().unique(),
  mailboxOnly: boolean('mailbox_only').notNull().default(false),
  status: invitationStatus('status').notNull().default('pending'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table): PgTableExtraConfigValue[] => [
  uniqueIndex('company_invitations_company_email_pending').on(table.companyId, table.email).where(sql`${table.status} = 'pending'`),
  foreignKey({ name: 'company_invitations_manager_company_fk', columns: [table.companyId, table.managerId], foreignColumns: [members.companyId, members.id] }),
  foreignKey({ name: 'company_invitations_team_company_fk', columns: [table.companyId, table.teamId], foreignColumns: [teams.companyId, teams.id] }),
]);

export const timers = pgTable('timers', {
  id: uuid('id').defaultRandom().primaryKey(),
  companyId: uuid('company_id').notNull().references(() => companies.id),
  memberId: uuid('member_id').notNull(),
  // Empty while time was only recorded. Its project is added later, and a week with such time cannot be submitted.
  projectId: uuid('project_id'),
  taskId: uuid('task_id'),
  notes: text('notes').notNull().default(''),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  stoppedAt: timestamp('stopped_at', { withTimezone: true }),
  discardedAt: timestamp('discarded_at', { withTimezone: true }),
  clientRequestId: text('client_request_id').notNull(),
  stopRequestId: text('stop_request_id'),
}, (table) => [
  check('timers_without_project_check', sql`${table.projectId} is not null or ${table.taskId} is null`),
  unique('timers_company_id_id_unique').on(table.companyId, table.id),
  unique('timers_member_request_unique').on(table.companyId, table.memberId, table.clientRequestId),
  unique('timers_member_stop_request_unique').on(table.companyId, table.memberId, table.stopRequestId),
  uniqueIndex('timers_one_running_per_member').on(table.companyId, table.memberId).where(sql`${table.stoppedAt} is null`),
  foreignKey({ name: 'timers_member_company_fk', columns: [table.companyId, table.memberId], foreignColumns: [members.companyId, members.id] }),
  foreignKey({ name: 'timers_project_company_fk', columns: [table.companyId, table.projectId], foreignColumns: [projects.companyId, projects.id] }),
  foreignKey({ name: 'timers_task_company_fk', columns: [table.companyId, table.taskId], foreignColumns: [tasks.companyId, tasks.id] }),
]);

export const timeEntries = pgTable('time_entries', {
  id: uuid('id').defaultRandom().primaryKey(),
  companyId: uuid('company_id').notNull().references(() => companies.id),
  memberId: uuid('member_id').notNull(),
  // Empty while time was only recorded. Its project is added later, and a week with such time cannot be submitted.
  projectId: uuid('project_id'),
  taskId: uuid('task_id'),
  workDate: date('work_date').notNull(),
  seconds: integer('seconds').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  notes: text('notes').notNull().default(''),
  billable: boolean('billable').notNull(),
  source: entrySource('source').notNull(),
  timerId: uuid('timer_id'),
  version: integer('version').notNull().default(1),
  createdBy: uuid('created_by').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
}, (table) => [
  check('time_entries_without_project_check', sql`${table.projectId} is not null or (${table.taskId} is null and not ${table.billable})`),
  check('time_entries_seconds_check', sql`${table.seconds} between 1 and 86400`),
  index('time_entries_member_date_index').on(table.companyId, table.memberId, table.workDate),
  foreignKey({ name: 'entries_member_company_fk', columns: [table.companyId, table.memberId], foreignColumns: [members.companyId, members.id] }),
  foreignKey({ name: 'entries_creator_company_fk', columns: [table.companyId, table.createdBy], foreignColumns: [members.companyId, members.id] }),
  foreignKey({ name: 'entries_project_company_fk', columns: [table.companyId, table.projectId], foreignColumns: [projects.companyId, projects.id] }),
  foreignKey({ name: 'entries_task_company_fk', columns: [table.companyId, table.taskId], foreignColumns: [tasks.companyId, tasks.id] }),
  foreignKey({ name: 'entries_timer_company_fk', columns: [table.companyId, table.timerId], foreignColumns: [timers.companyId, timers.id] }),
]);

export const timesheets = pgTable('timesheets', {
  id: uuid('id').defaultRandom().primaryKey(),
  companyId: uuid('company_id').notNull().references(() => companies.id),
  memberId: uuid('member_id').notNull(),
  weekStartDate: date('week_start_date').notNull(),
  state: timesheetState('state').notNull().default('draft'),
  revision: integer('revision').notNull().default(1),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  submittedRevision: integer('submitted_revision'),
  reviewerId: uuid('reviewer_id'),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  version: integer('version').notNull().default(1),
}, (table) => [
  unique('timesheets_company_id_id_unique').on(table.companyId, table.id),
  unique('timesheets_company_member_week_unique').on(table.companyId, table.memberId, table.weekStartDate),
  foreignKey({ name: 'timesheets_member_company_fk', columns: [table.companyId, table.memberId], foreignColumns: [members.companyId, members.id] }),
  foreignKey({ name: 'timesheets_reviewer_company_fk', columns: [table.companyId, table.reviewerId], foreignColumns: [members.companyId, members.id] }),
]);

export const timesheetRevisions = pgTable('timesheet_revisions', {
  id: uuid('id').defaultRandom().primaryKey(),
  companyId: uuid('company_id').notNull().references(() => companies.id),
  timesheetId: uuid('timesheet_id').notNull(),
  revision: integer('revision').notNull(),
  state: timesheetState('state').notNull(),
  snapshot: jsonb('snapshot').notNull(),
  totals: jsonb('totals').notNull(),
  sha256: text('sha256').notNull(),
  actorId: uuid('actor_id'),
  comment: text('comment'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  unique('timesheet_revisions_unique').on(table.companyId, table.timesheetId, table.revision, table.state),
  foreignKey({ name: 'timesheet_revisions_timesheet_company_fk', columns: [table.companyId, table.timesheetId], foreignColumns: [timesheets.companyId, timesheets.id] }),
  foreignKey({ name: 'timesheet_revisions_actor_company_fk', columns: [table.companyId, table.actorId], foreignColumns: [members.companyId, members.id] }),
]);

export const auditEvents = pgTable('audit_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  companyId: uuid('company_id').notNull().references(() => companies.id),
  actorId: uuid('actor_id'),
  action: text('action').notNull(),
  subject: text('subject').notNull(),
  details: jsonb('details').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  foreignKey({ name: 'audit_events_actor_company_fk', columns: [table.companyId, table.actorId], foreignColumns: [members.companyId, members.id] }),
  index('audit_events_company_created_index').on(table.companyId, table.createdAt),
]);

// Durable email delivery. event_key dedupes repeats; payload is sealed because it carries private links.
// company_id is empty only for a password reset requested by someone without a company membership.
export const deliveryStatuses = ['pending', 'processing', 'retry', 'queued', 'provider_accepted', 'failed', 'rejected', 'expired', 'uncertain', 'not_configured', 'qa_blocked', 'cancelled'] as const;

export const deliveryJobs = pgTable('delivery_jobs', {
  id: uuid('id').defaultRandom().primaryKey(),
  companyId: uuid('company_id').references(() => companies.id),
  kind: text('kind').notNull(),
  eventKey: text('event_key').notNull().unique(),
  status: text('status').notNull().default('pending'),
  payload: text('payload').notNull(),
  managedRequest: text('managed_request'),
  attempts: integer('attempts').notNull().default(0),
  nextAt: timestamp('next_at', { withTimezone: true }).notNull().defaultNow(),
  lastError: text('last_error'),
  providerId: text('provider_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  check('delivery_jobs_status_check', sql`${table.status} in ('pending', 'processing', 'retry', 'queued', 'provider_accepted', 'failed', 'rejected', 'expired', 'uncertain', 'not_configured', 'qa_blocked', 'cancelled')`),
  index('delivery_jobs_due_index').on(table.status, table.nextAt),
  index('delivery_jobs_company_created_index').on(table.companyId, table.createdAt),
]);

export const deliveryAttempts = pgTable('delivery_attempts', {
  id: uuid('id').defaultRandom().primaryKey(),
  companyId: uuid('company_id').references(() => companies.id),
  jobId: uuid('job_id').notNull().references(() => deliveryJobs.id),
  status: text('status').notNull(),
  detail: text('detail').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('delivery_attempts_job_created_index').on(table.jobId, table.createdAt)]);

export const importBatches = pgTable('import_batches', {
  id: uuid('id').defaultRandom().primaryKey(),
  companyId: uuid('company_id').notNull().references(() => companies.id),
  kind: importKind('kind').notNull(),
  fileSha256: text('file_sha256').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  dryRun: boolean('dry_run').notNull().default(true),
  result: jsonb('result'),
  appliedAt: timestamp('applied_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  unique('import_batches_company_id_id_unique').on(table.companyId, table.id),
  unique('import_batches_company_idempotency_unique').on(table.companyId, table.idempotencyKey),
]);

export const importRows = pgTable('import_rows', {
  id: uuid('id').defaultRandom().primaryKey(),
  companyId: uuid('company_id').notNull().references(() => companies.id),
  batchId: uuid('batch_id').notNull(),
  rowNumber: integer('row_number').notNull(),
  data: jsonb('data').notNull(),
  rowHash: text('row_hash').notNull(),
  error: text('error'),
  status: text('status').notNull().default('pending'),
}, (table) => [
  unique('import_rows_batch_row_unique').on(table.companyId, table.batchId, table.rowNumber),
  foreignKey({ name: 'import_rows_batch_company_fk', columns: [table.companyId, table.batchId], foreignColumns: [importBatches.companyId, importBatches.id] }),
]);

export const backups = pgTable('backups', {
  id: uuid('id').defaultRandom().primaryKey(),
  companyId: uuid('company_id').notNull().references(() => companies.id),
  sha256: text('sha256').notNull(),
  counts: jsonb('counts').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('backups_company_created_index').on(table.companyId, table.createdAt)]);
