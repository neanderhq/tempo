# Verification

`pnpm verify` runs TypeScript, ESLint, the application tests, public repository policy and the production build. It needs Node and pnpm from `mise.toml`, Python 3.12 with PyYAML 6.0.3, and a disposable PostgreSQL database.

`pnpm test` migrates `TEST_DATABASE_URL`, or starts an owned local PostgreSQL cluster when PostgreSQL executables are installed. Tests fail rather than silently skip database coverage. They exercise company foreign keys and authorization, auth sessions/password reset, project assignments, time/calendar constraints, submission/review transitions, timers, jobs, backups/restoration and seed behavior. The small template seed has an additional real-PostgreSQL check that edited names and password hashes survive a repeated initialization. The large performance fixture remains a separate test dataset.

Public `app` CI uses a fresh PostgreSQL service, applies migrations twice, runs the complete checks and exercises the built app as admin, manager and member at desktop and 375 px. The `policy` check verifies read-only workflows, pinned Actions and absence of automatic review routing. `pnpm test:first-use` starts with a migrated empty database, runs the company, manager and member journey and checks approval after an application restart. It exercises the official Firebase Auth emulator and signed local SES and Scheduler requests. Dependency audit covers development dependencies too; dependency review runs on pull requests.

The `Runtime security` job builds the normal publishing recipe, scans the actual image for all vulnerability severities and secrets, verifies literal secret-bundle loading as a non-root user and runs both the shell smoke and seeded template smoke. The latter uses PostgreSQL, real local HTTPS, three authenticated roles, authorization refusals, four real browser views and an edit that persists across reinitialization and container restart. Its pinned Chromium installation is self-contained so the private publisher does not depend on another workflow's browser cache.

Local image checks:

```sh
# Set these to an owned, disposable database and independently generated secrets.
export DATABASE_URL=postgresql://template:local_only@127.0.0.1:5433/template_check
export NEANDER_TEMPLATE_TEST_DATABASE_URL="$DATABASE_URL"
export NEANDER_TEMPLATE_IMAGE=tempo:local
# Also supply DEMO_PASSWORD, BETTER_AUTH_SECRET, COMPANY_SETUP_KEY and JOB_TICK_SECRET.
pnpm db:migrate
pnpm db:seed:template
docker build -f .neander/Dockerfile -t "$NEANDER_TEMPLATE_IMAGE" .
pnpm test:template
```

`TEMPO_CAPTURE_DIRECTORY=.neander` optionally updates the cover and screenshots from the seeded built application. Use a fresh database for a representative capture; a normal smoke deliberately edits one project to prove persistence.

Local Docker checks establish the platform actually tested. The private Neander publisher independently repeats the template contract on native Linux/amd64 before promotion. Neither local checks nor catalog registration prove a user app's managed Neon/Cloud Run/provider behavior. Real email delivery, reliable external ticks and physical-phone behavior require separate configured acceptance; see [limitations](limitations.md).
