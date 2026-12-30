import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/idp_prep.dart';

ZitadelOidcConfig config({
  String issuer = 'https://adda-instance.zitadel.cloud',
  String clientId = '123456789012345678',
  String redirectUri = 'https://adda.app/oauth/callback',
  List<String> scopes = const ['openid', 'profile', 'email'],
  String codeChallengeMethod = 'S256',
  String responseType = 'code',
}) => ZitadelOidcConfig(
  issuer: issuer,
  clientId: clientId,
  redirectUri: redirectUri,
  scopes: scopes,
  codeChallengeMethod: codeChallengeMethod,
  responseType: responseType,
);

void main() {
  group('MA95 config validation', () {
    test('well-formed Zitadel config validates (shape only)', () {
      expect(config().validate().isValid, isTrue);
      expect(config(scopes: const ['openid']).validate().isValid, isTrue);
    });

    test('issuer must be https with host, no userinfo/query/fragment', () {
      expect(
        config(issuer: 'http://adda-instance.zitadel.cloud').validate().issues,
        contains(IdpConfigIssue.issuerNotHttps),
      );
      expect(
        config(
          issuer: 'https://user:pass@adda-instance.zitadel.cloud',
        ).validate().issues,
        contains(IdpConfigIssue.issuerHasUserinfo),
      );
      for (final bad in [
        'https://adda-instance.zitadel.cloud?x=1',
        'https://adda-instance.zitadel.cloud#frag',
      ]) {
        expect(
          config(issuer: bad).validate().issues,
          contains(IdpConfigIssue.issuerHasQueryOrFragment),
          reason: bad,
        );
      }
      for (final bad in [
        '',
        'not a url',
        'https://localhost',
        'https://127.0.0.1',
        'https://bad_host.example',
        'https://EXAMPLE.zitadel.cloud',
      ]) {
        expect(config(issuer: bad).validate().isValid, isFalse, reason: bad);
      }
    });

    test('client id bounded token shape', () {
      for (final bad in ['', 'has space', 'a' * 129, '-leading', 'a/b']) {
        expect(
          config(clientId: bad).validate().issues,
          contains(IdpConfigIssue.clientIdInvalid),
          reason: bad,
        );
      }
    });

    test('redirect must be https app link with callback path', () {
      for (final bad in [
        'adda://oauth/callback',
        'http://adda.app/oauth/callback',
        'https://adda.app/',
        'https://adda.app',
        'https://adda.app/oauth/callback?code=x',
        'https://adda.app/oauth/callback#frag',
        'https://user@adda.app/oauth/callback',
        'https://adda.app:8443/oauth/callback',
      ]) {
        expect(
          config(redirectUri: bad).validate().isValid,
          isFalse,
          reason: bad,
        );
      }
      expect(
        config(
          redirectUri: 'https://adda.app/oauth/callback',
        ).validate().isValid,
        isTrue,
      );
    });

    test('scopes allowlist: openid required, no dupes/extras', () {
      expect(
        config(scopes: const ['profile']).validate().issues,
        contains(IdpConfigIssue.scopesInvalid),
      );
      expect(
        config(scopes: const ['openid', 'openid']).validate().issues,
        contains(IdpConfigIssue.scopesInvalid),
      );
      expect(
        config(scopes: const ['openid', 'offline_access']).validate().issues,
        contains(IdpConfigIssue.scopeNotAllowed),
      );
      expect(config(scopes: const []).validate().isValid, isFalse);
    });

    test('PKCE S256 and code flow only', () {
      expect(
        config(codeChallengeMethod: 'plain').validate().issues,
        contains(IdpConfigIssue.pkceMethodNotS256),
      );
      expect(
        config(responseType: 'token').validate().issues,
        contains(IdpConfigIssue.responseTypeNotCode),
      );
      expect(config(responseType: 'code id_token').validate().isValid, isFalse);
    });

    test('config toString redacts client id', () {
      expect(config().toString(), isNot(contains('123456789012345678')));
      expect(config().toString(), contains('<redacted>'));
    });
  });

  group('MA95 gateway never signs in', () {
    test('valid config still providerNotConfigured, flag or not', () async {
      for (final flag in [false, true]) {
        final gateway = ZitadelIdpPrepGateway(
          config: config(),
          flagEnabled: flag,
        );
        expect(gateway.isConfigured, isFalse);
        final result = await gateway.signIn();
        expect(result.ok, isFalse);
        expect(result.outcome, IdpSignInOutcome.providerNotConfigured);
        expect(
          gateway.blockers,
          containsAll([
            IdpPrepBlocker.nativeBrowserMissing,
            IdpPrepBlocker.backendVerificationMissing,
          ]),
        );
        if (!flag) {
          expect(gateway.blockers, contains(IdpPrepBlocker.flagOff));
        }
      }
    });

    test('no config / invalid config fail closed', () async {
      const empty = ZitadelIdpPrepGateway();
      expect(empty.isConfigured, isFalse);
      expect(
        (await empty.signIn()).outcome,
        IdpSignInOutcome.providerNotConfigured,
      );
      final invalid = ZitadelIdpPrepGateway(
        config: config(issuer: 'http://example.test'),
      );
      final result = await invalid.signIn();
      expect(result.ok, isFalse);
      expect(result.outcome, IdpSignInOutcome.invalidConfig);
    });

    test('EN/BN labels honest, never claim verified', () async {
      final gateway = ZitadelIdpPrepGateway(config: config());
      expect(gateway.label(), contains('not configured'));
      expect(gateway.label(bangla: true), isNot(gateway.label()));
      final result = await gateway.signIn();
      expect(result.label(), contains('No identity was verified'));
      expect(result.label(bangla: true), isNot(result.label()));
      for (final blocker in gateway.blockers) {
        expect(blocker.label(bangla: true), isNot(blocker.label()));
      }
      for (final issue in IdpConfigIssue.values) {
        expect(issue.label(bangla: true), isNot(issue.label()));
      }
    });
  });

  group('MA95 state/nonce shape', () {
    final valid = base64Url.encode(List.filled(16, 3)).replaceAll('=', '');

    test('canonical bounded base64url accepted', () {
      expect(valid.length, 22);
      expect(isValidIdpStateNonce(valid), isTrue);
      final parsed = IdpStateNonce.tryParse(valid);
      expect(parsed, isNotNull);
      expect(parsed!.matches(valid), isTrue);
      expect(
        parsed.matches(
          base64Url.encode(List.filled(16, 4)).replaceAll('=', ''),
        ),
        isFalse,
      );
    });

    test('short/padded/non-canonical rejected, toString redacted', () {
      for (final bad in [
        '',
        'abc',
        '$valid==',
        'A' * 21 + 'B', // non-canonical trailing bits
        'has space has space has',
        'a' * 129,
      ]) {
        expect(isValidIdpStateNonce(bad), isFalse, reason: bad);
        expect(IdpStateNonce.tryParse(bad), isNull, reason: bad);
      }
      final parsed = IdpStateNonce.tryParse(valid)!;
      expect(parsed.toString(), isNot(contains(valid)));
      expect(parsed.toString(), contains('<redacted>'));
      expect(parsed.matches('garbage'), isFalse);
    });
  });
}
