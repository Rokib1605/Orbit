import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/mls.dart';
import 'package:orbit/core/network.dart';
import 'package:orbit/m04/account.dart' show AccountFlags;
import 'package:orbit/m04/connected.dart';
import 'package:orbit/m04/meetup_backend.dart';

/// MA36 + REV-02 audit fixes. Fake transport only.
void main() {
  EnvironmentConfig env(String name) => EnvironmentConfig.parse({
    'ADDA_ENV': name,
    if (name != 'lab') 'ADDA_API_URL': 'https://api.example.com',
    if (name == 'production') 'ADDA_PRODUCTION_APPROVED': 'true',
  });

  group('prototype flag resolver (MA36)', () {
    test('lab/staging opt-in, production forced off', () {
      for (final name in ['lab', 'staging']) {
        final r = PrototypeFlagResolver(env(name));
        expect(r.resolve(false), isFalse, reason: name);
        expect(r.resolve(true), isTrue, reason: name);
      }
      final prod = PrototypeFlagResolver(env('production'));
      expect(prod.resolve(true), isFalse);
      expect(prod.resolve(false), isFalse);
    });

    test('meetup/history/mls/device-approval forced off in prod', () {
      final prod = env('production');
      expect(
        MeetupBackendFlags.forEnvironment(
          prod,
          requested: true,
        ).effectiveBackendMeetups,
        isFalse,
      );
      expect(
        HistoryBackendFlags.forEnvironment(
          prod,
          requested: true,
        ).effectiveBackendHistory,
        isFalse,
      );
      expect(
        MlsFeatureGate.forEnvironment(
          prod,
          requested: true,
          labSynthetic: true,
        ).effectiveEnabled,
        isFalse,
      );
      expect(
        AccountFlags.forEnvironment(
          prod,
          deviceApprovalLab: true,
        ).effectiveDeviceApprovalLab,
        isFalse,
      );
      // Constructor-requested true is also forced off in prod.
      expect(
        const MeetupBackendFlags(
          backendMeetups: true,
          environment: AddaEnvironment.production,
        ).effectiveBackendMeetups,
        isFalse,
      );
      // Defaults off everywhere; lab opt-in works.
      expect(const MeetupBackendFlags().effectiveBackendMeetups, isFalse);
      expect(const HistoryBackendFlags().effectiveBackendHistory, isFalse);
      expect(const MlsFeatureGate().effectiveEnabled, isFalse);
      expect(const AccountFlags().effectiveDeviceApprovalLab, isFalse);
      expect(
        MeetupBackendFlags.forEnvironment(
          env('lab'),
          requested: true,
        ).effectiveBackendMeetups,
        isTrue,
      );
      expect(
        AccountFlags.forEnvironment(
          env('staging'),
          deviceApprovalLab: true,
        ).effectiveDeviceApprovalLab,
        isTrue,
      );
    });
  });

  test('429 backs off in seconds, not milliseconds (REV-02)', () async {
    final sleeps = <Duration>[];
    var attempts = 0;
    final gateway = AddaRpcGateway((op, data) async {
      attempts++;
      if (attempts < 3) throw ApiException.fromCode('rate_limited');
      return {'ok': true};
    }, sleep: (d) async => sleeps.add(d));
    await gateway.call('sessions_list', const {});
    expect(attempts, 3);
    expect(sleeps.length, 2);
    expect(sleeps[0], greaterThanOrEqualTo(const Duration(seconds: 5)));
    expect(sleeps[1], greaterThanOrEqualTo(const Duration(seconds: 10)));
  });

  group('MLS welcome dedupe + removal (REV-02)', () {
    MlsCoordinator coordinator(
      Future<dynamic> Function(String, Map<String, dynamic>) rpc, {
      MlsFeatureGate gate = MlsFeatureGate.lab,
    }) => MlsCoordinator(
      engine: FakeMlsEngine(),
      stateStore: FakeMlsStateStore(),
      rpc: rpc,
      accountId: 'a1',
      deviceId: 'd1',
      credentialThumbprint: 'a' * 43,
      gate: gate,
    );

    test('duplicate welcomes processed exactly once', () async {
      final welcome = base64Url
          .encode(utf8.encode('synthetic-mls:welcome:d1:0'))
          .replaceAll('=', '');
      var claims = 0;
      final c = coordinator((op, data) async {
        switch (op) {
          case 'mls_welcome_claim':
            claims++;
            return {
              'welcomes': [
                {'room': 'r1', 'epoch': 1, 'welcome': welcome},
                {'room': 'r1', 'epoch': 1, 'welcome': welcome},
              ],
            };
          case 'mls_state':
            return {
              'room': 'r1',
              'epoch': 1,
              'rosterHash': 'h1',
              'suspended': false,
              'members': [
                {'accountId': 'a1', 'deviceId': 'd1'},
              ],
              'pendingRekeys': 0,
            };
          default:
            throw StateError(op);
        }
      });
      expect(await c.claimWelcomes(), 1);
      // Re-claim of the same welcome: still once.
      expect(await c.claimWelcomes(), 0);
      expect(claims, 2);
    });

    testWidgets('removal panel: off label; lab removal surfaces state', (
      tester,
    ) async {
      Future<dynamic> rpc(String op, Map<String, dynamic> data) async {
        switch (op) {
          case 'mls_group_create':
            return {
              'room': 'r1',
              'epoch': 0,
              'rosterHash': 'h0',
              'suspended': false,
            };
          case 'mls_state':
            return {
              'room': 'r1',
              'epoch': 0,
              'rosterHash': 'h0',
              'suspended': false,
              'members': [
                {'accountId': 'a1', 'deviceId': 'd1'},
                {'accountId': 'a2', 'deviceId': 'd2'},
              ],
              'pendingRekeys': 0,
            };
          case 'mls_commit':
            return {
              'room': 'r1',
              'epoch': 1,
              'rosterHash': 'h1',
              'suspended': false,
            };
          default:
            throw StateError(op);
        }
      }

      final off = coordinator(rpc, gate: MlsFeatureGate.off);
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: MlsMemberRemovalPanel(coordinator: off, room: 'r1'),
          ),
        ),
      );
      expect(find.byKey(const Key('ma36-mls-removal-off')), findsOneWidget);

      final c = coordinator(rpc);
      await c.createGroup('r1');
      await c.refreshState('r1');
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: MlsMemberRemovalPanel(coordinator: c, room: 'r1'),
          ),
        ),
      );
      expect(find.byKey(const Key('ma36-mls-remove-d2')), findsOneWidget);
      await tester.tap(find.byKey(const Key('ma36-mls-remove-d2')));
      await tester.pump();
      await tester.pump();
      expect(c.removedDevicesByRoom['r1'], ['d2']);
      expect(find.byKey(const Key('ma36-mls-removed')), findsOneWidget);
      expect(find.textContaining('Removed 1 device'), findsOneWidget);
    });
  });

  group('history cursor_ahead + send code surfacing (REV-02/MA36)', () {
    Json inbox() => {
      'rooms': [
        {
          'room': 'g1',
          'kind': 'group',
          'owner': 'me',
          'rev': 1,
          'floor': 0,
          'seq': 10,
          'members': ['me', 'nila'],
          'unread': 0,
          'lastMessage': null,
        },
      ],
      'nextCursor': null,
    };

    test('cursor_ahead stops paging, no same-cursor retry', () async {
      var historyCalls = 0;
      Future<dynamic> rpc(String op, Json data) async {
        if (op == 'inbox') return inbox();
        if (op == 'history') {
          historyCalls++;
          throw ApiException.fromCode('cursor_ahead');
        }
        throw ConnectedFailure('unsupported_operation:$op');
      }

      final c = MultiRoomController(
        rpc: rpc,
        accountId: 'me',
        historyFlags: const HistoryBackendFlags(backendHistory: true),
        historyRepository: BackendHistoryRepository(
          AddaRpcGateway((op, data) => rpc(op, data), sleep: (_) async {}),
        ),
      );
      addTearDown(c.dispose);
      await c.loadInbox(refresh: true);
      c.setHistoryWindow('g1', 20);
      await c.loadOlderMessages('g1');
      expect(historyCalls, 1);
      expect(c.historyError('g1'), contains('cursor_ahead'));
      expect(c.hasOlderMessages('g1'), isFalse);
      await c.loadOlderMessages('g1');
      expect(historyCalls, 1); // stopped, not retried
    });

    test('failed send/edit surface raw code, keep outbox/draft', () async {
      Future<dynamic> rpc(String op, Json data) async {
        if (op == 'inbox') return inbox();
        throw const ConnectedFailure('unavailable');
      }

      final c = MultiRoomController(rpc: rpc, accountId: 'me');
      addTearDown(c.dispose);
      await c.loadInbox(refresh: true);
      c.setDraft('g1', 'hello draft');
      expect(await c.sendMessage('g1', 'hello'), isFalse);
      expect(c.lastWriteErrorCode, 'unavailable');
      // Pending/outbox kept for bounded retry; draft kept.
      expect(c.pendingFor('g1').length, 1);
      expect(c.draftFor('g1'), 'hello draft');
      expect(await c.editMessage('g1', 'e1', 'edited'), isFalse);
      expect(c.lastWriteErrorCode, 'unavailable');
    });
  });
}
