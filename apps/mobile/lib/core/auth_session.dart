import 'package:flutter/material.dart';

import '../chrome_l10n.dart';
import 'diagnostics.dart' show diagnosticsLog;
import 'l10n.dart';
import 'network.dart';

/// MA14 — authentication session layer.
///
/// Contract source: `docs/ADDA_API_CONTRACT.md` +
/// `docs/ADDA_AUTH_ARCHITECTURE.md` on `muse/adda-backend-next`
/// (head 9d3f9f218d at fetch time):
/// - OIDC authorization-code + PKCE S256 is implemented backend-side
///   but **no real identity provider is configured** (owner gate).
///   Identity is `(issuer, subject)`; email is never an identity key.
/// - Access token 10 min; refresh family 24 h absolute, rotation
///   with reuse detection. Refresh tokens belong only in
///   Keystore-wrapped storage (MA15) — never plaintext.
/// - `sessions_list` data `{}` exact -> own active sessions, no
///   token material. `logout_all` data `{}` exact -> `{ended}`.
///   `devices` entries carry `createdAt`, `lastSeenAt` (nullable),
///   `keyThumbprint` (nullable).
/// - `device_revoke` accepts exactly `{id}` and `device_rename`
///   exactly `{id, label}` (PR #7 contract); no acting-account
///   field is ever sent. `lastSeenAt` is approximate session
///   issuance/refresh time, not a real-time online indicator.
///
/// A locally stored token alone NEVER means signed in. Verified
/// state is established only by a successful backend round-trip
/// ([AuthSessionController.restore] via `sessions_list`).

enum AuthSessionPhase {
  unknown,
  restoring,
  signedOut,
  previewOnly,
  authRequired,
  signedInVerified,
  sessionExpired,
  revoked,
  unavailable,
}

class BackendSession {
  final String id;
  final String deviceId;
  final DateTime createdAt;
  final DateTime accessUntil;
  final DateTime expiresAt;
  final bool current;
  const BackendSession({
    required this.id,
    required this.deviceId,
    required this.createdAt,
    required this.accessUntil,
    required this.expiresAt,
    required this.current,
  });

  factory BackendSession.parse(Object? raw) {
    if (raw is! Map) throw ApiException.fromCode('bad_response');
    DateTime ts(String key) {
      final v = raw[key];
      // MA41: strict ISO only; DateTime.tryParse normalizes
      // overflow dates, which could move an expiry boundary.
      final parsed = v is String ? parseStrictIso8601(v) : null;
      if (parsed == null) throw ApiException.fromCode('bad_response');
      return parsed;
    }

    final id = raw['id'];
    final deviceId = raw['deviceId'];
    if (id is! String ||
        id.isEmpty ||
        id.length > 128 ||
        hasControlChars(id) ||
        deviceId is! String ||
        deviceId.isEmpty ||
        deviceId.length > 128 ||
        hasControlChars(deviceId)) {
      throw ApiException.fromCode('bad_response');
    }
    if (raw['current'] != null && raw['current'] is! bool) {
      throw ApiException.fromCode('bad_response');
    }
    final createdAt = ts('createdAt');
    final accessUntil = ts('accessUntil');
    final expiresAt = ts('expiresAt');
    // MA68: a corrupt session with out-of-order or
    // far-future timestamps (e.g. family expiry in year
    // 9999) must not restore as verified indefinitely.
    // Contract lifetimes are minutes/hours; a generous
    // one-year bound still rejects sentinel expiries.
    if (accessUntil.isBefore(createdAt) ||
        expiresAt.isBefore(createdAt) ||
        expiresAt.difference(createdAt) > const Duration(days: 366)) {
      throw ApiException.fromCode('bad_response');
    }
    return BackendSession(
      id: id,
      deviceId: deviceId,
      createdAt: createdAt,
      accessUntil: accessUntil,
      expiresAt: expiresAt,
      current: raw['current'] == true,
    );
  }

