# Tempo rules and jobs handover

- Seconds are the source of truth; exports include seconds and decimal hours to two places.
- Intervals use UTC elapsed time and are split by the member/company timezone across midnight and DST.
- Submitted edits invalidate the submitted revision. Approved weeks and cutoff dates are server locked.
- Review access is manager-to-assigned-people or admin-to-company. Members only access their own entries and permitted projects.
- Jobs are deduplicated by company and key, retried with exponential backoff, and processed by `POST /api/jobs/tick` with `JOB_TICK_SECRET`.
- Email delivery uses Tempo branding; `.test` addresses are skipped and every attempted delivery is logged.
