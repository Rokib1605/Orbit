/// App Link / OIDC callback wiring (priority 2).
///
/// Native side (`adda/app_links`, see
/// tool/android_native/AddaNativeChannels.kt) delivers the
/// launching intent once and later VIEW intents as they
/// arrive. Every link is validated fail-closed by
/// [validateOidcCallback] against the configured host/path/
/// state before anything is exposed; raw links, codes and
/// state are never stored, logged or echoed in labels.
/// With no IdP configured (current build) the controller
/// rejects everything — this is wiring, not sign-in.
library;

import 'package:flutter/services.dart';

import 'production_p09.dart';

/// Outcome of one callback link. Carries issue codes only —
/// never the code, state or raw URI.
class AuthCallbackResult {
  const AuthCallbackResult(this.issues, {this.code});
  final List<CallbackIssue> issues;

  /// Authorization code, present only when [issues] is empty.
  /// Hand to the token exchange immediately; do not persist.
  final String? code;
  bool get accepted => issues.isEmpty && code != null;
}

class AuthCallbackController {
  AuthCallbackController({
    required this.expectedHost,
    required this.expectedPath,
  });

  /// Null/empty host = IdP not configured: reject all links.
  final String? expectedHost;
  final String expectedPath;
  String? _pendingState;

  bool get isConfigured =>
      expectedHost != null && expectedHost!.isNotEmpty && _pendingState != null;

  /// Arm one sign-in attempt. State must be unguessable and
  /// at least 16 chars (enforced again by the validator).
  void beginAttempt(String state) {
    _pendingState = state.length >= 16 ? state : null;
  }

  void cancelAttempt() => _pendingState = null;

  /// Validate one delivered link. Single-use: the pending
  /// state is consumed whether the link passes or not, so a
  /// replayed callback can never be accepted twice.
  AuthCallbackResult handleLink(String? raw) {
    final state = _pendingState;
    _pendingState = null;
    if (raw == null || raw.isEmpty || raw.length > 4096) {
      return const AuthCallbackResult([CallbackIssue.malformed]);
    }
    if (expectedHost == null || expectedHost!.isEmpty || state == null) {
      return const AuthCallbackResult([CallbackIssue.hostMismatch]);
    }
    final issues = validateOidcCallback(
      raw,
      expectedHost: expectedHost!,
      expectedPath: expectedPath,
      expectedState: state,
    );
    if (issues.isNotEmpty) return AuthCallbackResult(issues);
    return AuthCallbackResult(
      const [],
      code: Uri.parse(raw).queryParameters['code'],
    );
  }
}

/// Platform-channel link source. Absent native side yields
/// no links (never a fabricated one).
class PlatformAppLinkSource {
  PlatformAppLinkSource({required this.onLink, MethodChannel? channel})
    : _channel = channel ?? const MethodChannel('adda/app_links') {
    _channel.setMethodCallHandler((call) async {
      if (call.method == 'onLink' && call.arguments is String) {
        onLink(call.arguments as String);
      }
      return null;
    });
  }

  final void Function(String link) onLink;
  final MethodChannel _channel;

  /// The link that launched the app, delivered once.
  Future<String?> initialLink() async {
    try {
      final link = await _channel.invokeMethod<String>('initialLink');
      return (link == null || link.isEmpty || link.length > 4096) ? null : link;
    } on MissingPluginException {
      return null;
    } on PlatformException {
      return null;
    }
  }

  void dispose() => _channel.setMethodCallHandler(null);
}