  bool accessExpiredAt(DateTime now) => !now.isBefore(accessUntil);
  bool familyExpiredAt(DateTime now) => !now.isBefore(expiresAt);
}

class BackendDevice {
  final String id;
  final String? label;
  final DateTime? createdAt;
  final DateTime? lastSeenAt;
  final String? keyThumbprint;
  final bool current;
  final bool trusted;
  const BackendDevice({
    required this.id,
    this.label,
    this.createdAt,
    this.lastSeenAt,
    this.keyThumbprint,
    this.current = false,
    this.trusted = false,
  });

  factory BackendDevice.parse(Object? raw) {
    if (raw is! Map) throw ApiException.fromCode('bad_response');
    final id = raw['id'] ?? raw['deviceId'];
    if (id is! String || id.isEmpty || id.length > 128 || hasControlChars(id)) {
      throw ApiException.fromCode('bad_response');
    }
    DateTime? ts(String key) {
      final v = raw[key];
      if (v == null) return null;
      // MA41: a present-but-malformed timestamp fails closed
      // instead of silently becoming "never seen".
      final parsed = v is String ? parseStrictIso8601(v) : null;
      if (parsed == null) throw ApiException.fromCode('bad_response');
      return parsed;
    }

    String? str(String key) {
      final v = raw[key];
      if (v == null) return null;
      if (v is! String || v.length > 256 || hasControlChars(v)) {
        throw ApiException.fromCode('bad_response');
      }
      return v.isEmpty ? null : v;
    }

    return BackendDevice(
      id: id,
      label: str('label') ?? str('name'),
      createdAt: ts('createdAt'),
      lastSeenAt: ts('lastSeenAt'),
      keyThumbprint: str('keyThumbprint'),
      current: raw['current'] == true,
      trusted: raw['trusted'] == true,
    );
  }

  /// Short fingerprint for comparison UI; never a secret.
  String? get shortThumbprint {
    final t = keyThumbprint;
    if (t == null || t.length < 8) return t;
    return '${t.substring(0, 4)}…${t.substring(t.length - 4)}';
  }
}

/// Backend auth/session repository over the MA13 gateway.
/// All request `data` shapes are exactly as contracted.
class BackendAuthRepository {
  final AddaRpcGateway gateway;
  const BackendAuthRepository(this.gateway);

  Future<List<BackendSession>> sessionsList() async {
    final result = await gateway.call('sessions_list', const {});
    if (result is! List || result.length > 100) {
      throw ApiException.fromCode('bad_response');
    }
    final sessions = result.map(BackendSession.parse).toList();
    // MA68: duplicate ids or more than one "current" session
    // is malformed — picking the first current could verify
    // on a stale/expired entry while a second claims current.
    if (sessions.map((s) => s.id).toSet().length != sessions.length ||
        sessions.where((s) => s.current).length > 1) {
      throw ApiException.fromCode('bad_response');
    }
    return sessions;
  }

  Future<List<BackendDevice>> devices() async {
    final result = await gateway.call('devices', const {});
    final list = result is Map ? result['devices'] : result;
    if (list is! List || list.length > 100) {
      throw ApiException.fromCode('bad_response');
    }
    final devices = list.map(BackendDevice.parse).toList();
    if (devices.map((d) => d.id).toSet().length != devices.length) {
      throw ApiException.fromCode('bad_response');
    }
    return devices;
  }

  /// Ends this session only (`logout`, exact empty data).
  Future<void> logout() async {
    await gateway.call('logout', const {});
  }

  /// Ends every session on every device; returns device count.
  /// The calling token is also ended (contract).
  Future<int> logoutAll() async {
    final result = await gateway.call('logout_all', const {});
    final ended = result is Map ? result['ended'] : null;
    // MA41: exact non-negative int; a double/negative/huge
    // count is malformed, never saturated into a claim.
    if (ended is! int || ended < 0 || ended > 100000) {
      throw ApiException.fromCode('bad_response');
    }
    return ended;
  }

