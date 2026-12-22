# Adda integration review · 22 December 2026

## Source decisions

The integration branch began at `6b6f6b32`. Muse 1 delivered the backend at
`329532bb`. Muse 2 delivered Android at `6d0c4bc4`, then the MA10 tests and
handover at `160477b7`. Only Android changes came from Muse 2. Its full tree
would have removed newer files and reverted integration work, including the
private-read migration. The 21 December handover archive is historical.
Neither Muse branch nor main was modified by this review configuration.

## What changed during review

- Device revocation, push-token cleanup and MLS group suspension share one
  SQL transaction. A forced rekey failure must roll all three back. Package
  claims require a live target and an authorized relationship. Welcome
  claims require the same active admission. The coordination flag defaults
  off. This is a server coordination experiment only.
- The synthetic transfer store scopes operations to a service-selected owner,
  checks immutable chunk retries and the final digest, and bounds reservations.
  No object storage provider or upload endpoint was provisioned.
- Staging checks use the actual numbered migration list. An old schema,
  missing migration or future version fails readiness. The smoke script only
  migrates the explicitly selected local disposable database.
- The Dart client validates inbox pages and sync batches before applying
  results. The Android lab now uses these methods. Unread counts exclude
  replayed history. Hidden events advance the cursor without exposing content.
- Late replies from another session cannot populate the current account.
  Revocation serializes the wipe after pending saves. An unavailable room,
  confirmed departure or a new admission clears prior cached room state.
- Sending requires a matching acknowledgement. A queued group send is bound
  to its original revision. Sync all checks the current server state before
  retrying due sends. A membership change prevents automatic or manual
  replay. A sender needs to review and compose a fresh message.
- The MA10 fixture returns real-shaped send acknowledgements. Offline tests
  check server receipt as well as the absence of pending bubbles. Five named
  test identities in a fake transport are separate from five physical devices.

## Evidence and open work

The local project check passed 55 tests, type checking and the build.
The local network suite passed 84 tests with the Dart contract enabled.
The remaining backup test requires a disposable PostgreSQL container.
[PostgreSQL CI at eb7b02c7](https://github.com/Rokib1605/Orbit/actions/runs/50990083423)
passed all 85 server cases, including the isolated backup and restore drill.
The four local alpha Dart interoperability scenarios passed. Use the Actions
runs for the exact mobile source revision to verify Flutter, APK and emulator
results. Skipped screenshot tests give no visual evidence.

## Release decision

Keep all variants on synthetic content only. Verified registration, recovery,
a reviewed MLS client, encrypted on-device storage, native media, real push
delivery, public hosting and a two-phone test on independent networks remain
open. No capacity claim follows from the concurrent-writer tests. The next
integration priority is a provisioned two-device sign-in and removal test with
synthetic content. Require separate review before enabling real identities
or private message data.
