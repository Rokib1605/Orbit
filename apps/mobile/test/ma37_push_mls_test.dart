import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/auth_session.dart';
import 'package:orbit/core/network.dart';
import 'package:orbit/m04/attachments.dart'
    show FakePushTokenRegistry, NotificationPermissionState;
import 'package:orbit/m04/connected.dart';
import 'package:orbit/m04/notifications.dart';
import 'package:orbit/m04/push_backend.dart';

/// MA37 — push adapter (a07 exact shapes, content-free, no
/// dispatch claim) + MLS-suspended send/edit UX (`unavailable`,
/// draft/outbox kept, "sending paused"). Fake transport only.
void main() {
  group('push repository exact shapes', () {
    BackendPushRepository repo(
      Future<dynamic> Function(String, Map<String, dynamic>) t,
    ) => BackendPushRepository(AddaRpcGateway(t, sleep: (_) async {}));

    test('register/unregister exact payloads and results', () async {
      final seen = <(String, Map<String, dynamic>)>[];
      final r = repo((o, d) async {
        seen.add((o, d));
        return o == 'push_register'
            ? {'provider': 'fcm', 'registered': true}
            : {'provider': 'fcm', 'registered': false};
      });
      await r.register(PushProvider.fcm, 't' * 32);
      await r.unregister(PushProvider.fcm);
      expect(seen[0].$1, 'push_register');
      expect(seen[0].$2, {'provider': 'fcm', 'token': 't' * 32});
      expect(seen[1].$2, {'provider': 'fcm'});
    });

    test('token length validated without RPC; bad results fail', () async {
      var calls = 0;
      final r = repo((o, d) async {
        calls++;
        return {'provider': 'apns', 'registered': true, 'extra': 1};
      });
      await expectLater(
        r.register(PushProvider.fcm, 'short'),
        throwsA(isA<PushBackendUnavailable>()),
      );
      await expectLater(
        r.register(PushProvider.fcm, 't' * 513),
        throwsA(isA<PushBackendUnavailable>()),
      );
      expect(calls, 0);
      await expectLater(
        r.register(PushProvider.fcm, 't' * 32),
        throwsA(isA<PushBackendUnavailable>()),
      );
    });
  });

  group('push controller lifecycle', () {
    PushRegistrationController controller(
      Future<dynamic> Function(String, Map<String, dynamic>) t, {
      bool enabled = true,
    }) => PushRegistrationController(
      FakePushTokenRegistry(),
      backend: BackendPushRepository(AddaRpcGateway(t, sleep: (_) async {})),
      pushFlags: PushBackendFlags(backendPush: enabled),
    );

    test('flag off and synthetic token never reach backend', () async {
      var calls = 0;
      Future<dynamic> t(String o, Map<String, dynamic> d) async {
        calls++;
        return {'provider': 'fcm', 'registered': true};
      }

      final off = controller(t, enabled: false);
      expect(
        await off.registerBackend(
          accountId: 'me',
          permission: NotificationPermissionState.granted,
          provider: PushProvider.fcm,
          token: 't' * 32,
          tokenIsSynthetic: false,
        ),
        isFalse,
      );
      expect(off.notice, pushBackendOffLabel);
      final on = controller(t);
      expect(
        await on.registerBackend(
          accountId: 'me',
          permission: NotificationPermissionState.granted,
          provider: PushProvider.fcm,
          token: 'synthetic-token-me-1',
          tokenIsSynthetic: true,
        ),
        isFalse,
      );
      expect(calls, 0);
    });

    test('register, account switch unregisters, logout unregisters', () async {
      final seen = <String>[];
      final c = controller((o, d) async {
        seen.add(o);
        return {'provider': d['provider'], 'registered': o == 'push_register'};
      });
      expect(
        await c.registerBackend(
          accountId: 'me',
          permission: NotificationPermissionState.granted,
          provider: PushProvider.fcm,
          token: 't' * 32,
          tokenIsSynthetic: false,
        ),
        isTrue,
      );
      expect(c.state, PushRegistrationState.registeredBackendNoDispatch);
      expect(c.notice, pushRegisteredNoDispatchLabel);
      // Account switch: previous registration removed first.
      expect(
        await c.registerBackend(
          accountId: 'other',
          permission: NotificationPermissionState.granted,
          provider: PushProvider.apns,
          token: 'u' * 32,
          tokenIsSynthetic: false,
        ),
        isTrue,
      );
      expect(seen, ['push_register', 'push_unregister', 'push_register']);
      await c.unregister();
      expect(seen.last, 'push_unregister');
      expect(c.state, PushRegistrationState.unregistered);
    });

    test('logout_all hook runs before logout_all, failure tolerated', () async {
      final order = <String>[];
      final auth = AuthSessionController(
        repository: BackendAuthRepository(
          AddaRpcGateway((o, d) async {
            order.add(o);
            return {'ended': 2};
          }, sleep: (_) async {}),
        ),
        onBeforeLogoutAll: () async {
          order.add('push_unregister');
          throw StateError('best effort');
        },
      );
      addTearDown(auth.dispose);
      expect(await auth.logoutAll(), 2);
      expect(order, ['push_unregister', 'logout_all']);
    });
  });

  group('MLS-suspended send/edit (unavailable)', () {
    String enc(String t) =>
        base64Url.encode(utf8.encode(t)).replaceAll('=', '');

    Future<MultiRoomController> setup(
      Future<dynamic> Function(String, Json) rpc,
    ) async {
      final c = MultiRoomController(rpc: rpc, accountId: 'me');
      addTearDown(c.dispose);
      await c.loadInbox(refresh: true);
      return c;
    }

    Future<dynamic> baseRpc(
      String op,
      Json data, {
      required bool suspendWrites,
    }) async {
      switch (op) {
        case 'inbox':
          return {
            'rooms': [
              {
                'room': 'g1',
                'kind': 'group',
                'owner': 'me',
                'rev': 1,
                'floor': 0,
                'seq': 1,
                'members': ['me', 'nila'],
                'unread': 0,
                'lastMessage': null,
              },
            ],
            'nextCursor': null,
          };
        case 'sync_all':
          return {
            'rooms': {
              'g1': {
                'rev': 1,
                'floor': 0,
                'events': [
                  {
                    'id': 'e1',
                    'room': 'g1',
                    'seq': 1,
                    'sender': 'me',
                    'deviceId': 'd1',
                    'clientId': 'seed-1',
                    'rev': 1,
                    'envelope': enc('hello'),
                    'reply': null,
                    'kind': 'message',
                    'target': null,
                    'at': '2026-12-25T10:00:00Z',
                  },
                ],
                'next': 1,
                'receipts': <dynamic>[],
                'more': false,
              },
            },
            'waitedMs': 0,
          };
        case 'send':
        case 'edit':
          if (suspendWrites) {
            throw const ConnectedFailure('unavailable');
          }
          return {
            'event': {
              'id': 'e2',
              'room': 'g1',
              'seq': 2,
              'sender': 'me',
              'deviceId': 'd1',
              'clientId': data['clientId'],
              'rev': 1,
              'envelope': data['envelope'],
              'reply': null,
              'kind': 'message',
              'target': data['target'],
              'at': '2026-12-25T10:01:00Z',
            },
          };
        default:
          throw ConnectedFailure('unsupported_operation:$op');
      }
    }

    test('send unavailable: paused, outbox kept, not delivered', () async {
      final c = await setup((o, d) => baseRpc(o, d, suspendWrites: true));
      c.setDraft('g1', 'draft text');
      expect(await c.sendMessage('g1', 'paused hello'), isFalse);
      expect(c.isSendingPaused('g1'), isTrue);
      expect(c.lastWriteErrorCode, 'unavailable');
      expect(c.draftFor('g1'), 'draft text');
      expect(c.outboxEntries, hasLength(1));
      final pending = c.messagesFor('g1').last;
      expect(pending.pending, isTrue);
      expect(pending.failed, isTrue);
      expect(
        MultiRoomController.sendingPausedLabel,
        contains('Sending paused'),
      );
      expect(
        MultiRoomController.sendingPausedLabel,
        contains('not been delivered'),
      );
    });

    test('edit unavailable: paused; success clears paused', () async {
      var suspend = true;
      final c = await setup((o, d) => baseRpc(o, d, suspendWrites: suspend));
      expect(await c.editMessage('g1', 'e1', 'edited'), isFalse);
      expect(c.isSendingPaused('g1'), isTrue);
      suspend = false;
      expect(await c.sendMessage('g1', 'again'), isTrue);
      expect(c.isSendingPaused('g1'), isFalse);
    });
  });
}
