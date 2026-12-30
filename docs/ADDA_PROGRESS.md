# Adda progress — Muse 1 + Muse 2 (ChatGPT unavailable)

Stamp: 2026-12-26 (Asia/Dhaka). Supersedes stale handovers when heads move;
update this file in place at each checkpoint.

## Progress in 100

- **Backend: 90/100** (REV-03 + CI lock fix + REV-04 hardening;
  local real-PostgreSQL 17.5 full suite 123 tests 122 pass/0 fail/
  1 skipped (backup-restore needs CI container), Dart contract on;
  CI green not yet read back, so no score move)
- **Android: ~80/100** (MA41–MA43 @8ba0dd92, Muse 2-reported
  flutter 665/37/0; release audit blockers below)
- **Integration: ~65/100** (PR #7 codex branch @b6af4c5e with CI
  lock fix; MA38–MA43 @8ba0dd92 not yet merged onto it; emulator
  job failing, no APK artifact read back)
- **Security/E2EE: ~55/100** (MLS coordination only, no library/
  crypto, real IdP absent, a05 off; A11 bearer binding decided
  DPoP-target, not implemented — docs/ADDA_BEARER_BINDING_DECISION.md)
- **Deployment: ~40/100** (staging templates only, no host/Docker
  verification, no deployment; no android/ shell or manifest
  committed — CI prepare scripts generate the debug shell, release
  signing secrets are an owner input, excess-permissions flagged
  by MA43 audit for Muse 2 MA44)
- **Overall: 78/100** (unchanged until CI green + APK artifact +
  MA38–MA43 integration are verified by readback; 0/56 features
  promoted to real-auth+E2EE+device+staging evidence)

## CI root cause (PR #7, 2026-12-26)

Server job failure at workers.test relationships.create →
lockAccounts was NOT a timeout convoy: relationships.transaction
calls accounts(db,uid) but five callers passed uid-only lambdas,
so uid bound to the db client object and the advisory-lock query
received the client as $1. Real pg driver threw "Converting
circular structure to JSON"; embedded PGlite coerced the object
to a string and silently locked a constant wrong key, masking it
locally. Reproduced exactly on local PostgreSQL 17.5, fixed by
(_db,uid) lambdas + uuid check in lockAccounts + lock-params
regression test. Pushed backend-next f25f7775, codex b6af4c5e.
Embedded-job failure cause is separate and not yet evidenced
(Dart contract passes locally embedded+server with codex Dart
client); first failing embedded test name still needed from
Actions log if it stays red at b6af4c5e.

APK artifacts: alpha-android build job uploads ORBIT-Alpha-USB,
android-network-lab uploads ORBIT-Network-Lab, alpha-preview
uploads ORBIT-Alpha-M03-Preview (14-day retention), only when the
build job actually runs (source job may skip it by reusing an
identical-source APK from an earlier push run). Artifacts attach
to the workflow run, not the PR. Build success + no artifact in
the run means build was skipped by source-reuse or the artifact
expired/was read from the wrong run. Emulator job failure is
tests/alpha-avd.sh (Muse 2 MA44 scope).

## Verified live heads (2026-12-26)