  /// Rename a device. Exact contract data `{id, label}`; the
  /// label is trimmed, 1–64 code points, no control characters.
  /// The backend returns exactly `{id, label}` (the stored row);
  /// anything else is a bad response, never local-only success.
  Future<void> renameDevice(String deviceId, String label) async {
    final trimmed = label.trim();
    if (deviceId.isEmpty ||
        trimmed.isEmpty ||
        trimmed.runes.length > 64 ||
        trimmed.runes.any(
          (r) => r < 0x20 || r == 0x7f || (r >= 0x80 && r <= 0x9f),
        )) {
      throw ApiException.fromCode('invalid_request');
    }
    final result = await gateway.call('device_rename', {
      'id': deviceId,
      'label': trimmed,
    });
    if (result is! Map ||
        result.length != 2 ||
        result['id'] != deviceId ||
        result['label'] != trimmed) {
      throw ApiException.fromCode('bad_response');
    }
  }

  /// Remote device revocation. Confirm the server's exact response
  /// before reporting success; no local-only success state.
  Future<void> revokeDevice(String deviceId) async {
    final result = await gateway.call('device_revoke', {'id': deviceId});
    if (result is! Map ||
        result['id'] != deviceId ||
        result['revokedAt'] is! String ||
        parseStrictIso8601(result['revokedAt'] as String) == null) {
      throw ApiException.fromCode('bad_response');
    }
  }
}

/// Auth session state machine. Verified sign-in exists only after
/// backend validation; preview/mock state is a separate phase and
/// is never upgraded by a local token.
class AuthSessionController extends ChangeNotifier {
  final BackendAuthRepository? repository;
  final CredentialProvider credentials;
  final DateTime Function() _now;
  final void Function()? onSensitiveStateCleared;

  /// MA37: best-effort hook before `logout_all` (e.g. push
  /// unregister). Server deletes push registrations on
  /// logout_all regardless; hook failure never blocks it.
  final Future<void> Function()? onBeforeLogoutAll;

  /// MA45: best-effort hook before ANY local sign-out path —
  /// plain logout, logout_all and handleRevoked — e.g. push
  /// unregister, which must fire while the session token is
  /// still usable. [onBeforeLogoutAll] is kept for compat and
  /// still fires (first) on logout_all. Hook failure never
  /// blocks sign-out or the local purge.
  final Future<void> Function()? onBeforeSignOut;

  /// MA105: clears any held pending deep link / notification
  /// route (LockSafeRouter/LockSafeAccountLinkRouter
  /// `clearPending`). Fired first on every sign-out path —
  /// logout, logout_all, revocation, corrupt/revoked restore
  /// and preview switch — so a held item cannot survive into
  /// the next session or resurrect on switch-back. A throwing
  /// callback never blocks the purge (fail-closed).
  final void Function()? onClearPendingDeepLinks;

  AuthSessionPhase phase = AuthSessionPhase.unknown;

  // MA114: sessions/devices are account-scoped state; a
  // caller holding the assigned list must not be able to
  // inject/remove entries behind the controller (or keep
  // mutating it after sign-out cleared the field).
  // Assignment copies into an unmodifiable list.
  List<BackendSession> _sessions = const [];
  List<BackendSession> get sessions => _sessions;
  set sessions(List<BackendSession> value) =>
      _sessions = List.unmodifiable(value);
  List<BackendDevice> _devices = const [];
  List<BackendDevice> get devices => _devices;
  set devices(List<BackendDevice> value) => _devices = List.unmodifiable(value);
  String? lastErrorCode;
  int _generation = 0;

  AuthSessionController({
    this.repository,
    CredentialProvider? credentials,
    DateTime Function()? now,
    this.onSensitiveStateCleared,
    this.onBeforeLogoutAll,
    this.onBeforeSignOut,
    this.onClearPendingDeepLinks,
  }) : credentials = credentials ?? InMemoryCredentialProvider(),
       _now = now ?? DateTime.now;

