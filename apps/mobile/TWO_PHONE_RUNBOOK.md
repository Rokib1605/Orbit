# Adda — Synthetic Two-Phone Runbook (MA54 refresh, prep only)

**Status: preparation only. This is NOT acceptance.** Running
this checklist does not accept a build. Acceptance is the
owner's two-phone decision. Overall progress is **80/100**
(per Muse 1); the remaining gap is landing, device
verification and that owner decision — not this document.

**Current state (recorded 2026-12-26, verify before use):**

- CI is green at `8ab173b1`. Its `ORBIT-Alpha-USB` artifact
  zip digest starts `fabcb74f` (zip digest, not the APK
  SHA-256 — verify both separately). Emulator checks on
  that run: **1 pass / 1 fail** — record which check failed;
  do not report the run as fully clean.
- MA50–MA52 + poll work (REV-04 client shapes, poll
  adapter) exists **locally only**: 763 passed / 37 skipped /
  0 failed on the local tree. It is **not landed** and is
  pending owner approval, so it is **not** in the
  `8ab173b1` artifact. REV-04/poll checklist items below
  are `blocked` (gate: landing) on that artifact and only
  runnable on a build that actually contains the batch.
  Never report a local test count as device evidence.
- All unreviewed feature flags stay **off** by default;
  staging synthetic surfaces need their explicit synthetic
  acknowledgement, production forces them off.

**Synthetic data only.** Fictional accounts, fictional
messages, lab/staging-synthetic environment only. Never use
real accounts, real phone numbers, real message content or
production endpoints in this runbook. Core messaging is a
preview/synthetic surface outside lab (X1 core gate) and is
not end-to-end encrypted yet — say so in every report. No
claim of real delivery, E2EE, push delivery or call media
anywhere in a run report; signalling/preview states must be
labelled as exactly that.

## Before you start

- [ ] Record: date/time (Asia/Dhaka), tester initials,
      branch + commit SHA of the build, artifact name and
      zip digest, and APK SHA-256 verified against the
      published digest before install. State explicitly
      whether the build contains MA50–MA52+poll or is the
      `8ab173b1` artifact (which does not).
- [ ] Phone A and Phone B: model, Android version, app
      version. No IMEI/serial/phone number in reports.
- [ ] Environment label shown in app (lab/staging) matches
      the intended synthetic environment. Stop if it says
      production.
- [ ] Both phones on the same synthetic backend/lab; note
      network type (Wi-Fi/mobile) per phone.
- [ ] Fresh fictional accounts on both phones; note only
      fictional display names (e.g. "Tester A", "Tester B").

## Checklist (mark pass / fail / blocked, with evidence)

### Install and first open
- [ ] Artifact zip digest and APK SHA-256 verified; install;
      "install unknown apps" permission turned back off
      afterwards.
- [ ] App opens to Adda branding; preview/synthetic
      labelling visible; no claim of verified identity,
      E2EE, real calls, push or message delivery.
- [ ] Theme (dark/light/system) and Bangla + English text
      render correctly on both phones.

### Account ops (not core-gated)
- [ ] Sign in (synthetic) on both phones; sessions list
      shows own sessions only, no token material.
- [ ] Devices list: rename a device (label round-trips
      trimmed); revoke a non-last device; revoking the
      last device explains a second device/recovery is
      required (`last_device`) and does not retry-loop.
- [ ] Session cap copy (REV-04): at most 5 live session
      families per device; a sixth ends the oldest — copy
      says so honestly, no silent sign-out surprise.
- [ ] Logout-all ends sessions on both phones; push
      registration state does not claim delivery.
- [ ] Purge: switching accounts purges the previous
      account's local data (sessions/devices/drafts/outbox);
      logout/revocation purges all accounts. A purged
      account signing back in starts empty and re-fetches —
      no previous account's rooms, drafts or queued
      messages visible. Record the exact purge copy shown.

### Core messaging (preview/synthetic, X1 gate)
- [ ] Core gate off: inbox/conversation labelled preview,
      drafts and queued messages preserved, account
      settings still work. Record the exact label. This is
      the expected state outside lab — not a failure.
- [ ] If lab core is on: A sends fictional message to B;
      B receives exactly once; reply, edit, delete, heart.
      Exactly-once here is a lab observation, not a
      delivery guarantee claim.
- [ ] Draft survives leaving/re-entering the thread and
      app restart; queued (offline) message sends exactly
      once on reconnect with the same clientId.
- [ ] Airplane mode on B: send queues with honest offline
      label; reconnect delivers once, no duplicate.
- [ ] Group of 3 fictional accounts: one leaves, group of
      2 stays open, history/sync keep working.
- [ ] History: load older messages; no pre-join content.
- [ ] History hidden stubs (REV-04): hidden entries render
      only as an unattributed "Message unavailable"
      placeholder — no sender, no content, no heart
      attribution; a blocked sender's heart stub is
      indistinguishable from any other hidden stub. Absent
      receipts are not shown as read/reaction evidence.

### Meetups and polls (b05, flags off = labelled preview)
- [ ] Meetup create is idempotent (REV-04): retrying an
      unchanged draft reuses its clientId and does not
      create a duplicate; editing the draft creates a new
      one; the list shows each meetup once.
- [ ] Backend polls (only on a build containing MA51 poll;
      otherwise blocked, gate: landing): flag b05 off shows
      the honest off/preview label and sends nothing; local
      synthetic polls are unchanged and never labelled
      backend or E2EE. Poll text is plaintext preview.
- [ ] If lab b05 is on: create/vote/close/get return one
      consistent shape; my-vote shows only own vote;
      closing is idempotent for the creator; a closed,
      minimized poll shows no question/options/counts.
- [ ] Poll→meetup convert (lab only): converting a closed
      poll's winning option creates one meetup; an
      identical retry reports duplicate honestly instead of
      creating a second meetup.

### Other gated features (flags off = labelled preview)
- [ ] Chat prefs (b07), presence (b01), calls signalling
      (b03), schedule (b06), attachments/push (a07),
      MLS (a05): each either works in lab synthetic mode
      or is hidden/labelled preview. Record which. No fake
      success states; MLS hidden-roster/reset states fail
      closed and never present as membership or E2EE.
- [ ] Call signalling only: no media claim; a call binds
      to the accepting device; timeout/end clears busy UI
      and signal state and offers re-call; a late poll
      after end changes nothing.

### Comfort / accessibility spot checks
- [ ] Large text (system font scale up): inbox and thread
      usable, no clipped composer.
- [ ] Reduced motion on: no essential information lost.
- [ ] Screen reader: inbox rows, composer and send have
      meaningful labels.
- [ ] Two taps from inbox to composing a new message.

## Diagnostics (redacted)

Use in-app Diagnostics (Settings → Diagnostics): preview
the exact export, copy it, attach to the report. It
contains codes, counts and states only — no message text,
tokens, keys, push tokens or exact location. Never paste
raw logs, tokens, QR/pairing secrets or screenshots showing
real content into a report. Screenshots: fictional content
only, crop status-bar identifiers.

## Results template

Copy the `buildResultsTemplate` output from
`lib/core/two_phone_runbook.dart` (or the in-app
Diagnostics copy button) and fill every field, including
artifact name/zip digest and whether MA50–MA52+poll is in
the tested build. Use pass/fail/blocked per item;
"blocked" must name the gate (landing, CI, APK, flag,
backend, device) — never mark acceptance.
