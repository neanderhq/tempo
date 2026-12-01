# Limitations and evidence

Tempo's delivered source was accepted before template preparation. Acceptance does not establish every original scope item or every provider/device combination.

- Email requires the owner's Resend credentials and verified sender. Local mail/queue tests do not prove external delivery.
- In-process jobs stop when the hosting service is asleep. Reliable reminders need an authenticated external tick runner or an always-on runtime; neither is provisioned by this template.
- A provider may accept an email before a worker interruption is recorded. Expired sending leases become `uncertain` for administrator review; do not blindly resend them.
- Backup restore creates a separate company and preserves the source; it is not automated off-site retention.
- Delivered phone review identified narrow email text and date-input layout issues, invitation password minimum inconsistency and return navigation after emailed links. Browser checks are evidence for their tested viewports, not physical-device certification.
- Template registration publishes reusable source/image metadata, not a shared running app. User deployments need their normal Publish, and existing deployments need republishing to adopt fixes.

The optional large synthetic performance fixture is separate from the small reusable template dataset. Fixtures use reserved `.test` addresses and never include delivery accounts or live company data.
