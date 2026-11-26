# Development guidance

- Read README.md for the pinned runtime, setup and check commands.
- Use feature branches and PRs. Keep required CI and branch protections intact; do not add automatic review assignments or required approvals.
- Run `pnpm verify` and relevant production checks for code changes.
- Before Next.js changes, read the installed `node_modules/next/dist/docs/` guide.
- Keep secrets in ignored local environment files, never in source or logs.
- Update `.neander/compose.yaml` with any new runtime requirements; keep migrations
  explicit and use isolated test data when persistence is added.
- Publish approved source through Neander without bypassing protected-main rules.
- Keep the repository private until its owner authorizes release after acceptance.

## Development setup

Runtime versions are pinned in `mise.toml`. Install dependencies with `pnpm install --frozen-lockfile`, start the app with `pnpm dev`, and run checks with `pnpm verify`. Application source lives in `app/`; see README.md for further details.