| Branch | Head | Note |
|---|---|---|
| `main` | `30c7815f2907a6255847417733573cadf2b89ad9` | untouched, owner approval to merge |
| `codex/adda-mb11-ma32-review` (PR #7) | `b6af4c5efad14f769c32ead0efecdd2a3f798071` | REV-03 + future-rev/A7 fix + graph-lock CI fix; CI readback pending |
| `muse/adda-backend-next` | `f25f77758e7b955f212f676eb538821e05c0c30b` | same CI fix; REV-04 batch follows |
| `muse/adda-android-ci-fix` (Muse 2) | `8ba0dd92fc34382fa5c806bbcc3c2919a7693c98` | MA41–MA43, flutter 665/37/0 per Muse 2; MA44+ may move it |
| `muse/adda-integration-next` | `821beab2b68a6d0169ac8c5db728c8a243284920` | REV-03; sync to integrated tree after MA38–MA43 merge, new head to be stated for Muse 2 |

## Milestones this round

| ID | SHA | Tests actually run | Mocked / blocked | Reviewer check first |
|---|---|---|---|---|
| COOP-01 cooperation/architecture/Muse2 assignment | `7a18a8c9`, `ae71c3fa` on backend-next | docs only | Muse 2 receipt unconfirmed | role/branch model, review-risk honesty |
| GATE-01 feasibility | local only | flags+config 8/8 (5.3 s); load smoke 8 clients 0 errors | no Docker/PostgreSQL/Rust here; npm audit 403 policy | compose fix below; CI handover |
| GATE-02 compose fix | pending push | YAML parse: services={app,db}, volumes={adda-staging-db} | Docker run unverified (no Docker here) | `app:` now under `services:`, was nested under `volumes:` |
| LOAD-01 rerun | local only | 25 clients/20 s: send p50 495.8/p95 1724.7 ms, 0 errors, RSS 445→454 MB; 50 clients: p50 228.3/p95 527.7 ms, 0 errors, RSS 557→656 MB. Embedded PGlite, loopback, synthetic; 25-client run far worse than MB20 (p95 56 ms) — variance/contention suspected, **no capacity claim**; rerun quiet + real PG | real-PG load mode not in script | do not quote as capacity evidence |
| SPOT-01 targeted tests | local only | security-next+auth-device-next+history-next+meetups-next: 5 pass/0 fail (18.8 s) | embedded PGlite only | logout_all isolation, history redaction, meetup privacy |
| INT-01 integration branch | created @`7298565e` | head read back in create result | Android content integration: ancestry main+snapshot; exact steps below | backend delta file list vs integration tree |

Full suite rerun 2026-12-25 on local backend-next snapshot (pre-PR7
review fixes): 96 tests, 94 pass, 0 fail, 2 skipped, 230 s, embedded
PGlite. PR #7 CI at 1cfd0ff9: server/embedded PASS; earlier candidate
d9d19736 real-PostgreSQL server job 97/97 incl. backup/restore
(recorded in docs/ADDA_REVIEW_MB11_MA32_2026_12_22.md).

## Blocked / mocked (unchanged gates)

Real IdP (Zitadel vs Logto owner choice, domain/App Links, SMS),
MLS library/Android binding (no Rust/Flutter toolchain here; OpenMLS
spike belongs on CI/Muse 2 machine, flag `a05` off), FCM/APNs +
push-token sealed vault, object store, TURN host, staging VPS/Docker
host, real PostgreSQL (CI workflow handover:
`docs/ADDA_CI_WORKFLOW_HANDOVER.md`, owner must commit workflow file —
GitHub App 403), dependency audit (403 registry policy here), two
physical phones. No fake crypto/auth/calls/push as production;
synthetic data only; unreviewed features flagged off.

## Android integration exact steps (ancestry blocks plain merge)

Muse 2 branch ancestry is main + content snapshot, integration is
`7298565e` line; a plain merge would drag unrelated history. Safe path:
1. Muse 2 cuts new branch from `muse/adda-integration` (after backend
   delta lands) and cherry-picks/reapplies only `apps/mobile/**`
   content from `3e1c8138` (incl. `B01_B06_UI_REPORT.md`, absent on
   integration), resolving conflicts in favour of integration for
   non-Android files.
2. Or Muse 1 snapshot-pushes an `apps/mobile` tree supplied by Muse 2
   as a checkpoint ZIP. Muse 1 does not redesign Android UI either way.
3. CI builds debug APK; report link + SHA-256 only if actually built.
   Latest known good APK remains M03 Preview `c08c1631` run
   50794024004, ORBIT-branded.

## Owner decisions needed

1. Merge to `main`? (not done; approval required)
2. IdP: Zitadel (passkey/MFA-first) vs Logto (phone/code-first)?
   Domain for issuer + App Links; SMS budget if OTP.
3. Staging host/VPS + Docker host for real PostgreSQL + compose verify.
4. FCM project (push), object-store provider, TURN host.
5. Commit `.github/workflows/adda-network.yml` from
   `docs/ADDA_CI_WORKFLOW_HANDOVER.md` (App cannot push workflows).
6. Two-phone test session once Muse 2 wiring + APK land.

## Next copy-paste for Muse 2

Full assignment: `docs/MUSE2_ASSIGNMENT.md` (already queued via the
direct Muse connection; receipt unconfirmed). Short version: verify
heads first (`muse/android-b01-b06-ui` @`3e1c8138`, contracts
@`3cd1b583` on backend-next, integration branch created @`7298565e`);
wire sessions_list/logout_all, devices activity/thumbprint + Keystore,
history pagination, meetups, notification prefs, call SDP/ICE
signalling states, MLS key-package UI behind `a05` off; comfort UX
rules in the assignment; APK via CI + SHA only if built; report
SHA/tests-run/blocked/contract-mismatches per milestone.

## REV-01 adversarial fixes (2026-12-25, after checkpoint above)

Adversarial review verdict: not promotable beyond lab/synthetic.
Cross-checked against PR #7 review fixes (already fixed there:
notification per-recipient dedup/mute, call cursor+device binding,
attachment digest/idempotent completion, cleanup grants/sessions,
MLS commit-fetch roster floor, compose nesting). Fixed in REV-01 on
top of PR #7 tree: H1 prototype flags default-off in staging,
forced-off in production, config rejects prototype-on in production;
H2 send/edit fail closed while room MLS group suspended; H3 rate
limits expanded (edit/delete/heart/sync/accept/friends/rooms/create/
add_member/device_revoke/presence/chat_pref/meetup/poll/mls claim+
register+commit/attachment grant+reserve/call poll+state+incoming)
and keyed by resolved account+device (rotation cannot reset), no
unexpired-bucket eviction; L1 exact-field allowlists for mls_commit/
welcome_queue/group_create/state/claim/fetch; M1 group-room MLS
create owner-only; M5 scheduled reschedule 366-day horizon; M6
meetup list upcoming/non-cancelled only + strict ISO startsAt.
Tests run: adversarial-rev01+flags+config+meetups-next+security-next
11 pass/0 fail; mls-next+mls+delivery+scheduled+history-next
24 pass/0 fail/1 skipped (embedded PGlite, local snapshot with PR7
versions of edited files). Full suite not rerun after REV-01 yet.
Still open from review: H2 plaintext fields (polls/meetups) promotion
blocker, H3 refresh-per-IP behind proxy, M1 roster client-asserted/
claim drain/stock cap, M3 call retention/queue quotas, M4 grant cap/
download path, M5 scheduled dispatch adapter unwired, M7 global
locks, M8 welcome claim grace, L2-L6 misc. Next: REV-02 batch.

