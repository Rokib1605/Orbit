# MA43 — Release Readiness Audit (no claim)

Status: **audit only. No signed production APK, no Play readiness,
no release signing authorized.** This extends
`MA31_RELEASE_PREP.md` / `lib/core/release.dart` /
`test/ma31_release_test.dart`; it does not replace them. Where
MA31 and this file disagree, the newer verified fact below wins
and MA31 should be corrected in a later milestone.

Scope/evidence: audited the copy in `apps/mobile` handed over as
`muse/adda-android-ci-fix` @ `52214c05`. That SHA/branch is
**unverified from inside this copy** (no `.git`, no
`.github/workflows/`, and the `../../packages/*` path
dependencies are absent), so CI state, git history and backend
behaviour are marked unverified rather than asserted. Facts
below were checked by reading files / grep in this tree on
2026-12-26. Docs-only milestone: no code changed, so
`flutter analyze` / `ma31_release_test` were not re-run for
MA43 (and could not resolve path deps in this partial copy).

## 1. Version — `0.1.0+1`: keep, do not bump yet

- Verified: `pubspec.yaml` `version: 0.1.0+1` equals
  `addaAppVersion` in `lib/core/release.dart` (equality is
  test-enforced by `ma31_release_test`); Help & about and
  diagnostics read that constant. Package name is still
  `orbit`, description "Adda Android conversation preview",
  `publish_to: none` — all consistent with a preview.
- Assessment: `0.1.0` (versionName) / `1` (versionCode) is
  correct for an undistributed pre-release. Bumping now would
  burn a versionCode with no artifact attached. Bump both
  places together at the first build that leaves the team:
  versionCode monotonically for **every** distributed build
  (debug sideload included, so testers can tell builds apart),
  versionName per milestone/semver-ish.
- Unverified: whether any earlier debug APK with versionCode 1
  was already sideloaded (see `PHONE_TESTING.md` alpha builds).
  If yes, the next distributed build must be `+2` or higher —
  Android will refuse a same-code reinstall as an update in
  some paths and testers cannot distinguish builds.
