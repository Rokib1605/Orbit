import 'dart:async';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/auth_session.dart';
import 'package:orbit/core/network.dart';
import 'package:orbit/m03/auth/auth.dart';
import 'package:orbit/m03/components/design.dart';

Map<String, dynamic> sessionJson({
  bool current = true,
  String expires = '2026-12-23T10:00:00Z',
}) => {
  'id': 'sess-1',
  'deviceId': 'dev-1',
  'createdAt': '2026-12-22T10:00:00Z',
  'accessUntil': '2026-12-22T10:10:00Z',
  'expiresAt': expires,
  'current': current,
};

AuthSessionController controller(
  RpcTransport transport, {
  String? token = 'tok',
  DateTime? now,
  void Function()? onCleared,
}) => AuthSessionController(
  repository: BackendAuthRepository(
    AddaRpcGateway(transport, sleep: (_) async {}),
  ),
  credentials: InMemoryCredentialProvider(token),
  now: () => now ?? DateTime.utc(2026, 12, 22, 10, 5),
  onSensitiveStateCleared: onCleared,
);

void main() {
  group('MA14 validation + mock labelling', () {
    test('validation helpers', () {
      expect(AuthValidation.email('a@b.co'), isNull);
      expect(AuthValidation.email('nope'), isNotNull);
      expect(AuthValidation.bdPhone('+8801712345678'), isNull);
      expect(AuthValidation.bdPhone('123'), isNotNull);
      expect(AuthValidation.password('short'), isNotNull);
      expect(AuthValidation.otp('123456'), isNull);
    });

    test('mock invalid credentials and network failure', () async {
      const mock = MockAuthAdapter(delay: Duration.zero);
      final bad = await mock.signIn(identifier: 'a@b.co', secret: 'x');
      expect(bad.ok, isFalse);
      expect(bad.error, AuthError.invalidCredentials);
      final offline = await mock.signIn(
        identifier: 'offline@b.co',
        secret: 'longenough',
      );
      expect(offline.error, AuthError.networkUnavailable);
    });

    test('existing-account / rate-limit copy never merges by email', () {
      expect(
        const AuthResult.fail(AuthError.accountExists).display,
        contains('never merged by email'),
      );
      expect(
        const AuthResult.fail(AuthError.rateLimited).display,
        contains('Too many attempts'),
      );
    });
  });

  group('MA14 verified session restore (backend state only)', () {
    test('local token alone never verifies without backend', () async {
      final c = AuthSessionController(
        credentials: InMemoryCredentialProvider('local-token'),
      );
      await c.restore();
      expect(c.phase, AuthSessionPhase.signedOut);
      expect(c.isVerified, isFalse);
    });

    test('no token -> signed out, no backend call', () async {
      var calls = 0;
      final c = controller((op, data) async {
        calls++;
        return [sessionJson()];
      }, token: null);
      await c.restore();
      expect(c.phase, AuthSessionPhase.signedOut);
      expect(calls, 0);
    });

    test('sessions_list current session -> verified', () async {
      final seen = <String>[];
      final c = controller((op, data) async {
        seen.add(op);
        expect(data, isEmpty); // exact {} per contract
        return [sessionJson()];
      });
      await c.restore();
      expect(seen, ['sessions_list']);
      expect(c.phase, AuthSessionPhase.signedInVerified);
      expect(c.currentSession?.deviceId, 'dev-1');
    });

    test('expired family -> sessionExpired and credentials cleared', () async {
      final c = controller(
        (op, data) async => [sessionJson(expires: '2026-12-22T10:00:00Z')],
      );
      await c.restore();
      expect(c.phase, AuthSessionPhase.sessionExpired);
      expect(await c.credentials.accessToken(), isNull);
    });

    test('sign_in error -> authRequired + sensitive cleared', () async {
      var cleared = false;
      final c = controller(
        (op, data) async => throw ApiException.fromCode('sign_in'),
        onCleared: () => cleared = true,
      );
      await c.restore();
      expect(c.phase, AuthSessionPhase.authRequired);
      expect(cleared, isTrue);
      expect(c.sessions, isEmpty);
    });

    test('network failure -> unavailable, not signed in', () async {
      final c = controller(
        (op, data) async => throw ApiException.fromCode('network_unavailable'),
      );
      // sessions_list is idempotent: gateway retries then throws.
      await c.restore();
      expect(c.phase, AuthSessionPhase.unavailable);
      expect(c.isVerified, isFalse);
    });

    test('malformed session payload rejected', () async {
      final c = controller(
        (op, data) async => [
          {'id': 42},
        ],
      );
      await c.restore();
      expect(c.isVerified, isFalse);
    });

    test('preview phase is distinct and never verified', () {
      final c = AuthSessionController();
      c.markPreviewOnly();
      expect(c.phase, AuthSessionPhase.previewOnly);
      expect(c.label, contains('not verified identity'));
    });
  });

  group('MA14 sessions/devices contract ops', () {
    test('devices extended fields parsed, thumbprint shortened', () async {
      final c = controller((op, data) async {
        if (op == 'sessions_list') return [sessionJson()];
        return [
          {
            'id': 'dev-1',
            'label': 'Phone',
            'createdAt': '2026-12-01T10:00:00Z',
            'lastSeenAt': '2026-12-22T09:00:00Z',
            'keyThumbprint': 'abcdef0123456789',
            'current': true,
            'trusted': true,
          },
          {'id': 'dev-2', 'lastSeenAt': null, 'keyThumbprint': null},
        ];
      });
      await c.restore();
      await c.refreshDevices();
      expect(c.devices, hasLength(2));
      expect(c.devices.first.shortThumbprint, 'abcd…6789');
      expect(c.devices.last.lastSeenAt, isNull);
    });

    test('logout_all exact data, ended count, local sign-out', () async {
      var cleared = false;
      final c = controller((op, data) async {
        expect(data, isEmpty);
        if (op == 'sessions_list') return [sessionJson()];
        if (op == 'logout_all') return {'ended': 3};
        throw StateError(op);
      }, onCleared: () => cleared = true);
      await c.restore();
      final ended = await c.logoutAll();
      expect(ended, 3);
      expect(c.phase, AuthSessionPhase.signedOut);
      expect(cleared, isTrue);
      expect(await c.credentials.accessToken(), isNull);
    });

    test('logout this device proceeds locally even on network fail', () async {
      final c = controller((op, data) async {
        if (op == 'sessions_list') return [sessionJson()];
        throw ApiException.fromCode('network_unavailable');
      });
      await c.restore();
      await c.logout();
      expect(c.phase, AuthSessionPhase.signedOut);
    });

    test('device_revoke uses verified backend schema', () async {
      final repo = BackendAuthRepository(
        AddaRpcGateway((op, data) async {
          expect(op, 'device_revoke');
          expect(data, {'id': 'dev-2'});
          return {'id': 'dev-2', 'revokedAt': '2026-12-22T10:00:00Z'};
        }),
      );
      await repo.revokeDevice('dev-2');
      final malformed = BackendAuthRepository(
        AddaRpcGateway((op, data) async => null),
      );
      await expectLater(
        malformed.revokeDevice('dev-2'),
        throwsA(
          isA<ApiException>().having((e) => e.code, 'code', 'bad_response'),
        ),
      );
    });

    test('device_rename uses exact {id,label} schema', () async {
      final repo = BackendAuthRepository(
        AddaRpcGateway((op, data) async {
          expect(op, 'device_rename');
          expect(data, {'id': 'dev-2', 'label': 'Pixel'});
          return {'id': 'dev-2', 'label': 'Pixel'};
        }),
      );
      await repo.renameDevice('dev-2', '  Pixel  ');
      await expectLater(
        repo.renameDevice('dev-2', '   '),
        throwsA(
          isA<ApiException>().having((e) => e.code, 'code', 'invalid_request'),
        ),
      );
      final contradictory = BackendAuthRepository(
        AddaRpcGateway((op, data) async => {'id': 'other', 'label': 'Pixel'}),
      );
      await expectLater(
        contradictory.renameDevice('dev-2', 'Pixel'),
        throwsA(
          isA<ApiException>().having((e) => e.code, 'code', 'bad_response'),
        ),
      );
    });

    test('late restore cannot resurrect a signed-out session', () async {
      final started = Completer<void>();
      final answer = Completer<dynamic>();
      final c = controller((op, data) async {
        if (op == 'sessions_list') {
          started.complete();
          return answer.future;
        }
        return {};
      });
      final restore = c.restore();
      await started.future;
      await c.logout();
      answer.complete([sessionJson()]);
      await restore;
      expect(c.phase, AuthSessionPhase.signedOut);
      expect(c.sessions, isEmpty);
      expect(await c.credentials.accessToken(), isNull);
    });

    test('device_rename MA36 extra: C1 controls, astral 64, '
        'extra-field response rejected', () async {
      var calls = 0;
      final repo = BackendAuthRepository(
        AddaRpcGateway((op, d) async {
          calls++;
          return {'id': 'dev-2', 'label': d['label']};
        }),
      );
      await expectLater(
        repo.renameDevice('dev-2', 'a\u0085b'),
        throwsA(isA<ApiException>()),
      );
      expect(calls, 0);
      await repo.renameDevice('dev-2', '😀' * 64);
      final extra = BackendAuthRepository(
        AddaRpcGateway(
          (op, d) async => {'id': 'dev-2', 'label': 'Pixel', 'x': 1},
        ),
      );
      await expectLater(
        extra.renameDevice('dev-2', 'Pixel'),
        throwsA(isA<ApiException>()),
      );
    });

    test('late device list cannot repopulate revoked state', () async {
      final started = Completer<void>();
      final answer = Completer<dynamic>();
      final c = controller((op, data) async {
        if (op == 'sessions_list') return [sessionJson()];
        started.complete();
        return answer.future;
      });
      await c.restore();
      final refresh = c.refreshDevices();
      await started.future;
      await c.handleRevoked();
      answer.complete([
        {'id': 'dev-1'},
      ]);
      await refresh;
      expect(c.phase, AuthSessionPhase.revoked);
      expect(c.devices, isEmpty);
    });

    test('handleRevoked clears sessions and credentials', () async {
      final c = controller((op, data) async => [sessionJson()]);
      await c.restore();
      await c.handleRevoked();
      expect(c.phase, AuthSessionPhase.revoked);
      expect(c.sessions, isEmpty);
      expect(await c.credentials.accessToken(), isNull);
    });
  });

  group('MA14 widget flows', () {
    testWidgets('welcome shows mock label, language, disabled verified', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(360, 1400);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        MaterialApp(
          home: AuthFlow(
            gateway: const MockAuthAdapter(delay: Duration.zero),
            onAuthenticated: () {},
            onSkipPreview: () {},
          ),
        ),
      );
      expect(find.textContaining('not verified identity'), findsWidgets);
      expect(find.text('English'), findsOneWidget);
      expect(find.text('বাংলা'), findsOneWidget);
      expect(
        find.textContaining('Verified provider — not configured'),
        findsOneWidget,
      );
    });

    testWidgets('create shows terms notice', (tester) async {
      tester.view.physicalSize = const Size(360, 1400);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        MaterialApp(
          home: AuthFlow(
            gateway: const MockAuthAdapter(delay: Duration.zero),
            onAuthenticated: () {},
            onSkipPreview: () {},
          ),
        ),
      );
      await tester.tap(find.text('Create account'));
      await tester.pump();
      await tester.enterText(find.widgetWithText(TextField, 'Email'), 'a@b.co');
      await tester.enterText(
        find.widgetWithText(TextField, 'Phone number'),
        '1712345678',
      );
      await tester.enterText(
        find.widgetWithText(TextField, 'Password'),
        'longenough',
      );
      expect(
        find.textContaining('no published Terms or Privacy Policy'),
        findsOneWidget,
      );
      await tester.tap(find.text('Continue with preview code'));
      await tester.pump();
      await tester.pump(const Duration(seconds: 31));
    });

    testWidgets('backend panel shows session label + logout everywhere', (
      tester,
    ) async {
      final c = controller((op, data) async {
        if (op == 'sessions_list') return [sessionJson()];
        if (op == 'logout_all') return {'ended': 2};
        return null;
      });
      await c.restore();
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(body: BackendSessionsPanel(controller: c)),
        ),
      );
      expect(find.textContaining('not verified identity'), findsOneWidget);
      expect(find.text('Log out everywhere'), findsOneWidget);
      await tester.tap(find.text('Log out everywhere'));
      await tester.pump();
      await tester.pump();
      expect(c.phase, AuthSessionPhase.signedOut);
    });
  });

  testWidgets(
    'ma14 welcome screenshot',
    skip:
        !File('test/goldens/ma14_welcome.png').existsSync() &&
        Platform.environment['ADDA_UPDATE_GOLDENS'] != '1',
    (tester) async {
      final root = Platform.environment['FLUTTER_ROOT'];
      if (root != null) {
        for (final (family, path) in [
          ('Roboto', 'bin/cache/artifacts/material_fonts/Roboto-Regular.ttf'),
          (
            'MaterialIcons',
            'bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf',
          ),
        ]) {
          final f = File('$root/$path');
          if (f.existsSync()) {
            await (FontLoader(family)..addFont(
                  Future.value(ByteData.sublistView(f.readAsBytesSync())),
                ))
                .load();
          }
        }
      }
      tester.view.physicalSize = const Size(720, 1440);
      tester.view.devicePixelRatio = 2;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: orbitTheme(Brightness.light),
          darkTheme: orbitTheme(Brightness.dark),
          themeMode: ThemeMode.dark,
          home: AuthFlow(
            gateway: const MockAuthAdapter(delay: Duration.zero),
            onAuthenticated: () {},
            onSkipPreview: () {},
          ),
        ),
      );
      await tester.pump();
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('goldens/ma14_welcome.png'),
      );
    },
  );
}
