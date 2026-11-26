# Verification coverage

| Check | What it establishes |
| --- | --- |
| TypeScript and ESLint | Framework code/type/style checks |
| Migration regression tests | Journal/snapshot continuity, foreign-key target keys, index columns and import-batch key creation order |
| PostgreSQL constraint tests | Cross-company relationships, one running timer, import-batch ownership and row/request uniqueness |
| Health unit test | Public JSON health contract without credentials |
| Repository operator tests | Private creation payload; required checks/reviews; publication rejection for changed SHA, absent acceptance or a newer failed CI attempt |
| Production image test | Real Docker build, non-root entrypoint literal values, HTTP health/404/static assets, rendered shell, container restart and390px overflow smoke |

These focused database checks do not certify the full authentication, business,
multi-user/company authorization, backup/recovery or mobile-usability requirements.
Add feature tests as the approved scope is implemented. There are no fake tests
claiming those requirements pass. Browser artifacts are synthetic shell captures.

CI uses Linux/amd64 GitHub-hosted runners and read-only repository permissions.
No private publisher, cloud credentials or real email/service accounts are used.
Local container tests prove local behavior; CI validates native Linux/amd64.
Neither proves managed Neon, Cloud Run or the desktop Neander Publish workflow.

## Fresh database validation

The CI `app` job uses a new PostgreSQL service database for every job. It runs
the committed migrations twice before `pnpm verify`, checking both installation
from zero and a safe repeat. `pnpm test` also migrates before running tests, but
an existing `TEST_DATABASE_URL` alone does not prove a fresh installation.
Database integration tests fail rather than skip when run directly without that URL.

With the local PostgreSQL service already available on port 5433 (the credentials
below are only the local test defaults), run:

```sh
export PGHOST=127.0.0.1 PGPORT=5433 PGUSER=tempo PGPASSWORD=tempo
dropdb --if-exists --force tempo_migration_test
createdb tempo_migration_test
export TEST_DATABASE_URL=postgres://tempo:tempo@127.0.0.1:5433/tempo_migration_test
DATABASE_URL="$TEST_DATABASE_URL" pnpm db:migrate
DATABASE_URL="$TEST_DATABASE_URL" pnpm db:migrate
pnpm verify
node --test tests/*.integration.test.mjs
```

This deletes only the dedicated `tempo_migration_test` database. Never substitute
an application or shared database. Confirm the PostgreSQL integration tests report
zero skips. The schema repair edits unreleased migration `0005` and snapshots
`0005`–`0007`; databases that already recorded that migration must be recreated
for this validation. Re-running migrations does not retrofit an edited migration.
