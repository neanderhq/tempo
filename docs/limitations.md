# Limitations and evidence

Tempo's delivered source was accepted before template preparation. Acceptance does not establish every original scope item or every provider/device combination.

- Neander-managed identity, email and scheduling require the declared bindings. Local verification exercises real application calls against disposable Auth, email and scheduler fixtures. Managed provider delivery and wake-up are separate deployment checks.
- A provider can accept an email before the app receives or records the receipt. SES lacks the previous mail transport's idempotent replay. A lost delivery response or expired sending lease becomes `uncertain` for administrator review. Explicit throttling can be retried.
- Existing users sign in again during the native identity change. The app enrolls their existing credentials in the workspace's tenant on successful sign-in and retains their identity and company data.
- Backup restore creates a separate company and preserves the source; it is not automated off-site retention.
- Delivered phone review identified narrow email text and date-input layout issues, invitation password minimum inconsistency and return navigation after emailed links. Browser checks are evidence for their tested viewports, not physical-device certification.
- Template registration publishes reusable source/image metadata, not a shared running app. User deployments need their normal Publish, and existing deployments need republishing to adopt fixes.

The optional large synthetic performance fixture is separate from the small reusable template dataset. Fixtures use reserved `.test` addresses and never include delivery accounts or live company data.
