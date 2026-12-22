import 'dart:async';
import 'dart:math';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/network.dart';

class _Failure implements Exception {
  final String code;
  const _Failure(this.code);
}

void main() {
  group('environment config fail-closed', () {
    test('default is lab loopback synthetic', () {
      final config = EnvironmentConfig.parse(const {});
      expect(config.environment, AddaEnvironment.lab);
      expect(config.endpoint.host, '127.0.0.1');
      expect(config.isExperimental, isTrue);
    });

    test('lab rejects non-loopback and https', () {
      expect(
        () => EnvironmentConfig.parse(const {
          'ADDA_API_URL': 'http://example.com:4197',
        }),
        throwsFormatException,
      );
      expect(
        () => EnvironmentConfig.parse(const {
          'ADDA_API_URL': 'https://127.0.0.1:4197',
        }),
        throwsFormatException,
      );
    });

    test('staging requires explicit https non-loopback', () {
      expect(
        () => EnvironmentConfig.parse(const {'ADDA_ENV': 'staging'}),
        throwsFormatException,
      );
      expect(
        () => EnvironmentConfig.parse(const {
          'ADDA_ENV': 'staging',
          'ADDA_API_URL': 'http://staging.example.com',
        }),
        throwsFormatException,
      );
      final ok = EnvironmentConfig.parse(const {
        'ADDA_ENV': 'staging',
        'ADDA_API_URL': 'https://staging.example.com',
      });
      expect(ok.environment, AddaEnvironment.staging);
    });

    test('production requires approval define', () {
      expect(
        () => EnvironmentConfig.parse(const {
          'ADDA_ENV': 'production',
          'ADDA_API_URL': 'https://api.example.com',
        }),
        throwsFormatException,
      );
      final ok = EnvironmentConfig.parse(const {
        'ADDA_ENV': 'production',
        'ADDA_API_URL': 'https://api.example.com',
        'ADDA_PRODUCTION_APPROVED': 'true',
      });
      expect(ok.isExperimental, isFalse);
    });

    test('unknown env, credential urls and paths rejected', () {
      expect(
        () => EnvironmentConfig.parse(const {'ADDA_ENV': 'qa'}),
        throwsFormatException,
      );
      expect(
        () => EnvironmentConfig.parse(const {
          'ADDA_ENV': 'staging',
          'ADDA_API_URL': 'https://user:pass@staging.example.com',
        }),
        throwsFormatException,
      );
      expect(
        () => EnvironmentConfig.parse(const {
          'ADDA_ENV': 'staging',
          'ADDA_API_URL': 'https://staging.example.com/rpc',
        }),
        throwsFormatException,
      );
    });

    test('credentials never cross environments', () {
      final lab = EnvironmentConfig.parse(const {});
      expect(lab.canUseCredential(AddaEnvironment.lab), isTrue);
      expect(lab.canUseCredential(AddaEnvironment.production), isFalse);
      expect(lab.canUseCredential(AddaEnvironment.staging), isFalse);
    });
  });

  group('structured errors', () {
    test('contract codes map to kinds and statuses', () {
      expect(ApiException.fromCode('sign_in').kind, ApiErrorKind.authRequired);
      expect(ApiException.fromCode('sign_in').status, 401);
      expect(ApiException.fromCode('unavailable').kind, ApiErrorKind.forbidden);
      expect(ApiException.fromCode('id_conflict').kind, ApiErrorKind.conflict);
      expect(ApiException.fromCode('rate_limited').isTransient, isTrue);
      expect(ApiException.fromCode('invalid_request').isTransient, isFalse);
      expect(
        ApiException.fromCode('unsupported_version').kind,
        ApiErrorKind.unsupported,
      );
      expect(ApiException.fromCode('mystery').kind, ApiErrorKind.badResponse);
    });

    test('envelope validation: version, ambiguity, unknown fields', () {
      expect(validateRpcEnvelope({'version': 1, 'result': 7}), 7);
      expect(
        validateRpcEnvelope({'version': 1, 'result': null, 'extra': 1}),
        isNull,
      );
      expect(
        () => validateRpcEnvelope({'version': 2, 'result': 7}),
        throwsA(
          isA<ApiException>().having(
            (e) => e.code,
            'code',
            'unsupported_version',
          ),
        ),
      );
      expect(
        () => validateRpcEnvelope({
          'version': 1,
          'result': 7,
          'error': {'code': 'internal_error'},
        }),
        throwsA(isA<ApiException>()),
      );
      expect(() => validateRpcEnvelope('nope'), throwsA(isA<ApiException>()));
      expect(
        () => validateRpcEnvelope({
          'version': 1,
          'error': {'code': 'rate_limited'},
        }),
        throwsA(
          isA<ApiException>().having(
            (e) => e.kind,
            'kind',
            ApiErrorKind.rateLimited,
          ),
        ),
      );
    });

    test('page cursor sanity', () {
      expect(isValidPageCursor(null), isTrue);
      expect(isValidPageCursor('abc123'), isTrue);
      expect(isValidPageCursor(''), isFalse);
      expect(isValidPageCursor('a b'), isFalse);
      expect(isValidPageCursor(42), isFalse);
    });
  });

  group('gateway', () {
    AddaRpcGateway gateway(
      RpcTransport transport, {
      void Function()? onAuth,
      void Function()? onRevoked,
      Duration timeout = const Duration(seconds: 5),
    }) => AddaRpcGateway(
      transport,
      sleep: (_) async {},
      random: Random(1),
      timeout: timeout,
      onAuthRequired: onAuth,
      onSessionRevoked: onRevoked,
    );

    test('backend unavailable: idempotent retries then surfaces', () async {
      var calls = 0;
      final gw = gateway((op, data) async {
        calls++;
        throw const _Failure('network_unavailable');
      });
      await expectLater(
        gw.call('inbox', const {}),
        throwsA(
          isA<ApiException>().having(
            (e) => e.kind,
            'kind',
            ApiErrorKind.network,
          ),
        ),
      );
      expect(calls, 3);
    });

    test('non-idempotent op is never auto-retried', () async {
      var calls = 0;
      final gw = gateway((op, data) async {
        calls++;
        throw const _Failure('network_unavailable');
      });
      await expectLater(
        gw.call('send', const {}),
        throwsA(isA<ApiException>()),
      );
      expect(calls, 1);
    });

    test('auth and validation failures are not retried', () async {
      var calls = 0;
      var authCallbacks = 0;
      final gw = gateway((op, data) async {
        calls++;
        throw const _Failure('sign_in');
      }, onAuth: () => authCallbacks++);
      await expectLater(
        gw.call('inbox', const {}),
        throwsA(
          isA<ApiException>().having(
            (e) => e.kind,
            'kind',
            ApiErrorKind.authRequired,
          ),
        ),
      );
      expect(calls, 1);
      expect(authCallbacks, 1);
    });

    test('revocation callback fires distinctly', () async {
      var revoked = 0;
      final gw = gateway(
        (op, data) async => throw const _Failure('session_revoked'),
        onRevoked: () => revoked++,
      );
      await expectLater(
        gw.call('inbox', const {}),
        throwsA(
          isA<ApiException>().having(
            (e) => e.kind,
            'kind',
            ApiErrorKind.sessionRevoked,
          ),
        ),
      );
      expect(revoked, 1);
    });

    test('transient failure then success (repeated reconnect)', () async {
      var calls = 0;
      final gw = gateway((op, data) async {
        calls++;
        if (calls < 3) throw const _Failure('internal_error');
        return {'rooms': []};
      });
      expect(await gw.call('inbox', const {}), {'rooms': []});
      expect(calls, 3);
    });

    test('timeout maps to timeout kind', () async {
      final gw = gateway(
        (op, data) => Completer<dynamic>().future,
        timeout: const Duration(milliseconds: 30),
      );
      await expectLater(
        gw.call('send', const {}),
        throwsA(
          isA<ApiException>().having(
            (e) => e.kind,
            'kind',
            ApiErrorKind.timeout,
          ),
        ),
      );
    });

    test('cancellation wins over pending request', () async {
      final source = CancellationSource();
      final gw = gateway((op, data) => Completer<dynamic>().future);
      final future = gw.call('send', const {}, cancel: source.token);
      source.cancel();
      await expectLater(
        future,
        throwsA(
          isA<ApiException>().having(
            (e) => e.kind,
            'kind',
            ApiErrorKind.cancelled,
          ),
        ),
      );
    });

    test('stale response after account switch is discarded', () async {
      final completer = Completer<dynamic>();
      final gw = gateway((op, data) => completer.future);
      gw.setAccount('rahim');
      final future = gw.call('inbox', const {});
      gw.setAccount('karim');
      completer.complete({
        'rooms': ['rahim-room'],
      });
      await expectLater(
        future,
        throwsA(
          isA<ApiException>().having(
            (e) => e.kind,
            'kind',
            ApiErrorKind.staleAccount,
          ),
        ),
      );
    });

    test('invalid server response shape is badResponse', () async {
      final gw = gateway(
        (op, data) async => throw const _Failure('bad_response'),
      );
      await expectLater(
        gw.call('inbox', const {}),
        throwsA(
          isA<ApiException>().having(
            (e) => e.kind,
            'kind',
            ApiErrorKind.badResponse,
          ),
        ),
      );
    });
  });

  group('connection monitor hysteresis', () {
    test('brief interruption shows no banner; sustained does', () {
      var now = DateTime(2026, 12, 22, 12);
      final monitor = ConnectionMonitor(now: () => now);
      monitor.markVerifiedLive();
      expect(monitor.state, AddaConnectionState.connected);
      monitor.markReconnecting();
      expect(monitor.bannerVisible, isFalse);
      now = now.add(const Duration(seconds: 2));
      expect(monitor.bannerVisible, isFalse);
      now = now.add(const Duration(seconds: 2));
      expect(monitor.bannerVisible, isTrue);
      monitor.markVerifiedLive();
      expect(monitor.bannerVisible, isFalse);
    });

    test('auth and revocation surface immediately', () {
      final monitor = ConnectionMonitor();
      monitor.markAuthRequired();
      expect(monitor.bannerVisible, isTrue);
      monitor.markRevoked();
      expect(monitor.state, AddaConnectionState.sessionRevoked);
      expect(monitor.bannerVisible, isTrue);
    });
  });

  group('long-poll sync lifecycle (no WebSocket contract)', () {
    test('duplicate events delivered once', () async {
      final delivered = <String>[];
      var round = 0;
      final controller = PollingSyncController(
        fetchEventIds: () async => ++round == 1 ? ['a', 'b'] : ['b', 'c'],
        onEvents: delivered.addAll,
        sleep: (_) async {},
      );
      await controller.runOnce();
      await controller.runOnce();
      expect(delivered, ['a', 'b', 'c']);
    });

    test('stale account results discarded, dedupe reset', () async {
      final delivered = <String>[];
      final completer = Completer<List<String>>();
      final controller = PollingSyncController(
        fetchEventIds: () => completer.future,
        onEvents: delivered.addAll,
        sleep: (_) async {},
      );
      final future = controller.runOnce();
      controller.invalidateAccount();
      completer.complete(['old-account-event']);
      await future;
      expect(delivered, isEmpty);
    });

    test('dedupe capacity is bounded', () {
      final dedupe = EventDedupe(capacity: 3);
      expect(dedupe.accept('1'), isTrue);
      expect(dedupe.accept('1'), isFalse);
      dedupe.accept('2');
      dedupe.accept('3');
      dedupe.accept('4'); // evicts '1'
      expect(dedupe.accept('1'), isTrue);
    });
  });

  testWidgets('environment badge + quiet indicator render', (tester) async {
    final monitor = ConnectionMonitor()..markVerifiedLive();
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Column(
            children: [
              EnvironmentBadge(config: EnvironmentConfig.parse(const {})),
              ConnectionIndicator(monitor: monitor),
            ],
          ),
        ),
      ),
    );
    expect(find.text('Lab (loopback, synthetic)'), findsOneWidget);
    expect(find.text('Connected'), findsOneWidget);
  });
}
