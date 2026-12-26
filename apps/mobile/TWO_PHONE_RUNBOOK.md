# Adda — Synthetic Two-Phone Runbook (MA97 update, prep only)

**Status: preparation only. This is NOT acceptance.** Running
this checklist does not accept a build. Acceptance is the
owner's two-phone decision. Overall progress is **80/100**
(per Muse 1); the remaining gap is combined CI/APK, device
verification and that owner decision — not this document.

**Current state (MA97, recorded 2026-12-26, verify before use):**

- MA50–MA93 is **pushed at `6df6eda4`**; the local tree is
  **1215 passed / 37 skipped / 0 failed**. A local test
  count is never device evidence.
- **Combined sync/CI/APK is still pending** (Muse 1;
  GitHub returned 429 at last check), so there is no
  combined artifact containing MA50–MA93 yet. Checklist
  items for that batch are `blocked` (gate: combined
  CI/APK) until such an artifact exists.
- The earlier CI-green `8ab173b1` `ORBIT-Alpha-USB`
  artifact (zip digest starts `fabcb74f` — zip digest, not
  the APK SHA-256; verify both separately; emulator checks
  **1 pass / 1 fail**, record which failed) does **not**
  contain MA50–MA93. Never report a run on it as covering
  that batch.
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
      whether the build contains MA50–MA93 (yes/no) — the
      `8ab173b1` artifact does not — and the combined
      sync/CI/APK status.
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

Ids match `twoPhoneChecklist` in
`lib/core/two_phone_runbook.dart` and stay stable across
runs; MA97 only appended new ids.

### Install and first open
- [ ] `install-digest` — Artifact zip digest and APK
      SHA-256 verified; install; "install unknown apps"
      permission turned back off afterwards. Record whether
      the build contains MA50–MA93 (yes/no).
- [ ] `synthetic-labelling` — App opens to Adda branding;
      preview/synthetic labelling visible; no claim of
      verified identity, E2EE, real calls, push or message
      delivery.
- [ ] `bangla-english` — Theme (dark/light/system) and
      Bangla + English text render correctly on both phones.

### Account ops (not core-gated)
- [ ] `sessions-devices` — Sign in (synthetic) on both
      phones; sessions/devices list own entries only, no
      token material; rename a device (label round-trips
      trimmed); revoke a non-last device.
- [ ] `last-device` — Revoking the last device explains a
      second device/recovery is required (`last_device`)
      and does not retry-loop.
- [ ] `session-cap` — Session cap copy (REV-04): at most 5
      live session families per device; a sixth ends the
      oldest — copy says so honestly, no silent sign-out
      surprise.
- [ ] `logout-all` — Logout-all ends sessions on both
      phones; push registration state does not claim
      delivery.
- [ ] `account-purge` — Switching accounts purges the
      previous account's local data
      (sessions/devices/drafts/outbox); logout/revocation
      purges all accounts. A purged account signing back in
      starts empty and re-fetches — no previous account's
      rooms, drafts or queued messages visible. Record the
      exact purge copy shown.

### Core messaging (preview/synthetic, X1 gate)
- [ ] `core-gate-label` — Core gate off: inbox/conversation
      labelled preview, drafts and queued messages
      preserved, account settings still work. Record the
      exact label. This is the expected state outside lab —
      not a failure.
- [ ] `send-once` — If lab core is on: A sends fictional
      message to B; B receives exactly once; reply, edit,
      delete, heart. Exactly-once here is a lab observation,
      not a delivery guarantee claim.
- [ ] `draft-outbox` — Draft survives leaving/re-entering
      the thread and app restart; queued (offline) message
      sends exactly once on reconnect with the same
      clientId. Airplane mode on B: send queues with honest
      offline label; reconnect delivers once, no duplicate.
- [ ] `trio-leave` — Group of 3 fictional accounts: one
      leaves, group of 2 stays open, history/sync keep
      working.
- [ ] `history-redaction` — History: load older messages;
      no pre-join content; hidden entries are placeholders.
