# Project instructions

Read README.md, docs/kickoff.md and docs/scope.md before development. Use this
assigned repository through Neander, feature branches and pull requests. Keep
agreed requirements Pending until implemented and verified. Do not reduce scope
or weaken CI/tests/review rules without maintainer approval.

This is a boilerplate, not a sample application: framework shell, health route,
CI and deployment files only. Implement application features, auth, authorization,
database, migrations, seed data and product-specific tests when the agreed scope
requires them. A green baseline is not acceptance of the future product.

Use pinned Node/pnpm and locked dependencies. Read node_modules/next/dist/docs
before Next.js changes. Keep local secrets in ignored .env.local. Authorize private
records on the server. Keep migrations explicit and test against isolated data.
Never use a customer workspace/database as a test fixture.

Run pnpm verify and pnpm test:production. Normal Publish uses
.neander/compose.yaml. Neander Publish currently merges to main: use an approved
main revision and verify protected-branch compatibility; never grant a bypass
just to make Publish work. Follow the full bug-sheet and handover requirements.

Repositories remain PRIVATE through development and delivery review. Acceptance
and public release are separate maintainer actions. The reusable starter itself
stays private. No workflow may change visibility, publish a template or provision
cloud resources. Maintainers own workflows/tests/deployment and this policy.
