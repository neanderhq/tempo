# Tempo bug sheet

| ID | Reproduction | Expected | Actual | Status |
| --- | --- | --- | --- | --- |
| B-001 | Request a scoped API as a user with multiple active company memberships without x-company-id | Explicit company choice | API returns a 400 asking for x-company-id | Fixed locally; UI selection walkthrough still unverified |
| B-002 | Run an email job without RESEND_API_KEY | Durable provider delivery | Job records a skipped/failed delivery and retries according to policy | Expected configuration blocker; production provider proof not run |
| B-003 | Retry the same email job or run two ticks concurrently | One delivery record and one job execution | Job claim is transaction-locked and delivery has a unique job index; a provider crash before recording can still cause a duplicate send | Claiming fixed locally; provider crash-window proof not run |
| B-004 | Restore a backup into the same database | New isolated company with all captured records and links | Restore creates a namespaced company and returns old-to-new ID maps plus verification | Fixed locally; populated recovery proof not run |
| B-005 | Revoke another session or all other sessions | Only owned target sessions are removed and action is auditable | /api/sessions enforces user ownership and writes audit events | Fixed locally; browser cookie/session walkthrough not run |
| B-006 | Run the final proof suite | Complete release evidence | Not run by instruction | Not run |
| B-007 | Authenticated admin calls jobs tick | Process only that administrator's company | Reminder enqueue, stale reclaim, and claims are company-scoped; only the scheduler secret processes all companies | Fixed locally; multi-company runtime proof not run |
