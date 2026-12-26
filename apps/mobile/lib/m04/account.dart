// MA03 — A03 connected account and device experience.
//
// Security honesty rules for this file:
// - Mock/preview sign-in is NEVER presented as verified identity.
// - The verified-provider, passkey and recovery paths are
//   interfaces + labelled UI behind feature flags; nothing here
//   fakes a successful verified sign-in, passkey ceremony or
//   recovery.
// - Device proof goes through [DeviceProofProvider]. The fake
//   provider is for tests/preview only and is labelled as such;
//   it is not Android Keystore and not hardware-backed.
// - Second-device approval follows docs/ADDA_DEVICE_APPROVAL.md:
//   five-minute deadline from the original request, single-use
//   handle/callback, only the opaque request id is shown as a
//   QR/manual code, the claim challenge stays on the new device,
//   distinct approve/deny challenges, explicit fingerprint
//   comparison + consent, claim exactly once, fail closed on
//   wrong account/key, expiry, denial and replay.
// - Synthetic data only. Base64 is not encryption.

import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../chrome_l10n.dart';
import '../core/l10n.dart';
import '../m03/auth/auth.dart';
import '../core/auth_session.dart';
import '../core/network.dart'
    show AddaEnvironment, EnvironmentConfig, prototypeEnabled;
import 'connected.dart' show DraftVault;

/// Feature flags for unfinished identity features. Defaults keep
/// unverified paths off/labelled until a real provider, platform
/// passkey support and a reviewed recovery policy exist.
class AccountFlags {
  final bool verifiedProvider;
  final bool passkeys;
  final bool recovery;

  /// MA36: default OFF (was true) and production-forced-off via
  /// the central prototype resolver; lab/staging opt-in only.
  final bool deviceApprovalLab;
  final AddaEnvironment environment;
  const AccountFlags({
    this.verifiedProvider = false,
    this.passkeys = false,
    this.recovery = false,
    this.deviceApprovalLab = false,
    this.environment = AddaEnvironment.lab,
  });

  factory AccountFlags.forEnvironment(
    EnvironmentConfig config, {
    bool verifiedProvider = false,
    bool passkeys = false,
    bool recovery = false,
    bool deviceApprovalLab = false,
  }) => AccountFlags(
    verifiedProvider: verifiedProvider,
    passkeys: passkeys,
    recovery: recovery,
    deviceApprovalLab: deviceApprovalLab,
    environment: config.environment,
  );

  /// MA63: every identity flag resolves through the central
  /// gate — production forces all of them off, not just
  /// [deviceApprovalLab]. UI must read these, never the raw
  /// constructor bools.
  bool get effectiveVerifiedProvider =>
      prototypeEnabled(environment, verifiedProvider);
  bool get effectivePasskeys => prototypeEnabled(environment, passkeys);
  bool get effectiveRecovery => prototypeEnabled(environment, recovery);
  bool get effectiveDeviceApprovalLab =>
      prototypeEnabled(environment, deviceApprovalLab);
}

enum IdentityKind { mockPreview, localPreview, verifiedProvider }

/// MA84: identity honesty label in the chrome language.
/// English is byte-identical to the previous copy; the
/// preview kinds never read as verified in either language.
String identityLabel(IdentityKind kind, {bool bangla = false}) =>
    switch (kind) {
      IdentityKind.mockPreview => chromeFor(
        bangla,
        'Preview sign-in — not verified identity',
        'প্রিভিউ সাইন ইন — যাচাইকৃত পরিচয় নয়',
      ),
      IdentityKind.localPreview => chromeFor(
        bangla,
        'Local preview — no account, not verified',
        'লোকাল প্রিভিউ — কোনো অ্যাকাউন্ট নেই, যাচাইকৃত নয়',
      ),
      IdentityKind.verifiedProvider => chromeFor(
        bangla,
        'Verified provider sign-in',
        'যাচাইকৃত প্রদানকারী সাইন ইন',
      ),
    };

/// Verified (OIDC) provider integration point. A real adapter is
/// injected only after provider credentials, App Links and device
/// proof are configured and tested; until then sign-in must fail
/// honestly, never succeed.
abstract interface class VerifiedProviderGateway {
  bool get isConfigured;
  String get providerName;
  Future<AuthResult> signIn();
}

class UnconfiguredVerifiedProvider implements VerifiedProviderGateway {
  const UnconfiguredVerifiedProvider();
  @override
  bool get isConfigured => false;
  @override
  String get providerName => 'Verified provider';
  @override
  Future<AuthResult> signIn() async => const AuthResult.fail(
    AuthError.providerNotConfigured,
    'Verified provider is not configured in this build. '
    'No verified sign-in was performed.',
  );
}

/// Passkey integration point. No platform credential plugin is
/// bundled, so the only honest result is "not available".
abstract interface class PasskeyGateway {
  bool get isAvailable;
  Future<AuthResult> signIn();
}

class UnavailablePasskeyGateway implements PasskeyGateway {
  const UnavailablePasskeyGateway();
  @override
  bool get isAvailable => false;
  @override
  Future<AuthResult> signIn() async => const AuthResult.fail(
    AuthError.passkeyUnavailable,
    'Passkey prototype — not verified. No credential was used.',
  );
}

/// Recovery-code entry validation (format only; a code being
/// well-formed never proves account ownership).
abstract final class RecoveryCodeValidation {
  static final _pattern = RegExp(
    r'^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$',
  );
  static bool isWellFormed(String v) => _pattern.hasMatch(v.trim());

  /// MA84: format hint in the chrome language (Bengali digits
  /// for the length; the XXXX groups stay Latin placeholders).
  static String? validate(String v, {bool bangla = false}) => isWellFormed(v)
      ? null
      : chromeFor(
          bangla,
          'Enter the 16-character recovery code as XXXX-XXXX-XXXX-XXXX',
          '১৬ অক্ষরের রিকভারি কোডটি XXXX-XXXX-XXXX-XXXX আকারে দিন',
        );
}

// ---------------------------------------------------------------------------
// Deep links (Android App Links, Dart side)
// ---------------------------------------------------------------------------

enum DeepLinkKind { invite, enrollment, unknown }

enum DeepLinkDestination { invite, enrollmentReview, expired, invalid }

class AddaDeepLink {
  final DeepLinkKind kind;

  /// Invite code or opaque enrollment request id. Never a token,
  /// claim challenge or key: links carrying those are rejected.
  final String? code;
  final DateTime? expiresAt;
  final String? error;
  const AddaDeepLink._(this.kind, this.code, this.expiresAt, this.error);

  bool get isValid => error == null && kind != DeepLinkKind.unknown;
  bool isExpiredAt(DateTime now) =>
      expiresAt != null && !now.isBefore(expiresAt!);

  DeepLinkDestination destinationAt(DateTime now) {
    if (!isValid) return DeepLinkDestination.invalid;
    if (isExpiredAt(now)) return DeepLinkDestination.expired;
    return kind == DeepLinkKind.invite
        ? DeepLinkDestination.invite
        : DeepLinkDestination.enrollmentReview;
  }

  /// MA64: the code, only while the link is valid and
  /// unexpired at [now]. Callers must use this (or check
  /// [destinationAt] first) instead of reading [code]
  /// directly, so an expired link's code is never acted on.
  /// Note `exp` is unauthenticated client-side metadata: it
  /// only fails closed early; the server remains the expiry
  /// authority for both invite and enrollment codes.
  String? usableCodeAt(DateTime now) =>
      destinationAt(now) == DeepLinkDestination.invite ||
          destinationAt(now) == DeepLinkDestination.enrollmentReview
      ? code
      : null;

  /// MA64: never interpolate the code into logs, diagnostics
  /// or UI strings via toString.
  @override
  String toString() =>
      'AddaDeepLink($kind, code: ${code == null ? 'none' : '[redacted]'}, '
      'expiresAt: $expiresAt, error: $error)';

  static final _codePattern = RegExp(r'^(?=.*[A-Za-z0-9])[A-Za-z0-9_-]{6,64}$');
  static final _expPattern = RegExp(r'^(0|[1-9][0-9]{0,9})$');
  static final _rawReject = RegExp(r'[\s\x00-\x1f\x7f%\\]');

