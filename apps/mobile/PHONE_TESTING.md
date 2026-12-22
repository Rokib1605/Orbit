# Adda — Physical Phone Testing Guide (Alpha)

## Install
1. Choose a successful run on `codex/alpha1-android-integration` and check its commit.
   The workflow builds a temporary Android shell in `tool/prepare.sh`. Use the
   [preview workflow](https://github.com/Rokib1605/Orbit/actions/workflows/alpha-preview.yml)
   for an ordinary phone walkthrough. The archive still carries the historical
   ORBIT name. USB rehearsal and Network Lab are separate builds and require
   their own test sessions. Use fictional data throughout.
2. Verify the SHA-256 published with the artifact matches the
   downloaded file before installing.
3. Allow "install unknown apps" for your file manager, install,
   then turn that permission back off.
4. Note phone model, Android version, and APK digest in every
   bug report.

## First checks
- [ ] App opens to Adda branding (not ORBIT); dark/light/system
      theme switch works; Mint orbit / Lilac dusk accent switch.
- [ ] Preview sign-in is labelled "Preview sign-in — not
      verified identity". Verified/passkey entries are disabled
      or labelled prototype — report any that claim success.
- [ ] Chats inbox: pin/mute/archive, search, unread badges,
      Archived filter. Thread: reply, edit, delete, heart,
      drafts survive leaving/re-entering, Bangla + emoji render
      correctly on device (headless tofu is harness-only).

## Modes (must stay clearly distinguished)
- [ ] Local preview: labelled preview, fictional data.
- [ ] USB rehearsal: pairing flow, honest connection status —
      Retry must not claim "live" when disconnected.
- [ ] Network Lab: connected multi-room inbox/conversation,
      synthetic labelling, offline banner + Retry behaviour in
      the lab. Airplane mode alone may leave the USB tunnel connected.
      Stop the test transport, queue a fictional message, then restore the
      transport. Wait for the retry delay and tap **Sync all**. Verify one
      server acknowledgement and one visible message. Confirm that a queued
      group message stays unsent if membership changed during the outage.

## Future hardware checks

The synthetic build has no real calling, recording or notification provider.
Record these cases as pending unless the integration actually requests permission.
When supported, deny each request once before allowing it.
- [ ] Microphone (voice note): denial shows guidance, no crash;
      recording UI is synthetic-labelled in this build.
- [ ] Camera (video call): camera OFF by default; enabling
      requires explicit consent; denial falls back to audio.
- [ ] Notifications: content-free default (no message text on
      lock screen) unless you opt in to previews.
- [ ] Exact alarm / reminders: denial handled, reminders are
      best-effort — report, don't expect guarantees.

## Weak network targets for provisioned builds

Record actual results, including gaps. Automatic background retries and
offline launch without a provisioned session are unverified.
- [ ] Airplane mode: send queues, banner shows offline +
      last-synced; reconnect delivers exactly once.
- [ ] Slow 2G/3G or throttled Wi-Fi: inbox/thread stay usable,
      no duplicate messages after reconnect.
- [ ] Kill + relaunch offline: inbox/drafts/outbox restored and
      labelled stale until verified-live sync.

## Accessibility / display
- [ ] Largest system font: inbox, thread, privacy, spaces —
      no clipped/overlapping text.
- [ ] Keyboard open in thread: composer + send remain visible.
- [ ] TalkBack: inbox rows, send, call answer/decline,
      swipe actions have menu alternatives.
- [ ] Cheap-phone check: scrolling inbox/thread smooth,
      battery drain during 10 min idle in Lab vs preview.

## Calls / voice / attachments (synthetic labels)
- [ ] Incoming/outgoing/group call demos: signalling only,
      "encryption not active" visible, no fake video feed.
- [ ] Voice note + attachment flows say "Synthetic transfer —
      not uploaded". Report any wording implying real upload,
      real recording, or end-to-end encryption.

## Bug report template
```
Phone / Android:
APK SHA-256:
Mode: preview / USB / Network Lab
Steps:
Expected:
Actual:
Screenshot/video:
Network: Wi-Fi / mobile / airplane
```
