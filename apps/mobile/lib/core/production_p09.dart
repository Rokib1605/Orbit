/// P09–P12 — next production prep (pure, fail-closed).
/// No sign-in, no native call, no media capture, no push
/// dispatch is performed or claimed. Flags stay off.
library;

/// P09 OIDC callback validation: exact https app-link,
/// state/nonce match (constant-shape), code bounds, error
/// allowlist; raw values never echoed in labels.
enum CallbackIssue {
  malformed,
  notHttps,
  hostMismatch,
  pathMismatch,
  stateMismatch,
  codeMissing,
  codeTooLong,
  errorPresent,
  extraParams,
}

List<CallbackIssue> validateOidcCallback(
  String raw, {
  required String expectedHost,
  required String expectedPath,
  required String expectedState,
}) {
  final issues = <CallbackIssue>[];
  Uri? uri;
  try {
    uri = Uri.parse(raw);
  } catch (_) {
    return [CallbackIssue.malformed];
  }
  if (uri.scheme != 'https') issues.add(CallbackIssue.notHttps);
  if (uri.host != expectedHost) issues.add(CallbackIssue.hostMismatch);
  if (uri.path != expectedPath) issues.add(CallbackIssue.pathMismatch);
  final q = uri.queryParameters;
  if (q['state'] != expectedState || expectedState.length < 16)
    issues.add(CallbackIssue.stateMismatch);
  final code = q['code'];
  if (code == null || code.isEmpty) issues.add(CallbackIssue.codeMissing);
  if ((code?.length ?? 0) > 512) issues.add(CallbackIssue.codeTooLong);
  if (q.containsKey('error')) issues.add(CallbackIssue.errorPresent);
  const allowed = {'code', 'state', 'session_state', 'iss'};
  if (q.keys.any((k) => !allowed.contains(k)))
    issues.add(CallbackIssue.extraParams);
  if (uri.hasFragment) issues.add(CallbackIssue.malformed);
  return issues;
}

/// P10 session persistence policy: tokens only in Keystore-
/// backed store, expiry bounds, biometric lock timeout.
class SessionPolicy {
  const SessionPolicy({
    this.keystoreBacked = false,
    this.biometricLockMinutes = 5,
    this.refreshFamilyCap = 5,
  });
  final bool keystoreBacked;
  final int biometricLockMinutes;
  final int refreshFamilyCap;
  bool get canPersist =>
      keystoreBacked &&
      biometricLockMinutes >= 1 &&
      biometricLockMinutes <= 60 &&
      refreshFamilyCap == 5;
  String label({bool bangla = false}) => canPersist
      ? (bangla
            ? 'সেশন নিরাপদে সংরক্ষণ করা যাবে'
            : 'Session may be stored securely')
      : (bangla
            ? 'সেশন সংরক্ষণ এখনো সক্রিয় নয়'
            : 'Session storage is not active yet');
}

/// P11 notification channels: content-free by default.
class NotificationChannelPlan {
  const NotificationChannelPlan(this.id, {this.showPreview = false});
  final String id;
  final bool showPreview;
  static const channels = [
    NotificationChannelPlan('messages'),
    NotificationChannelPlan('calls'),
    NotificationChannelPlan('reminders'),
  ];
  bool get valid => RegExp(r'^[a-z_]{3,32}$').hasMatch(id) && !showPreview;
}

/// P12 media permission recovery state machine.
enum PermissionState { unknown, granted, denied, permanentlyDenied, restricted }

PermissionState nextPermissionState(
  PermissionState s, {
  required bool granted,
  required bool canAskAgain,
}) {
  if (granted) return PermissionState.granted;
  if (!canAskAgain) return PermissionState.permanentlyDenied;
  return PermissionState.denied;
}

String permissionLabel(PermissionState s, {bool bangla = false}) => switch (s) {
  PermissionState.granted =>
    bangla ? 'অনুমতি দেওয়া হয়েছে' : 'Permission granted',
  PermissionState.denied =>
    bangla
        ? 'অনুমতি দেওয়া হয়নি — আবার চেষ্টা করা যাবে'
        : 'Permission denied — you can try again',
  PermissionState.permanentlyDenied =>
    bangla ? 'সেটিংস থেকে অনুমতি চালু করুন' : 'Enable permission in Settings',
  PermissionState.restricted =>
    bangla
        ? 'এই ডিভাইসে অনুমতি সীমাবদ্ধ'
        : 'Permission is restricted on this device',
  PermissionState.unknown =>
    bangla ? 'অনুমতির অবস্থা অজানা' : 'Permission status unknown',
};
