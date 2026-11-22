# Tempo bug sheet

| ID | Reproduction | Expected | Actual | Status |
| --- | --- | --- | --- | --- |
| B-001 | Use a member with multiple company memberships without `x-company-id` | Explicit company choice | First active membership remains the default | Workaround: send `x-company-id`; follow-up UI wiring required |
| B-002 | Run email job without `RESEND_API_KEY` in production | Durable provider delivery | Job retries/fails and records the error | Expected configuration blocker |
| B-003 | Run full proof suite after Phase 2 changes | Complete evidence | Not run by instruction | Not run |
