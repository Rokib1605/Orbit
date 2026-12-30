import 'dart:convert';

/// MA95 — Zitadel/OIDC gated prep (pure validation only).
///
/// This module performs NO network access, holds NO
/// credentials or client secret (public native client +
/// PKCE only), opens NO browser and performs NO sign-in.
/// It validates the *shape* of a future Zitadel/OIDC
/// configuration fail-closed, and its gateway reports
/// `providerNotConfigured` / `isConfigured == false` even
/// for a perfectly valid config, until a native browser
/// (Custom Tab / ASWebAuthenticationSession) flow AND
/// backend ID-token verification exist and are reviewed.
/// Flags stay off; a valid config is never presented as a
/// working verified sign-in.

/// One configuration problem. Labels are honest in EN/BN and
/// never echo the offending value.
enum IdpConfigIssue {
  issuerMalformed,
  issuerNotHttps,
  issuerHostMissing,
  issuerHasUserinfo,
  issuerHasQueryOrFragment,
  clientIdInvalid,
  redirectMalformed,
  redirectNotHttpsAppLink,
  scopesInvalid,
  scopeNotAllowed,
  pkceMethodNotS256,
  responseTypeNotCode,
}

extension IdpConfigIssueLabel on IdpConfigIssue {
  String label({bool bangla = false}) => switch (this) {
    IdpConfigIssue.issuerMalformed =>
      bangla ? 'প্রদানকারীর ঠিকানা সঠিক নয়' : 'Issuer address is malformed',
    IdpConfigIssue.issuerNotHttps =>
      bangla
          ? 'প্রদানকারীর ঠিকানা https হতে হবে'
          : 'Issuer address must use https',
    IdpConfigIssue.issuerHostMissing =>
      bangla ? 'প্রদানকারীর ঠিকানায় হোস্ট নেই' : 'Issuer address has no host',
    IdpConfigIssue.issuerHasUserinfo =>
      bangla
          ? 'প্রদানকারীর ঠিকানায় ব্যবহারকারীর তথ্য থাকতে পারবে না'
          : 'Issuer address must not contain user info',
    IdpConfigIssue.issuerHasQueryOrFragment =>
      bangla
          ? 'প্রদানকারীর ঠিকানায় কুয়েরি বা ফ্র্যাগমেন্ট থাকতে পারবে না'
          : 'Issuer address must not contain a query or fragment',
    IdpConfigIssue.clientIdInvalid =>
      bangla ? 'ক্লায়েন্ট আইডি সঠিক নয়' : 'Client ID shape is invalid',
    IdpConfigIssue.redirectMalformed =>
      bangla ? 'ফেরত আসার ঠিকানা সঠিক নয়' : 'Redirect address is malformed',
    IdpConfigIssue.redirectNotHttpsAppLink =>
      bangla
          ? 'ফেরত আসার ঠিকানা https অ্যাপ লিংক হতে হবে'
          : 'Redirect must be an https app link',
    IdpConfigIssue.scopesInvalid =>
      bangla ? 'অনুমতির তালিকা সঠিক নয়' : 'Scope list is invalid',
    IdpConfigIssue.scopeNotAllowed =>
      bangla ? 'এই অনুমতি অনুমোদিত নয়' : 'A requested scope is not allowed',
    IdpConfigIssue.pkceMethodNotS256 =>
      bangla ? 'PKCE পদ্ধতি S256 হতে হবে' : 'PKCE method must be S256',
    IdpConfigIssue.responseTypeNotCode =>
      bangla
          ? 'শুধু authorization code প্রবাহ অনুমোদিত'
          : 'Only the authorization code flow is allowed',
  };
}

/// Future Zitadel/OIDC public-client configuration. There is
/// deliberately no client-secret field: a native public
/// client must use PKCE S256, never an embedded secret.
class ZitadelOidcConfig {
  final String issuer;
  final String clientId;
  final String redirectUri;
  final List<String> _scopes;

