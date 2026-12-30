# Tempo: build specification

Tempo is a team time-tracking and weekly timesheet-approval web app for one company per workspace, up to 200 people. Product name "Tempo" everywhere: UI, browser titles, email sender display name and templates, exports, reports, handover docs. Independent branding (no Neander, no Harvest names or look).


## Stack (same as the published Accord and Reflect apps)

- Next.js App Router + TypeScript, Tailwind/shadcn UI, mobile-friendly.
- PostgreSQL through Drizzle (Neander managed Neon in production; local Postgres in development). Explicit committed migrations.
- Better Auth email + password: sign-in, sign-out, password reset by email, session list and revoke, revoke all other sessions on password change. Schema generated with the pinned auth CLI.
- Email through Resend (`RESEND_API_KEY`, `EMAIL_FROM`, sender display name "Tempo"), with a delivery log. Addresses ending in `.test` are never sent.
- Durable jobs table processed by `POST /api/jobs/tick` (Bearer `JOB_TICK_SECRET`) every 60 s while awake, plus an external cron-job.org call every 30 minutes because Neander scales idle apps to zero.
- No file storage service: CSV imports are parsed in memory and stored as rows; backups are generated JSON files downloaded by the admin.

## Data model (all rows carry company_id; every query is company-scoped on the server)

- companies: name, timezone (IANA), week_start (0-6), cutoff_lock_date (nullable date), reminder settings (submit due weekday/hour, review due weekday/hour), fallback_approver_id.
- members: user_id, company_id, role (admin | manager | member), manager_id (nullable), team_id, timezone override, active, invited_at, deactivated_at. Unique (company_id, user_id).
- teams: name, manager_id.
- clients: name, archived_at.
- projects: client_id, name, code, billable_default, archived_at.
- tasks: project_id (or company-wide), name, billable, archived_at.
- project_members: project_id, member_id (members only see and log to projects they belong to).
- time_entries: member_id, project_id, task_id, work_date (local date), seconds (integer > 0), started_at / ended_at (optional interval, UTC), notes, billable (copied at write time), source (manual | timer | import), timer_id, version (optimistic lock), created_by, updated_at, deleted_at (soft delete).
- timers: member_id, project_id, task_id, notes, started_at (server UTC), stopped_at, client_request_id. Partial unique index: one row per member where stopped_at is null.
- timesheets: member_id, week_start_date, state (draft | submitted | changes_requested | approved), revision (int), submitted_at, submitted_revision, reviewer_id, reviewed_at, version.
- timesheet_revisions: timesheet_id, revision, state, snapshot JSON (every entry with ids, project/task/client names, billable flag, seconds), totals (total seconds, billable seconds), sha256 of the snapshot, actor, comment, created_at. Approval stores the approved snapshot permanently.
- audit_events: company_id, actor, action, subject, details JSON, created_at (append-only).
- jobs: kind, payload, dedupe_key (unique), run_after, attempts, status, last_error. email_deliveries: to, template, status, provider_id, error.
- import_batches / import_rows: kind (people | projects | time), file sha256, dry_run result, row errors, applied_at, idempotency key.
- invitations: email, role, token hash, expires_at, used_at.

## Rules

Time and calendar
- Durations are stored in whole seconds; manual entries are entered as h:mm or decimal hours and stored exactly (no rounding on storage). Display: h:mm. Exports: seconds and decimal hours to 2 places; totals are computed from seconds, so totals always reconcile.
- Each person's dates use the member timezone (or the company timezone). A week runs from the company week_start for 7 local days.
- Interval entries (start/end) and timers use real elapsed UTC time. When a timer or interval crosses local midnight it is split into one entry per local date. On DST change days the elapsed real time is used (a 23 h or 25 h day is possible).
- Validation: seconds 1..86400 per entry; total per person per local day <= 24 h; intervals must not overlap the same person's other intervals; work_date not in the future beyond today+1; project and task active and the person a project member.

