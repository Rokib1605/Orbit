import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../m04/storage.dart';
import 'network.dart';

/// MA15 — secure Android storage.
///
/// Contract (`docs/ADDA_AUTH_ARCHITECTURE.md` on
/// `muse/adda-backend-next`, head c5a8894ba2 at fetch time):
/// P-256 device key in Android Keystore; **store the refresh
/// token only in Keystore-wrapped storage**. Access tokens
/// (10 min) live in memory only. Refresh family 24 h, rotation
/// with reuse detection.
///
/// Boundaries, honestly:
/// - Ordinary app-private storage (SharedPreferences) holds only
///   synthetic preview/lab state and wrapped opaque blobs. It is
///   NOT encrypted. [SecretGuardBackend] refuses secret-shaped
///   writes so a token can never land there by accident.
/// - Local messages/drafts/outbox/media cache remain synthetic
///   until CP02 reviewed encryption (MA16) lands; nothing here
///   claims at-rest encryption for them.
/// - The native Keystore channel is not in this snapshot (no
///   `android/` shell); platform implementations fail honestly
///   and NEVER fall back to plaintext. Native spec:
///   `MA15_SECURITY_STORAGE.md`.
/// - No protection is promised on a compromised device.

class SecretVaultUnavailable implements Exception {
  final String message;
  const SecretVaultUnavailable(this.message);
  @override
  String toString() => 'SecretVaultUnavailable: $message';
}

/// Refresh-token custody. Implementations must keep the token
/// Keystore-wrapped at rest, per account.
abstract interface class SecretVault {
  bool get isKeystoreBacked;
  String get label;
  Future<void> storeRefreshToken(String accountId, String token);
  Future<String?> readRefreshToken(String accountId);
  Future<void> clearAccount(String accountId);
  Future<void> clearAll();
}

/// Test/preview fake. In-memory only, explicitly not secure;
/// never writes to ordinary storage.
class FakeSecretVault implements SecretVault {
  final Map<String, String> _tokens = {};
  @override
  bool get isKeystoreBacked => false;
  @override
  String get label => 'Fake vault — not secure storage';
  @override
  Future<void> storeRefreshToken(String accountId, String token) async =>
      _tokens[accountId] = token;
  @override
  Future<String?> readRefreshToken(String accountId) async =>
      _tokens[accountId];
  @override
  Future<void> clearAccount(String accountId) async =>
      _tokens.remove(accountId);
  @override
  Future<void> clearAll() async => _tokens.clear();
}

/// Keystore-wrapped vault: the native side (`adda/secure_vault`)
/// wraps/unwraps with an Android Keystore AES-GCM key; ordinary
/// storage holds only the wrapped blob under a namespaced key.
/// If the native side is absent or the key is invalidated, this
/// throws — it never stores or returns plaintext fallback.
class KeystoreWrappedSecretVault implements SecretVault {
  final StorageBackend blobs;
  static const _channel = MethodChannel('adda/secure_vault');
  const KeystoreWrappedSecretVault(this.blobs);

  @override
  bool get isKeystoreBacked => true;
  @override
  String get label => 'Android Keystore-wrapped (native side pending)';

  static String blobKey(String accountId) =>
      'adda.ma15.vault.${base64Url.encode(utf8.encode(accountId)).replaceAll('=', '')}';
  static String keyAlias(String accountId) => 'adda-vault-$accountId';

  Future<String> _native(String method, Map<String, String> args) async {
    try {
      final result = await _channel.invokeMethod<String>(method, args);
      if (result == null) {
        throw const SecretVaultUnavailable('native vault returned nothing');
      }
      return result;
    } on MissingPluginException {
      throw const SecretVaultUnavailable(
        'Native Keystore vault is not implemented in this build; '
        'refresh token was NOT stored',
      );
    } on PlatformException catch (e) {
      if (e.code == 'key_invalidated') {
        throw SecureKeyInvalidated(e.message ?? 'vault key invalidated');
      }
      throw SecretVaultUnavailable(e.message ?? e.code);
    }
  }

  @override
  Future<void> storeRefreshToken(String accountId, String token) async {
    final wrapped = await _native('wrap', {
      'alias': keyAlias(accountId),
      'plaintext': token,
    });
    await blobs.write(blobKey(accountId), wrapped);
  }

  @override
  Future<String?> readRefreshToken(String accountId) async {
    final wrapped = await blobs.read(blobKey(accountId));
    if (wrapped == null) return null;
    return _native('unwrap', {
      'alias': keyAlias(accountId),
      'wrapped': wrapped,
    });
  }

  @override
  Future<void> clearAccount(String accountId) async {
    await blobs.delete(blobKey(accountId));
    try {
      await _channel.invokeMethod<void>('deleteKey', {
        'alias': keyAlias(accountId),
      });
    } on MissingPluginException {
      // Blob already removed; key deletion needs native side.
    } on PlatformException {
      // Best effort; blob removal above is the local guarantee.
    }
  }

  @override
  Future<void> clearAll() async {
    for (final key in await blobs.keys()) {
      if (key.startsWith('adda.ma15.vault.')) await blobs.delete(key);
    }
  }
}