  /// MA114: unmodifiable view; scopes cannot be widened
  /// after validation by mutating the returned list.
  /// (Const constructor kept; pass a const list.)
  List<String> get scopes => List.unmodifiable(_scopes);
  final String codeChallengeMethod;
  final String responseType;

  const ZitadelOidcConfig({
    required this.issuer,
    required this.clientId,
    required this.redirectUri,
    List<String> scopes = const ['openid', 'profile', 'email'],
    this.codeChallengeMethod = 'S256',
    this.responseType = 'code',
  }) : _scopes = scopes;

  IdpConfigValidation validate() => validateZitadelOidcConfig(this);

  /// Client id is redacted: config objects end up in logs and
  /// diagnostics, and identifiers do not belong there.
  @override
  String toString() =>
      'ZitadelOidcConfig(issuer: $issuer, clientId: <redacted>, '
      'redirectUri: $redirectUri, scopes: $scopes, '
      'codeChallengeMethod: $codeChallengeMethod, '
      'responseType: $responseType)';
}

class IdpConfigValidation {
  final List<IdpConfigIssue> _issues;

  /// MA114: unmodifiable view — issues cannot be cleared
  /// to make an invalid config read valid.
  List<IdpConfigIssue> get issues => List.unmodifiable(_issues);
  const IdpConfigValidation(this._issues);
  bool get isValid => issues.isEmpty;
}

const _allowedScopes = {'openid', 'profile', 'email'};

bool _hasControlOrSpace(String v) =>
    v.runes.any((r) => r <= 0x20 || r == 0x7f || (r >= 0x80 && r <= 0x9f));

bool _hostOk(String host) {
  if (host.isEmpty || host.length > 253) return false;
  if (host.startsWith('.') || host.endsWith('.')) return false;
  // DNS labels (punycode allowed); no underscores, no bare
  // IP/localhost issuer for a production identity provider.
  if (host == 'localhost' || host.endsWith('.localhost')) return false;
  if (RegExp(r'^\d+\.\d+\.\d+\.\d+$').hasMatch(host)) return false;
  return host
      .split('.')
      .every(
        (label) =>
            label.isNotEmpty &&
            label.length <= 63 &&
            RegExp(r'^[a-z0-9]([a-z0-9-]*[a-z0-9])?$').hasMatch(label),
      );
}

/// Raw authority host as written (Uri lowercases [Uri.host],
/// hiding a non-canonical uppercase host).
String _rawHost(String url) {
  final afterScheme = url.substring(url.indexOf('://') + 3);
  final authority = afterScheme.split(RegExp(r'[/?#]')).first;
  final hostPort = authority.split('@').last;
  return hostPort.split(':').first;
}

bool _pathOk(String path, {required bool requireNonRoot}) {
  if (path.contains('\\') || path.toLowerCase().contains('%2f')) return false;
  if (requireNonRoot && (path.isEmpty || path == '/')) return false;
  return !path.split('/').contains('..');
}