## REV-02 adversarial batch (2026-12-25, Muse 1)

Baseline full suite before edits (local integration-next backend
tree, embedded PGlite): 97 tests, 95 pass, 0 fail, 2 skipped, 222 s.
Heads verified live before work: integration-next `f8a65b8b`,
backend-next `2da2fe81`, android-next `a46bc831`, PR #7 `1cfd0ff9`,
main `30c7815f` untouched. PR #7 status API: pending, 0 statuses
(Actions check runs not readable via MCP; last known: preview +
build x2 FAIL, backend jobs PASS, no APK).

Fixed, each regression-tested in
`services/network/test/adversarial-rev02.test.mjs` (targeted 9/9
with REV-01+config; affected suites mls/calls/attachments/
scheduled/workers/http/devices 24/24; embedded PGlite):
1. Plaintext promotion blocker: staging prototype opt-in (b01/b03/
   b05/b06/b07/a07) now requires `ADDA_SYNTHETIC_DATA=1`; production
   already forced off. Polls/meetups remain plaintext-labelled,
   never E2EE.
2. Refresh throttle keyed per hashed refresh token (30/min) +
   600/min per-address aggregate; XFF never trusted. Fixes proxy
   shared-IP throttling of all users as one.
3. MLS stock cap 100 regular / 5 last-resort per device; claim
   own-device refused; claim-drain caps 10/target + 50 total per
   claimer/24h with audit columns (migration 026).
4. MLS roster client-assertion mitigation: non-owner may remove
   only own account's devices; other-account removal is owner-only
   until library-verified commits exist.
5. Welcome claim 10-minute redelivery grace; clients dedupe by id
   (contract updated; existing exactly-once test updated).
6. Calls: ended-call retention 5 min after end (endedAt), global
   10k call cap, per-sender signal quota 100, signalPoll `next`
   cursor bug fixed (was skipping signals 51+).
7. Attachments: 20 live grants/device cap + grant-row pruning,
   list LIMIT 100, redeem returns `blobRef` for future object-store
   adapter (still no byte endpoint/plaintext key).
8. Scheduled dispatch wired in deployed server: worker dispatches
   without user-token adapter, revalidating device/membership/
   revision/blocks. Previously `runOnce({})` never dispatched.
9. Device-mutation advisory lock scoped per account (was global);
   enrollment/device-approval/relationships keep global locks
   (pre-account / graph invariants, rare) — deferred with reason.

Deferred, documented: relationships graph lock + enrollment lock
scoping (deadlock-ordering design needed), MLS commit verification
against opaque blob (needs OpenMLS spike), attachment byte endpoint
(object-store provider), call media/TURN, real IdP ceremony.
Gate decisions: `docs/ADDA_GATE_DECISIONS.md` (Zitadel primary,
Logto fallback; OpenMLS spike on CI/Muse 2, no Rust/Docker here;
npm audit retry 403 policy_denied, status unverified).

