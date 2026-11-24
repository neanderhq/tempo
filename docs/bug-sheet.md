# Tempo bug sheet

| ID | Reproduction | Expected | Current result | Status |
| --- | --- | --- | --- | --- |
| B-001 | Request a scoped API as a user with multiple active company memberships without `x-company-id` | Explicit company choice | API returns 400 requesting `x-company-id`. | Implemented (local) |
| B-002 | Run an email job without provider credentials or dispatch enabled | No false success; delivery outcome is recorded | Email sending is reported as not configured and is not sent. | Partial |
| B-003 | Interrupt a worker after a job has been claimed | Avoid an automatic duplicate send | Expired processing lease becomes `uncertain`; an administrator must check the provider before retrying. | Implemented (local) |
| B-004 | Restore a modified, incomplete, or valid backup | Reject damage; restore valid input into a separate company | Integration test verifies hash/count/table rejection and isolated restore with source preservation. | Implemented (local) |
| B-005 | Revoke another user's session | Only own session targets can be revoked; action is audited | Session API enforces ownership and records audit events. | Implemented (local) |
| B-006 | Use admin, manager, and member experiences | Each sees and acts only within assigned role scope | Role-scoped server routes and role-specific interface are implemented locally. | Implemented (local) |
| B-007 | Send a real email, open the published app, or check a real phone | Verify external service and device behavior | These checks have not been run. | Not run |
| B-008 | Operate the public tick timer while the service scales to zero | Jobs continue to be processed on schedule | In-container scheduler runs only while awake; public external timer operation is not verified. | Not run |
