# CI workflow handover — owner to commit (GitHub App cannot push workflows)

Date: 2026-12-25. The Muse GitHub App route returns 403 for
`.github/workflows/**`, so Muse 1 cannot land this file. Owner (or
Muse 2 if its route allows): save the YAML below as
`.github/workflows/adda-network.yml` on `muse/adda-integration` and
push it with your own GitHub access. Until a run for a commit exists,
CI for that commit is **not** pending/passed — do not report it as such.

Purpose: real-PostgreSQL network tests (incl. backup/restore, which
skips without `ORBIT_TEST_DATABASE_URL`) + `npm audit` (blocked by
registry policy on Muse 1's machine, 403 `policy_denied` 2026-12-25)
on the muse branches, which existing workflows may not trigger on.

```yaml
name: Adda network (real PostgreSQL + audit)
on:
  push:
    branches:
      - muse/adda-backend-next
      - muse/adda-integration
    paths:
      - "services/**"
      - ".github/workflows/adda-network.yml"
  workflow_dispatch:
permissions:
  contents: read
jobs:
  network:
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:16-alpine
        env:
          POSTGRES_DB: adda_test
          POSTGRES_USER: adda
          POSTGRES_PASSWORD: adda_test_only
        ports: ["5432:5432"]
        options: >-
          --health-cmd "pg_isready -U adda -d adda_test"
          --health-interval 5s --health-timeout 3s --health-retries 10
    env:
      ORBIT_TEST_DATABASE_URL: postgres://adda:adda_test_only@127.0.0.1:5432/adda_test
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: npm
          cache-dependency-path: services/network/package-lock.json
      - name: Install
        working-directory: services/network
        run: npm ci
      - name: Dependency audit
        working-directory: services/network
        run: npm audit --audit-level=high
      - name: Network tests (real PostgreSQL)
        working-directory: services/network
        run: npm test
```

Notes for whoever lands it:
- Confirm `npm test` in `services/network/package.json` is the full
  suite entrypoint; adjust the run line if the script name differs.
- The test password above is a disposable CI-only credential for a
  throwaway service container, never a real secret.
- First run evidence to report back: run URL, test counts incl.
  backup/restore un-skipped, audit result. That closes the
  real-PostgreSQL + dependency-audit gates; embedded PGlite results
  alone do not.
