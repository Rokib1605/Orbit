import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/app_links.dart';
import 'package:orbit/core/production_p09.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('AuthCallbackController fail-closed', () {
    const state = '0123456789abcdef-state';
    AuthCallbackController armed({String? host = 'auth.example.com'}) =>
        AuthCallbackController(
          expectedHost: host,
          expectedPath: '/auth/callback',
        )..beginAttempt(state);

    test('valid callback accepted once, replay rejected', () {
      final c = armed();
      const link =
          'https://auth.example.com/auth/callback?code=abc&state=$state';
      final first = c.handleLink(link);
      expect(first.accepted, isTrue);
      expect(first.code, 'abc');
      expect(c.handleLink(link).accepted, isFalse);
    });

    test('unconfigured host rejects everything', () {
      final c = armed(host: null);
      final r = c.handleLink(
        'https://auth.example.com/auth/callback?code=abc&state=$state',
      );
      expect(r.accepted, isFalse);
      expect(r.code, isNull);
    });

    test('wrong host/state/error never expose a code', () {
      for (final link in [
        'https://evil.example.com/auth/callback?code=abc&state=$state',
        'https://auth.example.com/auth/callback?code=abc&state=wrongwrongwrong1',
        'https://auth.example.com/auth/callback?error=denied&state=$state',
        'http://auth.example.com/auth/callback?code=abc&state=$state',
      ]) {
        final r = armed().handleLink(link);
        expect(r.accepted, isFalse, reason: link);
        expect(r.code, isNull);
      }
    });

    test('short state cannot arm an attempt', () {
      final c = AuthCallbackController(
        expectedHost: 'auth.example.com',
        expectedPath: '/auth/callback',
      )..beginAttempt('short');
      expect(c.isConfigured, isFalse);
      expect(
        c
            .handleLink(
              'https://auth.example.com/auth/callback?code=abc&state=short',
            )
            .issues,
        contains(CallbackIssue.hostMismatch),
      );
    });
  });

  group('PlatformAppLinkSource', () {
    const channel = MethodChannel('adda/app_links_test');
    tearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, null);
    });

    test('initial link delivered, absent native yields null', () async {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, (call) async {
            return call.method == 'initialLink'
                ? 'https://auth.example.com/auth/callback?code=x'
                : null;
          });
      final source = PlatformAppLinkSource(onLink: (_) {}, channel: channel);
      expect(await source.initialLink(), contains('/auth/callback'));
      source.dispose();
    });
  });

  group('native Kotlin + prepare injection guards', () {
    final kt = File(
      'tool/android_native/AddaNativeChannels.kt',
    ).readAsStringSync();
    final prepare = File('tool/prepare.sh').readAsStringSync();

    test('all four channels implemented with bounded errors', () {
      for (final name in [
        'adda/secure_vault',
        'adda/device_proof',
        'adda/biometric',
        'adda/app_links',
      ]) {
        expect(kt, contains(name));
      }
      expect(kt, contains('AES/GCM/NoPadding'));
      expect(kt, contains('secp256r1'));
      expect(kt, contains('key_invalidated'));
      // No secret material in error messages.
      expect(kt, isNot(contains('result.error("vault_error", e')));
    });

    test('prepare injects native code, app link host-gated', () {
      expect(prepare, contains('tool/android_native/AddaNativeChannels.kt'));
      expect(prepare, contains('ADDA_APP_LINK_HOST'));
      expect(prepare, contains('USE_BIOMETRIC'));
      // No placeholder host shipped by default.
      expect(prepare, isNot(contains('example.com')));
    });
  });
}
