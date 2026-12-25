import 'package:flutter/material.dart';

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
      final parsed = v is String ? DateTime.tryParse(v) : null;
      if (parsed == null) throw ApiException.fromCode('bad_response');
      return parsed;
    }

    final id = raw['id'];
    final deviceId = raw['deviceId'];
    if (id is! String || id.isEmpty || deviceId is! String) {
      throw ApiException.fromCode('bad_response');
    }
    return BackendSession(
      id: id,
      deviceId: deviceId,
      createdAt: ts('createdAt'),
      accessUntil: ts('accessUntil'),
      expiresAt: ts('expiresAt'),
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
    if (id is! String || id.isEmpty) {
      throw ApiException.fromCode('bad_response');
    }
    DateTime? ts(String key) {
      final v = raw[key];
      return v is String ? DateTime.tryParse(v) : null;
    }

    String? str(String key) {
      final v = raw[key];
      return v is String && v.isNotEmpty ? v : null;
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
    if (result is! List) throw ApiException.fromCode('bad_response');
    return result.map(BackendSession.parse).toList();
  }

  Future<List<BackendDevice>> devices() async {
    final result = await gateway.call('devices', const {});
    final list = result is Map ? result['devices'] : result;
    if (list is! List) throw ApiException.fromCode('bad_response');
    return list.map(BackendDevice.parse).toList();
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
    if (ended is! num) throw ApiException.fromCode('bad_response');
    return ended.toInt();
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
        DateTime.tryParse(result['revokedAt'] as String) == null) {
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

  AuthSessionPhase phase = AuthSessionPhase.unknown;
  List<BackendSession> sessions = const [];
  List<BackendDevice> devices = const [];
  String? lastErrorCode;
  int _generation = 0;

  AuthSessionController({
    this.repository,
    CredentialProvider? credentials,
    DateTime Function()? now,
    this.onSensitiveStateCleared,
    this.onBeforeLogoutAll,
  }) : credentials = credentials ?? InMemoryCredentialProvider(),
       _now = now ?? DateTime.now;

  BackendSession? get currentSession =>
      sessions.where((s) => s.current).firstOrNull;

  bool get isVerified => phase == AuthSessionPhase.signedInVerified;

  String get label => switch (phase) {
    AuthSessionPhase.unknown => 'Sign-in state unknown',
    AuthSessionPhase.restoring => 'Checking session…',
    AuthSessionPhase.signedOut => 'Signed out',
    AuthSessionPhase.previewOnly => 'Preview sign-in — not verified identity',
    AuthSessionPhase.authRequired => 'Sign-in required',
    AuthSessionPhase.signedInVerified => 'Signed in (verified by server)',
    AuthSessionPhase.sessionExpired => 'Session expired — sign in again',
    AuthSessionPhase.revoked => 'Session revoked — signed out',
    AuthSessionPhase.unavailable => 'Sign-in service unavailable',
  };

  void markPreviewOnly() {
    _generation++;
    phase = AuthSessionPhase.previewOnly;
    sessions = const [];
    devices = const [];
    notifyListeners();
  }

  /// Restore: a stored token triggers a backend check; only a
  /// successful `sessions_list` with a current, unexpired session
  /// yields verified state. No token / no repository = signed out
  /// or preview, never verified.
  Future<void> restore() async {
    final generation = ++_generation;
    final token = await credentials.accessToken();
    if (generation != _generation) return;
    if (repository == null || token == null || token.isEmpty) {
      phase = AuthSessionPhase.signedOut;
      sessions = const [];
      devices = const [];
      notifyListeners();
      return;
    }
    phase = AuthSessionPhase.restoring;
    notifyListeners();
    try {
      final list = await repository!.sessionsList();
      if (generation != _generation) return;
      final current = list.where((s) => s.current).firstOrNull;
      sessions = list;
      if (current == null) {
        phase = AuthSessionPhase.authRequired;
        sessions = const [];
        devices = const [];
      } else if (current.familyExpiredAt(_now()) ||
          current.accessExpiredAt(_now())) {
        phase = AuthSessionPhase.sessionExpired;
        sessions = const [];
        devices = const [];
        await credentials.clear();
        if (generation != _generation) return;
        onSensitiveStateCleared?.call();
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
        await credentials.clear();
        if (generation != _generation) return;
        onSensitiveStateCleared?.call();
      }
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
    await repository!.revokeDevice(deviceId);
    await refreshDevices();
  }

  Future<void> logout() async {
    _generation++;
    try {
      await repository?.logout();
    } on ApiException catch (e) {
      lastErrorCode = e.code; // local sign-out still proceeds
    }
    await _finishSignOut(AuthSessionPhase.signedOut);
  }

  /// Returns devices ended, or null when no backend repository.
  Future<int?> logoutAll() async {
    _generation++;
    try {
      await onBeforeLogoutAll?.call();
    } catch (_) {
      // Best-effort only; logout_all proceeds.
    }
    int? ended;
    try {
      ended = await repository?.logoutAll();
    } on ApiException catch (e) {
      lastErrorCode = e.code;
      rethrow;
    }
    await _finishSignOut(AuthSessionPhase.signedOut);
    return ended;
  }

  Future<void> handleRevoked() => _finishSignOut(AuthSessionPhase.revoked);

  Future<void> _finishSignOut(AuthSessionPhase next) async {
    final generation = ++_generation;
    sessions = const [];
    devices = const [];
    phase = next;
    await credentials.clear();
    if (generation != _generation) return;
    onSensitiveStateCleared?.call();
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
  String? _message;

  Future<void> _run(Future<void> Function() action) async {
    setState(() {
      _busy = true;
      _message = null;
    });
    try {
      await action();
    } on ApiException catch (e) {
      // REV-03 A3: last active device cannot be revoked.
      _message = e.code == 'last_device'
          ? 'This is the last active device, so it cannot be '
                'revoked. Add a second device or set up '
                'recovery first. Nothing was changed.'
          : 'Request failed (${e.code}). Nothing was changed.';
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _rename(BackendDevice d) async {
    final controller = TextEditingController(text: d.label ?? '');
    final label = await showDialog<String>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Rename device'),
        content: TextField(
          key: const Key('ma36-rename-field'),
          controller: controller,
          maxLength: 64,
          decoration: const InputDecoration(labelText: 'Device label'),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, controller.text),
            child: const Text('Rename'),
          ),
        ],
      ),
    );
    controller.dispose();
    if (label == null || !mounted) return;
    await _run(() async {
      await widget.controller.renameDevice(d.id, label);
      _message = 'Device renamed.';
    });
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.controller;
    return ListenableBuilder(
      listenable: c,
      builder: (context, _) => Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(c.label, style: const TextStyle(fontWeight: FontWeight.w800)),
          const SizedBox(height: 6),
          const Text(
            'Sessions and devices come from the server '
            '(sessions_list / devices). No token material is shown.',
            style: TextStyle(fontSize: 12.5),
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
              title: Text(s.current ? 'This device' : 'Session ${s.id}'),
              subtitle: Text(
                'Device ${s.deviceId} · access until '
                '${s.accessUntil.toIso8601String()} · '
                'family expires ${s.expiresAt.toIso8601String()}',
              ),
            ),
          for (final d in c.devices)
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: const Icon(Icons.verified_user_outlined),
              title: Text(d.label ?? 'Device ${d.id}'),
              subtitle: Text(
                [
                  if (d.current) 'This device',
                  if (d.trusted) 'Trusted',
                  if (d.lastSeenAt != null)
                    'last seen ${d.lastSeenAt!.toIso8601String()}',
                  if (d.shortThumbprint != null) 'key ${d.shortThumbprint}',
                ].join(' · '),
              ),
              trailing: Wrap(
                spacing: 4,
                children: [
                  OutlinedButton(
                    key: Key('ma36-rename-${d.id}'),
                    onPressed: _busy ? null : () => _rename(d),
                    child: const Text('Rename'),
                  ),
                  if (!d.current)
                    OutlinedButton(
                      key: Key('ma36-revoke-${d.id}'),
                      onPressed: _busy
                          ? null
                          : () => _run(() async {
                              await c.revokeDevice(d.id);
                              _message = 'Device revoked.';
                            }),
                      child: const Text('Revoke'),
                    ),
                ],
              ),
            ),
          if (_message != null) ...[const SizedBox(height: 8), Text(_message!)],
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            children: [
              OutlinedButton(
                onPressed: _busy ? null : () => _run(c.restore),
                child: const Text('Refresh sessions'),
              ),
              OutlinedButton(
                onPressed: _busy ? null : () => _run(c.refreshDevices),
                child: const Text('Refresh devices'),
              ),
              OutlinedButton(
                onPressed: _busy ? null : () => _run(c.logout),
                child: const Text('Log out this device'),
              ),
              FilledButton(
                onPressed: _busy
                    ? null
                    : () => _run(() async {
                        final ended = await c.logoutAll();
                        _message = ended == null
                            ? 'No backend session in this build.'
                            : 'Logged out everywhere ($ended device(s)).';
                      }),
                child: const Text('Log out everywhere'),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