Contract changes for Muse 2: REV-02 sections appended to
`docs/ADDA_API_CONTRACT.md` + `docs/ADDA_MLS_CONTRACT.md`.
Progress unchanged headline pending CI/APK: overall 78/100,
backend 90, Android ~80, integration ~65, security/E2EE ~55
(REV-02 hardens coordination but adds no crypto/IdP), deployment
~40. Next Muse 2 orders unchanged MA33-MA36 on base `f8a65b8b`
plus REV-02 contract deltas (welcome dedupe, removal UI authority,
refresh 429 backoff, grant/signal quotas).


## REV-02 verification + MA33 (2026-12-25, later)

Full suite after REV-02 edits (embedded PGlite): 100 tests,
98 pass, 0 fail, 2 skipped, 229 s. Baseline was 97/95/0/2.
`device_rename` contract published in ADDA_API_CONTRACT.md,
verified against rpc.mjs/sessions.mjs: exact request {id,label},
exact response {id,label} with stored trimmed label, errors
invalid_request/unavailable/sign_in, idempotent retry, own
non-revoked device only. Code matches Muse 2's assumed shape;
no correction needed.
MA33 (Muse 2): PR #7 Android CI fails at flutter test on one
compact-geometry test (presence strip clipping), 562/37/1 at
1cfd0ff9, format/analyze clean; local bounded-panel fix targeted
tests pass, full rerun in progress. Workflow trigger patch in
ADDA_CI_WORKFLOW_HANDOVER.md updated incl. muse/adda-android-ci-fix;
403 fallback is owner commit or integrate onto
codex/adda-mb11-ma32-review. Still no candidate APK.

Contract publish for MA34/MA35 (2026-12-25): exact meetup/RSVP/
cancel shapes + errors (cancel counts not joined, going:0/
myRsvp:null), history=sync event identity + hidden form +
cursor_ahead, device_rename {id,label}, and explicit
no-notification-prefs-op boundary (chat_pref mute b07 +
availability quiet hours b05 + push_register a07 hashed/no
dispatch) appended to ADDA_API_CONTRACT.md, each verified
against meetups.mjs/delivery.mjs/chat-controls.mjs/
availability.mjs/push-tokens.mjs/rpc.mjs/flags.mjs. No mismatch
found vs Muse 2's assumed shapes. Muse 2 MA34/MA35 local work
reconciling onto f8a65b8b + MA33; awaiting its MA33 push SHA +
workflow patch landed-vs-403. Integration-next REV-02 head
f44c1c05; backend-next REV-02 sync in same batch.

## REV-03 + independent review batch (2026-12-26, Muse 1)

