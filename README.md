# Tempo

Tempo is an open-source team time-tracking application, inspired by Harvest's time and approval workflows. Record time with a timer or manual entries, organize clients and projects, submit weekly timesheets and review team effort. Tempo has its own branding and implementation and is not affiliated with Harvest.

![Tempo timesheet](.neander/thumbnail.png)

## Use with Neander

Tempo is a reusable [Neander](https://neander.ai) template. Selecting it creates an ordinary project from a pinned source revision, with fresh Git history. The initial Publish uses a verified application image, runs PostgreSQL migrations and initializes fictional sample data. Continue by prompting Neander to edit your project, then republish through the normal workflow.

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

Edit `.env.local` with independently generated `BETTER_AUTH_SECRET`, `COMPANY_SETUP_KEY`, `JOB_TICK_SECRET` and `DEMO_PASSWORD` (at least 32 random characters each). Keep them out of Git. Export `DATABASE_URL` for the migration command, or load only your own trusted local environment into the shell.

```sh
DATABASE_URL=postgres://tempo:tempo@127.0.0.1:5433/tempo_test mise exec -- pnpm db:migrate
mise exec -- pnpm db:seed:template
mise exec -- pnpm dev
```

Open [localhost:3000](http://localhost:3000/login). The fictional workspace has six accounts at the reserved `tempo.test` domain: `admin`, `manager-001`, and `member-001` through `member-004`. Sign in using your generated `DEMO_PASSWORD`. The seed creates two weeks of sample time, clients, projects and review history. Running it again preserves edited records and password hashes. It never executes during a normal HTTP request.

For an empty application without sample data, omit the seed and use `/setup` with your own setup key. The larger local performance fixture (`pnpm db:seed`) is separate, restricted to a disposable loopback database and unnecessary for template use.

## Stack and checks

Next.js App Router, React, TypeScript, Drizzle, PostgreSQL and Better Auth. Admins manage the workspace; managers review assigned teammates; members record their own time. Authorization is enforced server-side and company foreign keys constrain related data.

```sh
mise exec -- pnpm verify
mise exec -- pnpm exec playwright install --with-deps chromium
mise exec -- pnpm test:ui
```

`pnpm test` uses an explicitly supplied disposable `TEST_DATABASE_URL`, or starts and removes its own local PostgreSQL cluster using PostgreSQL executables on `PATH`. Never point checks at a live application database. Public CI runs those tests, dependency audits, CodeQL and production-image security/browser checks.

`.neander/compose.yaml` is the ordinary Publish recipe. `.neander/template.yaml` owns catalog text, gallery paths and verification/seed commands. See [testing](docs/testing.md), [limitations](docs/limitations.md), [backup and recovery](docs/backup-recovery.md) and [security](SECURITY.md).

## Optional email and scheduled work

Email delivery requires your own Resend key, verified `EMAIL_FROM` sender and `EMAIL_DISPATCH_ENABLED=1`. Nothing is delivered without all three; `.test` recipients are never sent. The admin Email & jobs page reports delivery outcomes. No provider credential is included.

The in-process worker runs while the application is awake. On a service that scales to zero, reliable reminders require an authenticated external runner calling `POST /api/jobs/tick` with the generated `JOB_TICK_SECRET`, or an always-on runtime. This repository does not provision an external scheduler. Changing the auth secret can make existing encrypted mail jobs unreadable; keep runtime secrets stable.

## License

[MIT](LICENSE). Third-party packages retain their own licenses. The starter provenance is recorded in [docs/starter-provenance.json](docs/starter-provenance.json).
