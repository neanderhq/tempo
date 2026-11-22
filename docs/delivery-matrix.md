# Tempo delivery matrix

| Contract area | Status | Implemented evidence | Unverified / remaining proof |
| --- | --- | --- | --- |
| Company scoped roles and second-company selection | Implemented locally | requireActor requires x-company-id when a user has multiple active memberships; /api/me uses the same rule; every scoped query carries company filters | Real two-company role-account walkthrough |
| Session revocation and sole-admin recovery | Implemented locally | /api/sessions lists and revokes owned sessions or all other sessions, with audit events; Better Auth reset flow revokes sessions on reset; member updates retain the sole-admin guard | Real reset email, revoked-cookie, and recovery walkthrough |
| Time, timezone, DST, cutoff and approval locks | Implemented locally | Existing time/timesheet guards and transactional row locks | Race and DST proof on populated fixtures |
| Review queues and reports | Implemented locally | Server-side scoped filtering, deterministic ordering, bounded pages, and totals | 200-person response timings |
| CSV exports | Implemented locally | Repeatable-read transaction, formula-safe CSV, deterministic bounded pages for entries and approved snapshots | Full export reconciliation against fixture totals |
| CSV preview/apply/retry | Implemented locally | Stored import batches/rows, idempotency keys, row errors, locked-period checks, retry-safe duplicate detection | Quoted/multiline fixture and locked retry proof |
| Durable email jobs | Implemented locally | PostgreSQL transaction claim with FOR UPDATE SKIP LOCKED, stale-running reclamation, attempt increment, dedupe key, unique delivery job index, and admin pagination | Provider delivery with production credentials |
| Backup and isolated restore | Implemented locally | Full captured entity/relationship restore, ID maps, SHA/count/total/digest verification | Populated isolated database recovery evidence |
| 200-person benchmark | Not run | Pagination is bounded to 100/1,000 depending on endpoint and ordering is deterministic | Synthetic 200-person fixture and timings |
| Published/device/client evidence | Not run | Deferred by instruction | Preview/published, phone, walkthrough, and client acceptance |