/// Credential provider: access token in memory only, refresh
/// token only through [SecretVault]. Clearing wipes both.
class VaultCredentialProvider implements CredentialProvider {
  final SecretVault vault;
  final String accountId;
  String? _accessToken;
  VaultCredentialProvider(this.vault, {required this.accountId});

  void setAccessToken(String? token) => _accessToken = token;
  Future<void> storeRefreshToken(String token) =>
      vault.storeRefreshToken(accountId, token);
  Future<String?> refreshToken() => vault.readRefreshToken(accountId);

  @override
  Future<String?> accessToken() async => _accessToken;
  @override
  Future<void> clear() async {
    _accessToken = null;
    await vault.clearAccount(accountId);
  }
}

/// Ordinary-storage guard: refuses writes whose key or value
/// looks like a credential, so secrets cannot reach
/// SharedPreferences/logs by accident. Wrapped vault blobs use
/// their own backend instance and namespaced keys.
class SecretGuardBackend implements StorageBackend {
  final StorageBackend inner;
  const SecretGuardBackend(this.inner);

  static final _secretKey = RegExp(
    r'(refresh|access[_-]?token|password|secret|private[_-]?key|api[_-]?key)',
    caseSensitive: false,
  );
  static final _secretValue = RegExp(
    r'"(refreshToken|accessToken|password|privateKey|secret)"\s*:',
  );

  static bool looksSecret(String key, String value) =>
      _secretKey.hasMatch(key) || _secretValue.hasMatch(value);

  @override
  Future<String?> read(String key) => inner.read(key);
  @override
  Future<void> write(String key, String value) async {
    if (looksSecret(key, value)) {
      throw StateError(
        'Refusing to write secret-shaped data to ordinary storage; '
        'use SecretVault (Keystore-wrapped) instead',
      );
    }
    await inner.write(key, value);
  }

  @override
  Future<void> delete(String key) => inner.delete(key);
  @override
  Future<Set<String>> keys() => inner.keys();
}

// ---------------------------------------------------------------------------
// Cache expiration
// ---------------------------------------------------------------------------

/// TTL cache for non-sensitive media/metadata. Expired entries
/// are pruned on read and by [prune]; account-scoped by prefix.
class ExpiringCache {
  final StorageBackend backend;
  final DateTime Function() _now;
  ExpiringCache(this.backend, {DateTime Function()? now})
    : _now = now ?? DateTime.now;

  String _key(String accountId, String name) =>
      'adda.ma15.cache.${base64Url.encode(utf8.encode(accountId)).replaceAll('=', '')}.$name';

  Future<void> put(String accountId, String name, String value, Duration ttl) =>
      backend.write(
        _key(accountId, name),
        jsonEncode({
          'expiresAt': _now().add(ttl).toIso8601String(),
          'value': value,
        }),
      );

  Future<String?> get(String accountId, String name) async {
    final raw = await backend.read(_key(accountId, name));
    if (raw == null) return null;
    try {
      final decoded = jsonDecode(raw) as Map<String, dynamic>;
      final expires = DateTime.tryParse(decoded['expiresAt'] as String? ?? '');
      if (expires == null || !_now().isBefore(expires)) {
        await backend.delete(_key(accountId, name));
        return null;
      }
      return decoded['value'] as String?;
    } catch (_) {
      await backend.delete(_key(accountId, name));
      return null;
    }
  }

  Future<int> prune(String accountId) async {
    var removed = 0;
    final prefix = _key(accountId, '');
    for (final key in await backend.keys()) {
      if (!key.startsWith(prefix)) continue;
      final name = key.substring(prefix.length);
      if (await get(accountId, name) == null) removed++;
    }
    return removed;
  }

  Future<void> clearAccount(String accountId) async {
    final prefix = _key(accountId, '');
    for (final key in await backend.keys()) {
      if (key.startsWith(prefix)) await backend.delete(key);
    }
  }
}

// ---------------------------------------------------------------------------
// App lock + biometric gate
// ---------------------------------------------------------------------------

enum BiometricAvailability { available, notEnrolled, unavailable, unknown }

/// Biometric/device-credential gate abstraction. Platform
/// implementation fails honestly until native BiometricPrompt
/// exists; fake is for tests/preview and labelled.
abstract interface class BiometricGate {
  String get label;
  Future<BiometricAvailability> availability();
  Future<bool> authenticate(String reason);
}

class FakeBiometricGate implements BiometricGate {
  bool nextResult;
  BiometricAvailability state;
  FakeBiometricGate({
    this.nextResult = true,
    this.state = BiometricAvailability.available,
  });
  @override
  String get label => 'Fake biometric gate — preview only';
  @override
  Future<BiometricAvailability> availability() async => state;
  @override
  Future<bool> authenticate(String reason) async =>
      state == BiometricAvailability.available && nextResult;
}

