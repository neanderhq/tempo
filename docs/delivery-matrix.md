# Tempo delivery matrix

| Contract area | Status | Local evidence | Remaining proof |
| --- | --- | --- | --- |
| Company-scoped roles and multi-company selection | Implemented (local) | Authenticated routes enforce company, role, ownership, and project membership; multi-company users must select `x-company-id`. | Real role-account walkthrough. |
| Session revocation and sole-admin recovery guard | Implemented (local) | Session ownership checks and audit events; password reset flow; sole active admin protection. | Real reset email and browser session walkthrough. |
| Time, timezone, DST, cutoff and approval locks | Implemented (local) | Whole-second duration parsing, local-date interval splitting, elapsed UTC timers, locks and timesheet guards. | Real phone/device and populated-fixture walkthrough. |
| Review queues and reports | Implemented (local) | Role-scoped filters, ordering, pagination and grouped report queries. | Client acceptance and production workload observation. |
| CSV exports | Implemented (local) | Repeatable-read export path, deterministic paging and formula-safe output. | Client reconciliation of exported records. |
| CSV preview, apply and retry | Implemented (local) | Durable batches/rows, idempotency, validation errors, locked-period checks and duplicate handling. | Client import workflow acceptance. |
| Durable email jobs | Implemented (local) | PostgreSQL-backed dedupe and claims, delivery attempts, bounded tick processing and `uncertain` lease handling. | Real Resend delivery, credentials and external timer operation: Not run. Provider acceptance before a worker failure can require manual review. |
| Backup and isolated restore | Implemented (local) | `tests/backup.integration.test.mjs` checks table/reference coverage, hash/count rejection, isolated restoration, row totals and source preservation. | Production backup retention and recovery exercise. |
| 200-person benchmark | Implemented (local) | Synthetic dataset and benchmark evidence are recorded in `docs/performance.md`. | Production dataset behavior remains unverified. |
| Published app | Not run | No published-app evidence. | Publish and client acceptance. |
| Real phone checks | Not run | No physical-device evidence. | Test on a real phone. |