  /// Parse `https://adda.app/invite/<code>`,
  /// `https://adda.app/enroll/<opaque-id>` (optional `?exp=<epoch
  /// seconds>`) and the `adda://` equivalents. The production
  /// host is a placeholder until the owner registers the domain
  /// and `assetlinks.json` (see MA03_INTEGRATION.md).
  static AddaDeepLink parse(String raw) {
    AddaDeepLink bad(String e) =>
        AddaDeepLink._(DeepLinkKind.unknown, null, null, e);
    final trimmed = raw.trim();
    // MA64: bound length like notifications.parseDeepLink,
    // and reject percent-encoding/backslash/whitespace/
    // control characters outright. Legitimate codes are
    // unreserved characters, so encoding is only ever a
    // parser-differential risk between the Android intent
    // layer and Dart.
    if (trimmed.length > 512) return bad('Link too long');
    if (_rawReject.hasMatch(trimmed)) return bad('Malformed link');
    final uri = Uri.tryParse(trimmed);
    if (uri == null || uri.scheme.isEmpty) return bad('Malformed link');
    final isHttps = uri.scheme == 'https' && uri.host == 'adda.app';
    final isScheme = uri.scheme == 'adda';
    if (!isHttps && !isScheme) return bad('Unrecognised link host');
    // MA64: userinfo, non-default ports and fragments are
    // never part of a legitimate link; a fragment or
    // userinfo can smuggle credentials past a host check
    // and into logs if the raw link is recorded.
    if (uri.userInfo.isNotEmpty || uri.hasPort || uri.hasFragment) {
      return bad('Malformed link');
    }
    // MA64: query allowlist — only a single `exp`. The old
    // sensitive-key denylist missed access_token,
    // refresh_token, auth, otp, code, claim-challenge and
    // every other spelling; unknown keys (including a
    // second, conflicting `exp` or `code`) now reject.
    final query = uri.queryParametersAll;
    if (query.keys.any((k) => k != 'exp') || (query['exp']?.length ?? 0) > 1) {
      return bad('Link carries unexpected data and was rejected');
    }
    // MA64: exact authority + path shape. `adda:invite/<c>`,
    // `adda:///invite/<c>`, doubled slashes and trailing
    // slashes were previously normalised into acceptance.
    final String kindName;
    final String code;
    if (isScheme) {
      if (uri.host != 'invite' && uri.host != 'enroll') {
        return bad('Unknown link type');
      }
      if (uri.pathSegments.length != 1) return bad('Malformed link path');
      kindName = uri.host;
      code = uri.pathSegments.single;
    } else {
      if (uri.pathSegments.length != 2) return bad('Malformed link path');
      kindName = uri.pathSegments[0];
      code = uri.pathSegments[1];
    }
    final kind = switch (kindName) {
      'invite' => DeepLinkKind.invite,
      'enroll' => DeepLinkKind.enrollment,
      _ => DeepLinkKind.unknown,
    };
    if (kind == DeepLinkKind.unknown) return bad('Unknown link type');
    if (!_codePattern.hasMatch(code)) return bad('Malformed code in link');
    DateTime? expires;
    final exp = query['exp']?.single;
    if (exp != null) {
      // MA53: bound before multiplying — a huge exp overflowed
      // int64 / DateTime range and threw out of parse().
      // MA64: digits only, so `+…`/space-padded forms that
      // int.tryParse tolerated are rejected too.
      if (!_expPattern.hasMatch(exp)) return bad('Malformed expiry in link');
      final secs = int.parse(exp);
      if (secs > 4102444800) return bad('Malformed expiry in link');
      expires = DateTime.fromMillisecondsSinceEpoch(secs * 1000, isUtc: true);
    }
    return AddaDeepLink._(kind, code, expires, null);
  }
}

// ---------------------------------------------------------------------------
// Fingerprints
// ---------------------------------------------------------------------------

/// Deterministic non-cryptographic hash expansion. Used ONLY to
/// render stable synthetic fingerprints/signatures for the fake
/// provider and QR placeholder. Real fingerprints come from the
/// server review response over the candidate SPKI.
List<int> _expand(String seed, int length) {
  var h = 0x811c9dc5;
  for (final b in utf8.encode(seed)) {
    h = ((h ^ b) * 0x01000193) & 0xffffffff;
  }
  final out = <int>[];
  var x = h == 0 ? 0x9e3779b9 : h;
  while (out.length < length) {
    x ^= (x << 13) & 0xffffffff;
    x ^= x >> 17;
    x ^= (x << 5) & 0xffffffff;
    x &= 0xffffffff;
    out.addAll([(x >> 24) & 0xff, (x >> 16) & 0xff, (x >> 8) & 0xff, x & 0xff]);
  }
  return out.sublist(0, length);
}

String _hex(List<int> bytes) =>
    bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();

/// Human-readable fingerprint: 8 groups of 4 uppercase hex chars,
/// e.g. `3F9A 04C1 …`. Accepts a server fingerprint (hex) or
/// derives a stable synthetic one from an SPKI string.
String formatFingerprint(String value) {
  final cleaned = value.replaceAll(RegExp(r'[^0-9a-fA-F]'), '');
  // MA53: only an exact 32-hex server fingerprint is shown
  // as-is. Extracting the first 32 hex chars from a base64
  // SPKI made different keys collide on a shared prefix.
  final hex =
      cleaned.length == 32 &&
          value.replaceAll(RegExp(r'[0-9a-fA-F\s:-]'), '').isEmpty
      ? cleaned.toUpperCase()
      : _hex(_expand(value, 16)).toUpperCase();
  return [for (var i = 0; i < 32; i += 4) hex.substring(i, i + 4)].join(' ');
}

bool fingerprintsMatch(String a, String b) =>
    formatFingerprint(a) == formatFingerprint(b);

/// REV-03: `keyThumbprint` is the RFC 7638 JWK thumbprint
/// (SHA-256, base64url, 43 chars) of the P-256 key, computed
/// by the server. The client must NOT derive or compare a
/// SHA-256-of-SPKI hash. This only validates and groups the
/// server-supplied value for display; malformed values are
/// shown as unavailable, never "fixed" locally.
String? formatKeyThumbprint(String? thumbprint) {
  if (thumbprint == null ||
      !RegExp(r'^[A-Za-z0-9_-]{43}$').hasMatch(thumbprint)) {
    return null;
  }
  // MA106: 43 base64url chars carry 258 bits for a 32-byte
  // hash, so the last char's low 2 bits must be zero
  // (index multiple of 4). A non-canonical tail is a second
  // encoding of the same thumbprint — shown unavailable,
  // never grouped as if it were the server value.
  const alphabet =
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  if (alphabet.indexOf(thumbprint[42]) % 4 != 0) return null;
  return [
    for (var i = 0; i < thumbprint.length; i += 4)
      thumbprint.substring(
        i,
        i + 4 > thumbprint.length ? thumbprint.length : i + 4,
      ),
  ].join(' ');
}

// ---------------------------------------------------------------------------
// Device proof (Keystore abstraction)
// ---------------------------------------------------------------------------

class DeviceProofUnavailable implements Exception {
  final String message;
  const DeviceProofUnavailable(this.message);
  @override
  String toString() => 'DeviceProofUnavailable: $message';
}

/// Device key generation + challenge signing. The production
/// implementation must generate a P-256 key in Android Keystore,
/// export the canonical DER SPKI (base64url) and sign exact UTF-8
/// challenges with ECDSA SHA-256 (DER signature, base64url), per
/// the signed-approval contract. The private key never leaves the
/// platform keystore and is never sent or logged.
abstract interface class DeviceProofProvider {
  String get label;
  bool get isHardwareBacked;
  Future<String> publicKeySpki();
  Future<String> signChallenge(String challengeUtf8);
}

/// Deterministic fake for tests/preview. NOT Keystore, NOT ECDSA,
/// NOT hardware-backed; signatures are synthetic hashes.
class FakeDeviceProofProvider implements DeviceProofProvider {
  final String seed;
  const FakeDeviceProofProvider(this.seed);
  @override
  String get label => 'Fake device proof (preview/tests) — not Keystore';
  @override
  bool get isHardwareBacked => false;
  @override
  Future<String> publicKeySpki() async =>
      base64Url.encode(_expand('spki:$seed', 91)).replaceAll('=', '');
  @override
  Future<String> signChallenge(String challengeUtf8) async {
    if (challengeUtf8.isEmpty || challengeUtf8.length > 8192) {
      throw const DeviceProofUnavailable('invalid challenge shape');
    }
    return base64Url
        .encode(_expand('sign:$seed:$challengeUtf8', 64))
        .replaceAll('=', '');
  }

  /// Verifier matching this fake, for the fake enrollment
  /// transport in tests/preview.
  static Future<bool> verify(
    FakeDeviceProofProvider provider,
    String challenge,
    String signature,
  ) async => await provider.signChallenge(challenge) == signature;
}

/// Platform-channel provider for the real Android implementation.
/// The native side (not present in this snapshot — no `android/`
/// folder) must implement channel `adda/device_proof` with
/// `generateKey` -> {spki, hardwareBacked} and
/// `sign` {challenge} -> {signature}. See MA03_INTEGRATION.md for
/// the Kotlin spec. Until then every call fails honestly.
class PlatformChannelDeviceProofProvider implements DeviceProofProvider {
  final MethodChannel _channel;
  bool _hardwareBacked = false;

  /// MA94: native presence is claimed only after a well-formed
  /// native response; until then the label says pending.
  bool _nativeConfirmed = false;
  PlatformChannelDeviceProofProvider([
    this._channel = const MethodChannel('adda/device_proof'),
  ]);
  @override
  String get label => _nativeConfirmed
      ? 'Android Keystore device proof'
      : 'Android Keystore device proof (native side pending)';
  @override
  bool get isHardwareBacked => _hardwareBacked;

  static String _safeCode(String code) =>
      RegExp(r'^[a-z0-9_.-]{1,64}$').hasMatch(code) ? code : 'platform_error';

  /// Canonical base64url (padding optional on input, never
  /// non-canonical trailing bits), bounded decoded length.
  static List<int>? _decodeCanonical(String value, int maxBytes) {
    if (value.isEmpty || value.length > maxBytes * 2) return null;
    // MA106: padding, when present, must be exactly the
    // 1-2 trailing '=' completing a multiple of 4 — excess
    // or misplaced padding is a second encoding of the same
    // bytes and is rejected, not normalised away.
    final padding = value.endsWith('==')
        ? 2
        : value.endsWith('=')
        ? 1
        : 0;
    if (padding > 0 && value.length % 4 != 0) return null;
    final unpadded = value.substring(0, value.length - padding);
    if (!RegExp(r'^[A-Za-z0-9_-]+$').hasMatch(unpadded) ||
        unpadded.length % 4 == 1) {
      return null;
    }
    try {
      final bytes = base64Url.decode(base64Url.normalize(unpadded));
      if (bytes.length > maxBytes) return null;
      if (base64Url.encode(bytes).replaceAll('=', '') != unpadded) {
        return null;
      }
      return bytes;
    } catch (_) {
      return null;
    }
  }

