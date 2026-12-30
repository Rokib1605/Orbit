/// MA31 release preparation guards (brief §24).
///
/// Single source for the app version shown in UI/diagnostics, the
/// debug-APK artifact naming + digest procedure, the signing policy,
/// the Android permission audit spec, and the release-readiness
/// checklist. Compilation is not Play readiness: every gate that is
/// not genuinely passed stays labelled blocked here and in
/// MA31_RELEASE_PREP.md. No signing keys live in this repository and
/// release signing is NOT authorized.
library;

/// Must match `version:` in pubspec.yaml (tested). Bump both together;
/// versionName = before '+', versionCode = after '+' (monotonic).
const String addaAppVersion = '0.1.0+1';

/// Debug checkpoint artifact name, e.g.
/// `Adda-Android-MA31-debug-330954e.apk`. [shortCommit] is the short
/// SHA of the exact commit built; anything else is rejected so an
/// artifact can never be mislabelled with a vague name.
String debugApkArtifactName({
  required String milestone,
  required String shortCommit,
}) {
  if (!RegExp(r'^MA\d+$').hasMatch(milestone)) {
    throw ArgumentError.value(milestone, 'milestone', 'expected MA<number>');
  }
  if (!RegExp(r'^[0-9a-f]{7,12}$').hasMatch(shortCommit)) {
    throw ArgumentError.value(
      shortCommit,
      'shortCommit',
      'expected 7-12 lowercase hex chars',
    );
  }
  return 'Adda-Android-$milestone-debug-$shortCommit.apk';
}

/// A published artifact digest is exactly 64 lowercase hex chars
/// (SHA-256). Verify before installing; a mismatch means do not
/// install (see PHONE_TESTING.md).
bool isValidSha256Digest(String digest) =>
    RegExp(r'^[0-9a-f]{64}$').hasMatch(digest);

/// Signing policy. Debug builds use the platform debug key only.
/// Release signing requires explicit owner authorization, a keystore
/// held outside the repository (CI secret / owner machine), and a
/// recorded certificate fingerprint. None of that exists yet.
class SigningPolicy {
  const SigningPolicy({
    required this.releaseSigningAuthorized,
    required this.keystoreInRepository,
  });

  final bool releaseSigningAuthorized;
  final bool keystoreInRepository;

  bool get releaseBuildAllowed =>
      releaseSigningAuthorized && !keystoreInRepository;
}

const SigningPolicy currentSigningPolicy = SigningPolicy(
  releaseSigningAuthorized: false,
  keystoreInRepository: false,
);

enum ReleaseGateStatus { ready, blocked, notApplicable }

class ReleaseGate {
  const ReleaseGate(this.name, this.status, this.detail);

  final String name;
  final ReleaseGateStatus status;
  final String detail;

  bool get isReady => status == ReleaseGateStatus.ready;
}

/// Honest readiness state at MA31. A gate flips to ready only with
/// evidence (CI artifact + digest, device test, owner decision),
/// never because code compiled.
const List<ReleaseGate> releaseGates = [
  ReleaseGate(
    'analyze + tests',
    ReleaseGateStatus.ready,
    'flutter analyze clean; full suite run each milestone (report).',
  ),
  ReleaseGate(
    'debug APK artifact',
    ReleaseGateStatus.blocked,
    'No android/ shell or Android SDK in this workspace; CI APK '
        'workflows trigger on the integration branch, not this one.',
  ),
  ReleaseGate(
    'release signing',
    ReleaseGateStatus.blocked,
    'Not authorized by owner; no keystore in repository.',
  ),
  ReleaseGate(
    'production environment',
    ReleaseGateStatus.blocked,
    'Fail-closed without ADDA_PRODUCTION_APPROVED=true (MA13).',
  ),
  ReleaseGate(
    'verified identity / IdP',
    ReleaseGateStatus.blocked,
    'Preview sign-in only; no real IdP configured (MA14).',
  ),
  ReleaseGate(
    'reviewed E2EE (MLS)',
    ReleaseGateStatus.blocked,
    'Adapter boundaries only, gated off (MA16).',
  ),
  ReleaseGate(
    'push delivery',
    ReleaseGateStatus.blocked,
    'No provider/FCM; synthetic tokens labelled (MA22).',
  ),
  ReleaseGate(
    'call media / TURN',
    ReleaseGateStatus.blocked,
    'Signalling only; no WebRTC media claim (MA21).',
  ),
  ReleaseGate(
    'physical-phone acceptance',
    ReleaseGateStatus.blocked,
    'Pending owner verification (MA32).',
  ),
  ReleaseGate(
    'Play Store readiness',
    ReleaseGateStatus.blocked,
    'Compilation is not Play readiness: listing, data-safety form, '
        'target SDK, signing and policy review all outstanding.',
  ),
];

