# Tempo rules and jobs handover

- Seconds are the source of truth; exports include seconds and decimal hours to two places.
- Intervals use UTC elapsed time and are split by the member/company timezone across midnight and DST.
- Submitted edits invalidate the submitted revision. Approved weeks and cutoff dates are server locked.
- Review access is manager-to-assigned-people or admin-to-company. Members only access their own entries and permitted projects.
- Every authenticated API route resolves one active company membership. A user with more than one active membership must select x-company-id; no route silently picks the first company.
- Member and jobs endpoints use bounded pages and deterministic ID/date ordering. Reports use SQL-level grouped limits; review and export query-plan/timing proof remains unverified.
- Jobs are deduplicated by company and key. Claiming and stale-running reclamation are transactional PostgreSQL operations using row locking and SKIP LOCKED; attempts increment on claim, and email deliveries are unique per job. An external provider can still receive a message before a process crash prevents its delivery row from being recorded.
- Email delivery uses Tempo branding; .test recipients are skipped and every attempted delivery is logged.
- /api/sessions exposes only the signed-in user's sessions, supports single or all-other revocation, and audits the action. Better Auth password reset revokes sessions; the member API prevents the sole active admin from self-deactivation or demotion.
- Backup restore is transactional, isolated to a new company, and remaps all captured relationships. Missing references fail the transaction. The endpoint reports complete entity ID maps, source/restored counts, entry totals, and normalized SHA digests covering settings and relationships; populated-database proof remains unverified.