  BackendSession? get currentSession =>
      sessions.where((s) => s.current).firstOrNull;

  bool get isVerified => phase == AuthSessionPhase.signedInVerified;

  String get label => labelFor();

  /// MA104: phase label in the chrome language, picked at
  /// display time. English is byte-identical; the
  /// not-verified-identity boundary stays in both languages.
  String labelFor({bool bangla = false}) => switch (phase) {
    AuthSessionPhase.unknown => chromeFor(
      bangla,
      'Sign-in state unknown',
      'সাইন-ইনের অবস্থা অজানা',
    ),
    AuthSessionPhase.restoring => chromeFor(
      bangla,
      'Checking session…',
      'সেশন যাচাই হচ্ছে…',
    ),
    AuthSessionPhase.signedOut => chromeFor(
      bangla,
      'Signed out',
      'সাইন আউট করা হয়েছে',
    ),
    AuthSessionPhase.previewOnly => chromeFor(
      bangla,
      'Preview sign-in — not verified identity',
      'প্রিভিউ সাইন-ইন — যাচাই করা পরিচয় নয়',
    ),
    AuthSessionPhase.authRequired => chromeFor(
      bangla,
      'Sign-in required',
      'সাইন ইন প্রয়োজন',
    ),
    // MA65: a current lab server session is not verified
    // identity (no IdP configured) — do not label it verified.
    AuthSessionPhase.signedInVerified => chromeFor(
      bangla,
      'Signed in (server session — not verified identity)',
      'সাইন ইন করা (সার্ভার সেশন — যাচাই করা পরিচয় নয়)',
    ),
    AuthSessionPhase.sessionExpired => chromeFor(
      bangla,
      'Session expired — sign in again',
      'সেশনের মেয়াদ শেষ — আবার সাইন ইন করুন',
    ),
    AuthSessionPhase.revoked => chromeFor(
      bangla,
      'Session revoked — signed out',
      'সেশন বাতিল — সাইন আউট করা হয়েছে',
    ),
    AuthSessionPhase.unavailable => chromeFor(
      bangla,
      'Sign-in service unavailable',
      'সাইন-ইন পরিষেবা পাওয়া যাচ্ছে না',
    ),
  };

  void markPreviewOnly() {
    _clearPendingDeepLinks();
    _generation++;
    phase = AuthSessionPhase.previewOnly;
    sessions = const [];
    devices = const [];
    diagnosticsLog.clear();
    notifyListeners();
  }

  /// MA41: credential clearing must never abort the purge.
  /// MA45: the sensitive-state callback ALWAYS fires — the
  /// former generation guard could skip it when a newer
  /// operation superseded this one, leaving rooms/drafts/
  /// outbox retained after sign-out/revocation. Purging is
  /// idempotent and purge-by-default, so firing late is safe;
  /// skipping is not.
  /// MA105: fail-closed pending-link clear; never throws.
  void _clearPendingDeepLinks() {
    try {
      onClearPendingDeepLinks?.call();
    } catch (_) {
      // Clearing must not abort sign-out/purge.
    }
  }

  Future<void> _clearCredentialsAndSensitive() async {
    // MA105: held deep links die before credentials/purge,
    // on every path that reaches here (logout, logout_all,
    // revocation, corrupt/revoked/expired restore).
    _clearPendingDeepLinks();
    try {
      await credentials.clear();
    } catch (_) {
      // Local sign-out proceeds; the callback below still
      // wipes rooms/drafts/outbox held by the app layer.
    }
    diagnosticsLog.clear();
    onSensitiveStateCleared?.call();
  }

  /// MA45: fire push-unregister hooks best-effort. Never
  /// blocks sign-out; the local purge proceeds regardless.
  Future<void> _runBeforeSignOutHooks({bool logoutAll = false}) async {
    if (logoutAll) {
      try {
        await onBeforeLogoutAll?.call();
      } catch (_) {}
    }
    try {
      await onBeforeSignOut?.call();
    } catch (_) {}
  }