bool get isPlayReady =>
    releaseGates.every((g) => g.status != ReleaseGateStatus.blocked);

/// One row of the Android manifest/permission audit spec. The
/// generated shell (tool/prepare.sh) currently declares no dangerous
/// permissions and sets allowBackup=false; each permission below must
/// be added only with its feature, a runtime request, and a denial
/// path — never pre-emptively.
class PermissionAuditEntry {
  const PermissionAuditEntry({
    required this.permission,
    required this.channel,
    required this.justification,
    required this.dangerous,
    required this.inManifestToday,
  });

  final String permission;

  /// Dart MethodChannel that will use it ('' for manifest-only).
  final String channel;
  final String justification;
  final bool dangerous;
  final bool inManifestToday;
}

const List<PermissionAuditEntry> permissionAudit = [
  PermissionAuditEntry(
    permission: 'INTERNET',
    channel: '',
    justification: 'Backend RPC when a real environment is configured.',
    dangerous: false,
    inManifestToday: false,
  ),
  PermissionAuditEntry(
    permission: 'POST_NOTIFICATIONS',
    channel: 'adda/notifications',
    justification:
        'Message/call/meetup notifications (MA22); '
        'content-free by default.',
    dangerous: true,
    inManifestToday: false,
  ),
  PermissionAuditEntry(
    permission: 'RECORD_AUDIO',
    channel: 'adda/mic_permission',
    justification: 'Voice messages and calls, consent-gated (MA20/21).',
    dangerous: true,
    inManifestToday: false,
  ),
  PermissionAuditEntry(
    permission: 'CAMERA',
    channel: 'adda/camera_permission',
    justification: 'Video calls; off by default, explicit consent (MA21).',
    dangerous: true,
    inManifestToday: false,
  ),
  PermissionAuditEntry(
    permission: 'USE_BIOMETRIC',
    channel: 'adda/biometric',
    justification: 'Optional app lock unlock (MA15, off by default).',
    dangerous: false,
    inManifestToday: false,
  ),
  PermissionAuditEntry(
    permission: 'SCHEDULE_EXACT_ALARM',
    channel: 'adda/reminders',
    justification:
        'Scheduled-message/reminder timing (MA24); '
        'best-effort if denied.',
    dangerous: true,
    inManifestToday: false,
  ),
  PermissionAuditEntry(
    permission: 'READ_MEDIA_IMAGES',
    channel: 'adda/attachment_picker',
    justification:
        'Photo attachment picking (MA20); prefer the '
        'system photo picker, which needs no permission.',
    dangerous: true,
    inManifestToday: false,
  ),
];

/// MethodChannels the Dart side expects the Android shell to provide.
/// Until the shell implements them, every one must fail honestly
/// (MissingPluginException handled), never fake success.
const List<String> expectedNativeChannels = [
  'adda/attachment_picker',
  'adda/audio_focus',
  'adda/biometric',
  'adda/calendar',
  'adda/camera_permission',
  'adda/device_proof',
  'adda/mic_permission',
  'adda/notifications',
  'adda/pip',
  'adda/push_token',
  'adda/reminders',
  'adda/secure_keys',
  'adda/secure_vault',
  'adda/temp_files',
  'adda/voice_recorder',
];
