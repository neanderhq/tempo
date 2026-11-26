# Performance

Timings for the main read and export paths on the 200-person synthetic seed
(`scripts/seed-data.mjs`). They are local measurements on a developer laptop,
not production figures.

## How to run

```sh
timeout 900 pnpm perf
```

`scripts/perf.mjs` starts a throwaway PostgreSQL cluster on 127.0.0.1:5434
(or uses `TEST_DATABASE_URL` if it points at a loopback database; anything else
is refused), runs the migrations from zero, loads the two-company seed with a
random local password, runs `ANALYZE`, then measures. It prints a Markdown
table and writes `perf-results.json` (ignored by git). The cluster is stopped
and deleted when the script ends.

## Method

- The real route handlers are called in-process, the same way the integration
  tests call them. The session lookup is the only thing replaced (fixture
  sessions for `admin@northwind.test`, `manager-001@northwind.test` and
  `member-001@northwind.test`); membership checks, visibility rules and all
  database work are real.
- Each scenario runs 2 warm-up calls, then 10 timed calls measured with
  `performance.now()`. Timing includes reading the whole response body, so the
  streamed CSV exports are measured end to end.
- Median is the mean of the 5th and 6th of the 10 sorted runs. p95 is
  nearest-rank, which with 10 runs is the slowest run.
- Review queues use 25 rows per page. "Later page" is the last page of the
  unfiltered queue. Filters use member-001's own id, team, first project and
  that project's client over the full seeded range; the date-range scenario
  covers two weeks (2026-10-26 to 2026-11-08).
- The import scenario is a dry run of 1,000 generated, valid time rows for
  seeded members on their own projects. Each run uses a fresh idempotency key,
  so every run validates the full file.

## Fixes made from these measurements

| Scenario | Before | After | Cause and change |
| --- | ---: | ---: | --- |
| Entries CSV export, slowest of 10 runs | 13,725 ms (median 604 ms) | 599 ms (median 590 ms) | The benchmark measured a freshly bulk-loaded database before autovacuum had gathered planner statistics; without them the export query uses a much slower plan. Reproduced directly: 13.6–13.9 s per run until autovacuum analyzed `time_entries`, then 0.59 s. The export route was not changed; `scripts/perf.mjs` now runs `ANALYZE` after seeding. |
| Reports GET, admin, full 8 weeks | 1,289 ms median | 21 ms median | Part statistics (as above), part the route itself: it loaded every visible entry (40,000 joined rows) into the app only to add up totals and count groups. `EXPLAIN ANALYZE` showed about 15 ms of database time either way, so the cost was transferring and building those rows. Totals and group counts are now one aggregate query using the same shared visibility predicate; the response shape is unchanged. With statistics but before this change the route took about 225 ms. |
| Reports GET, manager | 56 ms median | 8 ms median | Same route change. |
| Review queues, client filter | 70–97 ms median | 2–8 ms median | Missing planner statistics only. Once analyzed they are in line with the project filter, so no index or query change was needed. |

No migration was added.

## Results
Generated 2026-11-23T19:00:20.218Z · 2 warm-up + 10 timed runs per scenario · route handlers called in-process (no HTTP or browser) · p95 is nearest-rank, so with 10 runs it is the slowest run.

**Machine:** Node v24.22.3 · Darwin 27.2.0 arm64 · Apple M5 Pro (18 cores) · 48 GB RAM · PostgreSQL 17.12 (Homebrew)

**Dataset:** 2 companies · 204 people (200 in Northwind Studio) · 63 projects · 40800 time entries · 1632 timesheets · 2026-09-28 to 2026-11-22 · entries export 40000 rows · approved export 398 rows