class PlatformChannelBiometricGate implements BiometricGate {
  static const _channel = MethodChannel('adda/biometric');
  const PlatformChannelBiometricGate();
  @override
  String get label => 'BiometricPrompt (native side pending)';
  @override
  Future<BiometricAvailability> availability() async {
    try {
      final result = await _channel.invokeMethod<String>('availability');
      return switch (result) {
        'available' => BiometricAvailability.available,
        'notEnrolled' => BiometricAvailability.notEnrolled,
        _ => BiometricAvailability.unavailable,
      };
    } on MissingPluginException {
      return BiometricAvailability.unavailable;
    } on PlatformException {
      return BiometricAvailability.unavailable;
    }
  }

  @override
  Future<bool> authenticate(String reason) async {
    try {
      return await _channel.invokeMethod<bool>('authenticate', {
            'reason': reason,
          }) ??
          false;
    } on MissingPluginException {
      return false; // never fake a successful unlock
    } on PlatformException {
      return false;
    }
  }
}

/// App lock. OFF by default (unreviewed feature gate). When
/// enabled: locks on background after [timeout], unlock only via
/// [BiometricGate] success. Locking hides UI; it is not
/// encryption and does not wipe data.
class AppLockController extends ChangeNotifier {
  final BiometricGate gate;
  final DateTime Function() _now;
  bool enabled;
  Duration timeout;
  bool locked = false;
  DateTime? _backgroundedAt;
  int failedAttempts = 0;

  AppLockController({
    required this.gate,
    this.enabled = false,
    this.timeout = const Duration(minutes: 1),
    DateTime Function()? now,
  }) : _now = now ?? DateTime.now;

  void onBackground() {
    if (enabled) _backgroundedAt = _now();
  }

  /// Returns true if the app is (now) locked.
  bool onForeground() {
    if (!enabled) return false;
    final since = _backgroundedAt;
    if (since != null && _now().difference(since) >= timeout) {
      locked = true;
      notifyListeners();
    }
    _backgroundedAt = null;
    return locked;
  }

  void lockNow() {
    if (!enabled) return;
    locked = true;
    notifyListeners();
  }

  Future<bool> unlock() async {
    if (!locked) return true;
    final ok = await gate.authenticate('Unlock Adda');
    if (ok) {
      locked = false;
      failedAttempts = 0;
    } else {
      failedAttempts++;
    }
    notifyListeners();
    return ok;
  }
}

/// Lock screen shown while [AppLockController.locked]. Contains
/// no message content or previews.
class AppLockScreen extends StatelessWidget {
  final AppLockController controller;
  const AppLockScreen({super.key, required this.controller});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(Icons.lock_outline, size: 48),
              const SizedBox(height: 16),
              Text(
                'Adda is locked',
                style: Theme.of(context).textTheme.titleLarge,
              ),
              const SizedBox(height: 8),
              const Text(
                'Unlock to continue. App lock hides the interface; '
                'it does not encrypt your messages.',
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: 20),
              FilledButton.icon(
                onPressed: controller.unlock,
                icon: const Icon(Icons.fingerprint),
                label: const Text('Unlock'),
              ),
              const SizedBox(height: 8),
              Text(
                controller.gate.label,
                style: Theme.of(context).textTheme.bodySmall,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Cleanup coordination
// ---------------------------------------------------------------------------

/// One place for logout / revocation / clear-data cleanup:
/// refresh token, account namespace, cache and drafts for the
/// account are wiped; other accounts are untouched. Revocation
/// additionally clears every account's vault entry when the
/// device itself is revoked ([wipeDevice]).
class SecureCleanup {
  final SecretVault vault;
  final AccountLocalStore localStore;
  final ExpiringCache? cache;
  final Future<void> Function(String accountId)? clearDrafts;
  const SecureCleanup({
    required this.vault,
    required this.localStore,
    this.cache,
    this.clearDrafts,
  });

  Future<void> wipeAccount(String accountId) async {
    await vault.clearAccount(accountId);
    await localStore.wipeAccount(accountId);
    await cache?.clearAccount(accountId);
    await clearDrafts?.call(accountId);
  }

  Future<void> wipeDevice(List<String> accountIds) async {
    await vault.clearAll();
    for (final accountId in accountIds) {
      await localStore.wipeAccount(accountId);
      await cache?.clearAccount(accountId);
      await clearDrafts?.call(accountId);
    }
  }
}

/// Honest storage-security summary for settings/report copy.
const storageSecuritySummary = <String>[
  'Refresh token: Keystore-wrapped storage only (native side pending); '
      'never plaintext SharedPreferences or logs.',
  'Access token: memory only, 10-minute lifetime.',
  'Local inbox/drafts/outbox/media cache: synthetic preview/lab data '
      'in ordinary app-private storage — not encrypted at rest until '
      'reviewed CP02 encryption (MA16) lands.',
  'Backgrounding: app lock (off by default) can hide the interface '
      'after a timeout; it is not encryption.',
  'Logout/revocation: refresh token, account namespace, cache and '
      'drafts for the account are wiped; device revocation wipes all.',
  'Recovery: lost device keys cannot be recovered by the server; '
      'encrypted history is not restored by account recovery.',
  'A compromised/rooted device is outside this protection model.',
];
