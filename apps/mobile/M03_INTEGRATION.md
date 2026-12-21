# M03 Integration Guide for ChatGPT

## New widgets (`apps/mobile/lib/m03/`)
- `components/design.dart` — `orbitTheme(brightness)`,
  `OrbitColors`, `OrbitLogo(size, progress)`,
  `OrbitIllustration(OrbitScene)`, `OrbitButton(label, onPressed,
  loading)`, `OrbitEmptyState`, `OrbitSkeletonRow`,
  `orbitReducedMotion(context, override:)`.
- `components/sections.dart` — `MomentCard`, `LivePreview`.
- `onboarding/onboarding.dart` — `SplashScreen(onDone,
  reducedMotion)`, `OnboardingScreen(onFinish, reducedMotion)`,
  `AppearancePrefs` (ChangeNotifier, persisted), `OrbitPrefs` keys.
- `auth/auth.dart` — `AuthGateway`, `MockAuthAdapter`,
  `AuthResult/AuthError`, `AuthValidation`,
  `AuthFlow(gateway, onAuthenticated, onSkipPreview)`,
  `confirmLogout(context)`.
- `inbox/inbox.dart` — `InboxRow(data, avatar, onTap, onLongPress,
  onTogglePin, onToggleMute)`, `InboxRowData`, `ConnectionBanner`,
  `InboxSectionHeader`.
- `profile/profile.dart` — `ProfileHeader`, `FriendCodeCard`,
  `SettingsTile`, `SettingsScreen(prefs, onLogout, onPreviewRow)`.

## Authentication interfaces / required backend callbacks
Implement `AuthGateway` against the real backend and inject it in
`main.dart` where `MockAuthAdapter` is constructed:
`signIn`, `createAccount`, `sendOtp`, `verifyOtp`, `passkeySignIn`,
`recover`, `usernameAvailable`, `completeProfile`, `signOut`.
Return `AuthResult.fail(AuthError.…)` for invalid credentials,
network, expired/wrong OTP, username taken, cancellation.
Mock preview rules (remove with adapter): OTP `123456` ok,
`000000` expired; usernames orbit/admin/rokib taken; identifier
containing `offline` = network failure.

## Changed existing files
- `lib/main.dart` — imports; `OrbitApp` stateful (theme/prefs/
  intro stages, USB path unchanged); Home IndexedStack tabs,
  moments/spaces/profile tab content, inbox pinned/rows, back
  behaviour; `previewWithPrefs` test helper; plan title colour.
- No changes: `store.dart`, `thread.dart`, `art.dart`, `lib/alpha/*`,
  `lib/m02/*`, pubspec/dependencies, contracts, alpha_dart.
- Added identical copies for branch completeness (unchanged):
  `packages/alpha_dart/*`, `.github/workflows/android-muse.yml`.

## Mock vs connected
- Connected/USB (`ORBIT_USB`, `s.connected`): unchanged PhoneScreen,
  linked widgets, delivery status, meetup integration; no intro,
  no auth preview, no fake Live participants.
- Preview: splash → onboarding (persisted) → mock auth (skippable
  to local preview) → sample-data Home. Appearance prefs functional
  and persisted locally in both preview themes.
- Labelled previews only: passkey, friend-code QR, privacy/linked
  devices/blocked/account rows, Live rooms, edit profile.

## Integration instructions
1. Cherry-pick M03 commits onto `codex/alpha1-android-integration`
   (branch ancestry parent is `main` due to connector limits;
   content diff is the M03 files + `lib/main.dart`).
2. Replace `MockAuthAdapter` with backend `AuthGateway`; decide
   whether intro/auth gates the connected build.
3. Run `dart format`, `flutter analyze`, `flutter test`; goldens
   skip in CI without PNGs, regenerate locally with
   `--update-goldens test/m03_screenshot_test.dart`.