| Scenario | As | Result | Median ms | p95 ms |
| --- | --- | --- | ---: | ---: |
| Weekly timesheet GET | member-001@northwind.test | 25 entries | 2.2 | 2.7 |
| Review missing: page 1 | manager-001@northwind.test | 25 of 33 | 2.2 | 2.7 |
| Review missing: page 2 | manager-001@northwind.test | 8 of 33 | 2 | 2.4 |
| Review missing: person filter | manager-001@northwind.test | 3 of 3 | 1.5 | 1.7 |
| Review missing: team filter | manager-001@northwind.test | 17 of 17 | 1.7 | 4.3 |
| Review missing: project filter | manager-001@northwind.test | 9 of 9 | 2.4 | 2.5 |
| Review missing: client filter | manager-001@northwind.test | 9 of 9 | 2.4 | 2.8 |
| Review missing: date range (2 weeks) | manager-001@northwind.test | 16 of 16 | 1.5 | 1.7 |
| Review submitted: page 1 | manager-001@northwind.test | 25 of 32 | 2.3 | 2.7 |
| Review submitted: page 2 | manager-001@northwind.test | 7 of 32 | 2.3 | 2.5 |
| Review submitted: person filter | manager-001@northwind.test | 2 of 2 | 1.8 | 5.3 |
| Review submitted: team filter | manager-001@northwind.test | 16 of 16 | 1.9 | 2.3 |
| Review submitted: project filter | manager-001@northwind.test | 8 of 8 | 2.5 | 2.8 |
| Review submitted: client filter | manager-001@northwind.test | 8 of 8 | 2.4 | 2.7 |
| Review submitted: date range (2 weeks) | manager-001@northwind.test | 16 of 16 | 2 | 2.3 |
| Review changes_requested: page 1 | manager-001@northwind.test | 25 of 31 | 2.3 | 2.6 |
| Review changes_requested: page 2 | manager-001@northwind.test | 6 of 31 | 1.9 | 2.2 |
| Review changes_requested: person filter | manager-001@northwind.test | 1 of 1 | 1.5 | 5 |
| Review changes_requested: team filter | manager-001@northwind.test | 15 of 15 | 1.8 | 2 |
| Review changes_requested: project filter | manager-001@northwind.test | 7 of 7 | 2.5 | 2.9 |
| Review changes_requested: client filter | manager-001@northwind.test | 7 of 7 | 2.5 | 2.9 |
| Review changes_requested: date range (2 weeks) | manager-001@northwind.test | 0 of 0 | 1.1 | 1.4 |
| Review approved: page 1 | manager-001@northwind.test | 25 of 32 | 2.2 | 2.4 |
| Review approved: page 2 | manager-001@northwind.test | 7 of 32 | 2 | 2.3 |
| Review approved: person filter | manager-001@northwind.test | 2 of 2 | 1.6 | 5 |
| Review approved: team filter | manager-001@northwind.test | 16 of 16 | 1.9 | 2.1 |
| Review approved: project filter | manager-001@northwind.test | 8 of 8 | 2.6 | 2.8 |
| Review approved: client filter | manager-001@northwind.test | 8 of 8 | 2.6 | 2.7 |
| Review approved: date range (2 weeks) | manager-001@northwind.test | 0 of 0 | 1 | 1.2 |
| Review missing: page 1 | admin@northwind.test | 25 of 407 | 2.1 | 2.4 |
| Review missing: page 17 | admin@northwind.test | 7 of 407 | 2.1 | 2.5 |
| Review missing: person filter | admin@northwind.test | 3 of 3 | 1.3 | 1.4 |
| Review missing: team filter | admin@northwind.test | 25 of 51 | 1.8 | 2 |
| Review missing: project filter | admin@northwind.test | 21 of 21 | 4.3 | 4.4 |
| Review missing: client filter | admin@northwind.test | 25 of 41 | 5.4 | 6.2 |
| Review missing: date range (2 weeks) | admin@northwind.test | 25 of 101 | 1.7 | 1.9 |
| Review submitted: page 1 | admin@northwind.test | 25 of 398 | 2.3 | 2.6 |
| Review submitted: page 16 | admin@northwind.test | 23 of 398 | 4.5 | 4.7 |
| Review submitted: person filter | admin@northwind.test | 2 of 2 | 1.5 | 1.7 |
| Review submitted: team filter | admin@northwind.test | 25 of 50 | 2 | 2.2 |
| Review submitted: project filter | admin@northwind.test | 20 of 20 | 6.7 | 6.9 |
| Review submitted: client filter | admin@northwind.test | 25 of 40 | 7.9 | 8.7 |
| Review submitted: date range (2 weeks) | admin@northwind.test | 25 of 100 | 2.1 | 2.4 |
| Review changes_requested: page 1 | admin@northwind.test | 25 of 397 | 2.3 | 2.7 |
| Review changes_requested: page 16 | admin@northwind.test | 22 of 397 | 4.3 | 4.5 |
| Review changes_requested: person filter | admin@northwind.test | 1 of 1 | 1.4 | 1.8 |
| Review changes_requested: team filter | admin@northwind.test | 25 of 49 | 2 | 2.3 |
| Review changes_requested: project filter | admin@northwind.test | 19 of 19 | 6.9 | 8.2 |
| Review changes_requested: client filter | admin@northwind.test | 25 of 39 | 8 | 8.4 |
| Review changes_requested: date range (2 weeks) | admin@northwind.test | 25 of 100 | 1.8 | 1.9 |
| Review approved: page 1 | admin@northwind.test | 25 of 398 | 2.3 | 2.5 |
| Review approved: page 16 | admin@northwind.test | 23 of 398 | 4.4 | 5.1 |
| Review approved: person filter | admin@northwind.test | 2 of 2 | 1.4 | 1.7 |
| Review approved: team filter | admin@northwind.test | 25 of 50 | 2.1 | 2.4 |
| Review approved: project filter | admin@northwind.test | 20 of 20 | 6.8 | 10.2 |
| Review approved: client filter | admin@northwind.test | 25 of 40 | 7.9 | 8.3 |
| Review approved: date range (2 weeks) | admin@northwind.test | 25 of 99 | 1.8 | 2 |
| Reports GET (full range) | manager-001@northwind.test | 19584000 s total | 8.3 | 9.4 |
| Reports GET (full range) | admin@northwind.test | 230400000 s total | 21 | 21.3 |
| Entries CSV export (full range) | admin@northwind.test | 40000 rows | 590.1 | 599.3 |
| Approved CSV export | admin@northwind.test | 398 rows | 26 | 26.4 |
| Time import dry-run (1,000 rows) | admin@northwind.test | 1000 rows, 0 errors | 287.9 | 294.6 |

## Limitations

- Local laptop (Apple Silicon, local PostgreSQL over loopback), not the
  production host or a managed database. Network latency to a remote database
  is not included.
- Handlers are called in-process: no HTTP server, no Next.js request pipeline,
  no browser rendering and no real Better Auth session lookup.
- One user at a time; there is no concurrent load test.
- The dataset is synthetic and evenly distributed (25 entries per person per
  week, 8 weeks). Real data with more history or uneven distribution may behave
  differently.
- Results are for a database with current statistics. Immediately after a large
  bulk load (seeding, a restore or a very large import), PostgreSQL may run the
  entries export about 20 times slower until autovacuum analyzes the tables,
  usually within a minute. Running `ANALYZE` after such loads avoids that window.
- 10 timed runs give a rough p95 only.
