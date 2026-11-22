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

The initial PostgreSQL schema is groundwork only; the app does not yet use it
and is not ready for real company or time data. To apply migrations to a local
development database, set `DATABASE_URL` in your shell and run `pnpm db:migrate`.
This is an explicit operation and is never run automatically at startup. For
schema changes, generate and review SQL using `pnpm db:generate`.
Production database provisioning is not yet configured.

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
Add tests for application behavior as it is implemented.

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
