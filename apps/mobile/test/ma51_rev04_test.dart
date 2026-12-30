import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/mls.dart';
import 'package:orbit/core/network.dart';
import 'package:orbit/m04/account.dart' show sessionCapCopy, sessionFamilyCap;
import 'package:orbit/m04/attachments.dart' show AttachmentUnavailable;
import 'package:orbit/m04/call_signalling.dart';
import 'package:orbit/m04/history_backend.dart';
import 'package:orbit/m04/media.dart';
import 'package:orbit/m04/meetup_backend.dart';

/// MA51 REV-04 client shapes. Fake transports only; flags stay
/// off by default and nothing here claims live backend, E2EE,
/// media or delivery.
void main() {
  final now = DateTime.utc(2026, 12, 26, 12);
  final start = DateTime.utc(2026, 12, 28, 10);

  AddaRpcGateway gateway(
    Future<dynamic> Function(String, Map<String, dynamic>) t,
  ) => AddaRpcGateway(t, sleep: (_) async {});

  group('hidden stubs + blocked receipts privacy', () {
    Map<String, dynamic> page(List<dynamic> events) => {
      'rev': 1,
      'floor': 0,
      'events': events,
      'nextBefore': null,
      'more': false,
    };

    test('blocked-sender heart stub renders neutral, no sender', () {
      final parsed = BackendHistoryRepository.parsePage(
        page([
          {'room': 'r1', 'seq': 5, 'rev': 1, 'kind': 'hidden'},
        ]),
        room: 'r1',
      );
      expect(parsed.hiddenStubCount, 1);
      expect(isHistoryHiddenStub(parsed.events.single), isTrue);
      expect(parsed.events.single.containsKey('sender'), isFalse);
      expect(historyHiddenStubLabel, 'Message unavailable');
    });

    test('stub leaking sender/reason and receipts field rejected', () {
      for (final bad in [
        page([
          {
            'room': 'r1',
            'seq': 5,
            'rev': 1,
            'kind': 'hidden',
            'sender': 'blocked-person',
          },
        ]),
        {...page([]), 'receipts': []},
      ]) {
        expect(
          () => BackendHistoryRepository.parsePage(bad, room: 'r1'),
          throwsA(isA<HistoryBackendUnavailable>()),
        );
      }
    });
  });

  group('meetup_create clientId idempotency', () {
    Map<String, dynamic> meetupJson({int going = 0, bool? myRsvp}) => {
      'id': 'm1',
      'room': 'room-1',
      'title': 'Adda picnic',
      'location': null,
      'startsAt': start.toIso8601String(),
      'createdBy': 'host',
      'cancelledAt': null,
      'going': going,
      'myRsvp': myRsvp,
    };

    test('exact payload with clientId; replay with RSVPs accepted', () async {
      late Map<String, dynamic> data;
      final repo = BackendMeetupRepository(
        gateway((op, d) async {
          data = d;
          // Idempotent replay: RSVPs already joined.
          return meetupJson(going: 2, myRsvp: true);
        }),
        clock: () => now,
        flags: const MeetupBackendFlags(backendMeetups: true),
      );
      final created = await repo.create(
        room: 'room-1',
        startsAtUtc: start,
        title: 'Adda picnic',
        clientId: 'draft-1',
      );
      expect(data, {
        'room': 'room-1',
        'startsAt': start.toIso8601String(),
        'title': 'Adda picnic',
        'clientId': 'draft-1',
      });
      expect(created.goingCount, 2);
    });

    test('invalid clientId fails locally, no RPC', () async {
      var calls = 0;
      final repo = BackendMeetupRepository(
        gateway((op, d) async {
          calls++;
          return meetupJson();
        }),
        clock: () => now,
        flags: const MeetupBackendFlags(backendMeetups: true),
      );
      await expectLater(
        repo.create(
          room: 'room-1',
          startsAtUtc: start,
          title: 'Adda picnic',
          clientId: ' padded ',
        ),
        throwsA(isA<MeetupBackendUnavailable>()),
      );
      expect(calls, 0);
    });

    test('controller reuses clientId on retry, new id on edit', () async {
      final sent = <Map<String, dynamic>>[];
      var fail = true;
      var minted = 0;
      final c = MeetupBackendController(
        me: 'me',
        flags: const MeetupBackendFlags(backendMeetups: true),
        repository: BackendMeetupRepository(
          gateway((op, d) async {
            sent.add(d);
            if (fail) throw ApiException.fromCode('unavailable');
            return meetupJson();
          }),
          clock: () => now,
          flags: const MeetupBackendFlags(backendMeetups: true),
        ),
        clientIdFactory: () => 'draft-${++minted}',
        clock: () => now,
      )..room = 'room-1';
      expect(
        await c.create(
          roomId: 'room-1',
          startsAtUtc: start,
          title: 'Adda picnic',
        ),
        isNull,
      );
      fail = false;
      expect(
        await c.create(
          roomId: 'room-1',
          startsAtUtc: start,
          title: 'Adda picnic',
        ),
        isNotNull,
      );
      expect(sent.map((d) => d['clientId']), ['draft-1', 'draft-1']);
      // Edited draft is a new meetup intent: new clientId.
      await c.create(
        roomId: 'room-1',
        startsAtUtc: start,
        title: 'Adda picnic',
      );
      expect(sent.last['clientId'], 'draft-2');
      // Replay dedupes by id in the local list.
      expect(c.meetups.where((m) => m.id == 'm1'), hasLength(1));
    });
  });

  group('MLS roster hiding + reset', () {
    MlsCoordinator coordinator(
      Future<dynamic> Function(String, Map<String, dynamic>) rpc,
    ) => MlsCoordinator(
      engine: FakeMlsEngine(),
      stateStore: FakeMlsStateStore(),
      rpc: rpc,
      accountId: 'a1',
      deviceId: 'd1',
      credentialThumbprint: 'a' * 43,
      gate: MlsFeatureGate.lab,
    );

    test('non-roster hidden form: not visible, send fails closed', () async {
      final c = coordinator(
        (op, data) async => {
          'room': 'r1',
          'epoch': 3,
          'rosterHash': 'h3',
          'suspended': false,
          'members': <dynamic>[],
          'pendingRekeys': 0,
        },
      );
      final state = await c.refreshState('r1');
      expect(state.rosterVisible, isFalse);
      expect(state.memberDeviceIds, isEmpty);
      expect(c.indicatorFor('r1'), EncryptionIndicator.notEstablished);
      expect(
        () => c.assertSendAllowed('r1', 3),
        throwsA(isA<MlsUnavailable>()),
      );
    });

    test('roster without this device is discarded, not retained', () async {
      final c = coordinator(
        (op, data) async => {
          'room': 'r1',
          'epoch': 1,
          'rosterHash': 'h1',
          'suspended': false,
          'members': [
            {'accountId': 'a2', 'deviceId': 'd2'},
          ],
          'pendingRekeys': 0,
        },
      );
      final state = await c.refreshState('r1');
      expect(state.rosterVisible, isFalse);
      expect(state.memberDeviceIds, isEmpty);
    });

    test('hidden form with nonzero pending / bad reset rejected', () async {
      for (final bad in [
        {
          'room': 'r1',
          'epoch': 1,
          'rosterHash': 'h1',
          'suspended': false,
          'members': <dynamic>[],
          'pendingRekeys': 2,
        },
        {
          'room': 'r1',
          'epoch': 2,
          'rosterHash': 'h2',
          'suspended': false,
          'members': <dynamic>[],
          'pendingRekeys': 0,
          'reset': true,
        },
        {
          'room': 'r1',
          'epoch': 0,
          'rosterHash': 'h0',
          'suspended': false,
          'members': <dynamic>[],
          'pendingRekeys': 0,
          'surprise': true,
        },
      ]) {
        final c = coordinator((op, data) async => bad);
        await expectLater(c.refreshState('r1'), throwsA(isA<MlsUnavailable>()));
      }
    });

    test('DM epoch-0 reset wipes local group, not established', () async {
      var reset = false;
      final c = coordinator((op, data) async {
        if (op == 'mls_group_create') {
          return {
            'room': 'r1',
            'epoch': 0,
            'rosterHash': 'h0',
            'suspended': false,
          };
        }
        return {
          'room': 'r1',
          'epoch': 0,
          'rosterHash': 'h0',
          'suspended': false,
          'members': [
            {'accountId': 'a1', 'deviceId': 'd1'},
          ],
          'pendingRekeys': 0,
          if (reset) 'reset': true,
        };
      });
      await c.createGroup('r1');
      expect(c.groupState('r1'), isNotNull);
      reset = true;
      final state = await c.refreshState('r1');
      expect(state.reset, isTrue);
      expect(c.groupState('r1'), isNull);
      expect(c.isTombstoned('r1'), isTrue);
      expect(c.indicatorFor('r1'), EncryptionIndicator.notEstablished);
    });
  });

  group('call device binding + end clears signals', () {
    test(
      'only bound device; end clears cursor/signals, fails closed',
      () async {
        final ops = <String>[];
        final repo = BackendCallSignallingRepository(
          gateway((op, data) async {
            ops.add(op);
            if (op == 'call_signal_poll') {
              return {
                'signals': [
                  {
                    'seq': 1,
                    'kind': 'answer',
                    'payload': encodeCallSignalPayload([1]),
                  },
                ],
                'next': 1,
              };
            }
            return {'ok': true};
          }),
        );
        final session = CallSignalSession(
          repository: repo,
          callId: 'c1',
          boundDeviceId: 'd-accepting',
        );
        await expectLater(
          session.send(CallSignalKind.answer, [1], deviceId: 'd-other'),
          throwsA(isA<CallSignallingUnavailable>()),
        );
        await expectLater(
          session.poll(deviceId: 'd-other'),
          throwsA(isA<CallSignallingUnavailable>()),
        );
        expect(ops, isEmpty);
        final fresh = await session.poll(deviceId: 'd-accepting');
        expect(fresh.single.seq, 1);
        expect(session.cursor, 1);
        session.end();
        expect(session.signals, isEmpty);
        expect(session.cursor, 0);
        await expectLater(
          session.poll(deviceId: 'd-accepting'),
          throwsA(isA<CallSignallingUnavailable>()),
        );
        await expectLater(
          session.send(CallSignalKind.ice, [2], deviceId: 'd-accepting'),
          throwsA(isA<CallSignallingUnavailable>()),
        );
      },
    );

    test(
      'poll next behind seq / conflicting seq / extra field rejected (MA62)',
      () async {
        for (final bad in [
          {
            'signals': [
              {
                'seq': 1,
                'kind': 'ice',
                'payload': encodeCallSignalPayload([1]),
              },
            ],
            'next':
                0, // MA62: behind returned seq (filtered-tail next>seq is valid)
          },
          {
            'signals': [
              {
                'seq': 1,
                'kind': 'ice',
                'payload': encodeCallSignalPayload([1]),
              },
              {
                'seq': 1,
                'kind': 'ice',
                'payload': encodeCallSignalPayload([2]),
              },
            ],
          },
          {
            'signals': [
              {
                'seq': 1,
                'kind': 'ice',
                'payload': encodeCallSignalPayload([1]),
                'fromDevice': 'd9',
              },
            ],
          },
        ]) {
          final repo = BackendCallSignallingRepository(
            gateway((op, data) async => bad),
          );
          await expectLater(
            repo.pollSignals('c1'),
            throwsA(isA<CallSignallingUnavailable>()),
          );
        }
      },
    );
  });

  group('attachment_list afterId cursor', () {
    Map<String, dynamic> att(String id, {String room = 'room-1'}) => {
      'id': id,
      'room': room,
      'sizeBytes': 10,
      'kind': 'file',
      'status': 'ready',
    };

    test('exact payloads first/next page', () async {
      final sent = <Map<String, dynamic>>[];
      final repo = BackendAttachmentRepository(
        gateway((op, d) async {
          sent.add(d);
          return [att('a2')];
        }),
      );
      await repo.list('room-1');
      await repo.list('room-1', afterId: 'a1');
      expect(sent, [
        {'room': 'room-1'},
        {'room': 'room-1', 'afterId': 'a1'},
      ]);
    });

    test('wrong-room/duplicate page and bad cursor fail closed', () async {
      for (final bad in [
        [att('a1', room: 'room-2')],
        [att('a1'), att('a1')],
      ]) {
        final repo = BackendAttachmentRepository(gateway((op, d) async => bad));
        await expectLater(
          repo.list('room-1'),
          throwsA(isA<AttachmentUnavailable>()),
        );
      }
      var calls = 0;
      final repo = BackendAttachmentRepository(
        gateway((op, d) async {
          calls++;
          return [];
        }),
      );
      await expectLater(
        repo.list('room-1', afterId: ' '),
        throwsA(isA<AttachmentUnavailable>()),
      );
      expect(calls, 0);
    });
  });

  test('session cap copy states 5 families, sixth ends oldest', () {
    expect(sessionFamilyCap, 5);
    expect(sessionCapCopy, contains('5 live sign-in sessions per device'));
    expect(sessionCapCopy, contains('ends its oldest'));
  });
}
