# Tempo — agreed project scope

Product: **Tempo**, a Harvest-style team time-tracking app for **up to200 people**.
Assigned freelancer: Ibrahim A. Authorized fixed price: **USD100**, one milestone.
Delivery term: **within96hours of contract start**. No calendar deadline is assumed.
Upwork job:2123272492819145158. Sent offer:113125406. Contract acceptance/start
has not yet been verified at repository creation.

The complete approved offer text in [agreed-offer.txt](agreed-offer.txt) is the
authoritative scope, quality/acceptance, deliverables and exclusions. This
repository setup does not change those terms or authorize additional costs.
Build, test and publish through Neander using its hosting/database. Personal
accounts or external IDEs do not replace that workflow. Conditional AI credit
requirements must be raised for agreement; no top-up/provider purchase is granted.

## Requirements and evidence matrix

All application requirements remain **Pending**. The starting source is only the
framework boilerplate. Green boilerplate CI is not application acceptance.

| ID | Required behavior | Acceptance evidence | Status |
| --- | --- | --- | --- |
| T01 |200-person workspace; teams/managers; admin/manager/member roles; clients/projects/tasks/membership/billable flags/timezone/week start; historical archive | Real roles, second company, scoped API/export/file denial;200-person data and pagination | Pending |
| T02 | Daily/weekly entries, notes, durations/intervals; one persistent server-backed timer per person across tabs/devices; overlap/duration/date validation; midnight/DST rules | Known totals, concurrent timer starts/stops/retries, restart/reconnect/session behavior, exact allocation | Pending |
| T03 | Draft/Submitted/Changes requested/Approved weeks; comments, correction/resubmission; no self-approval; manager fallback; immutable submitted revisions | State transition/race tests, stale submitted edits, approval freezes empty days too | Pending |
| T04 | Server cutoff/approval locks; admin-only reopen with reason/history and reapproval; reproducible historical values | Locked-week mutations/timer crossings, unauthorized reopen, concurrent approve/edit, stale tabs | Pending |
| T05 | Scoped missing/submitted/returned/approved queues; filters/pagination; reconciled operational/billable totals; permitted CSV exports with IDs/period/units/revision | Exact reconciliation, filter scope, stable locked data during exports, formula-safe CSV | Pending |
| T06 | Real configured invitation/reset/reminder emails; durable deduplicated jobs/failure visibility; dry-run validated people/project/time CSV import; audit/archive/restore/backup | Job restart/retry, import duplicates/errors/locks, isolated recovery with identical file bytes | Pending |
| T07 | Backend company/role/record/file isolation; safe content; atomic updates/retry safety/conflicts; retained drafts after network/session failure | Real account/API/URL/file/search/export tests, changed passwords, token expiry/reuse/session revocation, sole-admin recovery without DB repair | Pending |
| T08 | Complete working published app, walkthrough, secure role logins, preview/published/desktop/actual-phone tests | Evidence matrix labelled Pass/Fail/Partial/Not run/Blocked; dataset/timings; complete bug spreadsheet and handover | Pending |

## Delivery and limits

Include every fixed/unresolved app/platform bug with reproduction, expected/actual,
environment/version/device, screenshots, fix/workaround, status and retest. Include
referenced logs/videos/files, samples, role/state/calculation rules, provider/job
configuration and recovery instructions. Preserve client records/accounts. Agree
limitations before omitting features. Supply private logins securely, never in Git.

Excluded scope is exactly the offer's list: invoices/payment collection,
reimbursement/payroll/expense claims, resource allocation, accounting/calendar/PM
sync, desktop surveillance, native mobile apps and profitability/BI tooling.

## Development and privacy

Use feature branches and PRs. Required CI:policy/app/production. Maintainer review
and code-owner approval are required for main. Add substantive application tests
as each requirement is implemented. Keep the repository **private** through
delivery review; no automatic template publication or public visibility changes.
Public release follows user acceptance and maintainer action. Neander repository
connection and protected-main Publish compatibility must be verified at handoff.
