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
  KeystoreWrappedSecretVault(this.blobs);

  /// MA94: backed is claimed only after the native side has
  /// actually completed a wrap/unwrap in this process. Until
  /// then (native absent/pending, the current build) this is
  /// false — constructing the Dart wrapper proves nothing.
  bool _nativeConfirmed = false;

  @override
  bool get isKeystoreBacked => _nativeConfirmed;
  @override
  String get label => _nativeConfirmed
      ? 'Android Keystore-wrapped'
      : 'Android Keystore-wrapped (native side pending)';

  static String _enc(String accountId) =>
      base64Url.encode(utf8.encode(accountId)).replaceAll('=', '');
  static String blobKey(String accountId) =>
      'adda.ma15.vault.${_enc(accountId)}';

  /// MA94: the alias encodes the account id (base64url, same
  /// encoding as [blobKey]) instead of embedding it raw, so a
  /// raw account id never appears in native key names/logs.
  /// No native keys exist yet (native side pending), so there
  /// is no legacy alias to migrate.
  static String keyAlias(String accountId) => 'adda-vault-${_enc(accountId)}';

  /// Sanitized platform error code: bounded token shape only,
  /// never the platform message (which could echo secrets).
  static String _safeCode(String code) =>
      RegExp(r'^[a-z0-9_.-]{1,64}$').hasMatch(code) ? code : 'platform_error';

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
      // MA94: never echo the platform message — it could
      // contain the token or other sensitive detail.
      if (e.code == 'key_invalidated') {
        throw const SecureKeyInvalidated('vault key invalidated');
      }
      throw SecretVaultUnavailable('native vault error (${_safeCode(e.code)})');
    }
  }

  @override
  Future<void> storeRefreshToken(String accountId, String token) async {
    // MA68: never wrap/store a corrupt-shaped token.
    if (token.isEmpty ||
        token.length > 8192 ||
        token.trim() != token ||
        hasControlChars(token)) {
      throw const SecretVaultUnavailable(
        'refresh token has an invalid shape; it was NOT stored',
      );
    }
    final wrapped = await _native('wrap', {
      'alias': keyAlias(accountId),
      'plaintext': token,
    });
    if (wrapped.isEmpty ||
        wrapped.length > 65536 ||
        wrapped.runes.any((r) => r <= 0x20 || r == 0x7f) ||
        hasControlChars(wrapped)) {
      throw const SecretVaultUnavailable(
        'native vault returned a malformed wrapped blob; '
        'refresh token was NOT stored',
      );
    }
    await blobs.write(blobKey(accountId), wrapped);
    _nativeConfirmed = true;
  }

  @override
  Future<String?> readRefreshToken(String accountId) async {
    final wrapped = await blobs.read(blobKey(accountId));
    if (wrapped == null) return null;
    if (wrapped.isEmpty || wrapped.length > 65536 || hasControlChars(wrapped)) {
      // MA68: corrupt wrapped residue is cleared and reads
      // as no token, instead of being handed to the native
      // unwrapper (or resurrecting) on every launch.
      try {
        await blobs.delete(blobKey(accountId));
      } catch (_) {}
      return null;
    }
    final token = await _native('unwrap', {
      'alias': keyAlias(accountId),
      'wrapped': wrapped,
    });
    if (token.isEmpty ||
        token.length > 8192 ||
        token.trim() != token ||
        hasControlChars(token)) {
      throw const SecretVaultUnavailable(
        'native vault returned a malformed token',
      );
    }
    _nativeConfirmed = true;
    return token;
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
    // MA94: deleting blobs alone leaves native keys behind.
    // Best-effort deleteKey per blob (alias suffix is the
    // same base64url account encoding as the blob key), and
    // every blob is attempted even if an earlier one fails.
    Object? firstError;
    StackTrace? firstStack;
    for (final key in await blobs.keys()) {
      if (!key.startsWith('adda.ma15.vault.')) continue;
      final suffix = key.substring('adda.ma15.vault.'.length);
      try {
        await blobs.delete(key);
      } catch (e, st) {
        firstError ??= e;
        firstStack ??= st;
      }
      if (RegExp(r'^[A-Za-z0-9_-]{1,1024}$').hasMatch(suffix)) {
        try {
          await _channel.invokeMethod<void>('deleteKey', {
            'alias': 'adda-vault-$suffix',
          });
        } on MissingPluginException {
          // Native side pending: blob removal is the guarantee.
        } on PlatformException {
          // Best effort; never surface the platform message.
        }
      }
    }
    if (firstError != null) {
      Error.throwWithStackTrace(firstError, firstStack!);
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
    r'"(refreshToken|accessToken|idToken|refresh_token|access_token|'
    r'id_token|password|privateKey|private_key|secret|clientSecret|'
    r'client_secret|apiKey|api_key|authorization)"\s*:',
    caseSensitive: false,
  );

  /// MA94: a JWT-shaped value (three base64url segments, the
  /// header segment starting `eyJ`) or a Bearer credential is
  /// a token wherever it appears, even under an innocent key
  /// or inside a larger JSON document.
  static final _jwtValue = RegExp(
    r'\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b',
  );

  /// MA106: candidate dotted base64url tokens for the
  /// structural check below. Bounded segment count/length so
  /// a hostile value cannot make the scan expensive; the
  /// whole value is also length-bounded before scanning.
  static final _dottedToken = RegExp(
    r'[A-Za-z0-9_-]{4,}={0,2}(?:\.[A-Za-z0-9_-]*={0,2}){2,4}',
  );

  /// MA106: structural JWT/JWE detection beyond the MA94
  /// `eyJ`-header shape. The old regex missed tokens whose
  /// header JSON does not start `{"` (whitespace / different
  /// key order), padded segments, short/empty signatures
  /// (`alg: none`), and 5-segment JWE. A candidate counts
  /// only when every segment is canonical base64url (no
  /// impossible length, no non-canonical trailing bits,
  /// padding only where it belongs) AND the header segment
  /// decodes to a JSON object with a string `alg` (plus
  /// `enc` for JWE) AND, for a 3-segment JWS, the payload
  /// decodes to a JSON object. That keeps version strings,
  /// filenames and dotted ids writable. This is shape
  /// detection only — no signature is verified and no token
  /// is claimed valid or invalid.
  static bool _looksLikeJwt(String value) {
    if (value.length > 65536) {
      // Still refuse an over-long value carrying the classic
      // header shape; structural scan stays bounded.
      return _jwtValue.hasMatch(value);
    }
    for (final match in _dottedToken.allMatches(value)) {
      final segments = match.group(0)!.split('.');
      if (segments.length != 3 && segments.length != 5) continue;
      final header = _decodeJsonObjectSegment(segments[0]);
      if (header == null) continue;
      final alg = header['alg'];
      if (alg is! String || alg.isEmpty || alg.length > 32) continue;
      if (segments.length == 5) {
        final enc = header['enc'];
        if (enc is! String || enc.isEmpty || enc.length > 32) continue;
        // Remaining JWE segments must be canonical base64url
        // (encrypted key may be empty for direct encryption).
        if (segments.skip(1).every(_isCanonicalSegment)) return true;
        continue;
      }
      if (_decodeJsonObjectSegment(segments[1]) == null) continue;
      // Signature segment: canonical base64url, possibly
      // empty (`alg: none`) — either way it is token-shaped
      // and must not reach ordinary storage.
      if (_isCanonicalSegment(segments[2])) return true;
    }
    return false;
  }

  /// Canonical base64url segment: padding only as 1-2
  /// trailing `=` completing a multiple of 4, length never
  /// `% 4 == 1`, and re-encoding the decoded bytes must
  /// reproduce the segment (no non-canonical trailing bits).
  /// Empty is canonical (JWE direct / `alg: none`).
  static bool _isCanonicalSegment(String segment) {
    if (segment.isEmpty) return true;
    if (segment.length > 16384) return false;
    final padding = segment.endsWith('==')
        ? 2
        : segment.endsWith('=')
        ? 1
        : 0;
    if (padding > 0 && segment.length % 4 != 0) return false;
    final unpadded = segment.substring(0, segment.length - padding);
    if (unpadded.contains('=') || unpadded.length % 4 == 1) return false;
    try {
      final bytes = base64Url.decode(base64Url.normalize(unpadded));
      return base64Url.encode(bytes).replaceAll('=', '') == unpadded;
    } catch (_) {
      return false;
    }
  }

  static Map<String, dynamic>? _decodeJsonObjectSegment(String segment) {
    if (!_isCanonicalSegment(segment) || segment.isEmpty) return null;
    try {
      final unpadded = segment.replaceAll(RegExp(r'=+$'), '');
      final text = utf8.decode(base64Url.decode(base64Url.normalize(unpadded)));
      final decoded = jsonDecode(text);
      return decoded is Map<String, dynamic> ? decoded : null;
    } catch (_) {
      return null;
    }
  }

  static final _bearerValue = RegExp(
    r'\bBearer\s+[A-Za-z0-9._~+/=-]{16,}',
    caseSensitive: false,
  );
  static final _pemValue = RegExp(r'-----BEGIN [A-Z ]*PRIVATE KEY-----');

  static bool looksSecret(String key, String value) =>
      _secretKey.hasMatch(key) ||
      _secretValue.hasMatch(value) ||
      _jwtValue.hasMatch(value) ||
      _looksLikeJwt(value) ||
      _bearerValue.hasMatch(value) ||
      _pemValue.hasMatch(value);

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

  // MA68 cache bounds: a restored entry larger than the
  // writer can legitimately produce, with an overflow/
  // far-future expiry, or with unknown fields is corrupt
  // residue — deleted and read as absent, never resurrected.
  static const maxValueChars = 256 * 1024;
  static const maxRawChars = 512 * 1024;
  static const maxTtl = Duration(days: 366);

  Future<void> put(
    String accountId,
    String name,
    String value,
    Duration ttl,
  ) async {
    if (value.length > maxValueChars || ttl.isNegative || ttl > maxTtl) {
      throw ArgumentError('cache entry exceeds bounds');
    }
    await backend.write(
      _key(accountId, name),
      jsonEncode({
        'expiresAt': _now().add(ttl).toUtc().toIso8601String(),
        'value': value,
      }),
    );
  }

  Future<String?> get(String accountId, String name) async {
    final key = _key(accountId, name);
    final String? raw;
    try {
      raw = await backend.read(key);
    } catch (_) {
      return null; // MA68: cache read failure is a miss, not a crash
    }
    if (raw == null) return null;
    Future<String?> corrupt() async {
      try {
        await backend.delete(key);
      } catch (_) {}
      return null;
    }

    if (raw.length > maxRawChars) return corrupt();
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map ||
          decoded.length != 2 ||
          !decoded.containsKey('expiresAt') ||
          !decoded.containsKey('value')) {
        return corrupt();
      }
      final expiresRaw = decoded['expiresAt'];
      final value = decoded['value'];
      // Strict ISO: tryParse normalizes overflow dates into
      // a different (possibly far-future) instant.
      final expires = expiresRaw is String
          ? parseStrictIso8601(expiresRaw)
          : null;
      if (expires == null ||
          value is! String ||
          value.length > maxValueChars ||
          expires.isAfter(_now().add(maxTtl))) {
        return corrupt();
      }
      if (!_now().isBefore(expires)) return corrupt();
      return value;
    } catch (_) {
      return corrupt();
    }
  }

  Future<int> prune(String accountId) async {
    var removed = 0;
    final prefix = _key(accountId, '');
    final Set<String> keys;
    try {
      keys = await backend.keys();
    } catch (_) {
      return 0;
    }
    for (final key in keys) {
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

  /// MA105: clears held pending deep links/routes
  /// (PendingDeepLinkRegistry.clearAll). Attempted as part
  /// of every wipe — even when another wipe step fails — so
  /// a held item cannot survive logout/revocation/purge.
  final void Function()? onClearPendingDeepLinks;
  const SecureCleanup({
    required this.vault,
    required this.localStore,
    this.cache,
    this.clearDrafts,
    this.onClearPendingDeepLinks,
  });

  // MA68: every wipe step is attempted even when an earlier
  // one fails — a vault error must not leave the account
  // namespace/cache/drafts behind as residue. The first
  // failure is rethrown after all steps ran, so callers
  // still learn the wipe was not fully verified.
  Future<void> _attemptAll(List<Future<void> Function()> steps) async {
    Object? firstError;
    StackTrace? firstStack;
    for (final step in steps) {
      try {
        await step();
      } catch (e, st) {
        firstError ??= e;
        firstStack ??= st;
      }
    }
    if (firstError != null) {
      Error.throwWithStackTrace(firstError, firstStack!);
    }
  }

  Future<void> wipeAccount(String accountId) => _attemptAll([
    () async => onClearPendingDeepLinks?.call(),
    () => vault.clearAccount(accountId),
    () => localStore.wipeAccount(accountId),
    () async => cache?.clearAccount(accountId),
    () async => clearDrafts?.call(accountId),
  ]);

  Future<void> wipeDevice(List<String> accountIds) => _attemptAll([
    () async => onClearPendingDeepLinks?.call(),
    () => vault.clearAll(),
    for (final accountId in accountIds) ...[
      () => localStore.wipeAccount(accountId),
      () async => cache?.clearAccount(accountId),
      () async => clearDrafts?.call(accountId),
    ],
  ]);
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
