# Gate evidence — `feat/payments-scheduled-jobs`

Real results from a disposable environment. No production host, database or
credential was touched.

- **Branch:** `feat/payments-scheduled-jobs`
- **Final commit:** `8a7dd4b` (`test: keep the reminder/FAQ fixtures valid in a shared database`)
- **Base:** `origin/main` = `48b3091`
- **Commits:** `bc1d482` schema/migration → `b02b262` jobs/service → `0250d02` tests → `c4ace08` docs/web → `8a7dd4b` test fixtures
- **Date:** 2026-12-06

## Where it ran

- WSL **Ubuntu**, clone under the Linux home directory: `/root/gate/payments-scheduled-jobs` (not `/mnt/c`).
- Node `v24.22.3`, npm `11.19.1`, TypeScript `5.9.3`.
- PostgreSQL **16** and Redis 7 on `127.0.0.1`.
- Disposable database `gate_payments`, dropped and recreated, then
  `prisma migrate deploy` applied every migration from scratch.
- Jest always used `--maxWorkers=2`.

Environment for the run:

```
CI=true
DATABASE_URL=postgresql://postgres:gate@127.0.0.1:5432/gate_payments
PAYMENTS_RACE_DATABASE_URL=$DATABASE_URL
REDIS_HOST=127.0.0.1 REDIS_PORT=6379
NEXT_PUBLIC_API_URL=https://api.example.com   # unset for the web unit run, as CI does
```

## Results (final run, commit `8a7dd4b`)

| Gate | Command | Result |
|---|---|---|
| Prisma schema | `npx prisma validate --schema apps/api/prisma/schema.prisma` | **pass** |
| Migrations | `cd apps/api && npx prisma generate && npx prisma migrate deploy` | **pass** |
| API typecheck | `npx tsc -p apps/api/tsconfig.json --noEmit` | **pass** (0 errors) |
| API jest | `cd apps/api && npx jest --ci --maxWorkers=2` | **pass** — 67/67 suites, 1087/1087 tests |
| Gateway matrix | real Postgres, part of the API suite | **750/750 combinations passed** |
| Reconciliation DB suite | real Postgres | **pass** (lock, candidate window, no writes) |
| API e2e | `cd apps/api && npm run test:e2e -- --maxWorkers=2` | **pass** — 3 passed, 2 skipped |
| API build | `npm run build:api` | **pass** |
| Anatomy validators | heart + urinary + `npm run test:scripts` | **pass** |
| Web lint | `cd apps/web && npx eslint .` | **pass** |
| Web typegen | `cd apps/web && npx next typegen` | **pass** |
| Web typecheck | `npx tsc -p apps/web/tsconfig.json --noEmit` | **pass** |
| Web unit | `npm run test:unit --workspace=apps/web` | **pass** — 110/110 |
| Web build | `npm run build:web` | **pass** (67 routes) |
| Receipt verifier | `py_compile` + `test_normalize.py` + `test_cbe_links.py` + `test_security.py` | **pass** (all 18 + 11 + 3) |

Key evidence lines:

```
gateway-money matrix: ran 750/750 combinations
Test Suites: 67 passed, 67 total
Tests:       1087 passed, 1087 total
  110 passed (3.5s)          # Playwright unit
all 18 passed                # verifier test_security.py
```

## Honest note on discarded results

The **first** full run of the same gates failed two specs, both of which were
fixed before the final run:

1. `payments-scheduled.db.spec.ts` — the reconciliation fixture created three
   `PENDING` payments for one user, and the partial unique index
   `Payment_one_pending_per_user_idx` rejected the second. Fixed by giving each
   `PENDING` row its own student (`8a7dd4b`); the final run passed.
2. `apps/web/e2e-unit/support-faq.spec.ts` — the help centre count was pinned at
   12 articles; the two new renewal/expiry articles made it 14. Updated, and the
   final run passed 110/110.

The first run's results are therefore **not** claimed as green; only the run at
`8a7dd4b` above is.

## Environment caveats (not code issues)

- npm 11.19 in this WSL image gates dependency install scripts. They were
  approved **in the disposable clone only**, then `npm rebuild` ran; CI (node:24)
  is not affected and no repository file was changed by this.
- `web:unit` must run **without** `NEXT_PUBLIC_API_URL`, exactly as CI does; two
  `api-origin` assertions expect it unset. The build/typecheck gates set it.
- The verifier ran in a throwaway virtualenv because Ubuntu's system Python
  blocks pip upgrades (`typing_extensions` from `apt`). CI installs the same two
  wheels directly.

## What was not run

- No deployment, staging, or live Chapa call.
- No MR was opened by the agent (GitLab is source of truth; the user opens MRs).
- All three flags and `RENEWAL_WINDOW_DAYS` remain at their safe defaults
  (`PAYMENTS_RECONCILIATION_ENABLED=false`, `SUBSCRIPTION_SWEEPER_ENABLED=false`,
  `SUBSCRIPTION_REMINDERS_ENABLED=false`, `RENEWAL_WINDOW_DAYS=14`).