/// Fail-closed shape validation. Every problem found is
/// reported; nothing is repaired, defaulted or upgraded.
IdpConfigValidation validateZitadelOidcConfig(ZitadelOidcConfig config) {
  final issues = <IdpConfigIssue>[];
  void add(IdpConfigIssue issue) {
    if (!issues.contains(issue)) issues.add(issue);
  }

  // --- Issuer ---
  final issuer = config.issuer;
  if (issuer.isEmpty ||
      issuer.length > 2048 ||
      issuer.trim() != issuer ||
      _hasControlOrSpace(issuer) ||
      issuer.contains('\\')) {
    add(IdpConfigIssue.issuerMalformed);
  } else {
    final uri = Uri.tryParse(issuer);
    if (uri == null || !uri.hasScheme) {
      add(IdpConfigIssue.issuerMalformed);
    } else {
      if (uri.scheme != 'https' || !issuer.startsWith('https://')) {
        add(IdpConfigIssue.issuerNotHttps);
      }
      if (uri.host.isEmpty) {
        add(IdpConfigIssue.issuerHostMissing);
      } else if (!_hostOk(_rawHost(issuer))) {
        add(IdpConfigIssue.issuerMalformed);
      }
      if (uri.userInfo.isNotEmpty) add(IdpConfigIssue.issuerHasUserinfo);
      if (issuer.contains('?') ||
          issuer.contains('#') ||
          uri.hasQuery ||
          uri.hasFragment) {
        add(IdpConfigIssue.issuerHasQueryOrFragment);
      }
      if (uri.hasPort && (uri.port < 1 || uri.port > 65535)) {
        add(IdpConfigIssue.issuerMalformed);
      }
      if (!_pathOk(uri.path, requireNonRoot: false)) {
        add(IdpConfigIssue.issuerMalformed);
      }
    }
  }

  // --- Client id: bounded token shape, no secret material ---
  if (!RegExp(
    r'^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$',
  ).hasMatch(config.clientId)) {
    add(IdpConfigIssue.clientIdInvalid);
  }

  // --- Redirect: https app link with a real callback path ---
  final redirect = config.redirectUri;
  if (redirect.isEmpty ||
      redirect.length > 2048 ||
      redirect.trim() != redirect ||
      _hasControlOrSpace(redirect) ||
      redirect.contains('\\')) {
    add(IdpConfigIssue.redirectMalformed);
  } else {
    final uri = Uri.tryParse(redirect);
    if (uri == null || !uri.hasScheme) {
      add(IdpConfigIssue.redirectMalformed);
    } else if (uri.scheme != 'https' ||
        !redirect.startsWith('https://') ||
        uri.host.isEmpty ||
        !_hostOk(_rawHost(redirect)) ||
        uri.userInfo.isNotEmpty ||
        redirect.contains('?') ||
        redirect.contains('#') ||
        uri.hasQuery ||
        uri.hasFragment ||
        (uri.hasPort && uri.port != 443) ||
        !_pathOk(uri.path, requireNonRoot: true)) {
      // Custom schemes, http, query/fragment-bearing and
      // root-only redirects are not verified app links.
      add(IdpConfigIssue.redirectNotHttpsAppLink);
    }
  }

  // --- Scopes: allowlist only, openid required, no dupes ---
  final scopes = config.scopes;
  if (scopes.isEmpty ||
      scopes.length > _allowedScopes.length ||
      scopes.toSet().length != scopes.length ||
      !scopes.contains('openid')) {
    add(IdpConfigIssue.scopesInvalid);
  }
  if (scopes.any((s) => !_allowedScopes.contains(s))) {
    add(IdpConfigIssue.scopeNotAllowed);
  }

  // --- Flow: authorization code + PKCE S256, nothing else ---
  if (config.codeChallengeMethod != 'S256') {
    add(IdpConfigIssue.pkceMethodNotS256);
  }
  if (config.responseType != 'code') {
    add(IdpConfigIssue.responseTypeNotCode);
  }

  return IdpConfigValidation(List.unmodifiable(issues));
}

/// State/nonce shape: canonical base64url, 22-128 chars
/// (at least 128 bits), no padding. Shape only — generating
/// and binding these values belongs to the future native
/// browser + backend flow, not this prep module.
bool isValidIdpStateNonce(String value) {
  if (value.length < 22 || value.length > 128) return false;
  if (!RegExp(r'^[A-Za-z0-9_-]+$').hasMatch(value)) return false;
  if (value.length % 4 == 1) return false;
  try {
    final bytes = base64Url.decode(base64Url.normalize(value));
    return bytes.length >= 16 &&
        base64Url.encode(bytes).replaceAll('=', '') == value;
  } catch (_) {
    return false;
  }
}

/// A state/nonce value that never prints itself. [value] is
/// for the future flow's comparison/transport only and must
/// never be logged; [toString] is always redacted.
class IdpStateNonce {
  final String value;
  const IdpStateNonce._(this.value);