- Related identity decisions still open (blockers, §6):
  final `applicationId` (generated shell defaults to
  `dev.orbit.friends.orbit`, with `.alpha` / `.networklab`
  debug variants in `tool/prepare_alpha.sh` /
  `tool/prepare_network.sh`) is **immutable after first Play
  upload**; app label is "Adda" ("Adda Alpha" / "Adda Network
  Lab" in debug variants). Owner must confirm the production
  applicationId and label before any signed build.

## 2. AndroidManifest / permissions

Verified: **there is no committed `android/` directory, no
`AndroidManifest.xml`, and no `build.gradle*` in this tree**
(`.gitignore` ignores `android/` and `*.apk`). The shell is
generated at build time:

- `tool/prepare.sh`: `flutter create --platforms=android
  --org dev.orbit.friends --project-name orbit`, then only
  label → "Adda", icon → `@drawable/orbit_icon`,
  `android:allowBackup="false"`, `flutter pub get
  --enforce-lockfile`. It adds **no permissions**.
- `tool/prepare_alpha.sh`: adds a **debug-source-set only**
  manifest with `INTERNET` + network-security config
  (cleartext to `localhost` only, base config cleartext off),
  label "Adda Alpha", applicationId suffix `.alpha`.
- `tool/prepare_network.sh`: narrows cleartext to `127.0.0.1`,
  label "Adda Network Lab", suffix `.networklab`.

Consequences / flags:

1. The exact generated main/debug/profile manifests are
   **unverified** (shell not generated in this audit). Flutter
   templates normally add `INTERNET` to debug/profile only —
   this must be diffed on the real generated shell at first
   CI build, not assumed. Audit the *merged* manifest of the
   exact artifact (`aapt2 dump permissions`) before any
   distribution; that dump, not this spec, is the truth.
2. Debug `INTERNET` + localhost cleartext must never leak
   into a release variant; verify per-variant merged
   manifests. No cleartext exception is justified in release.
3. `allowBackup="false"` is correct for synthetic/lab data
   and should stay until a reviewed backup/restore design
   (with E2EE key handling) exists.

Permission audit spec (`permissionAudit` in
`lib/core/release.dart`, all `inManifestToday: false`,
test-covered). Each is added only with its feature, a runtime
request and a tested denial path:

| Permission | Dangerous | Justification | MA43 verdict |
|---|---|---|---|
| `INTERNET` | no | Backend RPC when a real environment is configured; production fail-closed without `ADDA_PRODUCTION_APPROVED=true` (`lib/core/network.dart`) | Justified only in a build that talks to a real backend; debug-only today |
| `POST_NOTIFICATIONS` | yes | Message/call/meetup notifications (MA22), content-free by default | Justified with push; no provider/dispatch yet, so not yet |
| `RECORD_AUDIO` | yes | Voice messages/calls, consent-gated (MA20/21) | Justified with real mic capture; synthetic today, not yet |
| `CAMERA` | yes | Video calls, off by default, explicit consent (MA21) | Justified with real video; not yet |
| `USE_BIOMETRIC` | no | Optional app lock (MA15, off by default) | Justified only if app lock ships; native channel unimplemented |
| `SCHEDULE_EXACT_ALARM` | yes | Scheduled-message/reminder timing (MA24), best-effort if denied | **Flag: Play-policy-sensitive.** Prefer inexact alarms / server-side scheduling; exact alarm needs a documented core-function justification |
| `READ_MEDIA_IMAGES` | yes | Photo attachment picking (MA20) | **Flag: excess.** Prefer the system photo picker (no permission); recommend removing this row from the spec unless a non-picker flow is approved |

Not in the spec, do not add pre-emptively, decide with the
feature: `ACCESS_NETWORK_STATE` (connectivity UX),
`FOREGROUND_SERVICE` (+ type) and `WAKE_LOCK` (calls),
`BLUETOOTH_CONNECT` (headsets), `VIBRATE` (notifications).
Deep-link intent filters (`adda://…`, MA22) and App Links
domain verification remain outstanding; foreign schemes stay
rejected. The 15 expected `adda/*` MethodChannels
(`expectedNativeChannels`) still have no shell implementation
in this tree and must fail honestly, never fake success.

## 3. Signing — placeholder state, no key material

Verified by `find` + grep over this tree:

- No `*.jks`, `*.keystore`, `*.p12`, `*.pem`, `*.key`,
  `key.properties`, `*.apk` or `*.aab` files.
- No `signingConfigs`, `storeFile`, `storePassword` or
  `keyPassword` anywhere; grep hits for "secret"/"keyAlias"
  are a password text controller, per-account storage alias
  helpers and synthetic test fixtures — not credentials.
- `currentSigningPolicy`: `releaseSigningAuthorized: false`,
  `keystoreInRepository: false`, `releaseBuildAllowed: false`
  (test-covered). Unchanged at MA43.
- Git history was **not** auditable from this copy (no
  `.git`); "no keystore ever committed" is unverified here
  and should be confirmed on the real repo before release.
- Gap: `.gitignore` covers `android/` and `*.apk` but not
  `*.jks`, `*.keystore`, `*.p12`, `key.properties` or `*.aab`.
  Recommend adding those patterns before the shell is ever
  committed (not changed in this docs-only milestone).
- Risk to state plainly: a freshly generated Flutter shell
  typically signs release builds with the **debug key** until
  a release `signingConfig` is wired. Such an artifact must
  never be distributed as a release. First signed build needs
  an explicit check: `apksigner verify --print-certs` shows
  the owner-held release certificate, fingerprint recorded in
  the release report.

Custody rule (unchanged from MA31): the release key is
generated and held **by the owner only** (owner machine /
CI secret store the owner controls), passwords via
environment/secret store, never in repo, chat or reports.
Play App Signing decision is the owner's. A lost upload/release
key can mean a new listing — backup under owner control
before first upload.

## 4. Privacy

See `PRIVACY_DRAFT.md` (new at MA43): draft only, not
published, not a Play privacy policy. Headlines: synthetic/lab
data only; no E2EE claim while `core` is gated and MLS flag
`a05` is off/lab-only; push is content-free wake-up by design
with no provider dispatch yet; account deletion has no server
operation (UI deletes nothing, honestly labelled);
`logout_all` ends sessions and (per contract comments,
backend unverified here) deletes push registrations; no
analytics/ads SDK in `pubspec.yaml` dependencies (verified:
Flutter, Riverpod, shared_preferences + two in-repo path
packages; transitive deps unverified in this copy).

## 5. APK / release checklist (delta on MA31)

Debug sideload APK (synthetic two-phone prep):

- [ ] CI green on the exact commit (analyze + full tests +
      Android build); record run URL. **Unverified at MA43.**
- [ ] Generate shell via `tool/prepare*.sh`; diff merged
      manifest permissions against §2; confirm debug-only
      `INTERNET`/cleartext scoping.
- [ ] Bump versionCode if any `+1` build was distributed (§1).
- [ ] `flutter build apk --debug`; rename per
      `debugApkArtifactName`; publish SHA-256; verify digest
      before install (`PHONE_TESTING.md`,
      `TWO_PHONE_RUNBOOK.md`).

Signed release / Play (all outstanding, none claimed):

- [ ] Owner authorizes release signing; owner-held key +
      Play App Signing decision; cert fingerprint recorded.
- [ ] Final applicationId + label confirmed by owner (§1).
- [ ] Release `signingConfig` wired from CI secrets; R8
      (`minifyEnabled`/`shrinkResources`) with full physical-
      phone regression; mapping file kept with release record.
- [ ] `.aab` build; target/compile SDK at Play's current
      requirement; 64-bit; internal-testing track first.
- [ ] Listing: name, EN + বাংলা descriptions, icon,
      screenshots from a physical phone; content-rating and
      target-audience declarations.
- [ ] Privacy policy published at a stable URL (from
      `PRIVACY_DRAFT.md` after owner/legal review) + Play
      data-safety form truthful to actual data flows.
- [ ] Account-deletion path (in-app + web, Play requirement
      for account apps) — no server deletion op exists yet.
- [ ] Two-phone acceptance signed off by owner
      (`TWO_PHONE_RUNBOOK.md` is prep, not acceptance).

## 6. Exact blockers

1. **CI green + APK artifact**: unverified from this copy;
   no `.github/workflows/` here. (Muse 1 / CI owner.)
2. **Release signing**: not authorized; no owner-held key,
   no Play App Signing decision. Owner-only.
3. **Final applicationId/label** confirmation. Owner-only.
4. **Two-phone acceptance**: runbook ready (MA39), acceptance
   not run/signed off. Owner.
5. **Verified identity / IdP**: preview sign-in only;
   production fail-closed (`ADDA_PRODUCTION_APPROVED`).
6. **Reviewed E2EE (MLS)**: flag `a05` off, lab-only, no
   reviewed library integrated; `core` gated (production
   hard-off, staging synthetic-ack only). No E2EE claim.
7. **Push delivery**: registration adapter exists (MA37),
   content-free by design, but no provider/FCM dispatch.
8. **Call media / TURN**: signalling only; no WebRTC media.
9. **Media bytes / object store**: attachments synthetic;
   no byte upload/fetch path claimed.
10. **Account deletion + data export (server)**: no backend
    deletion op; export is device counts-only. Play blocker.
11. **Privacy policy + data-safety form**: draft only
    (`PRIVACY_DRAFT.md`); contact/retention/legal review open.
12. **Native shell**: no committed `android/`; 15 `adda/*`
    channels unimplemented; Keystore/biometric proof pending.
13. **Play listing assets/policy**: listing, rating, target
    SDK, screenshots — none done.

`releaseGates` in `lib/core/release.dart` still describes
this state accurately (only "analyze + tests" ready);
`isPlayReady` remains false. No gate was flipped at MA43 —
flipping requires evidence, not an audit.

## 7. Questions

For Muse 1: (a) CI state on `52214c05` and whether the APK
workflow now triggers on this branch — evidence/run URL?
(b) Was any versionCode-1 APK distributed to testers?
(c) Backend confirmation: push token hashed at rest,
`logout_all` deletes registrations, retention periods —
needed to finish the privacy draft truthfully.
(d) Account-deletion/export ops: planned contract + timing?

For the owner (rokib): (a) signing-key custody + Play App
Signing — owner-only, nobody else should generate/hold it;
(b) final applicationId + store name; (c) privacy contact
address + who reviews the draft; (d) two-phone acceptance
scheduling once CI/APK exist.
