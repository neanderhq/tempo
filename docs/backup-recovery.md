# Backup and recovery handover

GET /api/backups is admin-only and emits a JSON backup plus an x-tempo-sha256 digest. The payload includes company settings and every company-owned operational table currently in the schema: members, teams, manager/team links, clients, projects, tasks, project memberships, timers, time entries, timesheets, revisions, invitations, jobs, email deliveries, import batches/rows, and audit events.

POST /api/backups requires the original JSON object and digest. Restore runs in one transaction and always creates a new company. It remaps every company-owned identifier and relationship, including fallback approver, manager/team links, timer references, timesheet/revision references, import rows, job/delivery references, and audit actors. Invitation tokens, import idempotency keys, timer request IDs, and job dedupe keys are namespaced for the restored company so the live company is never overwritten.

The response returns the new company, old-to-new ID maps for every captured entity type, an isolation flag, source/restored counts, entry totals, the supplied backup SHA-256, and a normalized data digest. The normalized digest removes generated IDs only; company settings and relationship fields remain covered. Any missing parent or relationship reference aborts the transaction and returns an error.

Implemented locally: transactional isolated restore, SHA-256 input verification, relationship remapping, count/total/digest reporting, and duplicate-safe operational identifiers.

Unverified: end-to-end recovery against a populated isolated PostgreSQL database, byte-for-byte fixture evidence, and 200-person timing. Those checks remain intentionally deferred with the final proof suite.
