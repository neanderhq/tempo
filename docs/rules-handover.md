# Tempo rules and jobs handover

- Seconds are the source of truth; exports include seconds and decimal hours to two places.
- Intervals use UTC elapsed time and are split by the member/company timezone across midnight and DST.
- Submitted edits invalidate the submitted revision. Approved weeks and cutoff dates are server locked.
- Review access is manager-to-assigned-people or admin-to-company. Members only access their own entries and permitted projects.
- Every authenticated API route resolves one active company membership. A user with more than one active membership must select x-company-id; no route silently picks the first company.
- Member, review, report, export, and jobs endpoints use bounded pages and deterministic ID/date ordering.
- Jobs are deduplicated by company and key. Claiming is one PostgreSQL transaction using row locking and SKIP LOCKED; stale running rows are reclaimed, attempts increment on claim, and email deliveries are unique per job.
- Email delivery uses Tempo branding; .test recipients are skipped and every attempted delivery is logged.
- /api/sessions exposes only the signed-in user's sessions, supports single or all-other revocation, and audits the action. Better Auth password reset revokes sessions; the member API prevents the sole active admin from self-deactivation or demotion.
- Backup restore is transactional, isolated to a new company, and remaps all captured relationships. The endpoint reports source/restored counts, entry totals, and normalized SHA digests; populated-database proof remains unverified.