  /// P-256 SPKI is exactly 91 DER bytes with a fixed prefix
  /// (SEQUENCE / id-ecPublicKey / prime256v1 / BIT STRING /
  /// uncompressed point). Anything else is not the contracted
  /// key, however base64-shaped it looks.
  static bool isValidP256Spki(String spki) {
    final bytes = _decodeCanonical(spki, 91);
    if (bytes == null || bytes.length != 91) return false;
    const prefix = [
      0x30,
      0x59,
      0x30,
      0x13,
      0x06,
      0x07,
      0x2a,
      0x86,
      0x48,
      0xce,
      0x3d,
      0x02,
      0x01,
      0x06,
      0x08,
      0x2a,
      0x86,
      0x48,
      0xce,
      0x3d,
      0x03,
      0x01,
      0x07,
      0x03,
      0x42,
      0x00,
      0x04,
    ];
    for (var i = 0; i < prefix.length; i++) {
      if (bytes[i] != prefix[i]) return false;
    }
    // MA106: uncompressed point coordinates must lie in
    // [1, p-1] for P-256 (p = 2^256 - 2^224 + 2^192 +
    // 2^96 - 1). Zero or >= p is not a field element, so
    // the shape cannot be a real P-256 public key. This is
    // a bounds check only: point-on-curve and key validity
    // are NOT claimed (native/server verification owns that).
    final p = BigInt.parse(
      'ffffffff00000001000000000000000000000000ffffffffffffffffffffffff',
      radix: 16,
    );
    BigInt coordinate(int start) {
      var v = BigInt.zero;
      for (var i = start; i < start + 32; i++) {
        v = (v << 8) | BigInt.from(bytes[i]);
      }
      return v;
    }

    final x = coordinate(prefix.length);
    final y = coordinate(prefix.length + 32);
    return x > BigInt.zero && x < p && y > BigInt.zero && y < p;
  }

  /// ECDSA P-256 signature: DER SEQUENCE of two INTEGERs,
  /// consuming the whole input, each integer 1-33 bytes with
  /// no negative / non-minimal leading-zero padding.
  static bool isValidEcdsaDerSignature(String signature) {
    final bytes = _decodeCanonical(signature, 72);
    if (bytes == null || bytes.length < 8) return false;
    if (bytes[0] != 0x30 || bytes[1] != bytes.length - 2) return false;
    var offset = 2;
    for (var part = 0; part < 2; part++) {
      if (offset + 2 > bytes.length || bytes[offset] != 0x02) return false;
      final len = bytes[offset + 1];
      if (len < 1 || len > 33 || offset + 2 + len > bytes.length) {
        return false;
      }
      final first = bytes[offset + 2];
      if (first & 0x80 != 0) return false; // negative integer
      if (len > 1 && first == 0 && bytes[offset + 3] & 0x80 == 0) {
        return false; // non-minimal padding
      }
      // MA106: r and s must lie in [1, n-1] for P-256
      // (n = group order). Zero or >= n is not a possible
      // ECDSA signature value. Shape/bounds only — the
      // signature is NOT verified here.
      var v = BigInt.zero;
      for (var i = offset + 2; i < offset + 2 + len; i++) {
        v = (v << 8) | BigInt.from(bytes[i]);
      }
      final n = BigInt.parse(
        'ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551',
        radix: 16,
      );
      if (v <= BigInt.zero || v >= n) return false;
      offset += 2 + len;
    }
    return offset == bytes.length;
  }

  Future<Map<String, dynamic>> _call(
    String method, [
    Map<String, String>? args,
  ]) async {
    try {
      final r = await _channel.invokeMapMethod<String, dynamic>(method, args);
      if (r == null) {
        throw const DeviceProofUnavailable('No response returned by platform');
      }
      return r;
    } on MissingPluginException {
      throw const DeviceProofUnavailable(
        'Android Keystore proof is not implemented in this build',
      );
    } on PlatformException catch (e) {
      // MA94: never echo the platform message.
      throw DeviceProofUnavailable(
        'Android Keystore proof failed (${_safeCode(e.code)})',
      );
    } on DeviceProofUnavailable {
      rethrow;
    } catch (_) {
      throw const DeviceProofUnavailable(
        'Malformed response returned by platform',
      );
    }
  }

  @override
  Future<String> publicKeySpki() async {
    _hardwareBacked = false;
    final r = await _call('generateKey');
    final spki = r['spki'];
    final hardware = r['hardwareBacked'];
    if (spki is! String ||
        !isValidP256Spki(spki) ||
        (hardware != null && hardware is! bool)) {
      throw const DeviceProofUnavailable(
        'Platform returned a malformed device key',
      );
    }
    _nativeConfirmed = true;
    _hardwareBacked = hardware == true;
    return spki;
  }

  @override
  Future<String> signChallenge(String challengeUtf8) async {
    if (challengeUtf8.isEmpty ||
        challengeUtf8.length > 8192 ||
        challengeUtf8.runes.any(
          (r) => r < 0x20 || r == 0x7f || (r >= 0x80 && r <= 0x9f),
        )) {
      throw const DeviceProofUnavailable('invalid challenge shape');
    }
    final r = await _call('sign', {'challenge': challengeUtf8});
    final sig = r['signature'];
    if (sig is! String || !isValidEcdsaDerSignature(sig)) {
      throw const DeviceProofUnavailable(
        'Platform returned a malformed signature',
      );
    }
    _nativeConfirmed = true;
    return sig;
  }
}

// ---------------------------------------------------------------------------
// Signed second-device approval (ADDA_DEVICE_APPROVAL.md)
// ---------------------------------------------------------------------------

class EnrollmentException implements Exception {
  final String code;
  const EnrollmentException(this.code);
  String get display => displayFor();

  /// MA84: display-time copy from the retained [code], so a
  /// language switch retranslates a shown failure. Unknown
  /// codes render generic copy — the raw code/server text is
  /// never echoed. English is byte-identical to before.
  String displayFor({bool bangla = false}) => switch (code) {
    'expired' => chromeFor(
      bangla,
      'This enrollment request expired. Start again.',
      'এই এনরোলমেন্ট অনুরোধের মেয়াদ শেষ। আবার শুরু করুন।',
    ),
    'denied' => chromeFor(
      bangla,
      'The trusted device denied this request.',
      'বিশ্বস্ত ডিভাইসটি এই অনুরোধ প্রত্যাখ্যান করেছে।',
    ),
    'replayed' => chromeFor(
      bangla,
      'This request was already used. Start a new ceremony.',
      'এই অনুরোধটি ইতিমধ্যে ব্যবহৃত হয়েছে। নতুন করে শুরু করুন।',
    ),
    'wrong_account' => chromeFor(
      bangla,
      'That request belongs to a different account.',
      'ওই অনুরোধটি অন্য একটি অ্যাকাউন্টের।',
    ),
    'bad_signature' => chromeFor(
      bangla,
      'Signature check failed. Request rejected.',
      'স্বাক্ষর যাচাই ব্যর্থ হয়েছে। অনুরোধ প্রত্যাখ্যান করা হয়েছে।',
    ),
    'spki_mismatch' => chromeFor(
      bangla,
      'Device key does not match the request.',
      'ডিভাইসের চাবি অনুরোধের সঙ্গে মেলে না।',
    ),
    'not_approved' => chromeFor(
      bangla,
      'Not approved yet by a trusted device.',
      'বিশ্বস্ত ডিভাইস এখনো অনুমোদন করেনি।',
    ),
    'unknown_request' => chromeFor(
      bangla,
      'Unknown or already-finished request.',
      'অজানা বা ইতিমধ্যে শেষ হওয়া অনুরোধ।',
    ),
    _ => chromeFor(bangla, 'Enrollment failed.', 'এনরোলমেন্ট ব্যর্থ হয়েছে।'),
  };
  @override
  String toString() => 'EnrollmentException($code)';
}

class EnrollmentBegin {
  final String url;
  final String handle; // private, single-use, never displayed
  final String challenge;
  final DateTime expiresAt;
  const EnrollmentBegin(this.url, this.handle, this.challenge, this.expiresAt);
}

class EnrollmentRequest {
  final String id; // opaque; the ONLY value shown as QR/manual code
  final String claimChallenge; // stays on the new device, never shown
  final DateTime expiresAt;
  const EnrollmentRequest(this.id, this.claimChallenge, this.expiresAt);
}

class EnrollmentReview {
  final String handle; // single-use; re-review invalidates previous
  final String fingerprint;
  final String approveChallenge;
  final String denyChallenge;
  final DateTime expiresAt;
  const EnrollmentReview(
    this.handle,
    this.fingerprint,
    this.approveChallenge,
    this.denyChallenge,
    this.expiresAt,
  );
}

