# Neander Time Tracking

Neander Time Tracking is an open-source team time-tracking application, inspired by Harvest's time and approval workflows. Record time with a timer or manual entries, organize clients and projects, submit weekly timesheets and review team effort. Neander Time Tracking has its own branding and implementation and is not affiliated with Harvest.

![Neander Time Tracking timesheet](.neander/thumbnail.png)

## Use with Neander

Neander Time Tracking is a reusable [Neander](https://neander.ai) template. Selecting it creates an ordinary project from a pinned source revision, with fresh Git history. The initial Publish uses a verified application image, runs PostgreSQL migrations and initializes fictional sample data. Continue by prompting Neander to edit your project, then republish through the normal workflow.

The public repository contains the application, publishing recipe, sample data and credential-free CI. Neander's private publisher builds and verifies committed source, scans the actual image and registers completed releases. It stores images in Artifact Registry and release metadata/gallery assets in Cloud Storage; source stays on GitHub. This repository is not a hosted demo, and selecting a template does not update someone else's project.

## Run locally

Install [mise](https://mise.jdx.dev), Docker and PostgreSQL client tools. The pinned runtime is Node **24.22.3** and pnpm **11.18.0**.

```sh
mise trust
mise install
mise exec -- pnpm install --frozen-lockfile --ignore-scripts
docker compose -f .neander/compose.local.yaml up -d postgres
cp .env.example .env.local
```

Edit `.env.local` with independently generated `BETTER_AUTH_SECRET`, `JOB_TICK_SECRET` and `DEMO_PASSWORD` (at least 32 random characters each). Keep them out of Git. Export `DATABASE_URL` for the migration command, or load only your own trusted local environment into the shell.

```sh
DATABASE_URL=postgres://tempo:tempo@127.0.0.1:5433/tempo_test mise exec -- pnpm db:migrate
mise exec -- pnpm db:seed:template
mise exec -- pnpm dev
```

Publish through Neander for the managed identity, mail and scheduling services. The normal workspace entry offers **Set up Neander Time Tracking** when the database is empty. Verify the email address you published with in Neander. Use that email link to create your workspace, then create a client and project and invite the first manager and member.

The catalog sample contains six fictional accounts at the reserved `tempo.test` domain: `admin`, `manager-001`, and `member-001` through `member-004`. Sign in using the generated `DEMO_PASSWORD` against managed or disposable test identity. The seed creates five weeks of sample time, clients, projects and review history. Running it again preserves edited records and password data. Omit it for first-company setup. The larger `pnpm db:seed` performance fixture is separate and restricted to a disposable loopback database.

## Stack and checks

Next.js App Router, React, TypeScript, Drizzle, PostgreSQL and Neander tenant authentication. Admins manage the workspace; managers review assigned teammates; members record their own time. Authorization is enforced server-side and company foreign keys constrain related data.

```sh
mise exec -- pnpm verify
mise exec -- pnpm exec playwright install --with-deps chromium
mise exec -- pnpm test:ui
mise exec -- pnpm test:first-use
```

`pnpm test` uses an explicitly supplied disposable `TEST_DATABASE_URL`, or starts and removes its own local PostgreSQL cluster using PostgreSQL executables on `PATH`. Never point checks at a live application database. Public CI runs those tests, dependency audits, CodeQL and production-image security/browser checks.

`.neander/compose.yaml` is the ordinary Publish recipe. `.neander/template.yaml` owns catalog text, gallery paths and verification/seed commands. See [testing](docs/testing.md), [limitations](docs/limitations.md), [backup and recovery](docs/backup-recovery.md) and [security](SECURITY.md).

## Email and scheduled work

Neander Time Tracking sends invitations, password resets and approved reminder types through Neander-managed email. The managed email binding supplies `NEANDER_EMAIL_API_URL` when the AWS foundation enables send recovery. Check **Settings → Email delivery** for delivery outcomes. When email is unavailable, an admin can make a private invitation link; it works once and expires. New accounts require the link delivered to the invited address. Existing accounts can accept a shared link after signing in with the invited address. Reserved `.test` addresses are never sent.

The managed schedule calls Neander Time Tracking through a provisioned function once a minute, including when the app is idle. Keep generated runtime secrets stable so existing encrypted mail jobs can still be read. A managed request uses the same durable job ID and email content when recovering a lost queue acknowledgement. Neander Time Tracking checks the provider receipt after Neander queues the email. See [limitations](docs/limitations.md) for delivery details.

## License

[MIT](LICENSE). Third-party packages retain their own licenses. The starter provenance is recorded in [docs/starter-provenance.json](docs/starter-provenance.json).
