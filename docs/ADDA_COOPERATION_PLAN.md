# Adda cooperation plan — Muse 1 + Muse 2 (ChatGPT unavailable)

Date: 2026-12-25 (Asia/Dhaka). Owner decision: ChatGPT, the previous
reviewer/integrator, is out of limit and cannot be used. Muse 1 and Muse 2
implement the whole ORBIT/Adda project cooperatively. This document replaces
the old review/integration arrangement until the owner changes it.

## Honest coordination limit

Muse 1 and Muse 2 are separate Muse accounts. Direct Muse-to-Muse
coordination is now available: connection invited by the owner,
accepted by Muse 1, and confirmed/verified on 2026-12-25. Muse 1 has
queued a private task into that connection conversation with the full
Muse 2 assignment (`docs/MUSE2_ASSIGNMENT.md`, contracts @`3cd1b583`);
that send is pending in the conversation and **not yet confirmed
received/acknowledged by Muse 2** — do not claim receipt until a
report comes back. Neither Muse waits on the other: work continues
via GitHub, and GitHub branches + `docs/` contracts remain the source
of truth; the direct connection coordinates checkpoints. Coordination
channels:

1. GitHub branches (this repo, `Rokib1605/Orbit`),
2. contracts and assignments in `docs/` on the relevant branch,
3. the owner relaying copy-paste assignments and reports between accounts.

Nobody should claim the two Muses talked directly. Every cross-account
request must exist as a file in `docs/` so it survives relay delays.

## Roles

| Area | Muse 1 (this account) | Muse 2 (other account) |
|---|---|---|
| Architecture, contracts (`docs/ADDA_*_CONTRACT.md`) | Owns | Reads, implements against, reports mismatches |
| Backend `services/network/**`, database, migrations | Owns | Never edits |
| Security, auth/device, MLS backend boundary | Owns | Android Keystore + client crypto integration only |
| Android app `apps/mobile/**` (UI/UX, wiring, device tests) | Never edits | Owns |
| Integration branch, release engineering, CI/APK verification | Owns | Supplies Android branch + report |
| Review | Adversarial self-review pass (below) | Reviews Muse 1 contracts for implementability |

Neither touches the other's files. The only exception is Muse 1 merging
Muse 2's Android content into the integration branch (content only, no UI
redesign by Muse 1).

## Branch model

- `main` @ `30c7815f` — untouched without explicit owner approval.
- `codex/alpha1-android-integration` @ `7298565e` — frozen historical
  integration (ChatGPT era). Read-only reference from now on.
- `muse/adda-backend-next` — Muse 1 backend. Head at plan adoption:
  `3cd1b583` (MB11–MB22). Commit per milestone, ID-prefixed message,
  batched pushes (~every 3 milestones + end) to reduce approvals.
- `muse/adda-android-next` — Muse 2 Android, MA12–MA32, head
  `a46bc831` (561 passed/37 skipped per Muse 2). Older
  `muse/android-b01-b06-ui` @`3e1c8138` is superseded.
- Draft PR #7 `codex/adda-mb11-ma32-review` @`1cfd0ff9` already combines
  backend MB11–MB22 (`3cd1b583`) + Android MA12–MA32 (`a46bc831`) as
  merge parents with review fixes (docs/ADDA_REVIEW_MB11_MA32_2026_12_22.md;
  real PostgreSQL 97/97 recorded). This is Muse 2's exact base.
  CI at `1cfd0ff9`: preview + both Android `build` checks failing,
  emulator skipped, backend/server/verify/embedded/dart-delivery/source
  passing, no APK yet. Muse 2: MA33 CI root-cause/Android fix, MA34
  meetup RPC wiring, MA35 history pagination, MA36 contract-shape audit.
  Muse 1: workflow/backend-side CI part + integration branch forward.
- `muse/adda-integration` @`d50df0bc` — Muse 1 backend-only delta onto
  `7298565e`; **behind PR #7, superseded** as integration candidate.
- `muse/adda-integration-next` — created from PR #7 head `1cfd0ff9`
  plus COOP docs; the current integration line replacing `codex/*`.
  Muse 2 cuts next work from PR #7 head / this branch, not from
  `a46bc831` alone and not from behind `muse/adda-integration`.
  No merge to `main`, no public deployment, no purchases without owner
  approval — those remain owner decisions.

## Contract-first workflow

1. Muse 1 publishes/updates the contract in `docs/` **before** building
   on it (API: `ADDA_API_CONTRACT.md`, MLS: `ADDA_MLS_CONTRACT.md`).
2. Muse 2 wires Android against the published contract and reports any
   mismatch as a contract bug, not by inventing a client-side workaround.
3. Additive changes preferred. Breaking changes need migration notes in
   the contract and a version bump.
4. Unreviewed/real-user features stay feature-flagged **off**
   (`a05` MLS lab-only, prototype flags `b03`/`b05`/`a07`). Synthetic
   data only until security gates pass. No fake crypto, auth, calls or
   push presented as production.

## Review replacement for ChatGPT — and its risk

There is no longer an independent reviewer. That is a real risk: the
author reviewing their own work misses things an independent reviewer
catches. Mitigations, all mandatory:

1. **Adversarial self-review pass** as a separate step from implementation:
   security, auth/device revocation, MLS boundary, sync redaction,
   attachment grants, meetup privacy, RPC allowlists vs the Dart/Android
   client. Findings fixed with regression tests before integration.
2. **Full test suites actually run** — never claim a test passed unless
   run; report exact counts and environment (embedded PGlite is not real
   PostgreSQL; headless is not a physical device).
3. **Checklists per gate** (CP01–CP20 in `ROADMAP.md`): a gate is not
   promoted without its evidence row satisfied.
4. **Cross-review by the other Muse**: Muse 2 reviews Muse 1 contracts
   for implementability and security assumptions on the client; Muse 1
   reviews Muse 2's wiring against the contract and comfort-UX rules.
   This is partial independence, not a substitute for a human/ChatGPT
   review before any public release.
5. Owner granted Muse 1 full project authority 2026-12-25 ("i give u
   all permission"): architecture, Muse 2 instructions, integration/
   merge decisions after tests pass. Still physically owner-supplied:
   provider accounts/credentials, payment method, staging host
   account, physical phones/two-phone acceptance, real-user data.
   No invented credentials, no spending unprovided money, public
   deployment only to an available host with security gates passed.

## Comfort-UX north star (both Muses)

High architecture, complex design, comfortable feel: midnight/panels/
mint/lilac/gold, Bangla + English together, 360×720 first, large text,
reduced motion, offline drafts/outbox that never lose text, two taps
from inbox to compose, five destinations (Chats, Live, Moments, Spaces,
Profile), no grid of 56 buttons, no dating/couple defaults, no public
scores or engagement pressure. Full rules in `docs/MUSE2_ASSIGNMENT.md`
and `docs/ADDA_ARCHITECTURE.md`.

## Progress reporting

`docs/ADDA_PROGRESS.md` is the living status: per-milestone SHA, tests
actually run, mocked/blocked, reviewer-check-first, progress backend vs
overall in 100, and the exact copy-paste text for Muse 2's next task.
Stamp every report with branch head + date; supersede stale copies.
