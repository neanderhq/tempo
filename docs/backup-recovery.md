# Backup and recovery handover

Admins can download `GET /api/backups` as JSON. The response includes `x-tempo-sha256`; retain the exact bytes and digest together. Restore with `POST /api/backups` using the JSON object and optional digest. Restore always creates a new company named with `(restored)` and remaps company-owned clients, projects, tasks, members and time entries; the live company is never overwritten.

Count, total and byte-for-byte verification evidence is **Not run** for this implementation pass. Run the focused recovery proof against an isolated database before release.