  static IdpStateNonce? tryParse(String value) =>
      isValidIdpStateNonce(value) ? IdpStateNonce._(value) : null;

  /// Length-checked, non-short-circuiting comparison for the
  /// returned state value. A malformed candidate never matches.
  bool matches(String candidate) {
    if (!isValidIdpStateNonce(candidate)) return false;
    if (candidate.length != value.length) return false;
    var diff = 0;
    for (var i = 0; i < value.length; i++) {
      diff |= value.codeUnitAt(i) ^ candidate.codeUnitAt(i);
    }
    return diff == 0;
  }

  @override
  String toString() => 'IdpStateNonce(<redacted>, length: ${value.length})';
}

/// Why verified sign-in cannot happen yet, regardless of
/// config validity.
enum IdpPrepBlocker {
  flagOff,
  nativeBrowserMissing,
  backendVerificationMissing,
}

extension IdpPrepBlockerLabel on IdpPrepBlocker {
  String label({bool bangla = false}) => switch (this) {
    IdpPrepBlocker.flagOff =>
      bangla ? 'যাচাইকৃত সাইন ইন ফ্ল্যাগ বন্ধ' : 'Verified sign-in flag is off',
    IdpPrepBlocker.nativeBrowserMissing =>
      bangla
          ? 'নেটিভ ব্রাউজার সাইন ইন এখনো যুক্ত হয়নি'
          : 'Native browser sign-in is not integrated yet',
    IdpPrepBlocker.backendVerificationMissing =>
      bangla
          ? 'সার্ভারে পরিচয় যাচাই এখনো চালু নয়'
          : 'Backend identity verification is not available yet',
  };
}

enum IdpSignInOutcome { providerNotConfigured, invalidConfig }

class IdpSignInResult {
  final IdpSignInOutcome outcome;
  const IdpSignInResult(this.outcome);

  /// There is no success outcome in prep: this is always
  /// false and no identity was verified.
  bool get ok => false;

  String label({bool bangla = false}) => switch (outcome) {
    IdpSignInOutcome.providerNotConfigured =>
      bangla
          ? 'যাচাইকৃত সাইন ইন এখনো চালু নয়। কোনো পরিচয় যাচাই হয়নি।'
          : 'Verified sign-in is not configured in this build. '
                'No identity was verified.',
    IdpSignInOutcome.invalidConfig =>
      bangla
          ? 'যাচাইকৃত সাইন ইনের সেটিংস সঠিক নয়। কোনো পরিচয় যাচাই হয়নি।'
          : 'Verified sign-in configuration is invalid. '
                'No identity was verified.',
  };
}

/// Gated prep gateway. Even a valid config (and even a
/// caller claiming the flag is on) cannot make this
/// configured: the native browser flow and backend
/// verification do not exist yet.
class ZitadelIdpPrepGateway {
  final ZitadelOidcConfig? config;
  final bool flagEnabled;
  const ZitadelIdpPrepGateway({this.config, this.flagEnabled = false});

  bool get isConfigured => false;
  String get providerName => 'Zitadel (OIDC)';

  String label({bool bangla = false}) => bangla
      ? 'যাচাইকৃত সাইন ইন (Zitadel) — এখনো চালু নয়'
      : 'Verified sign-in (Zitadel) — not configured yet';

  IdpConfigValidation? get validation => config?.validate();

  List<IdpPrepBlocker> get blockers => List.unmodifiable([
    if (!flagEnabled) IdpPrepBlocker.flagOff,
    IdpPrepBlocker.nativeBrowserMissing,
    IdpPrepBlocker.backendVerificationMissing,
  ]);

  Future<IdpSignInResult> signIn() async {
    final v = validation;
    if (v != null && !v.isValid) {
      return const IdpSignInResult(IdpSignInOutcome.invalidConfig);
    }
    return const IdpSignInResult(IdpSignInOutcome.providerNotConfigured);
  }
}