  /// Restore: a stored token triggers a backend check; only a
  /// successful `sessions_list` with a current, unexpired session
  /// yields verified state. No token / no repository = signed out
  /// or preview, never verified.
  Future<void> restore() async {
    final generation = ++_generation;
    // MA41: drop any previous account's device list up
    // front, before the first await.
    devices = const [];
    String? token;
    try {
      token = await credentials.accessToken();
    } catch (_) {
      if (generation != _generation) return;
      phase = AuthSessionPhase.unavailable;
      sessions = const [];
      devices = const [];
      notifyListeners();
      return;
    }
    if (generation != _generation) return;
    if (token != null &&
        token.isNotEmpty &&
        (token.length > 8192 ||
            token.trim() != token ||
            hasControlChars(token) ||
            token.contains(RegExp(r'\s')))) {
      // MA68: a corrupt stored token (oversized/control/
      // whitespace residue) is cleared with sensitive state
      // and never sent to the backend as a credential.
      phase = AuthSessionPhase.authRequired;
      sessions = const [];
      devices = const [];
      lastErrorCode = 'bad_response';
      await _clearCredentialsAndSensitive();
      if (generation == _generation) notifyListeners();
      return;
    }
    if (repository == null || token == null || token.isEmpty) {
      phase = AuthSessionPhase.signedOut;
      sessions = const [];
      devices = const [];
      notifyListeners();
      return;
    }
    phase = AuthSessionPhase.restoring;
    // MA41: a previous account's device list must not render
    // under this restore, whatever its outcome.
    devices = const [];
    notifyListeners();
    try {
      final list = await repository!.sessionsList();
      if (generation != _generation) return;
      final current = list.where((s) => s.current).firstOrNull;
      sessions = list;
      if (current == null) {
        // MA41: server says this session is not current —
        // purge credentials/sensitive state exactly like the
        // revoked/authRequired error path, never retain them.
        phase = AuthSessionPhase.authRequired;
        sessions = const [];
        devices = const [];
        await _clearCredentialsAndSensitive();
        if (generation != _generation) return;
      } else if (current.familyExpiredAt(_now()) ||
          current.accessExpiredAt(_now())) {
        phase = AuthSessionPhase.sessionExpired;
        sessions = const [];
        devices = const [];
        await _clearCredentialsAndSensitive();
        if (generation != _generation) return;
      } else {
        phase = AuthSessionPhase.signedInVerified;
      }
      lastErrorCode = null;
    } on ApiException catch (e) {
      if (generation != _generation) return;
      lastErrorCode = e.code;
      sessions = const [];
      devices = const [];
      phase = switch (e.kind) {
        ApiErrorKind.sessionRevoked => AuthSessionPhase.revoked,
        ApiErrorKind.authRequired => AuthSessionPhase.authRequired,
        _ => AuthSessionPhase.unavailable,
      };
      if (phase == AuthSessionPhase.revoked ||
          phase == AuthSessionPhase.authRequired) {
        sessions = const [];
        await _clearCredentialsAndSensitive();
        if (generation != _generation) return;
      }
    } catch (_) {
      // MA68: any non-API failure during restore (transport,
      // parse, callback) fails safe to unavailable with no
      // session/device residue — never a crash and never
      // verified state. Credentials are kept: the failure
      // may be transient, unlike a malformed token above.
      if (generation != _generation) return;
      lastErrorCode = 'network_unavailable';
      sessions = const [];
      devices = const [];
      phase = AuthSessionPhase.unavailable;
    }
    if (generation == _generation) notifyListeners();
  }

  Future<void> refreshDevices() async {
    if (repository == null || !isVerified) return;
    final generation = _generation;
    final result = await repository!.devices();
    if (generation != _generation || !isVerified) return;
    devices = result;
    notifyListeners();
  }