/// Transport mirroring the synthetic enrollment-lab ops exactly:
/// begin / request_approval / review / decide / claim.
abstract interface class EnrollmentTransport {
  Future<EnrollmentBegin> begin(String spki, {String? sample});
  Future<EnrollmentRequest> requestApproval(
    String handle,
    String callback,
    String signature,
  );
  Future<EnrollmentReview> review(String access, String id, String spki);
  Future<void> decide(
    String access,
    String id,
    String handle,
    bool approve,
    String signature,
  );
  Future<Map<String, String>> claim(String id, String signature);
}

typedef SignatureVerifier =
    Future<bool> Function(String spki, String challenge, String signature);

class _PendingBegin {
  final String spki;
  final String callback;
  final String challenge;
  final String accountId;
  final DateTime expiresAt;
  _PendingBegin(
    this.spki,
    this.callback,
    this.challenge,
    this.accountId,
    this.expiresAt,
  );
}

class _Request {
  final String spki;
  final String accountId;
  final String claimChallenge;
  final DateTime expiresAt;
  String status = 'pending'; // pending|approved|denied|claimed
  String? reviewHandle;
  String? approveChallenge;
  String? denyChallenge;
  _Request(this.spki, this.accountId, this.claimChallenge, this.expiresAt);
}

/// In-memory fake implementing the contract semantics for
/// preview/tests. It is NOT a public enrollment API and issues
/// only synthetic tokens.
class FakeEnrollmentTransport implements EnrollmentTransport {
  final DateTime Function() _now;

  /// access token -> account id (trusted, signed-in sessions).
  final Map<String, String> accessAccounts;

  /// access token -> approving device SPKI (bound key).
  final Map<String, String> accessSpkis;
  final SignatureVerifier verify;
  final Map<String, _PendingBegin> _begins = {};
  final Map<String, _Request> _requests = {};
  int _counter = 0;

  FakeEnrollmentTransport({
    DateTime Function()? now,
    required this.accessAccounts,
    required this.accessSpkis,
    required this.verify,
  }) : _now = now ?? DateTime.now;

  String _id(String prefix, String seed) =>
      '${prefix}_${_hex(_expand('$prefix:$seed:${_counter++}', 9))}';

  @override
  Future<EnrollmentBegin> begin(String spki, {String? sample}) async {
    final expires = _now().add(const Duration(minutes: 5));
    final handle = _id('handle', spki);
    final callback = _id('cb', spki);
    final challenge = 'adda-enroll-begin:${_id('ch', spki)}';
    // Fixture identities map to synthetic accounts; without a
    // sample the account is bound by the (simulated) OIDC step.
    final account = sample == null ? 'acct-synthetic' : 'acct-$sample';
    _begins[handle] = _PendingBegin(
      spki,
      callback,
      challenge,
      account,
      expires,
    );
    return EnrollmentBegin(
      'https://adda.app/enroll-callback?callback=$callback',
      handle,
      challenge,
      expires,
    );
  }

  @override
  Future<EnrollmentRequest> requestApproval(
    String handle,
    String callback,
    String signature,
  ) async {
    final pending = _begins.remove(handle); // single-use handle
    if (pending == null) throw const EnrollmentException('replayed');
    if (!_now().isBefore(pending.expiresAt)) {
      throw const EnrollmentException('expired');
    }
    if (callback != pending.callback) {
      throw const EnrollmentException('replayed');
    }
    if (!await verify(pending.spki, pending.challenge, signature)) {
      throw const EnrollmentException('bad_signature');
    }
    final id = _id('enr', pending.spki);
    final claimChallenge = 'adda-enroll-claim:${_id('ch', id)}';
    _requests[id] = _Request(
      pending.spki,
      pending.accountId,
      claimChallenge,
      pending.expiresAt, // deadline from original request
    );
    return EnrollmentRequest(id, claimChallenge, pending.expiresAt);
  }

  _Request _live(String id) {
    final r = _requests[id];
    if (r == null) throw const EnrollmentException('unknown_request');
    if (!_now().isBefore(r.expiresAt)) {
      throw const EnrollmentException('expired');
    }
    return r;
  }

  @override
  Future<EnrollmentReview> review(String access, String id, String spki) async {
    final r = _live(id);
    if (accessAccounts[access] != r.accountId) {
      throw const EnrollmentException('wrong_account');
    }
    if (spki != r.spki) throw const EnrollmentException('spki_mismatch');
    if (r.status == 'denied') throw const EnrollmentException('denied');
    if (r.status == 'claimed') throw const EnrollmentException('replayed');
    // Re-review invalidates the previous handle/challenges.
    r.reviewHandle = _id('review', id);
    r.approveChallenge = 'adda-enroll-approve:${_id('ch', id)}';
    r.denyChallenge = 'adda-enroll-deny:${_id('ch', id)}';
    return EnrollmentReview(
      r.reviewHandle!,
      formatFingerprint(r.spki),
      r.approveChallenge!,
      r.denyChallenge!,
      r.expiresAt,
    );
  }

  @override
  Future<void> decide(
    String access,
    String id,
    String handle,
    bool approve,
    String signature,
  ) async {
    final r = _live(id);
    if (accessAccounts[access] != r.accountId) {
      throw const EnrollmentException('wrong_account');
    }
    if (handle != r.reviewHandle) {
      throw const EnrollmentException('replayed');
    }
    final approverSpki = accessSpkis[access];
    if (approverSpki == null) {
      throw const EnrollmentException('wrong_account');
    }
    final challenge = approve ? r.approveChallenge! : r.denyChallenge!;
    // MA53: consume the handle synchronously before the
    // async verify — concurrent decides both passed the
    // handle check and the later one silently won.
    r.reviewHandle = null; // single-use
    if (!await verify(approverSpki, challenge, signature)) {
      throw const EnrollmentException('bad_signature');
    }
    r.status = approve ? 'approved' : 'denied';
  }

  @override
  Future<Map<String, String>> claim(String id, String signature) async {
    final r = _live(id);
    if (r.status == 'claimed') throw const EnrollmentException('replayed');
    if (r.status == 'denied') throw const EnrollmentException('denied');
    if (r.status != 'approved') {
      throw const EnrollmentException('not_approved');
    }
    // MA53: reserve synchronously before async verify —
    // concurrent claims both passed the status check.
    r.status = 'claimed'; // exactly once
    if (!await verify(r.spki, r.claimChallenge, signature)) {
      r.status = 'approved'; // a bad signature does not burn it
      throw const EnrollmentException('bad_signature');
    }
    return {
      'access': 'synthetic-access-${_hex(_expand(id, 6))}',
      'accountId': r.accountId,
      'synthetic': 'true',
    };
  }

  /// Synthetic-demo helper: candidate SPKI for a request id.
  /// Real transport note: the review op requires the candidate
  /// SPKI, so production must convey it via an authenticated
  /// lookup or an out-of-band channel — the QR/manual code alone
  /// (opaque id only) is not sufficient. See MA03_INTEGRATION.md.
  String? candidateSpkiFor(String id) => _requests[id]?.spki;
  String? statusFor(String id) => _requests[id]?.status;
}

/// Orchestrates one enrollment ceremony from either side.
class EnrollmentController extends ChangeNotifier {
  final EnrollmentTransport transport;
  final DeviceProofProvider newDeviceProof;
  final DeviceProofProvider trustedProof;
  final String trustedAccess;
  EnrollmentRequest? request;
  EnrollmentReview? reviewState;
  String? candidateSpki;

  /// MA84: retained failure *code* only; copy is rendered at
  /// display time via [errorFor] so a language switch
  /// retranslates it and raw exception text is never stored
  /// or echoed.
  String? errorCode;
  String status = 'idle'; // idle|pending|approved|denied|claimed|error
  Map<String, String>? claimedSession;
  int _generation = 0;

  EnrollmentController({
    required this.transport,
    required this.newDeviceProof,
    required this.trustedProof,
    required this.trustedAccess,
  });

  String? get requestId => request?.id;

  /// English failure copy (compat); UI uses [errorFor].
  String? get error =>
      errorCode == null ? null : EnrollmentException(errorCode!).display;

  String? errorFor({bool bangla = false}) => errorCode == null
      ? null
      : EnrollmentException(errorCode!).displayFor(bangla: bangla);

  /// MA84: ceremony status in the chrome language; the raw
  /// status token is never shown. Unknown states render a
  /// generic label rather than the token.
  String statusLabelFor({bool bangla = false}) => switch (status) {
    'idle' => chromeFor(bangla, 'Not started', 'শুরু হয়নি'),
    'pending' => chromeFor(
      bangla,
      'Waiting for approval',
      'অনুমোদনের অপেক্ষায়',
    ),
    'approved' => chromeFor(bangla, 'Approved', 'অনুমোদিত'),
    'denied' => chromeFor(bangla, 'Denied', 'প্রত্যাখ্যাত'),
    'claimed' => chromeFor(bangla, 'Claimed', 'দাবি সম্পন্ন'),
    'error' => chromeFor(bangla, 'Failed', 'ব্যর্থ'),
    _ => chromeFor(bangla, 'Unknown', 'অজানা'),
  };
  String get newDeviceFingerprint =>
      candidateSpki == null ? '' : formatFingerprint(candidateSpki!);

  /// MA45: drop all enrollment ceremony state (request,
  /// review, candidate key, claimed session). Called on
  /// logout / account switch / revocation so no enrollment
  /// material for the previous account is retained.
  void clear() {
    _generation++;
    request = null;
    reviewState = null;
    candidateSpki = null;
    errorCode = null;
    status = 'idle';
    claimedSession = null;
    notifyListeners();
  }

