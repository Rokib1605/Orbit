# Adda — Synthetic Two-Phone Runbook (MA39, prep only)

**Status: preparation only. This is NOT acceptance.** Running
this checklist does not accept a build. Acceptance is the
owner's two-phone decision after CI is green, an APK exists
with a published SHA-256, and integration has landed
(overall stays 78/100 until then, per Muse 1).

**Synthetic data only.** Fictional accounts, fictional
messages, lab/staging-synthetic environment only. Never use
real accounts, real phone numbers, real message content or
production endpoints in this runbook. Core messaging is a
preview/synthetic surface outside lab (X1 core gate) and is
not end-to-end encrypted yet — say so in every report.

## Before you start

- [ ] Record: date/time (Asia/Dhaka), tester initials,
      branch + commit SHA of the APK, APK SHA-256 verified
      against the published digest before install.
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
- [ ] APK digest verified; install; "install unknown apps"
      permission turned back off afterwards.
- [ ] App opens to Adda branding; preview/synthetic
      labelling visible; no claim of verified identity,
      E2EE, real calls or notification delivery.
- [ ] Theme (dark/light/system) and Bangla + English text
      render correctly on both phones.

### Account ops (not core-gated)
- [ ] Sign in (synthetic) on both phones; sessions list
      shows own sessions only, no token material.
- [ ] Devices list: rename a device (label round-trips
      trimmed); revoke a non-last device; revoking the
      last device explains a second device/recovery is
      required (`last_device`) and does not retry-loop.
- [ ] Logout-all ends sessions on both phones; push
      registration state does not claim delivery.

### Core messaging (preview/synthetic, X1 gate)
- [ ] If core gate is off: inbox/conversation labelled
      preview, drafts and queued messages preserved,
      account settings still work. Record the exact label.
- [ ] If lab core is on: A sends fictional message to B;
      B receives exactly once; reply, edit, delete, heart.
- [ ] Draft survives leaving/re-entering the thread and
      app restart; queued (offline) message sends exactly
      once on reconnect with the same clientId.
- [ ] Airplane mode on B: send queues with honest offline
      label; reconnect delivers once, no duplicate.
- [ ] Group of 3 fictional accounts: one leaves, group of
      2 stays open, history/sync keep working.
- [ ] History: load older messages; no pre-join content;
      redacted/hidden entries render as placeholders.

### Gated features (flags off = labelled preview)
- [ ] Meetups (b05), chat prefs (b07), presence (b01),
      calls signalling (b03), schedule (b06), attachments/
      push (a07), MLS (a05): each either works in lab
      synthetic mode or is hidden/labelled preview. Record
      which. No fake success states.
- [ ] Call signalling only: no media claim; timeout-ended
      call clears busy UI and offers re-call.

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

Copy `TWO_PHONE_RESULTS_TEMPLATE` from
`lib/core/two_phone_runbook.dart` (or the in-app
Diagnostics copy button) and fill every field. Use
pass/fail/blocked per item; "blocked" must name the gate
(CI, APK, flag, backend, device) — never mark acceptance.
