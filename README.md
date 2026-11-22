# Tempo

Private Tempo repository initialized from Neander App Starter.
The starting source is a minimal Next.js/React/TypeScript shell and health route.

## Development

Use Node **24.22.3** and pnpm **11.18.0** (`mise.toml`).

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open http://localhost:3000. Application source is in `app/`; the display name is in
`project.json`. No credentials or external services are needed for the shell.
Put real local environment values in ignored `.env.local`.

Tempo now includes the phase 1 company, membership, project, task, time-entry and
server-timer APIs. Auth is Better Auth email/password with CLI-generated Drizzle
schema (`drizzle/better-auth.generated.ts`) and migrations. The Better Auth route
handles sign-in, sign-out, password reset, session listing/revocation and password
changes; password changes can revoke other sessions using Better Auth's
`revokeOtherSessions` option. Password reset and invitation emails use Resend when
`RESEND_API_KEY` is configured; `.test` recipients are never sent.

For local development, start PostgreSQL with `docker compose -f
.neander/compose.local.yaml up -d postgres`, copy `.env.example` to ignored
`.env.local`, then run `pnpm db:migrate`. The test command creates an isolated
temporary PostgreSQL cluster automatically when `TEST_DATABASE_URL` is unset, or
uses the URL you provide. It does not skip database tests.

The first signed-in user can create a company through `POST /api/setup` with the
`COMPANY_SETUP_KEY`. Every resource route checks the authenticated company,
member role, record ownership and project membership server-side. Production
requires `DATABASE_URL`, `BETTER_AUTH_SECRET`, `COMPANY_SETUP_KEY`, and the email
settings shown in `.env.example`.

## Checks

```sh
pnpm verify
pnpm audit --prod --audit-level high
pnpm exec playwright install chromium
docker build -f .neander/Dockerfile -t neander-app-starter:ci .
python3 scripts/test_entrypoint.py
pnpm test:production
```

CI runs `policy`, `app` and `production` on pull requests and main pushes. These
cover types, lint, the health contract, repository policy, production build,
container entrypoint and browser smoke tests. See [coverage](docs/testing.md).
Add tests for application behavior as it is implemented. Phase 1 includes tests for
cross-company constraints, role isolation, one running timer, request idempotency,
midnight splitting and DST elapsed-time handling.

## Deployment and contributions

`.neander/compose.yaml` and `.neander/Dockerfile` define normal Neander Publish.
Work in feature branches and submit PRs; `main` requires passing CI and maintainer
review. Neander's current Publish flow can push to `main`, so verify it works from
an approved main revision without bypassing branch protection.

This repository remains private. Public release is a maintainer action after
acceptance; see [release procedure](docs/acceptance.md).

## Layout

- `app/`: framework shell and `/api/health`.
- `.github/`: CI, CODEOWNERS and PR checklist.
- `.neander/`: deployment recipe, Dockerfile and entrypoint.
- `scripts/`, `tests/`: verification and repository setup tools.
- `docs/`: technical setup, verification and source provenance.

Third-party packages retain their licenses. No open-source license is supplied
for this private repository; review licensing before public release. Source
provenance is recorded in [starter-provenance.json](docs/starter-provenance.json).