Heads before: integration-next `b6c034a4`, backend-next `74e3fa03`,
android ci-fix `086378c7` → `275cd660` (MA34–MA36, Muse 2),
PR #7 branch `1cfd0ff9`, main `30c7815f` untouched. PR #8 opened
(ci-fix → PR #7 branch, linear ancestry verified) to trigger CI/APK;
merge approval expired once, re-requested with MA34–36 head.
Full suite (embedded PGlite): **117 tests, 115 pass, 0 fail,
2 skipped** (baseline 100/98/0/2). No CI/APK evidence yet.

Own REV-03 fixes: MLS claim serialization + audit ledger incl.
last-resort (migration 027), register stock pruning, welcome-grace
cleanup + grant/audit pruning, attachment grant-cap serialization,
stale call-state expiry (accepted/connecting/reconnecting 120 s,
connected 4 h) + offer/answer cap 4, relationships/enrollment/
device-approval scoped locks (docs/ADDA_LOCK_ORDERING.md),
synthetic object-store adapter (digest-bound, production-refused),
synthetic push transport (wake-up fields only), Zitadel config
validation + template, OpenMLS spike workflow patch-ready file,
compose YAML parse-verified only (Docker absent).

Independent review (12 blocker/30 staging/30 hardening) fixed:
X1 core content gate in code (production hard-off, staging
synthetic-ack), A5 strict shared flag parser, A6 fail-closed
registry, A13 lab-remote-DB/TLS/secret floor, A1 refresh flood,
B3 unauthenticated bucket exhaustion, B1 membership pre-check +
missing rate limits, B2 trio history, A3 last-device revoke
refused (`last_device`), A4 registration closed by default,
A2 pending caps, A14 fixture guard, C1 mandatory credential
thumbprint + claim binding fields, C2 sender-bound in-txn
assertSendAllowed, C3 attachment digest required/immutable,
C-F1 foreign add authority, C-F6 call invite rate, C-F9 push
token uniqueness/account binding (migration 028), B-F1 replay
across roster change, B-F7 per-account dedup, A9 inflight cap +
readyz cache, A10 device cap.
Deferred with severity in review doc: A7 last-seen deadlock
(real-PG repro), A8 O(n²) graph checks, A10 session caps,
A11 bearer binding decision, A12 audit trail, B-F2 sync_all
amplification, B-F3 blocked receipts, B-F4/B-F5 meetup/poll
plaintext+retention, B-F6 scheduled retention, B-F8 reminders
wiring, B-F9 edit/delete compaction, C2/C4 byte-endpoint/push
vault gates, C-F2..F5, C-F7/F8/F10/F11, hardening list.
Pilot verdict stands: no real-content pilot until IdP + MLS/CP02;
synthetic staging blockers A1/B3/B1/A2/A3/B2 now landed.

MA34–MA36 review (read-only): meetup/history/welcome defects for
MA37 — meetup parser reads `creator/cancelled/goingCount` and
parses `going` as bool (backend: `createdBy/cancelledAt/going`
count; throws when `myRsvp` null); welcome claim expects
`{welcomes:[...]}` (backend: bare array, dedupe by `id`);
Keystore thumbprint is RFC7638 JWK, not SHA-256(SPKI). Contract
answers published in ADDA_API_CONTRACT.md. Progress unchanged:
overall 78, backend 90, Android ~80, integration ~65,
security/E2EE ~55, deployment ~40 — headline moves only with
CI green + APK + integration verified.

CI second-failure fix (2026-12-26): exact b6af4c5e tree had 4
deterministic failures (stricter d9d1973 tests kept, impls
overwritten by REV merges). Fixed: attachments complete()
idempotent same-digest under row lock (digest mismatch still
id_conflict); cleanup reaps expired-family sessions (refresh
rows cascade); notification retries per-target device only with
mute recheck (no re-fan-out to succeeded devices); calls
device-binding via REV-04 C-F5 sync. REV-04 backend + these
fixes synced to codex in one push (workflows, Dart client,
apps/mobile untouched). Exact codex-result tree local:
real PostgreSQL 17.5 124 tests 122 pass/0 fail/2 skipped
(backup-restore CI container + Dart absent locally);
embedded PGlite identical 122/0/2. CI green NOT yet read back
(no Actions readback via MCP) — progress headline unchanged
78/100 until server+embedded green + APK artifact verified.
Emulator harness: tests/alpha-avd.sh hardened (KVM evidence,
license accept, bounded adb probes, package-service readiness,
APK presence check, boot-timeout log dump); workflow-side
timeout/log-upload changes still need owner patch (App 403).
Next: CI readback on new codex head -> REV-05 rebase onto
backend-next (keep expired-session cleanup semantics) ->
cifix MA38-46 (@2c0d835b) merge -> integration-next sync.

REV-05R rebase (2026-12-26): REV-05 retention/IdP batch rebased
onto backend-next 52ed4ed (fix batch). Only overlap cleanup.mjs
+ this doc. Cleanup keeps both semantics/counts: expired
never-ended families counted as sessionsExpired first, then
fix-batch long-ended-or-expired clause, counts.sessions = total
reaped; stricter cleanup-next and REV-05 tests both unmodified.
Added scripts/backup-drill.mjs (disposable-loopback, ack-gated,
env credentials, pg_dump/restore + count verification; exits 2
where pg_dump absent — this machine — so no drill evidence
claimed) + 4 guard tests. npm audit retry 403 policy_denied:
dependency status unverified, not clean. Evidence on rebased
tree: real PostgreSQL 17.5 full suite 131 tests 129 pass/0
fail/2 skipped (backup container + Dart absent; root
node_modules symlinked from codex tree for openid-client —
local deviation only, not pushed); embedded PGlite identical
131/129/0/2 (TMPDIR on workspace, /tmp tmpfs 91% full);
backup-drill guards 4/4 targeted (added after full-suite glob).
Pushed to muse/adda-backend-next only; codex 8ab173b1 NOT
pushed (CI readback evidence stays clean), integration-next
821beab2 unchanged. Muse 2 MA47-MA49 ci-fix 1e1af8bd
(719/37/0 Muse 2-reported); MA50 rebase onto codex is the
integration vehicle — sequence in
docs/ADDA_MERGE_REHEARSAL_2026_12_26.md. Progress unchanged
78/100 overall (backend 90, Android ~80, integration ~65,
security/E2EE ~55, deployment ~40) until CI green + APK +
integration readback.
