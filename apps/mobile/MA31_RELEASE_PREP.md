# MA31 — APK and Release Preparation (brief §24)

Status: **release preparation documented; no APK produced in this
workspace, no release signing authorized, not Play-ready.**
Compilation is not Play readiness.

## Attempted build — evidence (2026-12-22)

Run in `apps/mobile` at MA30 head `330954e`:

- `ls apps/mobile/android` → **does not exist** (no committed shell).
- `which java javac gradle adb` → none found; `ANDROID_HOME`,
  `ANDROID_SDK_ROOT`, `JAVA_HOME` all empty.
- `flutter build apk --debug` (Flutter 3.38.9) → exit 1:
  `[!] No Android SDK found. Try setting the ANDROID_HOME environment
  variable.`
- `flutter doctor` → `Android toolchain: Unable to locate Android SDK`.
- `.github/workflows/` is not present in this worktree snapshot; per
  `PHONE_TESTING.md` the APK workflow (`alpha-preview.yml`) builds a
  temporary shell via `tool/prepare.sh` and triggers on
  `codex/alpha1-android-integration`, **not** on
  `muse/adda-android-next`. Pushes of this branch therefore produce
  no APK artifact. Workflows are outside this Muse's scope and were
  not modified.

Conclusion: a per-checkpoint APK cannot be produced here. The
procedure below is ready to run the moment CI or a local Android
toolchain is available; until then the debug-APK gate stays BLOCKED
(`lib/core/release.dart`).

## Debug APK procedure (when shell/CI exists)

1. Check out the exact commit; record its short SHA.
2. `tool/prepare.sh` (generates the temporary `android/` shell,
   labels the app "Adda", sets `android:allowBackup="false"`,
   `flutter pub get --enforce-lockfile`). Never commit the generated
   shell or any keystore.
3. `flutter analyze` and `flutter test` must pass first — never
   bypass failing tests to produce an APK.
4. `flutter build apk --debug`
   (debug key only; see signing policy).
5. Rename to `Adda-Android-MA31-debug-<short-commit>.apk`
   (pattern enforced by `debugApkArtifactName` in
   `lib/core/release.dart`; substitute the milestone).
6. Publish SHA-256 alongside: `sha256sum <file>` (64 lowercase hex;
   `isValidSha256Digest`). Record filename, digest, commit, CI run
   URL in `MUSE2_NEXT_REPORT.md`.
7. Installer verifies the digest matches before installing
   (`PHONE_TESTING.md`), notes phone model/Android version/digest
   in every bug report, and turns "install unknown apps" back off.

## Versioning

- Single source: `addaAppVersion` in `lib/core/release.dart`,
  mirrored by `version:` in `pubspec.yaml` (test-enforced equality).
- Current: `0.1.0+1` (versionName `0.1.0`, versionCode `1`).
- Bump versionCode monotonically for every distributed build;
  versionName follows semver-ish milestones. Help & about and
  diagnostics read the constant — no other hard-coded copies.

## Signing policy

- **Release signing is NOT authorized** (owner decision pending).
- No keystore, `.jks`, `.p12`, `.pem`, `.key` or `key.properties`
  in the repository (verified by `git ls-files` at MA31; keep it
  that way — add to `.gitignore` when the shell lands).
- When authorized: keystore lives only in CI secrets / owner
  machine, passwords via environment, certificate SHA-256
  fingerprint recorded in the report, Play App Signing evaluated.
  A lost release key means a new listing — back it up under owner
  control before first upload.
- Debug artifacts must never be presented as release builds.

## Manifest / permissions audit spec

Generated shell today: label "Adda", `allowBackup="false"`, no
dangerous permissions declared. Audit table lives in
`lib/core/release.dart` (`permissionAudit`, test-covered): each
permission is added only together with its feature, a runtime
request, and a tested denial path. Highlights:

- `INTERNET` — only when a real environment is configured (MA13
  fail-closed; production needs `ADDA_PRODUCTION_APPROVED=true`).
- `POST_NOTIFICATIONS`, `RECORD_AUDIO`, `CAMERA`,
  `SCHEDULE_EXACT_ALARM`, `READ_MEDIA_IMAGES` — dangerous; consent /
  denial UX already specified in MA20–MA24. Prefer the system photo
  picker (no permission) for attachments.
- `USE_BIOMETRIC` — optional app lock (MA15, off by default).
- Deep-link intent filters (`adda://…`, MA22) and App Links domain
  verification are still outstanding; foreign schemes stay rejected.
- 15 `adda/*` MethodChannels are expected by Dart
  (`expectedNativeChannels`); until the shell implements them each
  must fail honestly, never fake success.

## R8 / ProGuard notes (for the first release build)

- Enable `minifyEnabled` + `shrinkResources` only with a full
  regression pass on a physical phone; keep rules for Flutter
  embedding, Riverpod, and any future MLS/WebRTC native bindings.
- Obfuscation must not strip the honest-labelling strings or break
  MethodChannel names. Mapping file stays with the release record,
  never in the repo.
- No `--split-debug-info` symbols published publicly without an
  owner decision.

## Build reproducibility

- Pinned: Flutter 3.38.9, Dart SDK `>=3.10.0 <4.0.0`,
  `pubspec.lock` + `--enforce-lockfile`, path dependencies inside
  the repo (`packages/network_dart`, `packages/alpha_dart`).
- Record for every artifact: commit SHA, Flutter version, build
  command, artifact filename + SHA-256, CI run URL.
- Same commit + same toolchain should reproduce the same Dart
  snapshot; APK byte-identity is not claimed (timestamps/signing).

## Store-listing readiness checklist (all outstanding)

- [ ] Owner-authorized release signing + Play App Signing decision
- [ ] Target/compile SDK at Play's current requirement; 64-bit
- [ ] App bundle (`.aab`) release build + internal-testing track
- [ ] Listing: name, descriptions (EN + বাংলা), icon, screenshots
      from a physical phone (headless goldens have tofu fonts)
- [ ] Data-safety form truthful to MA15/MA16 state (no E2EE claim
      until reviewed MLS; no data collected by preview build)
- [ ] Privacy policy URL; account-deletion path (MA25: no server
      deletion op yet — Play requires one for account apps)
- [ ] Verified identity/IdP, push provider, TURN, object store
      decisions (MA14/MA20/MA21/MA22 gates)
- [ ] Physical-phone acceptance (MA32) signed off by owner
- [ ] Content rating questionnaire; target-audience declaration

## Gates

Machine-readable state: `releaseGates` in `lib/core/release.dart`.
At MA31 only "analyze + tests" is ready; debug APK, release
signing, production, identity, E2EE, push, call media, phone
acceptance and Play readiness are all BLOCKED with reasons.
