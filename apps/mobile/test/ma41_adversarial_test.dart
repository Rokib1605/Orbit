// MA41 — adversarial self-review regression tests.
// Auth generation guards, account-switch/logout purge,
// secret-logging/redaction, and parser fuzzing (meetup /
// history / push / flags / MLS welcome / sessions / inbox).
// Malformed input must fail closed with no partial state.
import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/auth_session.dart';
import 'package:orbit/core/diagnostics.dart';
import 'package:orbit/core/mls.dart';
import 'package:orbit/core/network.dart';
import 'package:orbit/m04/connected.dart';
import 'package:orbit/m04/meetup_backend.dart';
import 'package:orbit/m04/push_backend.dart';

typedef Json = Map<String, dynamic>;

Json sessionJson({bool current = true}) => {
  'id': 'sess-1',
  'deviceId': 'dev-1',
  'createdAt': '2026-12-22T10:00:00Z',
  'accessUntil': '2027-01-01T00:00:00Z',
  'expiresAt': '2027-01-02T00:00:00Z',
  'current': current,
};

AuthSessionController authWith(
  Future<dynamic> Function(String, Json) transport, {
  CredentialProvider? credentials,
  void Function()? onCleared,
}) => AuthSessionController(
  repository: BackendAuthRepository(
    AddaRpcGateway(transport, sleep: (_) async {}),
  ),
  credentials: credentials ?? InMemoryCredentialProvider('tok'),
  onSensitiveStateCleared: onCleared,
);

class ThrowingClearCredentials implements CredentialProvider {
  String? token = 'tok';
  @override
  Future<String?> accessToken() async => token;
  @override
  Future<void> clear() async => throw StateError('vault unavailable');
}

Json roomJson(String room, {int seq = 0}) => {
  'room': room,
  'kind': 'direct',
  'owner': 'me',
  'rev': 1,
  'seq': seq,
  'floor': 0,
  'members': ['me', 'peer'],
  'unread': 0,
  'pinned': false,
  'archived': false,
  'muteUntil': null,
  'lastMessage': null,
};

Json meetupJson(String id, {String room = 'g1'}) => {
  'id': id,
  'room': room,
  'title': 'Tea',
  'location': 'Park',
  'startsAt': '2027-01-01T10:00:00Z',
  'createdBy': 'me',
  'cancelledAt': null,
  'going': 1,
  'myRsvp': null,
};

Json historyEvent(int seq, {String? id, String kind = 'message'}) => {
  'id': id ?? 'e$seq',
  'room': 'g1',
  'seq': seq,
  'sender': 'nila',
  'deviceId': 'dev-nila',
  'clientId': 'seed-$seq',
  'rev': 1,
  'envelope': base64Url.encode(utf8.encode('msg $seq')),
  'reply': null,
  'kind': kind,
  'target': null,
  'at': '2026-12-25T10:00:00Z',
};

Json historyPage(List<Json> events) => {
  'rev': 1,
  'floor': 0,
  'events': events,
  'nextBefore': null,
  'more': false,
};

