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
    bool deviceApprovalLab = false,
  }) => AccountFlags(
    deviceApprovalLab: deviceApprovalLab,
    environment: config.environment,
  );

  bool get effectiveDeviceApprovalLab =>
      prototypeEnabled(environment, deviceApprovalLab);
}

enum IdentityKind { mockPreview, localPreview, verifiedProvider }

String identityLabel(IdentityKind kind) => switch (kind) {
  IdentityKind.mockPreview => 'Preview sign-in — not verified identity',
  IdentityKind.localPreview => 'Local preview — no account, not verified',
  IdentityKind.verifiedProvider => 'Verified provider sign-in',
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
    AuthError.cancelled,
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
    AuthError.cancelled,
    'Passkey prototype — not verified. No credential was used.',
  );
}

/// Recovery-code entry validation (format only; a code being
/// well-formed never proves account ownership).
abstract final class RecoveryCodeValidation {
  static final _pattern = RegExp(
    r'^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$',
  );
  static String? validate(String v) => _pattern.hasMatch(v.trim())
      ? null
      : 'Enter the 16-character recovery code as XXXX-XXXX-XXXX-XXXX';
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

  static const _sensitiveKeys = {
    'token',
    'access',
    'claimchallenge',
    'claim_challenge',
    'challenge',
    'spki',
    'handle',
    'callback',
    'signature',
    'secret',
    'password',
  };
  static final _codePattern = RegExp(r'^[A-Za-z0-9_-]{6,64}$');