  /// MA36 panel actions: rename/revoke go to the server first;
  /// the device list is refreshed from the server afterwards.
  /// Failures propagate and leave the list untouched.
  Future<void> renameDevice(String deviceId, String label) async {
    if (repository == null || !isVerified) {
      throw ApiException.fromCode('unsupported_operation');
    }
    await repository!.renameDevice(deviceId, label);
    await refreshDevices();
  }

  Future<void> revokeDevice(String deviceId) async {
    if (repository == null || !isVerified) {
      throw ApiException.fromCode('unsupported_operation');
    }
    final isCurrent = devices.any((d) => d.id == deviceId && d.current);
    await repository!.revokeDevice(deviceId);
    if (isCurrent) {
      // MA45: revoking THIS device signs it out locally as
      // revoked (purge-by-default), exactly like a server
      // revocation arriving — it must not keep verified state
      // or sensitive data with a dead session.
      await handleRevoked();
      return;
    }
    await refreshDevices();
  }

  Future<void> logout() async {
    _generation++;
    // MA45: push unregister fires before plain logout too,
    // while the token is still usable.
    await _runBeforeSignOutHooks();
    try {
      await repository?.logout();
    } on ApiException catch (e) {
      lastErrorCode = e.code; // local sign-out still proceeds
    } catch (_) {
      // MA41: even a non-API transport failure must not keep
      // local credentials/sensitive state alive.
      lastErrorCode = 'network_unavailable';
    }
    await _finishSignOut(AuthSessionPhase.signedOut);
  }

  /// Returns devices ended, or null when no backend repository.
  Future<int?> logoutAll() async {
    _generation++;
    await _runBeforeSignOutHooks(logoutAll: true);
    int? ended;
    try {
      ended = await repository?.logoutAll();
    } catch (e) {
      // MA41: the user asked to log out everywhere. If the
      // server cannot confirm, other devices may stay signed
      // in (surfaced by rethrowing) — but THIS device must
      // not retain verified state, credentials or sensitive
      // data, matching logout() semantics.
      lastErrorCode = e is ApiException ? e.code : 'network_unavailable';
      await _finishSignOut(AuthSessionPhase.signedOut);
      rethrow;
    }
    await _finishSignOut(AuthSessionPhase.signedOut);
    return ended;
  }

  /// MA45: revocation also fires the before-sign-out hook
  /// (best-effort; the session may already be dead server-side)
  /// and always completes the local purge.
  Future<void> handleRevoked() async {
    await _runBeforeSignOutHooks();
    await _finishSignOut(AuthSessionPhase.revoked);
  }

  Future<void> _finishSignOut(AuthSessionPhase next) async {
    final generation = ++_generation;
    sessions = const [];
    devices = const [];
    phase = next;
    await _clearCredentialsAndSensitive();
    if (generation != _generation) return;
    notifyListeners();
  }

  @override
  void dispose() {
    _generation++;
    super.dispose();
  }
}

/// Backend sessions/devices panel (contract ops). Rendered only
/// with a real repository; synthetic account screen remains the
/// default elsewhere and is labelled as such.
class BackendSessionsPanel extends StatefulWidget {
  final AuthSessionController controller;
  const BackendSessionsPanel({super.key, required this.controller});

  @override
  State<BackendSessionsPanel> createState() => _BackendSessionsPanelState();
}

class _BackendSessionsPanelState extends State<BackendSessionsPanel> {
  bool _busy = false;
  // MA104: retained outcome key (+ bounded count), rendered
  // at display time; raw error codes/text are never echoed.
  String? _messageKey;
  int? _messageCount;

