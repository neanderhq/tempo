# Limitations and evidence

Tempo's delivered source was accepted before template preparation. Acceptance does not establish every original scope item or every provider/device combination.

- Neander-managed identity, email and scheduling require the declared bindings. Local verification exercises real application calls against disposable Auth, email and scheduler fixtures. Managed provider delivery and wake-up are separate deployment checks.
- Tempo can recover a lost managed queue acknowledgement using the same job ID and encrypted request. After queue acknowledgement it polls the receipt. SES acceptance leaves inbox delivery unconfirmed. Neander can make one more SES submission after two minutes without confirmation. Late feedback can result in two copies. Historically uncertain mail stays unresolved in the earlier provider. After a definitive rejection or expiry, an administrator can queue a replacement for a still-valid invitation or reminder. To recover a rejected password reset, the recipient requests a fresh link.
- Existing users sign in again during the native identity change. The app enrolls their existing credentials in the workspace's tenant on successful sign-in and retains their identity and company data.
- Backup restore creates a separate company and preserves the source; it is not automated off-site retention.
- Delivered phone review identified narrow email text and date-input layout issues, invitation password minimum inconsistency and return navigation after emailed links. Browser checks are evidence for their tested viewports, not physical-device certification.
- Template registration publishes reusable source/image metadata, not a shared running app. User deployments need their normal Publish, and existing deployments need republishing to adopt fixes.

The optional large synthetic performance fixture is separate from the small reusable template dataset. Fixtures use reserved `.test` addresses and never include delivery accounts or live company data.
