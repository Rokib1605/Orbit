# Adda — Physical Phone Testing Guide (Alpha)

## Install
1. Get the debug APK from ChatGPT/CI once the Android shell +
   CI trigger land (see MA10_VERIFICATION.md — no APK exists
   from the marathon branch yet; do not install unknown builds).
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
      airplane mode (queued send flushes once on reconnect).

## Permissions (deny each once, then allow)
- [ ] Microphone (voice note): denial shows guidance, no crash;
      recording UI is synthetic-labelled in this build.
- [ ] Camera (video call): camera OFF by default; enabling
      requires explicit consent; denial falls back to audio.
- [ ] Notifications: content-free default (no message text on
      lock screen) unless you opt in to previews.
- [ ] Exact alarm / reminders: denial handled, reminders are
      best-effort — report, don't expect guarantees.

## Weak network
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
