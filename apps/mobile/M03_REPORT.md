# Alpha 1 · M03 — Premium Android UI, Onboarding & Account Experience

Branch: `muse/alpha1-m03`, based on integration checkpoint
`58a4089d` content (branch connector-created from `main`; full
integration `apps/mobile` + identical `packages/alpha_dart` +
unchanged `android-muse.yml` pushed — cherry-pick at integration).
Untouched: backend, contracts, `packages/alpha_dart` code, USB
transport, sync/encryption/offline queue, media, `main`, `codex/*`.
USB entry (`ORBIT_USB` → PhoneScreen) fully preserved; onboarding/
auth preview only in non-USB preview flow. No new dependencies.

## Checkpoints
- M03-A design system (`lib/m03/components/design.dart`: dark/light
  themes, animated OrbitLogo, original illustrations, buttons,
  empty states, skeletons), splash, 3-screen onboarding with
  persisted completion.
- M03-B auth (`lib/m03/auth/auth.dart`): `AuthGateway` interface +
  labelled `MockAuthAdapter`; welcome/create/sign-in/email/+880
  phone/6-digit OTP + resend countdown/passkey preview/recovery/
  username/display name/avatar picker/bio/complete/logout confirm;
  validation, loading, invalid/offline/expired/taken errors.
  No real auth, SMS, Firebase, password storage or endpoints.
- M03-C inbox (`lib/m03/inbox/`): swipe pin/mute, pinned section,
  animated badges, draft/muted indicators, delivery label only
  when supplied, search/empty states, skeleton + offline banner
  widgets; IndexedStack tab state preservation, back → Chats.
- M03-D profile/settings (`lib/m03/profile/`): header, friend-code
  card, settings with functional persisted appearance (dark/light/
  system, chat text size, reduced motion), language, notifications
  preference; backend rows are labelled previews/callbacks.
- M03-E Moments search/filter/cards, Spaces upcoming + expandable
  meetup (Dhaka time), Live preview (no permissions/WebRTC/fake
  participants in connected mode).
- M03-F tests/screenshots/reports/CI APK.

## Tests (2026-12-20, headless host, Flutter 3.38.5; CI 3.38.9)
- `dart format` clean, `flutter analyze` no issues.
- Full suite: existing M01/M02/phone tests preserved + 13 M03
  tests (auth validation/mock rules, onboarding, splash reduced
  motion, full auth flow incl. expired OTP + taken username,
  sign-in offline/recovery, inbox swipe, appearance prefs,
  320×568/360×720/390×844/412×915 dark+light at 1.3× text,
  navigation state preservation) + 9 M03 golden screenshots.
- Skipped: 3 pre-existing screenshot goldens in CI (PNGs absent in
  text-only push; they run locally). M03 goldens likewise skip in
  CI when PNGs absent, run locally (12 PNGs delivered in chat).
- Bangla tofu in headless goldens = harness font gap; device
  renders Bangla correctly (verified M01).

## Gaps
- Device check owed: splash/onboarding/auth flow, light theme,
  swipe feel, keyboard layouts on hardware.
- Auth is mock-only by design; real backend = ChatGPT.
- Friend-code QR is a presentation pattern, not a scannable code.
- Branch ancestry: parent is `main`, content is integration+M03.
