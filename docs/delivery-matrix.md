# Tempo delivery matrix

| Contract area | Status | Evidence / remaining proof |
| --- | --- | --- |
| Company scoped roles and second-company selection | Partial | `x-company-id` selection is server checked; real role-account walkthrough is Not run |
| Time, timezone, DST, cutoff and approval locks | Partial | Existing unit/integration coverage plus new archived/future guards; race proof is Not run |
| Review queues, reports and formula-safe exports | Implemented locally | `/api/review`, `/api/reports`, `/api/exports`; browser and scale evidence Not run |
| CSV preview, row errors, retry-safe apply | Implemented locally | `/api/imports`; representative files and locked-period retry proof Not run |
| Durable email jobs and reminders | Implemented locally | Deduplicated due/review reminder scheduling, tick processing and admin visibility; provider delivery is Blocked without production credentials |
| Archive/restore and historical names | Implemented locally | Existing archive routes plus backup restore; end-to-end recovery evidence Not run |
| Backup and isolated restore | Implemented locally | `/api/backups`, SHA-256 response header, timesheet/revision restore and returned count/total/data-hash verification; end-to-end recovery evidence Not run |
| 200-person benchmark | Not run | Synthetic fixture and timings still required |
| Published preview/device/client evidence | Not run | Deferred until implementation review and proof window |