- [ ] `history-hidden-stub` — History hidden stubs
      (REV-04): hidden entries render only as an
      unattributed "Message unavailable" placeholder — no
      sender, no content, no heart attribution; a blocked
      sender's heart stub is indistinguishable from any
      other hidden stub. Absent receipts are not shown as
      read/reaction evidence.

### Meetups and polls (b05, flags off = labelled preview)
- [ ] `meetup-idempotent` — Meetup create is idempotent
      (REV-04): retrying an unchanged draft reuses its
      clientId and does not create a duplicate; editing the
      draft creates a new one; the list shows each meetup
      once.
- [ ] `poll-backend` — Backend polls (only on a build
      containing MA50–MA93 with lab b05 available; otherwise
      blocked, gate: combined CI/APK or flag): flag b05 off
      shows the honest off/preview label and sends nothing;
      local synthetic polls are unchanged and never labelled
      backend or E2EE. Poll text is plaintext preview. If
      lab b05 is on: create/vote/close/get return one
      consistent shape; my-vote shows only own vote; closing
      is idempotent for the creator; a closed, minimized
      poll shows no question/options/counts.
- [ ] `poll-convert` — Poll→meetup convert (lab only):
      converting a closed poll's winning option creates one
      meetup; an identical retry reports duplicate honestly
      instead of creating a second meetup.

### Presence and calls
- [ ] `presence-freshness-unknown` — Stale, missing or
      future presence reads "Online status unknown" /
      "অনলাইন অবস্থা অজানা", never Online; hidden stays
      hidden; availability without a bounded expiry is not
      shown at all.
- [ ] `call-media-off` — Call mic/camera stay off:
      signalling only, no media, no permission prompt
      implying a real call; camera consent never enables a
      camera in this build.

### Data honesty
- [ ] `backup-export-preview` — Backup/export is preview
      only: labelled as such, nothing uploaded or restored
      as real, no encryption claim for encoded (base64)
      content.
- [ ] `scheduled-honesty` — Scheduled messages: base64 is
      not encryption, an offline-queued intent is
      on-this-phone only and not server-scheduled, and a
      stale intent drops honestly instead of firing late.
- [ ] `spaces-meetup-preview` — Spaces/meetup surfaces
      labelled synthetic/preview; reminders best-effort
      only, never guaranteed delivery; availability expires
      within 2 hours.

### Other gated features (flags off = labelled preview)
- [ ] `gated-features` — Chat prefs (b07), presence (b01),
      calls signalling (b03), schedule (b06),
      attachments/push (a07), MLS (a05): each either works
      in lab synthetic mode or is hidden/labelled preview.
      Record which. No fake success states; MLS
      hidden-roster/reset states fail closed and never
      present as membership or E2EE.
- [ ] `call-timeout` — Call signalling only: no media
      claim; a call binds to the accepting device;
      timeout/end clears busy UI and signal state and offers
      re-call; a late poll after end changes nothing.
- [ ] `deeplink-clear-pending` — Deep-link integrator gate:
      a pending link is held behind the lock/account check
      and `clearPending` on account switch/purge drops it,
      so a held link never opens for the next account.
      Blocked (gate: integrator) until that wiring lands in
      the tested build — do not pass it from unit tests.
- [ ] `native-shell-keystore-absent` — Native shell/Keystore
      absent in this build: labels say native side pending,
      no Keystore/hardware-backed or biometric claim, and
      failures are honest, not fake success.
- [ ] `zitadel-mls-gated` — Zitadel/verified identity and
      MLS/E2EE stay gated: no verified-identity or
      end-to-end-encrypted claim anywhere; gated surfaces
      labelled preview/off.

### Comfort / accessibility spot checks
- [ ] `comfort` — Large text (system font scale up): inbox,
      thread and composer usable, no clipped composer;
      reduced motion on: no essential information lost;
      screen reader: inbox rows, composer and send have
      meaningful labels; two taps from inbox to composing a
      new message.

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
artifact name/zip digest, whether the build contains
MA50–MA93 (yes/no), and the combined sync/CI/APK status.
Use pass/fail/blocked per item; "blocked" must name the
gate (combined CI/APK, flag, backend, integrator, device)
— never mark acceptance.
