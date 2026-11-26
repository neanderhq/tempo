# Tempo

Tempo is a private team time-tracking and weekly timesheet-approval app. This handover describes the local source at `e6654cb`; it does not claim a published or client-accepted release.

## Set up locally

The pinned runtime is Node **24.22.3** and pnpm **11.18.0** (`mise.toml`). Install dependencies and start PostgreSQL and the app:

```sh
pnpm install --frozen-lockfile
docker compose -f .neander/compose.local.yaml up -d postgres
cp .env.example .env.local
pnpm db:migrate
pnpm dev
```

Open http://localhost:3000. For a fresh workspace, open `/setup` to create the first account and company. Put local secrets in ignored `.env.local`. `DATABASE_URL` must point to the local PostgreSQL database. Tests create an isolated temporary PostgreSQL cluster if `TEST_DATABASE_URL` is not set. Run `pnpm verify` for the project checks. Do not point seed or test commands at production data.

The first signed-in user creates the company through setup; this requires the configured `COMPANY_SETUP_KEY`. An optional synthetic dataset can be loaded with `pnpm db:seed` after setup. It accepts only loopback PostgreSQL; use a separate empty database for a fresh dataset. `pnpm db:seed:check` validates existing seed data without inserting.

## Runtime environment

`.neander/compose.yaml` names these application variables. Set their real values in Neander's `neander_environment` secret (mounted from `/run/neander/secrets/neander_environment`), not in source control.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string. Required for application data. |
| `BETTER_AUTH_SECRET` | Secret used by Better Auth and to protect queued email payloads. Keep stable; changing it can make queued payloads unreadable. |
| `BETTER_AUTH_URL` | Public base URL used by authentication links and callbacks. |
| `APP_ORIGIN` | Canonical application origin used for origin checks and generated links. |
| `COMPANY_SETUP_KEY` | Secret required to initialize the first company. |
| `RESEND_API_KEY` | Resend provider credential. Without it, messages are not delivered. |
| `EMAIL_FROM` | Verified sender address for Tempo email. |
| `EMAIL_DISPATCH_ENABLED` | Set to `1` to enable provider delivery; otherwise jobs are not sent. |
| `JOB_TICK_SECRET` | Random bearer secret of at least 32 characters for the scheduler endpoint. |

The in-app scheduler in `instrumentation.ts` runs jobs every 60 seconds while the app is running. For scale-to-zero hosting, configure an external timer to call the public `POST /api/jobs/tick` endpoint (for example every 30 minutes), because an app that is stopped cannot run its in-app scheduler. Keep `JOB_TICK_SECRET` available to the external timer. The endpoint processes a bounded batch each tick; monitor the admin Email & jobs page for outcomes and uncertain jobs.

Email jobs are stored durably in PostgreSQL, deduplicated, claimed with row locking, and logged with attempts. Retry backoff is 2, 4, 8, and 16 minutes, up to five attempts. A worker lease that expires during sending is marked `uncertain` and is not automatically resent, because the provider may already have accepted it; check Resend before manually retrying. Provider delivery is not guaranteed by local queue tests. `.test` recipients are never sent.

## Roles and timesheets

- **Admin** manages the whole company, people, configuration, audit records, email jobs, and backups/restores. An admin can reopen an approved week with a reason. The sole active admin cannot demote or deactivate themselves.
- **Manager** reviews their assigned people and their work; company fallback approver/admin rules cover missing or inactive managers.
- **Member** records and manages their own time in permitted projects and submits their own weeks.

Server-side checks scope records to the selected active company and role. When a user belongs to multiple companies, requests require an explicit `x-company-id`; the app does not silently choose one.

Timesheet states are `draft`, `submitted`, `changes_requested` (shown as returned), and `approved`. Members submit drafts or returned weeks. Returning a week requires a reviewer comment. Material edits to a submitted week invalidate that submission and return it to draft. Approval stores a revision snapshot. Approved weeks are frozen until an admin reopens them; reopening creates a new draft revision that must be submitted and approved again. A company cutoff date also locks older work.

## Time calculations and calendar rules

Durations are stored as whole seconds. Manual input accepts `h:mm` or decimal hours only when it resolves exactly to whole seconds; storage does not round. The display uses hours and minutes. CSV decimal-hour values and minute summaries are rounded to two decimal places; totals are calculated from seconds before display/export rounding, so displayed rows can differ by a small rounding amount from a displayed total.

Interval and timer durations use real elapsed UTC time. Entries are assigned to local dates using the member's timezone, or the company timezone when no member override exists. Crossing local midnight splits a captured interval into one entry per local date. DST changes do not add or remove elapsed work: a local calendar day may contain 23 or 25 hours. Captured intervals cannot exceed 24 elapsed hours; each entry is 1 second through 24 hours, and a person's total for one local date cannot exceed 24 hours. Company weeks start on the configured local weekday.

## Backup and recovery

An admin can download JSON from `GET /api/backups`. The export includes a manifest with row counts and SHA-256 hashes, plus company-owned records and relationships, including time, timesheets/revisions, imports, jobs/attempts, and audit events. Store downloaded backups outside the app and protect them as sensitive company data.

To recover, submit the original JSON backup in the `{ "backup": ... }` request body to `POST /api/backups` as an admin. Restore verifies the manifest and hashes before writing, then transactionally creates a separate company with remapped IDs and internal relationships. It never overwrites the source company. The response reports restored counts, totals, ID maps, and integrity checks. Delivery jobs that could send from the copy are cancelled; invitation and other operational identifiers are namespaced. Test recovery in an isolated database/company before relying on it operationally. A backup is not an automated off-site retention service.

## Limitations and release evidence

The source includes local implementation and automated test coverage, but the published app, real email delivery, and real phone checks are **Not run**. Production credentials, external timer operation, populated production recovery, client acceptance, and maintainer release approval remain outside local evidence. A provider may accept an email before a worker interruption is recorded; such jobs are marked uncertain for manual review. The repository is private and release requires owner authorization. See [delivery matrix](docs/delivery-matrix.md), [bug sheet](docs/bug-sheet.md), [backup and recovery detail](docs/backup-recovery.md), and [testing notes](docs/testing.md).