Timers
- Record time in the side menu (in the header on a phone) starts a timer with one press and without a project. Project, task and note can be added while it runs or afterwards; the time runs on. Until then its time counts in every total under "No project yet", is not billable, and its week cannot be submitted. Every other way to add time asks for a project first. Somebody taken off a project, or an archived project, keeps the time of the timer that already ran on it.
- Starting a timer when one is running returns the running timer (no second timer). Start is idempotent per client_request_id. Stop is idempotent: stopping an already stopped timer returns the created entry, never a duplicate. The timer lives on the server, so reload, other tabs/devices, network loss or logout do not stop or lose it; the UI shows the server start time.
- Stop is rejected (timer kept, clear message, admin can resolve) if any resulting date is in an approved or locked week; the user can stop with a different end time or ask for reopening.

Timesheets
- One per person per week, created on first need. Submit moves draft or changes_requested to submitted and records the submitted revision snapshot.
- A material change (create, edit seconds/project/task/billable/date, delete, timer stop) to a submitted week returns it to draft, increments the revision and records "invalidated by edit"; the reviewer queue no longer shows it as submitted.
- Reviewer: the person's manager; if none or inactive, the company fallback approver, else any admin. Nobody approves their own timesheet, except a sole active admin without a manager; the history records it. Return for changes needs a comment. Approve stores the approved snapshot.
- Approved weeks are frozen for all 7 days, including empty days: no create/edit/delete/timer stop for that person and week.
- Company cutoff lock: no changes on dates <= cutoff_lock_date for anyone.
- Only an admin can reopen an approved week, with a reason; it becomes draft with revision+1 and must be resubmitted and reapproved. Changing the cutoff lock is admin-only and audited.
- Concurrency: every mutating request locks the timesheet row (SELECT ... FOR UPDATE) inside one transaction and checks the entry version; stale tabs get a 409 with the current data and keep the user's unsent input.

Review and export
- Queues for managers (their people) and admins (everyone): missing (no submission after due), submitted, changes requested, approved; filters by person, team, project, client and date range; server-side pagination.
- Reports: hours and billable hours by person, project and client for a date range, computed from entries.
- Exports (CSV): entries (entry id, person, date, project, task, client, billable, seconds, hours, notes, timesheet state and revision) and approved timesheets (from approved snapshots, with revision and sha256). Run in one repeatable-read transaction; formula-safe (prefix = + - @ tab CR with a quote); UTF-8 with BOM.

Operations
- Invitations and password resets by email; reminders: "timesheet due" to people who have not submitted by the due time, "review due" to reviewers with waiting submissions. Jobs are deduplicated by key (person + week + kind), retried with backoff, visible in an admin "Email & jobs" page.
- CSV import for people, projects (with clients/tasks) and time: upload, dry-run preview with row errors, duplicate rules (email for people; client+project name; entry by person+date+project+task+seconds+notes hash), refuses rows in locked or approved weeks, idempotent apply.
- Archive/restore clients and projects (history and reports keep names). Audit log page for admins.
- Backup: admin downloads a company backup (JSON with sha256). Restore creates a new isolated company from a backup (never overwrites live data); verification compares counts, totals and sha256.

Security
- Server-side checks for role, company, record ownership and project membership on every API route, export and report. Members see only their own time; managers only their people; admins the company. Second company fully isolated.
- Sole admin cannot deactivate or demote themselves; a sole admin who forgets the password recovers by email reset; no database repair needed.
- Rate limits on auth, CSRF/origin checks, security headers, input size limits.

## Test and delivery plan

- Synthetic data: company "Northwind Studio" with 200 people (1 admin, 12 managers, 187 members, 8 teams), 25 clients, 60 projects, 8 weeks of history (about 40,000 entries); a second company for isolation tests. Report timings of the main pages and exports.
- Role accounts for the client: admin, manager, member, second-company admin (passwords delivered privately).
- Evidence matrix (Pass/Fail/Partial/Not run/Blocked) and an all-bug spreadsheet covering app and Neander issues; tests on preview and published, desktop and a real phone.
- Handover: README, rules (roles, states, calculations, rounding, midnight/DST), provider and jobs setup, backup/recovery, walkthrough video.
