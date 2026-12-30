# Merge rehearsal 2026-12-26 (local only — nothing pushed)

Heads rehearsed: `codex/adda-mb11-ma32-review` @ `b6af4c5e`,
`muse/adda-android-ci-fix` @ `8ba0dd92` (MA38–MA43),
`muse/adda-backend-next` @ `0a07fba3` (REV-04) + REV-05 batch on
top. `main` @ `30c7815f` untouched. Method: blob-SHA tree
comparison via GitHub contents API (no clone credentials on this
machine) + local suite runs on the assembled backend tree. This
is a rehearsal, not a merge; conflict claims are file-level.

CI context: b6af4c5e re-run — build/source/dart/verify success,
emulator failure (Muse 2 MA44), **server failure ×2, embedded
failure ×2**. The graph-lock fix alone did not clear
server/embedded; a second masked failure exists. A focused
diagnosis (exact b6af tree, real-PG + embedded) is running
separately. **Do not push codex until that diagnosis lands** —
except the REV-04/05 sync below if diagnosis proves it is the fix.

## Ancestry (verified from commit lists)

- codex b6af = PR7 candidate + merge MA33–MA37 + merge REV-03
  (`821beab2`) + future-rev/A7 fix (`9813b8da`) + graph-lock fix.
- cifix 8ba0 = MA37 (`efac5f2e`) + MA38–MA40 + MA41–MA43.
  Merge base with codex is MA37. cifix has **no REV-03/04 backend**.
- backend-next 0a07 = REV-03 sync (`95bd17d5`) + same two CI
  fixes re-applied (`e528d757`, `f25f7775`) + REV-04. No Android
  MA33+ content (apps tree is MA32-era, 75 files differ from codex).

## cifix (MA38–MA43) → codex: expected conflicts = none in code

- apps/mobile: 37 files differ codex↔cifix, **all under
  `apps/mobile/`** (MA38–MA43 delta). Codex side did not touch
  apps since MA37, so these take cifix versions cleanly.
  Owner: Muse 2. Muse 1 does not edit these.
- Non-Android: every codex↔cifix difference is REV-03/CI-fix
  content present on codex, absent on cifix (27 backend/test
  files + migrations 027/028 + object-store.mjs + 6 docs).
  Codex docs blob-identical to integration-next REV-03 docs;
  cifix docs are pre-REV-03. Resolution: keep codex versions.
  No evidence MA38–MA43 touched backend/docs.
- Therefore a real merge (or PR #8 merge after refreshing its
  base) should be conflict-free except possibly
  `docs/ADDA_PROGRESS.md` if Muse 2 edits it before merging —
  resolve by keeping codex/backend text and appending Android
  milestone lines (Muse 2 supplies them).

## REV-04 (+REV-05) backend → codex: file-level sync list

Backend files differing codex↔backend-next (sync these from
backend-next; this is the exact push set):
`services/network/{attachments,audit(new),calls,cleanup,database,
delivery,device-approval,inbox,meetups,mls,polls,relationships,
reminders,rpc,scheduled,server,sessions,transfer,turn}.mjs`,
`migrations/029-rev04-hardening.sql` (new),
`test/{attachments-next,calls-next,cleanup-next,delivery,inbox,
notifications-next}.test.mjs`, `test/rev04.test.mjs` (new),
plus REV-05: `cleanup/polls/sessions/config/server.mjs`,
`services/identity/provider.mjs`,
`test/{rev05,oidc-mock}.test.mjs` (new).
Docs to sync: `ADDA_API_CONTRACT.md`, `ADDA_PROGRESS.md`,
`ADDA_STAGING.md`, `staging/{Caddyfile.template,docker-compose.yml}`,
new `ADDA_BEARER_BINDING_DECISION.md`, `ADDA_KEYSTORE_CONTRACT.md`,
this file. Keep codex-only `ADDA_REVIEW_MB11_MA32_2026_12_22.md`.

**Do NOT sync from backend-next:** `.github/workflows/*` (all 4
differ; codex trigger lists are newer and the App 403s workflow
files anyway), `packages/network_dart/lib/client.dart` (backend
blob is older; codex version is current — local hybrid tree
already carries codex content, verified byte-identical), and
keep codex-only `packages/network_dart/test/attachment_contract.dart`.

Known deliberate divergence inside the sync set:
`sessions.mjs` A7 last-seen advisory-lock key differs
(codex `246187104` vs backend `246187106`) — two implementations
of the same fix. Syncing backend replaces codex's variant with
the variant exercised by the passing local real-PG suite below.
Flagged so nobody "merges" both keys back in.
`relationships.mjs` diff is comment wording + REV-04 A8/A10.

## Evidence: does REV-04 sync clear server/embedded?

Local assembled tree = backend-next REV-04 backend + codex
`client.dart` + codex `attachment_contract.dart` (i.e. the
post-sync backend side of codex), run 2026-12-26:
- Real PostgreSQL 17.5 (`/tmp/pg17`, port 55432):
  **123 tests, 121 pass / 0 fail / 2 skipped** (backup-restore
  container + Dart contract; no dart binary on this machine).
  Prior REV-04 record with Dart contract on: 122/123.
- Embedded PGlite full run here: **failed on /tmp tmpfs disk-full**
  (PG17 in /tmp, PGlite temp dirs) — environment failure, not
  code; affected suites embedded 16/16 with TMPDIR on workspace.
  Prior embedded record 118/119 not rerun in this batch.