  Future<void> startNewDevice({String? sample}) async {
    final generation = _generation;
    errorCode = null;
    try {
      final spki = await newDeviceProof.publicKeySpki();
      if (generation != _generation) return;
      candidateSpki = spki;
      final begin = await transport.begin(spki, sample: sample);
      if (generation != _generation) return;
      // Simulated verified-OIDC redirect returns the callback;
      // the real flow opens begin.url in the external browser.
      final callback = Uri.parse(begin.url).queryParameters['callback']!;
      final signature = await newDeviceProof.signChallenge(begin.challenge);
      final req = await transport.requestApproval(
        begin.handle,
        callback,
        signature,
      );
      if (generation != _generation) return;
      request = req;
      status = 'pending';
    } on EnrollmentException catch (e) {
      if (generation != _generation) return;
      errorCode = e.code;
      status = 'error';
    } catch (_) {
      // MA84: device-proof/platform failures carry raw text;
      // render generic copy from a code, never echo it.
      if (generation != _generation) return;
      errorCode = 'unknown';
      status = 'error';
    }
    notifyListeners();
  }

  Future<void> reviewRequest(String id, String spki) async {
    final generation = _generation;
    errorCode = null;
    try {
      final review = await transport.review(trustedAccess, id, spki);
      if (generation != _generation) return;
      reviewState = review;
      candidateSpki = spki;
      status = 'pending';
    } on EnrollmentException catch (e) {
      if (generation != _generation) return;
      errorCode = e.code;
      status = 'error';
    } catch (_) {
      // MA84: device-proof/platform failures carry raw text;
      // render generic copy from a code, never echo it.
      if (generation != _generation) return;
      errorCode = 'unknown';
      status = 'error';
    }
    notifyListeners();
  }

  Future<void> decide(bool approve) async {
    final review = reviewState;
    final id = requestId;
    if (review == null || id == null) return;
    final generation = _generation;
    errorCode = null;
    try {
      final challenge = approve
          ? review.approveChallenge
          : review.denyChallenge;
      final signature = await trustedProof.signChallenge(challenge);
      await transport.decide(
        trustedAccess,
        id,
        review.handle,
        approve,
        signature,
      );
      if (generation != _generation) return;
      status = approve ? 'approved' : 'denied';
      reviewState = null;
    } on EnrollmentException catch (e) {
      if (generation != _generation) return;
      errorCode = e.code;
      status = 'error';
    } catch (_) {
      // MA84: device-proof/platform failures carry raw text;
      // render generic copy from a code, never echo it.
      if (generation != _generation) return;
      errorCode = 'unknown';
      status = 'error';
    }
    notifyListeners();
  }

  Future<void> claim() async {
    final req = request;
    if (req == null) return;
    final generation = _generation;
    errorCode = null;
    try {
      final signature = await newDeviceProof.signChallenge(req.claimChallenge);
      final session = await transport.claim(req.id, signature);
      if (generation != _generation) return;
      claimedSession = session;
      status = 'claimed';
    } on EnrollmentException catch (e) {
      if (generation != _generation) return;
      errorCode = e.code;
      status = 'error';
    } catch (_) {
      // MA84: device-proof/platform failures carry raw text;
      // render generic copy from a code, never echo it.
      if (generation != _generation) return;
      errorCode = 'unknown';
      status = 'error';
    }
    notifyListeners();
  }
}

// ---------------------------------------------------------------------------
// Sessions / devices / account switching
// ---------------------------------------------------------------------------

class DeviceSession {
  final String id;
  final String deviceName;
  final String platform;
  final DateTime createdAt;
  final DateTime lastActiveAt;
  final bool current;
  final bool trusted;
  const DeviceSession({
    required this.id,
    required this.deviceName,
    required this.platform,
    required this.createdAt,
    required this.lastActiveAt,
    this.current = false,
    this.trusted = false,
  });
}

enum AccountSessionState { signedIn, signedOut, revoked }

/// REV-04 session cap: at most 5 live session families per
/// device; issuing a sixth ends the oldest family on that
/// device. Copy only — the server enforces the cap and
/// `sessions_list` is the source of truth for what is live.
const sessionFamilyCap = 5;
const sessionCapCopy =
    'Up to 5 live sign-in sessions per device. Signing in '
    'again on a device that already has 5 ends its oldest '
    'session — that older sign-in will need to sign in again.';

/// MA84: [sessionCapCopy] in the chrome language (Bengali
/// digits in Bangla); English is the const above.
String sessionCapCopyFor({bool bangla = false}) => chromeFor(
  bangla,
  sessionCapCopy,
  'প্রতি ডিভাইসে সর্বোচ্চ ৫টি সক্রিয় সাইন-ইন সেশন। যে ডিভাইসে '
  'ইতিমধ্যে ৫টি আছে সেখানে আবার সাইন ইন করলে সবচেয়ে পুরনো '
  'সেশনটি শেষ হয়ে যাবে — ওই পুরনো সাইন ইনটি আবার করতে হবে।',
);

/// Session/device management, MA45 purge-by-default:
/// switching accounts always purges the previous account's
/// sessions/devices/drafts/durable data; logout and revocation
/// purge ALL accounts. No account's session/device list is
/// retained in isolation for a later switch-back (it starts
/// empty and re-fetches). Mirrors MultiRoomController.
class SessionController extends ChangeNotifier {
  final Map<String, List<DeviceSession>> _byAccount;
  String _accountId;
  AccountSessionState state = AccountSessionState.signedIn;
  final void Function(String accountId)? onSensitiveStateCleared;

  /// MA105: clears held pending deep links/routes
  /// (PendingDeepLinkRegistry.clearAll). Fired first on
  /// account switch, logout and revocation — including
  /// revoking the current session — so a held item cannot
  /// survive a switch away-and-back. Revoking another
  /// session/device does not clear it. A throwing callback
  /// never blocks the purge (fail-closed).
  final void Function()? onClearPendingDeepLinks;

  /// MA04: durable local-data wipe for this account (logout /
  /// revocation). Wired to AccountLocalStore.wipeAccount so the
  /// stored namespace is removed, not just in-memory state.
  final Future<void> Function(String accountId)? onWipeLocalData;

  SessionController({
    required Map<String, List<DeviceSession>> seed,
    required String accountId,
    this.onSensitiveStateCleared,
    this.onWipeLocalData,
    this.onClearPendingDeepLinks,
  }) : _byAccount = {
         for (final e in seed.entries) e.key: [...e.value],
       },
       _accountId = accountId;

  factory SessionController.synthetic() {
    final now = DateTime(2026, 12, 22, 10);
    DeviceSession s(
      String id,
      String name,
      int daysAgo,
      int hoursAgo, {
      bool current = false,
      bool trusted = false,
    }) => DeviceSession(
      id: id,
      deviceName: name,
      platform: 'Android',
      createdAt: now.subtract(Duration(days: daysAgo)),
      lastActiveAt: now.subtract(Duration(hours: hoursAgo)),
      current: current,
      trusted: trusted,
    );
    return SessionController(
      accountId: 'acct-rahim',
      seed: {
        'acct-rahim': [
          s(
            'sess-rahim-phone',
            'Rahim phone (synthetic)',
            30,
            0,
            current: true,
            trusted: true,
          ),
          s(
            'sess-rahim-tablet',
            'Rahim tablet (synthetic)',
            12,
            26,
            trusted: true,
          ),
          s('sess-rahim-old', 'Old phone (synthetic)', 90, 24 * 20),
        ],
        'acct-fatima': [
          s(
            'sess-fatima-phone',
            'Fatima phone (synthetic)',
            20,
            1,
            current: true,
            trusted: true,
          ),
        ],
      },
    );
  }

  String get accountId => _accountId;
  List<String> get accountIds => _byAccount.keys.toList();
  List<DeviceSession> get sessions => state == AccountSessionState.signedIn
      ? List.unmodifiable(_byAccount[_accountId] ?? const [])
      : const [];

  void _clearPendingDeepLinks() {
    try {
      onClearPendingDeepLinks?.call();
    } catch (_) {
      // Clearing must not abort switch/logout/purge.
    }
  }

  void _clearSensitive(String accountId) {
    DraftVault.clearAccount(accountId);
    onSensitiveStateCleared?.call(accountId);
    final wipe = onWipeLocalData;
    if (wipe != null) {
      // Fire-and-forget: sign-out UI must not block on storage.
      wipe(accountId).catchError((Object _) {});
    }
  }

  /// MA45: purge one account completely (sessions/devices,
  /// drafts, sensitive callback, durable wipe hook).
  void _purgeAccount(String accountId) {
    _byAccount.remove(accountId);
    _clearSensitive(accountId);
  }

  /// MA45: purge every account (logout / revocation).
  void _purgeAllAccounts() {
    final ids = _byAccount.keys.toList();
    _byAccount.clear();
    DraftVault.clearAll();
    for (final id in ids) {
      onSensitiveStateCleared?.call(id);
      final wipe = onWipeLocalData;
      if (wipe != null) wipe(id).catchError((Object _) {});
    }
    if (ids.isEmpty) {
      // Still fire for the current account: app-layer state
      // (rooms/drafts/outbox) must purge even with no seed.
      onSensitiveStateCleared?.call(_accountId);
      final wipe = onWipeLocalData;
      if (wipe != null) wipe(_accountId).catchError((Object _) {});
    }
  }