  /// Parse `https://adda.app/invite/<code>`,
  /// `https://adda.app/enroll/<opaque-id>` (optional `?exp=<epoch
  /// seconds>`) and the `adda://` equivalents. The production
  /// host is a placeholder until the owner registers the domain
  /// and `assetlinks.json` (see MA03_INTEGRATION.md).
  static AddaDeepLink parse(String raw) {
    AddaDeepLink bad(String e) =>
        AddaDeepLink._(DeepLinkKind.unknown, null, null, e);
    final uri = Uri.tryParse(raw.trim());
    if (uri == null || uri.scheme.isEmpty) return bad('Malformed link');
    final isHttps = uri.scheme == 'https' && uri.host == 'adda.app';
    final isScheme = uri.scheme == 'adda';
    if (!isHttps && !isScheme) return bad('Unrecognised link host');
    for (final k in uri.queryParameters.keys) {
      if (_sensitiveKeys.contains(k.toLowerCase())) {
        return bad('Link carries sensitive data and was rejected');
      }
    }
    final segments = [
      if (isScheme && uri.host.isNotEmpty) uri.host,
      ...uri.pathSegments.where((s) => s.isNotEmpty),
    ];
    if (segments.length != 2) return bad('Malformed link path');
    final kind = switch (segments[0]) {
      'invite' => DeepLinkKind.invite,
      'enroll' => DeepLinkKind.enrollment,
      _ => DeepLinkKind.unknown,
    };
    if (kind == DeepLinkKind.unknown) return bad('Unknown link type');
    final code = segments[1];
    if (!_codePattern.hasMatch(code)) return bad('Malformed code in link');
    DateTime? expires;
    final exp = uri.queryParameters['exp'];
    if (exp != null) {
      final secs = int.tryParse(exp);
      if (secs == null) return bad('Malformed expiry in link');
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
  final hex = cleaned.length >= 32
      ? cleaned.substring(0, 32).toUpperCase()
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
  Future<String> signChallenge(String challengeUtf8) async => base64Url
      .encode(_expand('sign:$seed:$challengeUtf8', 64))
      .replaceAll('=', '');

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
  PlatformChannelDeviceProofProvider([
    this._channel = const MethodChannel('adda/device_proof'),
  ]);
  @override
  String get label => 'Android Keystore device proof';
  @override
  bool get isHardwareBacked => _hardwareBacked;
  @override
  Future<String> publicKeySpki() async {
    try {
      final r = await _channel.invokeMapMethod<String, dynamic>('generateKey');
      final spki = r?['spki'];
      if (spki is! String || spki.isEmpty) {
        throw const DeviceProofUnavailable('No SPKI returned by platform');
      }
      _hardwareBacked = r?['hardwareBacked'] == true;
      return spki;
    } on MissingPluginException {
      throw const DeviceProofUnavailable(
        'Android Keystore proof is not implemented in this build',
      );
    }
  }

  @override
  Future<String> signChallenge(String challengeUtf8) async {
    try {
      final r = await _channel.invokeMapMethod<String, dynamic>('sign', {
        'challenge': challengeUtf8,
      });
      final sig = r?['signature'];
      if (sig is! String || sig.isEmpty) {
        throw const DeviceProofUnavailable('No signature returned');
      }
      return sig;
    } on MissingPluginException {
      throw const DeviceProofUnavailable(
        'Android Keystore proof is not implemented in this build',
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Signed second-device approval (ADDA_DEVICE_APPROVAL.md)
// ---------------------------------------------------------------------------

class EnrollmentException implements Exception {
  final String code;
  const EnrollmentException(this.code);
  String get display => switch (code) {
    'expired' => 'This enrollment request expired. Start again.',
    'denied' => 'The trusted device denied this request.',
    'replayed' => 'This request was already used. Start a new ceremony.',
    'wrong_account' => 'That request belongs to a different account.',
    'bad_signature' => 'Signature check failed. Request rejected.',
    'spki_mismatch' => 'Device key does not match the request.',
    'not_approved' => 'Not approved yet by a trusted device.',
    'unknown_request' => 'Unknown or already-finished request.',
    _ => 'Enrollment failed ($code).',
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
    if (!await verify(approverSpki, challenge, signature)) {
      throw const EnrollmentException('bad_signature');
    }
    r.reviewHandle = null; // single-use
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
    if (!await verify(r.spki, r.claimChallenge, signature)) {
      throw const EnrollmentException('bad_signature');
    }
    r.status = 'claimed'; // exactly once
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
  String? error;
  String status = 'idle'; // idle|pending|approved|denied|claimed|error
  Map<String, String>? claimedSession;

  EnrollmentController({
    required this.transport,
    required this.newDeviceProof,
    required this.trustedProof,
    required this.trustedAccess,
  });

  String? get requestId => request?.id;
  String get newDeviceFingerprint =>
      candidateSpki == null ? '' : formatFingerprint(candidateSpki!);

  /// MA45: drop all enrollment ceremony state (request,
  /// review, candidate key, claimed session). Called on
  /// logout / account switch / revocation so no enrollment
  /// material for the previous account is retained.
  void clear() {
    request = null;
    reviewState = null;
    candidateSpki = null;
    error = null;
    status = 'idle';
    claimedSession = null;
    notifyListeners();
  }

  Future<void> startNewDevice({String? sample}) async {
    error = null;
    try {
      final spki = await newDeviceProof.publicKeySpki();
      candidateSpki = spki;
      final begin = await transport.begin(spki, sample: sample);
      // Simulated verified-OIDC redirect returns the callback;
      // the real flow opens begin.url in the external browser.
      final callback = Uri.parse(begin.url).queryParameters['callback']!;
      final signature = await newDeviceProof.signChallenge(begin.challenge);
      request = await transport.requestApproval(
        begin.handle,
        callback,
        signature,
      );
      status = 'pending';
    } on EnrollmentException catch (e) {
      error = e.display;
      status = 'error';
    }
    notifyListeners();
  }

  Future<void> reviewRequest(String id, String spki) async {
    error = null;
    try {
      reviewState = await transport.review(trustedAccess, id, spki);
      candidateSpki = spki;
      status = 'pending';
    } on EnrollmentException catch (e) {
      error = e.display;
      status = 'error';
    }
    notifyListeners();
  }

  Future<void> decide(bool approve) async {
    final review = reviewState;
    final id = requestId;
    if (review == null || id == null) return;
    error = null;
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
      status = approve ? 'approved' : 'denied';
      reviewState = null;
    } on EnrollmentException catch (e) {
      error = e.display;
      status = 'error';
    }
    notifyListeners();
  }

  Future<void> claim() async {
    final req = request;
    if (req == null) return;
    error = null;
    try {
      final signature = await newDeviceProof.signChallenge(req.claimChallenge);
      claimedSession = await transport.claim(req.id, signature);
      status = 'claimed';
    } on EnrollmentException catch (e) {
      error = e.display;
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

  /// MA04: durable local-data wipe for this account (logout /
  /// revocation). Wired to AccountLocalStore.wipeAccount so the
  /// stored namespace is removed, not just in-memory state.
  final Future<void> Function(String accountId)? onWipeLocalData;

  SessionController({
    required Map<String, List<DeviceSession>> seed,
    required String accountId,
    this.onSensitiveStateCleared,
    this.onWipeLocalData,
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
    _purgeAllAccounts();
    state = AccountSessionState.revoked;
    notifyListeners();
  }

  /// MA45: logout purges ALL accounts' sessions/devices,
  /// drafts and durable data. Nothing is retained for a
  /// later switch-back.
  void logout() {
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
              identityLabel(kind),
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
    label:
        'QR placeholder for enrollment code $code. '
        'Scanner pending; enter the code manually.',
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
  String? _recoveryMessage;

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
      return ListView(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 28),
        children: [
          IdentityBanner(kind: widget.identity),
          const SizedBox(height: 8),
          const Text(
            'Synthetic account data in this build. Device approval '
            'runs against the labelled enrollment lab contract; '
            'no real identity provider is configured.',
            style: TextStyle(fontSize: 12.5),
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
                    ? 'Session revoked — you are signed out on this '
                          'device. Local data for all accounts was purged.'
                    : 'Signed out. Local data for all accounts was purged.',
                style: const TextStyle(fontWeight: FontWeight.w700),
              ),
            ),
            const SizedBox(height: 10),
            FilledButton(
              onPressed: () => _sessions.switchAccount(_sessions.accountId),
              child: const Text('Sign in again (preview)'),
            ),
          ],
          const SizedBox(height: 20),
          _section('Verified sign-in', [
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: const Icon(Icons.verified_user_outlined),
              title: Text(widget.verifiedProvider.providerName),
              subtitle: Text(
                widget.flags.verifiedProvider &&
                        widget.verifiedProvider.isConfigured
                    ? 'Configured'
                    : 'Not configured in this build — '
                          'no verified sign-in yet',
              ),
              trailing: FilledButton(
                onPressed:
                    widget.flags.verifiedProvider &&
                        widget.verifiedProvider.isConfigured
                    ? () async {
                        final r = await widget.verifiedProvider.signIn();
                        if (context.mounted && !r.ok) {
                          ScaffoldMessenger.of(
                            context,
                          ).showSnackBar(SnackBar(content: Text(r.display)));
                        }
                      }
                    : null,
                child: const Text('Continue'),
              ),
            ),
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: const Icon(Icons.fingerprint),
              title: const Text('Passkey'),
              subtitle: Text(
                widget.flags.passkeys
                    ? 'Prototype — not verified, no credential is used'
                    : 'Prototype (feature-flagged off) — not verified',
              ),
              trailing: OutlinedButton(
                onPressed: () async {
                  final r = await widget.passkey.signIn();
                  if (context.mounted) {
                    ScaffoldMessenger.of(
                      context,
                    ).showSnackBar(SnackBar(content: Text(r.display)));
                  }
                },
                child: const Text('Try'),
              ),
            ),
          ]),
          if (widget.backendAuth != null)
            _section('Server sessions and devices', [
              BackendSessionsPanel(controller: widget.backendAuth!),
            ]),
          _section('Sessions and devices', [
            if (_sessions.sessions.isEmpty)
              const Text('No active sessions on this account.'),
            for (final s in _sessions.sessions)
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: Icon(
                  s.current ? Icons.phone_android : Icons.devices_outlined,
                ),
                title: Text(s.deviceName),
                subtitle: Text(
                  '${s.platform} · since ${_when(s.createdAt)} · '
                  'last active ${_when(s.lastActiveAt)}'
                  '${s.current ? ' · This device' : ''}'
                  '${s.trusted ? ' · Trusted' : ''}',
                ),
                trailing: TextButton(
                  onPressed: () => _sessions.revokeSession(s.id),
                  child: const Text('Revoke'),
                ),
              ),
            if (_sessions.sessions.length > 1)
              OutlinedButton(
                onPressed: _sessions.revokeOtherSessions,
                child: const Text('Revoke all other sessions'),
              ),
          ]),
          _section('Add a device (signed approval)', [
            const Text(
              'Enrollment lab (synthetic). The new device shows only '
              'an opaque request code; a trusted device must compare '
              'fingerprints and explicitly approve within 5 minutes.',
              style: TextStyle(fontSize: 12.5),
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
              label: const Text('Start enrollment (synthetic lab)'),
            ),
            if (_enrollment.requestId != null) ...[
              const SizedBox(height: 14),
              Center(child: QrPlaceholder(code: _enrollment.requestId!)),
              const SizedBox(height: 8),
              const Center(
                child: Text(
                  'QR placeholder — scanner pending. '
                  'Manual code (opaque id only):',
                  style: TextStyle(fontSize: 12),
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
                'New-device fingerprint: '
                '${_enrollment.newDeviceFingerprint}',
              ),
              Text('Status: ${_enrollment.status}'),
              const SizedBox(height: 8),
              OutlinedButton(
                onPressed: _enrollment.claim,
                child: const Text('Claim approved enrollment'),
              ),
            ],
            const Divider(height: 28),
            const Text(
              'Review a device request (trusted device)',
              style: TextStyle(fontWeight: FontWeight.w700),
            ),
            const SizedBox(height: 8),
            TextField(
              controller: _reviewCode,
              decoration: const InputDecoration(
                labelText: 'Enrollment code',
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
                    const SnackBar(
                      content: Text(
                        'Unknown code in this synthetic lab. '
                        'Start enrollment first.',
                      ),
                    ),
                  );
                  return;
                }
                _fingerprintsCompared = false;
                _enrollment.reviewRequest(_reviewCode.text.trim(), spki);
              },
              child: const Text('Review request'),
            ),
            if (_enrollment.reviewState != null) ...[
              const SizedBox(height: 12),
              Text(
                'Candidate fingerprint: '
                '${_enrollment.reviewState!.fingerprint}',
                style: const TextStyle(fontWeight: FontWeight.w800),
              ),
              const Text(
                'Compare this with the fingerprint shown on the new '
                'device. If they differ, deny — do not approve.',
              ),
              CheckboxListTile(
                contentPadding: EdgeInsets.zero,
                value: _fingerprintsCompared,
                onChanged: (v) =>
                    setState(() => _fingerprintsCompared = v ?? false),
                title: const Text('Fingerprints match on both devices'),
              ),
              Row(
                children: [
                  FilledButton(
                    onPressed: _fingerprintsCompared
                        ? () => _enrollment.decide(true)
                        : null,
                    child: const Text('Approve device'),
                  ),
                  const SizedBox(width: 10),
                  OutlinedButton(
                    onPressed: () => _enrollment.decide(false),
                    child: const Text('Deny'),
                  ),
                ],
              ),
            ],
            if (_enrollment.error != null) ...[
              const SizedBox(height: 10),
              Text(
                _enrollment.error!,
                style: TextStyle(
                  color: Theme.of(context).colorScheme.error,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ],
          ]),
          _section('Recovery', [
            Text(
              widget.flags.recovery
                  ? 'Recovery prototype — a well-formed code alone '
                        'never restores an account.'
                  : 'Recovery is feature-flagged off pending a '
                        'reviewed recovery policy. It must not bypass '
                        'device approval.',
              style: const TextStyle(fontSize: 12.5),
            ),
            const SizedBox(height: 8),
            TextField(
              controller: _recoveryCode,
              decoration: const InputDecoration(
                labelText: 'Recovery code',
                hintText: 'XXXX-XXXX-XXXX-XXXX',
              ),
            ),
            const SizedBox(height: 8),
            OutlinedButton(
              onPressed: () => setState(() {
                _recoveryMessage =
                    RecoveryCodeValidation.validate(_recoveryCode.text) ??
                    'Code format is valid. Recovery is not enabled '
                        'in this build — no account was restored.';
              }),
              child: const Text('Check recovery code'),
            ),
            if (_recoveryMessage != null) ...[
              const SizedBox(height: 8),
              Text(_recoveryMessage!),
            ],
          ]),
          _section('Accounts', [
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
                      _recoveryMessage = null;
                      _reviewCode.clear();
                      _fingerprintsCompared = false;
                      _sessions.switchAccount(id);
                    },
                  ),
              ],
            ),
            const SizedBox(height: 6),
            const Text(
              'Switching accounts purges the previous account\'s '
              'local sessions, devices, drafts and stored data '
              'from this device. Signing out purges all accounts.',
              style: TextStyle(fontSize: 12.5),
            ),
            const SizedBox(height: 12),
            OutlinedButton.icon(
              onPressed: () async {
                if (await confirmLogout(context)) {
                  // MA45: clear enrollment/recovery state too.
                  _enrollment.clear();
                  _recoveryCode.clear();
                  _recoveryMessage = null;
                  _reviewCode.clear();
                  _fingerprintsCompared = false;
                  _sessions.logout();
                  widget.onSignedOut?.call();
                }
              },
              icon: const Icon(Icons.logout),
              label: const Text('Log out'),
            ),
          ]),
        ],
      );
    },
  );
}