  String _messageText(bool bangla) => switch (_messageKey) {
    'lastDevice' => chromeFor(
      bangla,
      'This is the last active device, so it cannot be '
          'revoked. Add a second device or set up '
          'recovery first. Nothing was changed.',
      'এটি শেষ সক্রিয় ডিভাইস, তাই বাতিল করা যায় না। '
          'দ্বিতীয় ডিভাইস যোগ করুন বা আগে পুনরুদ্ধার '
          'সেট আপ করুন। কিছু বদলানো হয়নি।',
    ),
    'renamed' => chromeFor(
      bangla,
      'Device renamed.',
      'ডিভাইসের নাম বদলানো হয়েছে।',
    ),
    'revoked' => chromeFor(
      bangla,
      'Device revoked.',
      'ডিভাইস বাতিল করা হয়েছে।',
    ),
    'noBackend' => chromeFor(
      bangla,
      'No backend session in this build.',
      'এই বিল্ডে ব্যাকএন্ড সেশন নেই।',
    ),
    'loggedOutEverywhere' => chromeFor(
      bangla,
      'Logged out everywhere (${_messageCount ?? 0} device(s)).',
      'সব জায়গা থেকে লগ আউট হয়েছে '
          '(${bnDigits('${_messageCount ?? 0}')}টি ডিভাইস)।',
    ),
    'logoutUnconfirmed' => chromeFor(
      bangla,
      'Signed out on this device and local '
          'data purged. The server could not '
          'confirm logging out other devices.',
      'এই ডিভাইস থেকে সাইন আউট হয়েছে এবং লোকাল '
          'ডেটা মুছে ফেলা হয়েছে। সার্ভার অন্য ডিভাইস '
          'থেকে লগ আউট নিশ্চিত করতে পারেনি।',
    ),
    _ => chromeFor(
      bangla,
      'Request failed. Nothing was changed.',
      'অনুরোধ ব্যর্থ হয়েছে। কিছু বদলানো হয়নি।',
    ),
  };