  /// Revoke one session/device. Revoking the current device
  /// signs this device out as revoked and clears sensitive
  /// in-memory state.
  void revokeSession(String sessionId) {
    final list = _byAccount[_accountId];
    if (list == null) return;
    final target = list.where((s) => s.id == sessionId).firstOrNull;
    if (target == null) return;
    if (target.current) {
      handleRevoked();
      return;
    }
    list.removeWhere((s) => s.id == sessionId);
    notifyListeners();
  }

  void revokeOtherSessions() {
    final list = _byAccount[_accountId];
    if (list == null) return;
    list.removeWhere((s) => !s.current);
    notifyListeners();
  }

  /// Server-side revocation arrived for this device/session.
  /// MA45: purges all accounts, not just the current one.
  void handleRevoked() {
    _clearPendingDeepLinks();
    _purgeAllAccounts();
    state = AccountSessionState.revoked;
    notifyListeners();
  }

  /// MA45: logout purges ALL accounts' sessions/devices,
  /// drafts and durable data. Nothing is retained for a
  /// later switch-back.
  void logout() {
    _clearPendingDeepLinks();
    _purgeAllAccounts();
    state = AccountSessionState.signedOut;
    notifyListeners();
  }

  /// Switch account. MA45 purge-by-default: the previous
  /// account is ALWAYS purged (sessions/devices/drafts/
  /// durable). [clearPrevious] is accepted for compatibility
  /// but ignored — passing false no longer retains anything.
  /// The incoming account starts with whatever the server
  /// re-fetches; a previously purged account starts empty.
  void switchAccount(String accountId, {bool clearPrevious = true}) {
    if (accountId == _accountId && state == AccountSessionState.signedIn) {
      return;
    }
    // MA105: any real switch (including re-sign-in as the
    // same account after logout/revocation) drops held
    // pending links before the account changes.
    _clearPendingDeepLinks();
    if (accountId != _accountId) {
      // Purge every non-target account, not just the previous.
      for (final id
          in _byAccount.keys.where((id) => id != accountId).toList()) {
        _purgeAccount(id);
      }
      if (!_byAccount.containsKey(_accountId)) {
        // Current account had no seed entry; still purge its
        // drafts/durable state via the sensitive path.
        _clearSensitive(_accountId);
      }
    }
    _accountId = accountId;
    _byAccount.putIfAbsent(accountId, () => []);
    state = AccountSessionState.signedIn;
    notifyListeners();
  }
}

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------

class IdentityBanner extends StatelessWidget {
  final IdentityKind kind;
  const IdentityBanner({super.key, required this.kind});
  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final verified = kind == IdentityKind.verifiedProvider;
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: scheme.surfaceContainerHighest,
        borderRadius: BorderRadius.circular(14),
      ),
      child: Row(
        children: [
          Icon(
            verified ? Icons.verified_user_outlined : Icons.science_outlined,
            size: 20,
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              identityLabel(kind, bangla: context.appLanguage.usesBanglaChrome),
              style: const TextStyle(fontWeight: FontWeight.w700),
            ),
          ),
        ],
      ),
    );
  }
}

/// Deterministic QR-style placeholder. It encodes nothing
/// scannable; the manual code beside it is the opaque request id
/// only. Real QR rendering/scanning needs a reviewed plugin.
class QrPlaceholder extends StatelessWidget {
  final String code;
  final double size;
  const QrPlaceholder({super.key, required this.code, this.size = 132});
  @override
  Widget build(BuildContext context) => Semantics(
    // MA84: semantics in the chrome language; the code
    // itself is the opaque request id, shown as-is.
    label: chrome(
      context,
      'QR placeholder for enrollment code $code. '
          'Scanner pending; enter the code manually.',
      'এনরোলমেন্ট কোড $code-এর QR প্লেসহোল্ডার। '
          'স্ক্যানার এখনো আসেনি; কোডটি হাতে লিখুন।',
    ),
    child: Container(
      width: size,
      height: size,
      padding: const EdgeInsets.all(8),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(12),
      ),
      child: CustomPaint(painter: _QrPlaceholderPainter(code)),
    ),
  );
}

class _QrPlaceholderPainter extends CustomPainter {
  final String code;
  _QrPlaceholderPainter(this.code);
  @override
  void paint(Canvas canvas, Size size) {
    const cells = 21;
    final cell = size.width / cells;
    final paint = Paint()..color = Colors.black;
    final bits = _expand('qr:$code', 64);
    bool finder(int x, int y) =>
        (x < 7 && y < 7) ||
        (x >= cells - 7 && y < 7) ||
        (x < 7 && y >= cells - 7);
    for (var y = 0; y < cells; y++) {
      for (var x = 0; x < cells; x++) {
        final i = y * cells + x;
        final on = finder(x, y)
            ? (x % 6 != 0 && y % 6 != 0) || x % 7 == 0 || y % 7 == 0
            : (bits[i % bits.length] >> (i % 8)) & 1 == 1;
        if (on) {
          canvas.drawRect(Rect.fromLTWH(x * cell, y * cell, cell, cell), paint);
        }
      }
    }
  }

  @override
  bool shouldRepaint(_QrPlaceholderPainter old) => old.code != code;
}

String _when(DateTime t) =>
    '${t.year}-${t.month.toString().padLeft(2, '0')}-'
    '${t.day.toString().padLeft(2, '0')}';

/// Account & devices screen. Synthetic by default; real adapters
/// are injected by integration code. Wired from Profile/Settings
/// without touching preview skip, USB mode or Network Lab.
class AccountScreen extends StatefulWidget {
  final AccountFlags flags;
  final IdentityKind identity;
  final SessionController? sessions;
  final EnrollmentController? enrollment;
  final VerifiedProviderGateway verifiedProvider;
  final PasskeyGateway passkey;
  final VoidCallback? onSignedOut;

  /// MA14: when a real backend repository is injected, the
  /// contract sessions/devices panel is shown. Null in preview.
  final AuthSessionController? backendAuth;
  const AccountScreen({
    super.key,
    this.flags = const AccountFlags(),
    this.identity = IdentityKind.mockPreview,
    this.sessions,
    this.enrollment,
    this.verifiedProvider = const UnconfiguredVerifiedProvider(),
    this.passkey = const UnavailablePasskeyGateway(),
    this.onSignedOut,
    this.backendAuth,
  });

  @override
  State<AccountScreen> createState() => _AccountScreenState();
}

class _AccountScreenState extends State<AccountScreen> {
  late final SessionController _sessions =
      widget.sessions ?? SessionController.synthetic();
  late final EnrollmentController _enrollment =
      widget.enrollment ?? _syntheticEnrollment();
  final _reviewCode = TextEditingController();
  final _recoveryCode = TextEditingController();
  bool _fingerprintsCompared = false;
  // MA84: outcome key only; copy renders at display time.
  String? _recoveryOutcome;
  String? _seenAccountId;
  AccountSessionState? _seenSessionState;

  @override
  void initState() {
    super.initState();
    _seenAccountId = _sessions.accountId;
    _seenSessionState = _sessions.state;
    _sessions.addListener(_onSessionsChanged);
  }

  /// MA64: purge residue must not depend on which button
  /// caused it. Previously only the switch-chip and logout
  /// handlers cleared enrollment/recovery/review-code state,
  /// so revoking the current session (or an external
  /// switch/revocation while this screen was mounted) left
  /// the previous account's enrollment ceremony and typed
  /// codes on screen — and "Sign in again" resurrected
  /// them. Any account or session-state change now clears.
  void _onSessionsChanged() {
    final accountChanged = _sessions.accountId != _seenAccountId;
    final stateChanged = _sessions.state != _seenSessionState;
    _seenAccountId = _sessions.accountId;
    _seenSessionState = _sessions.state;
    if (accountChanged || stateChanged) _clearSensitiveUi();
  }

  void _clearSensitiveUi() {
    _enrollment.clear();
    _reviewCode.clear();
    _recoveryCode.clear();
    _recoveryOutcome = null;
    _fingerprintsCompared = false;
  }

  static EnrollmentController _syntheticEnrollment() {
    final newDevice = FakeDeviceProofProvider('synthetic-new-device');
    final trusted = FakeDeviceProofProvider('synthetic-trusted-device');
    late FakeEnrollmentTransport transport;
    transport = FakeEnrollmentTransport(
      accessAccounts: const {'synthetic-access': 'acct-rahim'},
      accessSpkis: <String, String>{},
      verify: (spki, challenge, signature) async {
        for (final p in [newDevice, trusted]) {
          if (await p.publicKeySpki() == spki) {
            return FakeDeviceProofProvider.verify(p, challenge, signature);
          }
        }
        return false;
      },
    );
    // Bind the trusted approver key once its SPKI is known.
    trusted.publicKeySpki().then(
      (spki) => transport.accessSpkis['synthetic-access'] = spki,
    );
    return EnrollmentController(
      transport: transport,
      newDeviceProof: newDevice,
      trustedProof: trusted,
      trustedAccess: 'synthetic-access',
    );
  }

  @override
  void dispose() {
    _sessions.removeListener(_onSessionsChanged);
    _reviewCode.dispose();
    _recoveryCode.dispose();
    super.dispose();
  }

