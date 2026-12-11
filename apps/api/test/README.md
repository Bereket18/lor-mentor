# API e2e suites

These suites boot real HTTP modules against a single disposable Postgres
(`DATABASE_URL` must name an e2e/test/disposable/qa database) and mutate the
same rows, so they run **serially**: `test/jest-e2e.json` sets
`"maxWorkers": 1`.

Why: `support-auth` notifies every `ADMIN`/`SUPER_ADMIN` in the database while
other suites create and delete their own admins, so parallel runs race on
`Notification_userId_fkey` and fail a suite's teardown. Both the GitLab
`api:e2e` job and the GitHub `node` job call `npm run test:e2e`, so the serial
default covers both. A CLI `--maxWorkers=N` still overrides it for a one-off
local run.