- REV-05 additions: rev05 4/4 embedded, oidc-mock 3/3.
So the REV-04/05 backend tree passes real PG locally; embedded
full-suite evidence remains the prior 118/119 record.
Whether it clears CI depends on the second masked failure's
identity (diagnosis in flight): if the failure is in backend
code/tests that REV-04 changed, sync fixes it; if it is in the
Dart steps (`dart format/analyze`, attachment_contract) or CI
environment, backend sync will not move it — both jobs run the
Dart steps before `npm test`, and both failed, which is also
consistent with a Dart-step or shared-setup failure. Do not
claim the fix until diagnosis names the failing step/test.

## Exact sequence once diagnosis lands

If diagnosis proves REV-04/05 sync is the fix (or backend-side):
1. Muse 1 snapshot-pushes the sync list above onto
   `codex/adda-mb11-ma32-review` (one commit, message
   `INT: sync REV-04+REV-05 backend (CI second-failure fix)`),
   verifying head moves b6af4c5e → new SHA by readback.
   Workflows and Dart client untouched.
2. Wait for network-core server+embedded on the new head;
   read back job conclusions + APK artifacts (alpha-android /
   android-network-lab / alpha-preview runs) before claiming.
3. Merge cifix MA38–MA43 (PR #8 refreshed, or Muse 2 merges
   codex into cifix and pushes): apps take cifix, backend/docs
   keep codex. Muse 2 owns any apps conflict; Muse 1 owns docs.
4. Sync `muse/adda-integration-next` to the merged tree, state
   new exact base for Muse 2 MA44+ (emulator fix lands there).
5. Progress headline moves only with CI green + APK artifact
   readback + merged-tree suite evidence.

If diagnosis shows a Dart/CI-environment failure instead:
Muse 2 fixes Dart step on cifix (apps/packages scope), Muse 1
still syncs REV-04/05 backend in a separate commit after, so
the two fixes stay attributable. Emulator failure remains
Muse 2 MA44 either way; APK artifact evidence for b6af was
requested from Muse 2 (build job success ≠ artifact present;
source-reuse skip and 14-day retention both produce
success-without-artifact — see ADDA_PROGRESS.md).

## Update REV-05R (2026-12-26): MA50 is the integration vehicle

Supersedes the sequence above. Current heads: codex
`8ab173b1` (4 CI fixes + REV-04 sync + AVD harness; CI readback
pending owner/Muse 2 — **do not push codex until readback, so
the CI evidence stays attributable to exactly this tree**),
backend-next `52ed4ed` → REV-05R (this batch, backend-next
only), ci-fix `1e1af8bd` (MA47–MA49; Muse 2 exact-tree
719 pass/37 skipped/0 fail, integration audit zero mobile
conflicts vs codex, perf caches, Bangla/a11y — Muse 2-reported),
integration-next `821beab2`, main `30c7815f` untouched.

REV-05 rebased onto backend-next `52ed4ed`: only overlap was
`cleanup.mjs` + `ADDA_PROGRESS.md`. Cleanup merge keeps both
semantics and both counts: expired never-ended families reaped
first as `counts.sessionsExpired`, then the fix-batch
long-ended-or-expired clause; `counts.sessions` = total reaped.
Stricter cleanup-next test (`sessions=2`) and REV-05 test
(`sessionsExpired=1`) both pass unmodified. polls/sessions/
config/server/provider + rev05/oidc-mock tests were additive.
Gate prep added: `scripts/backup-drill.mjs` (disposable-loopback
only, ack-gated, credentials via env not argv, pg_dump/restore
into random drill DB + count verification; exits 2 where
pg_dump is absent — as on this machine, so no local drill
evidence claimed) + guard tests. `npm audit` retry: 403
policy_denied again — dependency status unverified, not clean.

### Expected delta/conflicts at MA50

Muse 2 MA50 rebases ci-fix MA38–MA49 onto codex `8ab173b1`.
Expectation (file-level, from prior rehearsal + Muse 2 audit):
apps/mobile takes ci-fix versions cleanly (codex did not touch
apps since the MA37 merge base; audit reports zero mobile
conflicts); backend/docs/workflows/Dart client keep codex
versions (ci-fix has no REV-03/04/05 backend). Only plausible
text conflict: `docs/ADDA_PROGRESS.md` if both sides appended —
resolve keep-codex + append Android milestone lines. Muse 1
does not merge `1e1af8bd` directly and does not edit apps/mobile.

### Exact execution sequence on CI-green readback of 8ab173b1

1. Owner/Muse 2 read back CI for codex `8ab173b1`: server +
   embedded conclusions, emulator result, APK artifacts
   (ORBIT-Alpha-USB / ORBIT-Network-Lab) with links. If red,
   stop: diagnose that tree, do not stack merges on it.
2. Muse 2 lands MA50 (ci-fix rebased onto `8ab173b1`) and
   reports head SHA + exact-tree Flutter counts. Muse 1
   verifies head readback and that the diff vs `8ab173b1` is
   apps/mobile-only (plus any progress-doc lines).
3. Muse 1 syncs REV-05R backend (backend-next head after this
   batch) onto the MA50 tree: services/network cleanup/polls/
   sessions/config/server, services/identity/provider,
   test/{rev05,oidc-mock,backup-drill-guard}, scripts/
   backup-drill.mjs, docs contract/gate/progress/rehearsal.
   Workflows, Dart client, apps/mobile untouched. One commit,
   head verified by readback. (If MA50 lands on a branch other
   than codex, sync onto that branch; codex stays frozen until
   step 1 readback either way.)
4. CI on the combined tree: server+embedded+Android build+
   emulator read back; APK link+SHA only from an actual artifact.
5. Sync `muse/adda-integration-next` to the combined tree;
   state it as Muse 2's new exact base for MA51 (REV-04/05
   client shapes) + MA52 (perf/Bangla gaps). Progress headline
   moves only after steps 1+4 evidence, not before.
