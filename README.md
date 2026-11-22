# Tempo

Private Tempo development repository, initialized from Neander App Starter with CI and a normal
Neander deployment recipe. This is boilerplate: a minimal Next.js page and public
health endpoint. It contains no sample product, login, user records, database,
seed data or application-specific features.

## Tempo assignment

Build the complete200-person time-tracking application defined in
[the agreed scope](docs/scope.md) and [the exact offer](docs/agreed-offer.txt).
USD100 covers the entire scope, tests, publication, bug spreadsheet and handover;
delivery is96hours from contract start. This initial commit is boilerplate only.
All product features remain Pending. This repo stays private through acceptance.

## Local development

Use Node **24.22.3** and pnpm **11.18.0** (`mise.toml`).

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Open http://localhost:3000. Edit `project.json` for the project name and `app/` for
the application. No account, credentials or external service is required.
Dependencies are locked; TypeScript6 is used for compatibility with the ESLint
TypeScript parser. Framework dependencies were refreshed during starter setup.

## Checks

```sh
pnpm verify
pnpm audit --prod --audit-level high
pnpm exec playwright install chromium
docker build -f .neander/Dockerfile -t neander-app-starter:ci .
python3 scripts/test_entrypoint.py
pnpm test:production
```

`verify` runs types, ESLint, the health-contract unit test, repository lifecycle
policy tests and the standalone production build. Production verification starts
the built container with no external services, checks health/404/static assets,
renders the shell in Chromium at desktop and390px widths, and restarts it.
Screenshots go to ignored `test-results/`. CI runs `policy`, `app` and `production`
on pull requests and main pushes. It uses read-only repository permissions, no
cloud credentials, no template publication and no visibility-changing automation.
These checks establish the boilerplate only; add real application tests as scope
is implemented. See [testing](docs/testing.md).

## Start a private freelancer project

A Neander maintainer runs this from the starter checkout with their authenticated
GitHub CLI and existing Git identity:

```sh
python3 scripts/repository.py create \
  --repo neanderhq/your-project \
  --title 'Your Project' \
  --reviewer @sourabhagrawal
```

The operator creates a **private** repository from this template, initializes its
name/configuration and starter provenance, and applies required CI checks and
maintainer review to `main`. It never grants collaborator access. Finish the
[project kickoff](docs/kickoff.md): agree the complete scope, confirm reviewer
permissions, passing CI and Neander connection, then grant the authorized
freelancer access to that repository. GitHub template generation copies files,
not repository settings; the operator reapplies branch protection explicitly.
If setup fails after creation, preserve the private repo, inspect remote state
and finish setup. Never delete/regenerate or adopt an unrelated existing repo.

## Private until accepted

This reusable starter stays **private permanently**. Generated project repos stay
private throughout development and delivery review. Acceptance does not itself
change visibility. After the user accepts delivery and separately authorizes a
public release, a maintainer prepares the acceptance record and licensing, then
uses the guarded operator described in [acceptance](docs/acceptance.md).
No workflow changes repository visibility. Public release and registration in
Neander's template library are separate operations.

## Repository layout

- `app/`: empty framework shell and `/api/health`.
- `.github/`: CI, CODEOWNERS and pull-request checklist.
- `.neander/`: standalone Dockerfile, literal environment entrypoint and normal
  Neander Compose publishing recipe, with no database/environment requirements.
- `scripts/`, `tests/`: boilerplate checks and maintainer repository tooling.
- `docs/`: kickoff/scope/testing/acceptance guidance and source provenance.

Add authentication, database, roles, migrations and other capabilities only when
required by the agreed project. Commit their real tests and deployment recipe
requirements together. Private Neander publisher code stays in the backend repo.

## Provenance and licensing

Based on Neander's `starter-nextjs` commit
`653646e8d38472fcfcd0e4402a54ed0044a34124`, adapted with current dependency pins,
CI, private project lifecycle and kickoff tooling. This private starter is not
offered under an open-source license. Third-party packages retain their licenses.
A project needs a separately reviewed LICENSE before a public release.
