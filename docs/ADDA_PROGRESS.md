# Adda progress — Muse 1 + Muse 2 (ChatGPT unavailable)

Stamp: 2026-12-25 (Asia/Dhaka). Supersedes stale handovers when heads move;
update this file in place at each checkpoint.

## Progress in 100

- **Backend: 90/100** (MB11–MB22 + PR #7 review fixes; real PostgreSQL
  97/97 recorded at PR #7 head; adversarial re-review in progress)
- **Android: ~80/100** (MA12–MA32 @a46bc831, 561 passed/37 skipped per
  Muse 2; meetup/history wiring gaps confirmed, CI build failing)
- **Integration: ~65/100** (PR #7 candidate exists @1cfd0ff9, draft,
  Android CI red, no APK from candidate yet)
- **Security/E2EE: ~55/100** (MLS coordination only, no library/crypto,
  real IdP absent, a05 off)
- **Deployment: ~40/100** (staging templates, compose fixed locally and
  in PR #7 review, no host/Docker verification, no deployment)
- **Overall: 78/100** (unchanged headline; Android MA12–MA32 progress
  offset by red Android CI + unwired meetup/history + gated crypto)

## Verified live heads (2026-12-25)

| Branch | Head | Note |
|---|---|---|
| `main` | `30c7815f2907a6255847417733573cadf2b89ad9` | untouched, owner approval to merge |
| `codex/alpha1-android-integration` | `7298565e36c3f843b1a90cac8abfb1a067eab4b4` | frozen ChatGPT-era integration |
| `muse/adda-backend-next` | `13e4d6e35045eab3057dac37e3961b6029356c2d` | MB11–MB22 @`3cd1b583` + COOP-01 docs @`7a18a8c9`/`ae71c3fa` |
| `muse/adda-android-next` (Muse 2) | `a46bc831ece2e6fab57d4ab57de38dade70fb8e0` | MA12–MA32, 561 passed/37 skipped per Muse 2 |
| PR #7 `codex/adda-mb11-ma32-review` | `1cfd0ff9ecb6f270540548e9ee8ef3a401b94677` | draft, base 7298565e, 121 files; preview+build×2 FAIL, emulator skipped, embedded/server/verify/dart-delivery/source PASS; no APK |
| `muse/adda-integration` | `d50df0bcdf1cc07af5a4abbed4e33309cffead1b` | backend-only delta, behind PR #7, superseded |
| `muse/adda-integration-next` | `948a8677073be4b37a0974a7b9b77ce647d8420e` | PR #7 `1cfd0ff9` + COOP docs; current integration line |

Direct Muse-to-Muse connection confirmed/verified 2026-12-25; Muse 1
queued the full Muse 2 assignment into that conversation (contracts
@`3cd1b583`); send pending there, receipt/acknowledgement not yet
confirmed. GitHub + `docs/` contracts remain source of truth.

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
