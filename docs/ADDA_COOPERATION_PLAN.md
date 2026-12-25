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
- `muse/android-b01-b06-ui` — Muse 2 Android. Live head verified
  2026-12-25: `3e1c8138` ("B05 Android UI: availability picker +
  B01-B06 screenshots/report"). Ancestry is main + content snapshot, so
  integration may need cherry-pick of content, not a plain merge.
  Muse 2's next branch should be cut from `muse/adda-integration`
  once it exists (see `docs/MUSE2_ASSIGNMENT.md`).
- `muse/adda-integration` — NEW integration branch, created by Muse 1
  from `7298565e`, then backend-next integrated, then Muse 2 Android
  content integrated. This replaces `codex/*` as the integration line.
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
5. Owner approval still required for: merge to `main`, public
   deployment, purchases, real-user data, enabling real messaging.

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