  Future<void> _run(Future<void> Function() action) async {
    setState(() {
      _busy = true;
      _messageKey = null;
      _messageCount = null;
    });
    try {
      await action();
    } on ApiException catch (e) {
      // REV-03 A3: last active device cannot be revoked.
      _messageKey = e.code == 'last_device' ? 'lastDevice' : 'failed';
    } catch (_) {
      _messageKey = 'failed';
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _rename(BackendDevice d) async {
    final controller = TextEditingController(text: d.label ?? '');
    final label = await showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(
          chrome(dialogContext, 'Rename device', 'ডিভাইসের নাম বদলান'),
        ),
        content: TextField(
          key: const Key('ma36-rename-field'),
          controller: controller,
          maxLength: 64,
          decoration: InputDecoration(
            labelText: chrome(dialogContext, 'Device label', 'ডিভাইসের লেবেল'),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext),
            child: Text(chrome(dialogContext, 'Cancel', 'বাতিল করুন')),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, controller.text),
            child: Text(chrome(dialogContext, 'Rename', 'নাম বদলান')),
          ),
        ],
      ),
    );
    controller.dispose();
    if (label == null || !mounted) return;
    await _run(() async {
      await widget.controller.renameDevice(d.id, label);
      _messageKey = 'renamed';
    });
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.controller;
    final bangla = context.appLanguage.usesBanglaChrome;
    return ListenableBuilder(
      listenable: c,
      builder: (context, _) => Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            c.labelFor(bangla: bangla),
            style: const TextStyle(fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 6),
          Text(
            chrome(
              context,
              'Sessions and devices come from the server '
                  '(sessions_list / devices). No token material is shown.',
              'সেশন ও ডিভাইস সার্ভার থেকে আসে '
                  '(sessions_list / devices)। কোনো টোকেন দেখানো হয় না।',
            ),
            style: const TextStyle(fontSize: 12.5),
          ),
          const SizedBox(height: 10),
          if (c.phase == AuthSessionPhase.restoring)
            const LinearProgressIndicator(),
          for (final s in c.sessions)
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: Icon(
                s.current ? Icons.phone_android : Icons.devices_outlined,
              ),
              // MA104: raw session/device ids are not echoed;
              // only current/other + expiry times render.
              title: Text(
                chrome(
                  context,
                  s.current ? 'This device' : 'Session',
                  s.current ? 'এই ডিভাইস' : 'সেশন',
                ),
              ),
              subtitle: Text(
                chrome(
                  context,
                  'Access until ${s.accessUntil.toIso8601String()} · '
                      'family expires ${s.expiresAt.toIso8601String()}',
                  'অ্যাক্সেস ${bnDigits(s.accessUntil.toIso8601String())} '
                      'পর্যন্ত · পরিবারের মেয়াদ '
                      '${bnDigits(s.expiresAt.toIso8601String())}',
                ),
              ),
            ),
          for (final d in c.devices)
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: const Icon(Icons.verified_user_outlined),
              title: Text(d.label ?? chrome(context, 'Device', 'ডিভাইস')),
              subtitle: Text(
                [
                  if (d.current) chrome(context, 'This device', 'এই ডিভাইস'),
                  if (d.trusted) chrome(context, 'Trusted', 'বিশ্বস্ত'),
                  if (d.lastSeenAt != null)
                    chrome(
                      context,
                      'last seen ${d.lastSeenAt!.toIso8601String()}',
                      'শেষ দেখা ${bnDigits(d.lastSeenAt!.toIso8601String())}',
                    ),
                  if (d.shortThumbprint != null)
                    chrome(
                      context,
                      'key ${d.shortThumbprint}',
                      'চাবি ${d.shortThumbprint}',
                    ),
                ].join(' · '),
              ),
              trailing: Wrap(
                spacing: 4,
                children: [
                  OutlinedButton(
                    key: Key('ma36-rename-${d.id}'),
                    onPressed: _busy ? null : () => _rename(d),
                    child: Text(chrome(context, 'Rename', 'নাম বদলান')),
                  ),
                  if (!d.current)
                    OutlinedButton(
                      key: Key('ma36-revoke-${d.id}'),
                      onPressed: _busy
                          ? null
                          : () => _run(() async {
                              await c.revokeDevice(d.id);
                              _messageKey = 'revoked';
                            }),
                      child: Text(chrome(context, 'Revoke', 'বাতিল করুন')),
                    ),
                ],
              ),
            ),
          if (_messageKey != null) ...[
            const SizedBox(height: 8),
            Text(_messageText(bangla)),
          ],
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            children: [
              OutlinedButton(
                onPressed: _busy ? null : () => _run(c.restore),
                child: Text(
                  chrome(context, 'Refresh sessions', 'সেশন রিফ্রেশ করুন'),
                ),
              ),
              OutlinedButton(
                onPressed: _busy ? null : () => _run(c.refreshDevices),
                child: Text(
                  chrome(context, 'Refresh devices', 'ডিভাইস রিফ্রেশ করুন'),
                ),
              ),
              OutlinedButton(
                onPressed: _busy ? null : () => _run(c.logout),
                child: Text(
                  chrome(
                    context,
                    'Log out this device',
                    'এই ডিভাইস থেকে লগ আউট করুন',
                  ),
                ),
              ),
              FilledButton(
                onPressed: _busy
                    ? null
                    : () => _run(() async {
                        try {
                          final ended = await c.logoutAll();
                          if (ended == null) {
                            _messageKey = 'noBackend';
                          } else {
                            _messageKey = 'loggedOutEverywhere';
                            _messageCount = ended.clamp(0, 1000000);
                          }
                        } catch (e) {
                          // MA45: ANY failure type (API, transport,
                          // malformed response) — local purge has
                          // already completed; only the server-wide
                          // part is unconfirmed. Never imply this
                          // device is still signed in or retained.
                          // MA62: generic only, no raw code.
                          _messageKey = 'logoutUnconfirmed';
                        }
                      }),
                child: Text(
                  chrome(
                    context,
                    'Log out everywhere',
                    'সব জায়গা থেকে লগ আউট করুন',
                  ),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