void main() {
  group('MA41 auth generation + purge', () {
    test('restore with no current session purges credentials', () async {
      var cleared = false;
      final creds = InMemoryCredentialProvider('tok');
      final c = authWith(
        (op, data) async => [sessionJson(current: false)],
        credentials: creds,
        onCleared: () => cleared = true,
      );
      await c.restore();
      expect(c.phase, AuthSessionPhase.authRequired);
      expect(await creds.accessToken(), isNull);
      expect(cleared, isTrue);
      c.dispose();
    });

    test('stale restore cannot resurrect signed-out state', () async {
      final gate = Completer<dynamic>();
      var calls = 0;
      final c = authWith((op, data) {
        calls++;
        if (op == 'sessions_list' && calls == 1) return gate.future;
        return Future.value([sessionJson()]);
      });
      final restoring = c.restore();
      await Future<void>.delayed(Duration.zero);
      await c.logout();
      expect(c.phase, AuthSessionPhase.signedOut);
      gate.complete([sessionJson()]);
      await restoring;
      expect(c.phase, AuthSessionPhase.signedOut);
      expect(c.sessions, isEmpty);
      c.dispose();
    });

    test('logoutAll server failure still purges this device', () async {
      var cleared = false;
      final creds = InMemoryCredentialProvider('tok');
      final c = authWith(
        (op, data) async {
          if (op == 'sessions_list') return [sessionJson()];
          throw ApiException.fromCode('network_unavailable');
        },
        credentials: creds,
        onCleared: () => cleared = true,
      );
      await c.restore();
      expect(c.isVerified, isTrue);
      await expectLater(c.logoutAll(), throwsA(isA<ApiException>()));
      expect(c.phase, AuthSessionPhase.signedOut);
      expect(c.sessions, isEmpty);
      expect(await creds.accessToken(), isNull);
      expect(cleared, isTrue);
      c.dispose();
    });

    test('credential-clear failure never skips sensitive purge', () async {
      var cleared = false;
      diagnosticsLog.record(DiagnosticCategory.auth, 'probe_event');
      final c = authWith(
        (op, data) async => [sessionJson()],
        credentials: ThrowingClearCredentials(),
        onCleared: () => cleared = true,
      );
      await c.restore();
      await c.logout();
      expect(c.phase, AuthSessionPhase.signedOut);
      expect(cleared, isTrue);
      expect(diagnosticsLog.events, isEmpty);
      c.dispose();
    });

    test('restore drops previous account device list', () async {
      final c = authWith((op, data) async {
        if (op == 'sessions_list') return [sessionJson()];
        return [
          {'id': 'dev-1', 'label': 'Phone', 'current': true},
        ];
      });
      await c.restore();
      await c.refreshDevices();
      expect(c.devices, hasLength(1));
      final restoring = c.restore();
      // Devices cleared synchronously at restore start.
      expect(c.devices, isEmpty);
      await restoring;
      expect(c.isVerified, isTrue);
      expect(c.devices, isEmpty);
      c.dispose();
    });
  });

  group('MA41 connected purge + inbox fail-closed', () {
    MultiRoomController controller(
      Future<dynamic> Function(String, Json) rpc,
    ) => MultiRoomController(rpc: rpc, accountId: 'alice');

    test('switch/logout/revoke clear diagnostics + error state', () async {
      final c = controller((op, data) async {
        if (op == 'inbox')
          return {
            'rooms': [roomJson('r1')],
            'nextCursor': null,
          };
        throw const ConnectedFailure('sign_in');
      });
      await c.loadInbox(refresh: true);
      c.setDraft('r1', 'alice draft');
      diagnosticsLog.record(DiagnosticCategory.sync, 'probe_event');
      await c.switchAccount('bob');
      expect(c.rooms, isEmpty);
      expect(c.draftFor('r1'), '');
      expect(diagnosticsLog.events, isEmpty);
      diagnosticsLog.record(DiagnosticCategory.sync, 'probe_event');
      await c.logoutLocal();
      expect(diagnosticsLog.events, isEmpty);
      c.dispose();
    });

    test('malformed inbox page mutates nothing (no partial state)', () async {
      var page = 0;
      final c = controller((op, data) async {
        page++;
        if (page == 1) {
          return {
            'rooms': [roomJson('keep', seq: 3)],
            'nextCursor': null,
          };
        }
        // Second entry malformed: wrong type + negative seq.
        return {
          'rooms': [
            roomJson('new'),
            {...roomJson('bad'), 'seq': -5, 'kind': 42},
          ],
          'nextCursor': null,
        };
      });
      await c.loadInbox(refresh: true);
      c.setDraft('keep', 'do not lose');
      await expectLater(
        c.loadInbox(refresh: true),
        throwsA(
          isA<ConnectedFailure>().having((e) => e.code, 'code', 'bad_response'),
        ),
      );
      expect(c.rooms.map((r) => r.room), ['keep']);
      expect(c.draftFor('keep'), 'do not lose');
      c.dispose();
    });

    test('inbox rejects oversized page, dup rooms, bad cursor', () async {
      for (final bad in <Json>[
        {
          'rooms': [for (var i = 0; i < 501; i++) roomJson('r$i')],
          'nextCursor': null,
        },
        {
          'rooms': [roomJson('r1'), roomJson('r1')],
          'nextCursor': null,
        },
        {
          'rooms': [roomJson('r1')],
          'nextCursor': 'bad cursor\nwith controls',
        },
        {
          'rooms': [
            {
              ...roomJson('r1'),
              'members': ['me', 7],
            },
          ],
          'nextCursor': null,
        },
        {
          'rooms': [
            {...roomJson('r1'), 'muteUntil': '2026-13-40T25:00:00Z'},
          ],
          'nextCursor': null,
        },
      ]) {
        final c = controller((op, data) async => bad);
        await expectLater(
          c.loadInbox(refresh: true),
          throwsA(isA<ConnectedFailure>()),
        );
        expect(c.rooms, isEmpty);
        c.dispose();
      }
    });

    test('sync payload wrong types fail per-room, never crash', () async {
      final c = controller((op, data) async {
        if (op == 'inbox') {
          return {
            'rooms': [roomJson('r1')],
            'nextCursor': null,
          };
        }
        return {
          'rooms': {
            'r1': {
              'rev': 'one',
              'floor': -1,
              'events': [
                {'room': 'r1', 'seq': 'two', 'id': 'e1', 'kind': 'message'},
              ],
              'next': 1.5,
              'receipts': [
                {'accountId': 'peer', 'through': 'x'},
              ],
              'more': false,
            },
          },
        };
      });
      await c.loadInbox(refresh: true);
      await c.syncAll();
      expect(c.roomError('r1'), 'bad_response');
      expect(c.cursorFor('r1'), 0);
      c.dispose();
    });

    test('room summary parser rejects control/huge/unknown values', () {
      for (final bad in <Json>[
        {...roomJson('r1'), 'room': 'r\u00001'},
        {...roomJson('r1'), 'room': 'x' * 129},
        {...roomJson('r1'), 'kind': 'channel'},
        {...roomJson('r1'), 'unread': 1.5},
        {...roomJson('r1'), 'pinned': 'yes'},
        {
          ...roomJson('r1'),
          'lastMessage': {'id': 'm1', 'seq': -1, 'sender': 'peer'},
        },
      ]) {
        expect(() => ConnectedRoomSummary.fromJson(bad), throwsFormatException);
      }
      expect(decodeEnvelopePreview('A' * 70000), isNull);
    });
  });

  group('MA41 diagnostics redaction', () {
    test('JSON-quoted secrets and phone numbers are redacted', () {
      final out = redactText(
        '{"accessToken": "shortsecret1", "password": "hunter2", '
        '"refresh_token":"abc123"} call +8801712345678 or 017-1234-5678',
      );
      for (final secret in [
        'shortsecret1',
        'hunter2',
        'abc123',
        '+8801712345678',
        '017-1234-5678',
      ]) {
        expect(out, isNot(contains(secret)), reason: secret);
      }
    });

    test('snapshot appVersion/count keys cannot smuggle free text', () {
      final snapshot = DiagnosticsSnapshot(
        appVersion: 'meet me at home tonight',
        generatedAt: DateTime.utc(2026, 12, 26),
        connectionState: 'preview',
        environment: 'lab',
        counts: const {'conversations': 2, 'private message text': 1},
        events: const [],
      );
      final text = snapshot.exportText();
      expect(text, isNot(contains('meet me at home')));
      expect(text, isNot(contains('private message text')));
      expect(text, contains('"conversations": 2'));
      expect(text, contains('redacted_count_0'));
    });

    test('server error codes are machine-shaped or collapsed', () {
      expect(ApiException.fromCode('rate_limited').code, 'rate_limited');
      expect(
        ApiException.fromCode('Bearer abcdefghijklmnop').code,
        'bad_response',
      );
      expect(ApiException.fromCode('x' * 500).code, 'bad_response');
      expect(ApiException.fromCode('bad\ncode').code, 'bad_response');
    });
  });

  group('MA41 parser fuzzing', () {
    test('strict ISO rejects overflow dates and offsets', () {
      for (final bad in [
        '2026-13-01T00:00:00Z',
        '2026-02-30T00:00:00Z',
        '2026-01-01T25:00:00Z',
        '2026-01-01T00:00:60Z',
        '2026-01-01T00:00:00+99:99',
        '2026-01-01T00:00:00+15:00',
        '2026-01-01 00:00:00Z',
        '2026-01-01T00:00:00',
        '2026-01-01',
      ]) {
        expect(parseStrictIso8601(bad), isNull, reason: bad);
        expect(parseStrictIsoStartsAt(bad), isNull, reason: bad);
      }
      expect(parseStrictIso8601('2026-12-27T16:00:00+06:00'), isNotNull);
      expect(parseStrictIso8601('2024-02-29T00:00:00Z'), isNotNull);
    });

    test('session/device parsers fail closed on fuzz', () {
      for (final bad in <Object?>[
        {...sessionJson(), 'accessUntil': '2027-13-01T00:00:00Z'},
        {...sessionJson(), 'id': ''},
        {...sessionJson(), 'id': 'x' * 129},
        {...sessionJson(), 'deviceId': 'dev\u0007ice'},
        {...sessionJson(), 'createdAt': 12345},
        'not-a-map',
        null,
      ]) {
        expect(() => BackendSession.parse(bad), throwsA(isA<ApiException>()));
      }
      for (final bad in <Object?>[
        {'id': 'd1', 'lastSeenAt': 'yesterday-ish'},
        {'id': 'd1', 'label': 'x' * 257},
        {'id': 'd1', 'keyThumbprint': 42},
        {'id': ''},
      ]) {
        expect(() => BackendDevice.parse(bad), throwsA(isA<ApiException>()));
      }
      expect(BackendDevice.parse({'id': 'd1', 'label': ''}).label, isNull);
    });

    test('logout_all ended must be a bounded non-negative int', () async {
      for (final ended in [-1, 1.5, 100001, '3', null]) {
        final repo = BackendAuthRepository(
          AddaRpcGateway(
            (op, data) async => {'ended': ended},
            sleep: (_) async {},
          ),
        );
        await expectLater(repo.logoutAll(), throwsA(isA<ApiException>()));
      }
      final ok = BackendAuthRepository(
        AddaRpcGateway((op, data) async => {'ended': 3}),
      );
      expect(await ok.logoutAll(), 3);
    });

    test('meetup parser fuzz: control chars, bounds, dup ids', () async {
      for (final bad in <Json>[
        {...meetupJson('m1'), 'title': 'Tea\u0007time'},
        {...meetupJson('m1'), 'location': 'x' * 201},
        {...meetupJson('m1'), 'id': 'x' * 129},
        {...meetupJson('m1'), 'startsAt': '2027-01-01T10:00:00+99:99'},
        {...meetupJson('m1'), 'going': -1},
        {...meetupJson('m1'), 'going': 1.5},
        {...meetupJson('m1'), 'extra': true},
      ]) {
        expect(
          () => BackendMeetup.parse(bad, room: 'g1'),
          throwsA(isA<MeetupBackendUnavailable>()),
        );
      }
      final repo = BackendMeetupRepository(
        AddaRpcGateway(
          (op, data) async => [meetupJson('m1'), meetupJson('m1')],
          sleep: (_) async {},
        ),
        clock: () => DateTime.utc(2026, 12, 26),
        flags: const MeetupBackendFlags(backendMeetups: true),
      );
      await expectLater(
        repo.list('g1'),
        throwsA(isA<MeetupBackendUnavailable>()),
      );
    });

    test('history parser fuzz: kind, dup id, dates, bounds', () {
      for (final bad in <Json>[
        historyPage([historyEvent(2, kind: 'admin')]),
        historyPage([historyEvent(2), historyEvent(1, id: 'e2')]),
        historyPage([
          {...historyEvent(1), 'at': '2026-13-01T00:00:00Z'},
        ]),
        historyPage([
          {...historyEvent(1), 'envelope': 'A' * 65537},
        ]),
        historyPage([
          {...historyEvent(1), 'sender': 'ni\u0000la'},
        ]),
        historyPage([
          {...historyEvent(1), 'seq': 1.5},
        ]),
        historyPage([
          {...historyEvent(1), 'reply': 'x' * 129},
        ]),
      ]) {
        expect(
          () => BackendHistoryRepository.parsePage(bad, room: 'g1'),
          throwsA(isA<HistoryBackendUnavailable>()),
        );
      }
      expect(
        BackendHistoryRepository.parsePage(
          historyPage([historyEvent(1)]),
          room: 'g1',
        ).events,
        hasLength(1),
      );
    });

    test('push token rejects whitespace/control; flags bounded', () async {
      final repo = BackendPushRepository(
        AddaRpcGateway((op, data) async => fail('must not call gateway')),
      );
      for (final token in [
        'abcd efgh ijkl mnop',
        'abcdefghijklmnop\n',
        'abcdefghijklmno\u0007p',
      ]) {
        await expectLater(
          repo.register(PushProvider.fcm, token),
          throwsA(isA<PushBackendUnavailable>()),
        );
      }
      expect(() => parseFlagSpec('b05:on,' * 60), throwsFormatException);
      try {
        parseFlagSpec('secret-material-here:on');
        fail('should throw');
      } on FormatException catch (e) {
        expect(e.toString(), isNot(contains('secret-material')));
      }
      expect(parseFlagSpec('b05:on,core:on'), {
        BackendFlag.b05,
        BackendFlag.core,
      });
    });

    test('meetup controller stale refresh cannot overwrite room', () async {
      final gate = Completer<dynamic>();
      var calls = 0;
      final repo = BackendMeetupRepository(
        AddaRpcGateway((op, data) {
          calls++;
          if (calls == 1) return gate.future;
          return Future.value([meetupJson('m-b', room: 'room-b')]);
        }, sleep: (_) async {}),
        clock: () => DateTime.utc(2026, 12, 26),
        flags: const MeetupBackendFlags(backendMeetups: true),
      );
      final c = MeetupBackendController(
        me: 'me',
        flags: const MeetupBackendFlags(backendMeetups: true),
        repository: repo,
        clock: () => DateTime.utc(2026, 12, 26),
      );
      final stale = c.refresh('room-a');
      await c.refresh('room-b');
      expect(c.meetups.map((m) => m.id), ['m-b']);
      gate.complete([meetupJson('m-a', room: 'room-a')]);
      expect(await stale, isFalse);
      expect(c.room, 'room-b');
      expect(c.meetups.map((m) => m.id), ['m-b']);
      c.dispose();
    });
  });

  group('MA41 MLS welcome claim', () {
    MlsCoordinator coordinator(
      Future<dynamic> Function(String, Json) rpc, {
      FakeMlsEngine? engine,
    }) => MlsCoordinator(
      engine: engine ?? FakeMlsEngine(),
      stateStore: FakeMlsStateStore(),
      rpc: rpc,
      accountId: 'a1',
      deviceId: 'd1',
      credentialThumbprint: 'a' * 43,
      gate: MlsFeatureGate.lab,
    );

    Future<dynamic> stateRpc(String op, Json data) async => {
      'room': data['room'],
      'epoch': 1,
      'rosterHash': 'h',
      'suspended': false,
      'pendingRekeys': 0,
      'members': [
        {'accountId': 'a1', 'deviceId': 'd1'},
      ],
    };

    String blob(String seed) => base64Url
        .encode(utf8.encode('synthetic-mls:welcome:$seed'))
        .replaceAll('=', '');

    test('malformed tail entry processes nothing (no partial)', () async {
      final engine = FakeMlsEngine();
      final c = coordinator((op, data) async {
        if (op == 'mls_welcome_claim') {
          return [
            {'id': 'w1', 'room': 'r1', 'epoch': 1, 'welcome': blob('a')},
            {'id': 'w2', 'room': 'r2', 'epoch': -1, 'welcome': blob('b')},
          ];
        }
        return stateRpc(op, data);
      }, engine: engine);
      await expectLater(c.claimWelcomes(), throwsA(isA<MlsUnavailable>()));
      expect(engine.groups, isEmpty);
    });

    test('failed welcome stays claimable on retry', () async {
      var claim = 0;
      final c = coordinator((op, data) async {
        if (op == 'mls_welcome_claim') {
          claim++;
          return [
            {
              'id': 'w1',
              'room': 'r1',
              'epoch': 1,
              // First claim: invalid blob; retry: valid.
              'welcome': claim == 1 ? '!!!not-base64!!!' : blob('a'),
            },
          ];
        }
        return stateRpc(op, data);
      });
      // MA68: blob charset validated up front -> malformed, still claimable.
      await expectLater(c.claimWelcomes(), throwsA(isA<MlsUnavailable>()));
      expect(await c.claimWelcomes(), 1);
      expect(await c.claimWelcomes(), 0);
    });

    test('welcome fuzz: empty/oversized fields fail closed', () async {
      for (final bad in <List<dynamic>>[
        [
          {'id': '', 'room': 'r1', 'epoch': 0, 'welcome': blob('a')},
        ],
        [
          {'id': 'w1', 'room': '', 'epoch': 0, 'welcome': blob('a')},
        ],
        [
          {'id': 'w1', 'room': 'r1', 'epoch': 0, 'welcome': ''},
        ],
        [
          {'id': 'w1', 'room': 'r1', 'epoch': 1.5, 'welcome': blob('a')},
        ],
        [
          for (var i = 0; i < 101; i++)
            {'id': 'w$i', 'room': 'r1', 'epoch': 0, 'welcome': blob('a')},
        ],
      ]) {
        final c = coordinator((op, data) async => bad);
        await expectLater(c.claimWelcomes(), throwsA(isA<MlsUnavailable>()));
      }
    });
  });
}