  Widget _section(String title, List<Widget> children) => Padding(
    padding: const EdgeInsets.only(bottom: 22),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          title,
          style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800),
        ),
        const SizedBox(height: 10),
        ...children,
      ],
    ),
  );

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
    animation: Listenable.merge([_sessions, _enrollment]),
    builder: (context, _) {
      final revoked = _sessions.state == AccountSessionState.revoked;
      final signedOut = _sessions.state == AccountSessionState.signedOut;
      // MA84: all copy below is picked at display time.
      final bangla = context.appLanguage.usesBanglaChrome;
      String t(String en, String bn) => chromeFor(bangla, en, bn);
      return ListView(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 28),
        children: [
          IdentityBanner(kind: widget.identity),
          const SizedBox(height: 8),
          Text(
            t(
              'Synthetic account data in this build. Device approval '
                  'runs against the labelled enrollment lab contract; '
                  'no real identity provider is configured.',
              'এই বিল্ডে কৃত্রিম অ্যাকাউন্ট ডেটা। ডিভাইস অনুমোদন '
                  'চিহ্নিত এনরোলমেন্ট ল্যাব চুক্তিতে চলে; আসল পরিচয় '
                  'প্রদানকারী কনফিগার করা নেই।',
            ),
            style: const TextStyle(fontSize: 12.5),
          ),
          if (revoked || signedOut) ...[
            const SizedBox(height: 14),
            Container(
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: Theme.of(context).colorScheme.errorContainer,
                borderRadius: BorderRadius.circular(14),
              ),
              child: Text(
                revoked
                    ? t(
                        'Session revoked — you are signed out on this '
                            'device. Local data for all accounts was purged.',
                        'সেশন বাতিল করা হয়েছে — এই ডিভাইসে আপনি সাইন আউট। '
                            'সব অ্যাকাউন্টের লোকাল ডেটা মুছে ফেলা হয়েছে।',
                      )
                    : t(
                        'Signed out. Local data for all accounts was purged.',
                        'সাইন আউট হয়েছে। সব অ্যাকাউন্টের লোকাল ডেটা '
                            'মুছে ফেলা হয়েছে।',
                      ),
                style: const TextStyle(fontWeight: FontWeight.w700),
              ),
            ),
            const SizedBox(height: 10),
            FilledButton(
              onPressed: () => _sessions.switchAccount(_sessions.accountId),
              child: Text(
                t('Sign in again (preview)', 'আবার সাইন ইন করুন (প্রিভিউ)'),
              ),
            ),
          ],
          const SizedBox(height: 20),
          _section(
            t(
              'Verified sign-in (not active yet)',
              'যাচাইকৃত সাইন ইন (এখনো চালু নয়)',
            ),
            [
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.verified_user_outlined),
                // Known placeholder name translates; a real
                // provider name is a proper noun and passes.
                title: Text(
                  widget.verifiedProvider.providerName == 'Verified provider'
                      ? t(
                          'Verified provider (not configured)',
                          'যাচাইকৃত প্রদানকারী (কনফিগার করা নেই)',
                        )
                      : widget.verifiedProvider.providerName,
                ),
                subtitle: Text(
                  widget.flags.effectiveVerifiedProvider &&
                          widget.verifiedProvider.isConfigured
                      ? t('Configured', 'কনফিগার করা আছে')
                      : t(
                          'Not configured in this build — '
                              'no verified sign-in yet',
                          'এই বিল্ডে কনফিগার করা নেই — এখনো যাচাইকৃত '
                              'সাইন ইন হয়নি',
                        ),
                ),
                trailing: FilledButton(
                  onPressed:
                      widget.flags.effectiveVerifiedProvider &&
                          widget.verifiedProvider.isConfigured
                      ? () async {
                          final AuthResult r;
                          try {
                            r = await widget.verifiedProvider.signIn();
                          } catch (_) {
                            if (context.mounted) {
                              ScaffoldMessenger.of(context).showSnackBar(
                                SnackBar(
                                  content: Text(
                                    t(
                                      'Sign-in could not be completed. '
                                          'Nothing was verified.',
                                      'সাইন ইন সম্পন্ন করা যায়নি। '
                                          'কিছু যাচাই হয়নি।',
                                    ),
                                  ),
                                ),
                              );
                            }
                            return;
                          }
                          if (context.mounted && !r.ok) {
                            ScaffoldMessenger.of(context).showSnackBar(
                              SnackBar(
                                content: Text(
                                  r.displayFor(
                                    bangla:
                                        context.appLanguage.usesBanglaChrome,
                                  ),
                                ),
                              ),
                            );
                          }
                        }
                      : null,
                  child: Text(t('Continue', 'চালিয়ে যান')),
                ),
              ),
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.fingerprint),
                title: Text(t('Passkey', 'পাসকি')),
                subtitle: Text(
                  widget.flags.effectivePasskeys
                      ? t(
                          'Prototype — not verified, no credential is used',
                          'প্রোটোটাইপ — যাচাইকৃত নয়, কোনো পরিচয়পত্র '
                              'ব্যবহার হয় না',
                        )
                      : t(
                          'Prototype (feature-flagged off) — not verified',
                          'প্রোটোটাইপ (ফিচার-ফ্ল্যাগ বন্ধ) — যাচাইকৃত নয়',
                        ),
                ),
                trailing: OutlinedButton(
                  onPressed: () async {
                    final AuthResult r;
                    try {
                      r = await widget.passkey.signIn();
                    } catch (_) {
                      if (context.mounted) {
                        ScaffoldMessenger.of(context).showSnackBar(
                          SnackBar(
                            content: Text(
                              t(
                                'Passkey could not be completed. '
                                    'No credential was used.',
                                'পাসকি সম্পন্ন করা যায়নি। কোনো '
                                    'পরিচয়পত্র ব্যবহার হয়নি।',
                              ),
                            ),
                          ),
                        );
                      }
                      return;
                    }
                    if (context.mounted) {
                      ScaffoldMessenger.of(context).showSnackBar(
                        SnackBar(
                          content: Text(
                            r.displayFor(
                              bangla: context.appLanguage.usesBanglaChrome,
                            ),
                          ),
                        ),
                      );
                    }
                  },
                  child: Text(t('Try', 'চেষ্টা করুন')),
                ),
              ),
            ],
          ),
          if (widget.backendAuth != null)
            _section(
              t('Server sessions and devices', 'সার্ভার সেশন ও ডিভাইস'),
              [BackendSessionsPanel(controller: widget.backendAuth!)],
            ),
          _section(t('Sessions and devices', 'সেশন ও ডিভাইস'), [
            Text(
              sessionCapCopyFor(bangla: bangla),
              style: const TextStyle(fontSize: 12.5),
            ),
            if (_sessions.sessions.isEmpty)
              Text(
                t(
                  'No active sessions on this account.',
                  'এই অ্যাকাউন্টে সক্রিয় সেশন নেই।',
                ),
              ),
            for (final s in _sessions.sessions)
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: Icon(
                  s.current ? Icons.phone_android : Icons.devices_outlined,
                ),
                title: Text(s.deviceName),
                subtitle: Text(
                  bangla
                      ? '${s.platform} · ${bnDigits(_when(s.createdAt))} থেকে · '
                            'শেষ সক্রিয় ${bnDigits(_when(s.lastActiveAt))}'
                            '${s.current ? ' · এই ডিভাইস' : ''}'
                            '${s.trusted ? ' · বিশ্বস্ত' : ''}'
                      : '${s.platform} · since ${_when(s.createdAt)} · '
                            'last active ${_when(s.lastActiveAt)}'
                            '${s.current ? ' · This device' : ''}'
                            '${s.trusted ? ' · Trusted' : ''}',
                ),
                trailing: TextButton(
                  onPressed: () => _sessions.revokeSession(s.id),
                  child: Text(t('Revoke', 'বাতিল করুন')),
                ),
              ),
            if (_sessions.sessions.length > 1)
              OutlinedButton(
                onPressed: _sessions.revokeOtherSessions,
                child: Text(
                  t('Revoke all other sessions', 'অন্য সব সেশন বাতিল করুন'),
                ),
              ),
          ]),
          _section(
            t(
              'Add a device (signed approval)',
              'ডিভাইস যোগ করুন (স্বাক্ষরিত অনুমোদন)',
            ),
            [
              Text(
                t(
                  'Enrollment lab (synthetic). The new device shows only '
                      'an opaque request code; a trusted device must compare '
                      'fingerprints and explicitly approve within 5 minutes.',
                  'এনরোলমেন্ট ল্যাব (কৃত্রিম)। নতুন ডিভাইস শুধু একটি '
                      'অস্বচ্ছ অনুরোধ কোড দেখায়; বিশ্বস্ত ডিভাইসকে '
                      'ফিঙ্গারপ্রিন্ট মিলিয়ে ৫ মিনিটের মধ্যে স্পষ্টভাবে '
                      'অনুমোদন করতে হবে।',
                ),
                style: const TextStyle(fontSize: 12.5),
              ),
              const SizedBox(height: 10),
              FilledButton.icon(
                onPressed: widget.flags.effectiveDeviceApprovalLab
                    ? () async {
                        await _enrollment.startNewDevice(sample: 'rahim');
                        _reviewCode.text = _enrollment.requestId ?? '';
                      }
                    : null,
                icon: const Icon(Icons.add_to_home_screen_outlined),
                label: Text(
                  t(
                    'Start enrollment (synthetic lab)',
                    'এনরোলমেন্ট শুরু করুন (কৃত্রিম ল্যাব)',
                  ),
                ),
              ),
              if (!widget.flags.effectiveDeviceApprovalLab) ...[
                const SizedBox(height: 6),
                Text(
                  t(
                    'Device approval lab is feature-flagged off in '
                        'this build — enrollment cannot start here.',
                    'এই বিল্ডে ডিভাইস অনুমোদন ল্যাব ফিচার-ফ্ল্যাগে বন্ধ — '
                        'এখানে এনরোলমেন্ট শুরু করা যাবে না।',
                  ),
                  style: const TextStyle(fontSize: 12.5),
                ),
              ],
              if (_enrollment.requestId != null) ...[
                const SizedBox(height: 14),
                Center(child: QrPlaceholder(code: _enrollment.requestId!)),
                const SizedBox(height: 8),
                Center(
                  child: Text(
                    t(
                      'QR placeholder — scanner pending. '
                          'Manual code (opaque id only):',
                      'QR প্লেসহোল্ডার — স্ক্যানার এখনো আসেনি। '
                          'হাতে লেখার কোড (শুধু অস্বচ্ছ আইডি):',
                    ),
                    style: const TextStyle(fontSize: 12),
                  ),
                ),
                Center(
                  child: SelectableText(
                    _enrollment.requestId!,
                    style: const TextStyle(fontWeight: FontWeight.w800),
                  ),
                ),
                const SizedBox(height: 8),
                Text(
                  t(
                    'New-device fingerprint: '
                        '${_enrollment.newDeviceFingerprint}',
                    'নতুন ডিভাইসের ফিঙ্গারপ্রিন্ট: '
                        '${_enrollment.newDeviceFingerprint}',
                  ),
                ),
                Text(
                  t(
                    'Status: ${_enrollment.statusLabelFor()}',
                    'অবস্থা: ${_enrollment.statusLabelFor(bangla: true)}',
                  ),
                ),
                const SizedBox(height: 8),
                OutlinedButton(
                  onPressed: _enrollment.claim,
                  child: Text(
                    t(
                      'Claim approved enrollment',
                      'অনুমোদিত এনরোলমেন্ট দাবি করুন',
                    ),
                  ),
                ),
              ],
              const Divider(height: 28),
              Text(
                t(
                  'Review a device request (trusted device)',
                  'ডিভাইসের অনুরোধ পর্যালোচনা করুন (বিশ্বস্ত ডিভাইস)',
                ),
                style: const TextStyle(fontWeight: FontWeight.w700),
              ),
              const SizedBox(height: 8),
              TextField(
                controller: _reviewCode,
                decoration: InputDecoration(
                  labelText: t('Enrollment code', 'এনরোলমেন্ট কোড'),
                  hintText: 'enr_…',
                ),
              ),
              const SizedBox(height: 8),
              OutlinedButton(
                onPressed: () {
                  final transport = _enrollment.transport;
                  final spki = transport is FakeEnrollmentTransport
                      ? transport.candidateSpkiFor(_reviewCode.text.trim())
                      : _enrollment.candidateSpki;
                  if (spki == null) {
                    ScaffoldMessenger.of(context).showSnackBar(
                      SnackBar(
                        content: Text(
                          t(
                            'Unknown code in this synthetic lab. '
                                'Start enrollment first.',
                            'এই কৃত্রিম ল্যাবে অজানা কোড। '
                                'আগে এনরোলমেন্ট শুরু করুন।',
                          ),
                        ),
                      ),
                    );
                    return;
                  }
                  _fingerprintsCompared = false;
                  _enrollment.reviewRequest(_reviewCode.text.trim(), spki);
                },
                child: Text(t('Review request', 'অনুরোধ পর্যালোচনা করুন')),
              ),
              if (_enrollment.reviewState != null) ...[
                const SizedBox(height: 12),
                Text(
                  t(
                    'Candidate fingerprint: '
                        '${_enrollment.reviewState!.fingerprint}',
                    'প্রার্থী ফিঙ্গারপ্রিন্ট: '
                        '${_enrollment.reviewState!.fingerprint}',
                  ),
                  style: const TextStyle(fontWeight: FontWeight.w800),
                ),
                Text(
                  t(
                    'Compare this with the fingerprint shown on the new '
                        'device. If they differ, deny — do not approve.',
                    'নতুন ডিভাইসে দেখানো ফিঙ্গারপ্রিন্টের সঙ্গে এটি মেলান। '
                        'আলাদা হলে প্রত্যাখ্যান করুন — অনুমোদন করবেন না।',
                  ),
                ),
                CheckboxListTile(
                  contentPadding: EdgeInsets.zero,
                  value: _fingerprintsCompared,
                  onChanged: (v) =>
                      setState(() => _fingerprintsCompared = v ?? false),
                  title: Text(
                    t(
                      'Fingerprints match on both devices',
                      'দুই ডিভাইসেই ফিঙ্গারপ্রিন্ট মিলেছে',
                    ),
                  ),
                ),
                Wrap(
                  spacing: 10,
                  runSpacing: 8,
                  children: [
                    FilledButton(
                      onPressed: _fingerprintsCompared
                          ? () => _enrollment.decide(true)
                          : null,
                      child: Text(t('Approve device', 'ডিভাইস অনুমোদন করুন')),
                    ),
                    OutlinedButton(
                      onPressed: () => _enrollment.decide(false),
                      child: Text(t('Deny', 'প্রত্যাখ্যান করুন')),
                    ),
                  ],
                ),
              ],
              if (_enrollment.errorCode != null) ...[
                const SizedBox(height: 10),
                Text(
                  _enrollment.errorFor(bangla: bangla)!,
                  style: TextStyle(
                    color: Theme.of(context).colorScheme.error,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ],
            ],
          ),
          _section(t('Recovery', 'রিকভারি'), [
            Text(
              widget.flags.effectiveRecovery
                  ? t(
                      'Recovery prototype — a well-formed code alone '
                          'never restores an account.',
                      'রিকভারি প্রোটোটাইপ — শুধু সঠিক আকারের কোডেই '
                          'অ্যাকাউন্ট ফেরত আসে না।',
                    )
                  : t(
                      'Recovery is feature-flagged off pending a '
                          'reviewed recovery policy. It must not bypass '
                          'device approval.',
                      'পর্যালোচিত রিকভারি নীতির অপেক্ষায় রিকভারি '
                          'ফিচার-ফ্ল্যাগে বন্ধ। এটি ডিভাইস অনুমোদন '
                          'এড়াতে পারবে না।',
                    ),
              style: const TextStyle(fontSize: 12.5),
            ),
            const SizedBox(height: 8),
            TextField(
              controller: _recoveryCode,
              decoration: InputDecoration(
                labelText: t('Recovery code', 'রিকভারি কোড'),
                hintText: 'XXXX-XXXX-XXXX-XXXX',
              ),
            ),
            const SizedBox(height: 8),
            OutlinedButton(
              onPressed: () => setState(() {
                _recoveryOutcome =
                    RecoveryCodeValidation.isWellFormed(_recoveryCode.text)
                    ? 'valid_disabled'
                    : 'invalid_format';
              }),
              child: Text(t('Check recovery code', 'রিকভারি কোড যাচাই করুন')),
            ),
            if (_recoveryOutcome != null) ...[
              const SizedBox(height: 8),
              Text(
                _recoveryOutcome == 'valid_disabled'
                    ? t(
                        'Code format is valid. Recovery is not enabled '
                            'in this build — no account was restored.',
                        'কোডের আকার ঠিক আছে। এই বিল্ডে রিকভারি চালু '
                            'নেই — কোনো অ্যাকাউন্ট ফেরত আনা হয়নি।',
                      )
                    : RecoveryCodeValidation.validate(
                        _recoveryCode.text,
                        bangla: bangla,
                      )!,
              ),
            ],
          ]),
          _section(t('Accounts', 'অ্যাকাউন্ট'), [
            Wrap(
              spacing: 8,
              children: [
                for (final id in _sessions.accountIds)
                  ChoiceChip(
                    label: Text(id),
                    selected:
                        _sessions.accountId == id && !revoked && !signedOut,
                    onSelected: (_) {
                      // MA45: enrollment/recovery state for the
                      // outgoing account is not retained.
                      _enrollment.clear();
                      _recoveryCode.clear();
                      _recoveryOutcome = null;
                      _reviewCode.clear();
                      _fingerprintsCompared = false;
                      _sessions.switchAccount(id);
                    },
                  ),
              ],
            ),
            const SizedBox(height: 6),
            Text(
              t(
                'Switching accounts purges the previous account\'s '
                    'local sessions, devices, drafts and stored data '
                    'from this device. Signing out purges all accounts.',
                'অ্যাকাউন্ট বদলালে আগের অ্যাকাউন্টের লোকাল সেশন, '
                    'ডিভাইস, খসড়া ও সংরক্ষিত ডেটা এই ডিভাইস থেকে মুছে '
                    'যায়। সাইন আউট করলে সব অ্যাকাউন্ট মুছে যায়।',
              ),
              style: const TextStyle(fontSize: 12.5),
            ),
            const SizedBox(height: 12),
            OutlinedButton.icon(
              onPressed: () async {
                if (await confirmLogout(context)) {
                  // MA45: clear enrollment/recovery state too.
                  _enrollment.clear();
                  _recoveryCode.clear();
                  _recoveryOutcome = null;
                  _reviewCode.clear();
                  _fingerprintsCompared = false;
                  _sessions.logout();
                  widget.onSignedOut?.call();
                }
              },
              icon: const Icon(Icons.logout),
              label: Text(t('Log out', 'লগ আউট')),
            ),
          ]),
        ],
      );
    },
  );
}
