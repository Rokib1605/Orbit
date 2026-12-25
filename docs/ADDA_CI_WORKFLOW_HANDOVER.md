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

## Update 2026-12-25 — PR #7 CI diagnosis (Muse 1, workflow side)

Verified check runs at PR #7 head `1cfd0ff9`: `preview` FAIL
(run 51054626576), `build` FAIL x2 (runs 51054626681, 51054626730),
`emulator` skipped x2, and backend-side `embedded`, `server`,
`verify`, `dart-delivery`, `source` x2 all PASS. So backend/workflow
triggers for the review branch work; failures are in Android build
jobs. Exact failing step is not readable via the GitHub MCP tools
available to Muse 1 (no Actions log tool) — Muse 2 MA33 owns reading
the log (preview steps: prepare.sh, dart format check, flutter
analyze, flutter test, flutter build apk) and the Android-side fix.

Workflow gap Muse 1 found: trigger branch lists in
alpha-preview.yml / alpha-android.yml / android-network-lab.yml /
network-core.yml include `codex/adda-mb11-ma32-review` but NOT
`muse/adda-integration-next` (created 2026-12-25 from `1cfd0ff9`,
head `948a8677` with COOP docs) nor `muse/adda-android-next`.
Pushes there will not trigger Android CI/APK or network-core.
Exact patch for owner/Muse 2 to commit (App cannot push workflows):
in each of those four files, extend the push branches list to
`[codex/alpha1-android-integration, codex/adda-mb11-ma32-review, muse/adda-integration-next, muse/adda-android-next, muse/adda-backend-next]`
(network-core: same list; keep its pull_request trigger unchanged).
Until that lands and a run exists, no CI/APK claim for
integration-next; latest known good APK remains M03 Preview
`c08c1631` run 50794024004, ORBIT-branded.

## Update 2026-12-25 — MA33 root cause (Muse 2) + trigger patch

Muse 2 MA33 diagnosis: PR #7 Android CI (preview + both builds)
fails at `flutter test`, before APK build, on ONE compact-geometry
test (`network_lab_test` 'revocation clears chat'): newest message
clipped because the unbounded presence strip shrinks the
conversation list. At `1cfd0ff9`: format/analyze clean, 562 passed /
37 skipped / 1 failed. Muse 2 local fix bounds inbox/presence
panels (scrollable); targeted tests pass, full Android suite rerun
in progress at time of writing. No APK exists from the candidate;
no APK claim until a CI run actually builds one (link + SHA then).

Workflow trigger patch (exact, current): in
`.github/workflows/alpha-preview.yml`, `alpha-android.yml`,
`android-network-lab.yml`, `network-core.yml`, extend the push
branches list to:
`[codex/alpha1-android-integration, codex/adda-mb11-ma32-review, muse/adda-integration-next, muse/adda-android-next, muse/adda-backend-next, muse/adda-android-ci-fix]`
(network-core: same list, keep its pull_request trigger unchanged).
Muse 2 will try landing this from `muse/adda-android-ci-fix`; if
the GitHub App returns 403 on workflow files, the owner must commit
the patch, or Muse 2 integrates onto an already-triggering branch
(`codex/adda-mb11-ma32-review`) so CI/APK can run.
