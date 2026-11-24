# Backup and recovery handover

`GET /api/backups` is admin-only. It returns a JSON company backup and a SHA-256 digest. The manifest covers captured tables and row counts; each table has a SHA-256 hash. The backup includes company settings and company-owned operational records such as members, teams, clients, projects, tasks, memberships, timers, time entries, timesheets and revisions, invitations, delivery jobs and attempts, imports, and audit events.

`POST /api/backups` is admin-only and accepts the original backup object in the `{ "backup": ... }` request body. It checks the expected table set, row counts, and hashes before writing. Restore runs in one transaction and always creates a new company. It remaps captured identifiers and relationships, including managers, teams, fallback approvers, timers, timesheets, imports, jobs, and audit actors. Missing references or changed input abort the restore. Operational identifiers are namespaced, and pending delivery jobs in the restored company are cancelled to prevent copied work from sending.

The response includes the new company ID, old-to-new ID maps, isolation result, per-table restored counts, project entry/time totals, hash checks, and a normalized data digest. The normalized digest ignores generated IDs while checking settings and relationships. The source remains unchanged except for backup/restore audit records.

**Implemented (local):** `tests/backup.integration.test.mjs` verifies backup coverage against company tables and foreign keys; admin-only access; row/count/table tamper rejection before writes; successful restore into a separate company; all captured row counts and project totals; ID and relationship remapping; cancellation of copied pending jobs; audit records; and source preservation.

**Partial:** This is an application backup and isolated restore workflow, not automated off-site retention. Downloaded files need protected storage and a retention process. A restore has been exercised against the integration test database; production retention, external storage, and a live recovery exercise are not run.
