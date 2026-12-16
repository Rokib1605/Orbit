# Muse assignment • CP01 Android client

Work in the private Rokib1605/Orbit repository. Fetch origin, switch to the existing muse/cp01-mobile branch and read ROADMAP.md and packages/contracts/pilot.json. Use your own authorized GitHub connection. Keep this branch separate from codex/cp01-foundation. Do not push to main or edit outside apps/mobile/. No force push. If you cannot push, deliver an apps/mobile-only patch with the base commit ID.

## Goal

Deliver a runnable Android Flutter app with Riverpod, Material 3 and a replaceable in-memory fixture repository. Make the first 60 seconds feel like a real conversation between friends. Use only synthetic data. No backend credentials, production auth, device permissions or invented encryption claims. Codex owns the browser, shared data and API.

## Three commits

1. Create apps/mobile with Flutter stable, Android target and a pinned pubspec.lock. Record SDK versions and startup steps in apps/mobile/README.md. Copy packages/contracts/pilot.json unchanged into your assets and test it stays identical. Map minutes to a timestamp relative to a single injected clock. Empty name means a direct chat with the other member. Support local immutable state through a repository interface. Keep identity and route state separate.
2. Build Chats, Live, Moments, Spaces and Profile. Use the roadmap palette, flat original avatars, keyboard-safe composer, readable Bangla, labelled icons and 48dp targets. Start on Chats. Add All, Groups, Direct and Unread filters, search, a memorable Friday Adda thread and a Now strip for a meetup. Use honest empty states on unbuilt surfaces. Moments shows local saves, Spaces shows active plans. Never put real text in debug logs.
3. Wire fictional persona choice, one-to-one and group text send, per-chat drafts, reply, save, mute, accessible Magic sheet and local RSVP on the example plan. Support friend request, accept, block, unblock and revoking a sample session in Profile. Keep shared groups intact on block, deny direct contact. Show an explicit local-only notice and clear navigation state when changing personas. No F37–F56 experiments in this task.

## Acceptance and delivery

Run dart format, flutter analyze, flutter test and flutter build apk --debug. Include widget tests for 360×720, large text, long Bangla, empty search, a blocked send, two personas, leaving a draft and returning, and back navigation while the keyboard is open. Confirm no overflow. Try on a device or emulator. Be precise about any missing verification.

Push each commit to muse/cp01-mobile. Open a PR against main titled “CP01 · Flutter conversation preview”. Include screenshots for the inbox, direct chat, group chat and Magic menu, tested commands, outstanding limitations and your head SHA. Keep generated builds, secrets and signing files out of Git. Leave merge and integration to Codex.
