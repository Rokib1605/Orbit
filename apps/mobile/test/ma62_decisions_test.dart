import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/chrome_l10n.dart';
import 'package:orbit/core/mls.dart';
import 'package:orbit/core/network.dart';
import 'package:orbit/m04/account.dart';
import 'package:orbit/m04/attachments.dart' show AttachmentUnavailable;
import 'package:orbit/m04/call_signalling.dart';
import 'package:orbit/m04/media.dart';
import 'package:orbit/m04/meetup_backend.dart';
import 'package:orbit/m04/poll_backend.dart';
import 'package:orbit/store.dart';
import 'package:orbit_delivery/phone.dart';

/// MA62 — Muse 1 decisions. Fake transports only; flags off;
/// no live backend/E2EE/delivery claim.
/// Notes (no code, per decision): (7) unread — no server
/// change, client unread handling unchanged. (9) scheduled/
/// pref exact keys — wait for exact contract keys; existing
/// MA56 generation guards stay, no new key guessing.
void main() {
  const pollId = '123e4567-e89b-42d3-a456-426614174000';
  const roomId = '123e4567-e89b-42d3-a456-426614174001';
  const otherRoom = '123e4567-e89b-42d3-a456-426614174099';
  final now = DateTime.utc(2026, 12, 26, 12);

  AddaRpcGateway gateway(
    Future<dynamic> Function(String, Map<String, dynamic>) t,
  ) => AddaRpcGateway(t, sleep: (_) async {});

  test('1 session cap copy only: 5 families/device, sixth ends oldest', () {
    expect(sessionFamilyCap, 5);
    expect(sessionCapCopy, contains('5 live sign-in sessions per device'));
    expect(sessionCapCopy, contains('already has 5 ends its oldest'));
    // No evictedSessionIds coding: copy is the whole surface.
    expect(sessionCapCopy, isNot(contains('evicted')));
  });

  group('2 poll convert room mismatch -> bad_response', () {
    Map<String, dynamic> convertJson(String room) => {
      'id': '123e4567-e89b-42d3-a456-426614174002',
      'room': room,
      'poll': pollId,
      'option': 0,
      'startsAt': now.add(const Duration(days: 3)).toIso8601String(),
      'duplicate': false,
    };
    BackendPollRepository repo(String room) => BackendPollRepository(
      gateway((op, data) async => convertJson(room)),
      flags: const PollBackendFlags(backendPolls: true),
      clock: () => now,
    );

    test('known poll room passed in; mismatch is bad_response', () async {
      final starts = now.add(const Duration(days: 3));
      final ok = await repo(
        roomId,
      ).convert(pollId, option: 0, startsAtUtc: starts, expectedRoom: roomId);
      expect(ok.room, roomId);
      await expectLater(
        repo(
          otherRoom,
        ).convert(pollId, option: 0, startsAtUtc: starts, expectedRoom: roomId),
        throwsA(
          isA<PollBackendUnavailable>().having(
            (e) => e.message,
            'message',
            'bad_response',
          ),
        ),
      );
      expect(
        () => BackendPollConversion.parse(
          convertJson(otherRoom),
          expectedRoom: roomId,
        ),
        throwsA(isA<PollBackendUnavailable>()),
      );
    });
  });

  group('3 meetup startsAt .sssZ truncate, never round', () {
    test('format/truncate helpers', () {
      final v = DateTime.utc(2027, 1, 2, 3, 4, 5, 123, 999);
      expect(formatStartsAtUtc(v), '2027-01-02T03:04:05.123Z');
      expect(truncateStartsAtUtc(v).microsecond, 0);
      expect(truncateStartsAtUtc(v).millisecond, 123);
    });

    test('create sends .sssZ and compares truncated instant', () async {
      late Map<String, dynamic> sent;
      final start = now.add(const Duration(days: 2, milliseconds: 123));
      final withMicros = start.add(const Duration(microseconds: 999));
      final repo = BackendMeetupRepository(
        gateway((op, data) async {
          sent = data;
          return {
            'id': 'm1',
            'room': 'r1',
            'title': null,
            'location': null,
            'startsAt': formatStartsAtUtc(start),
            'createdBy': 'me',
            'cancelledAt': null,
            'going': 0,
            'myRsvp': null,
          };
        }),
        clock: () => now,
        flags: const MeetupBackendFlags(backendMeetups: true),
      );
      final created = await repo.create(room: 'r1', startsAtUtc: withMicros);
      expect(sent['startsAt'], formatStartsAtUtc(start));
      expect(sent['startsAt'], endsWith('.123Z'));
      expect(created.startsAtUtc, truncateStartsAtUtc(withMicros));
    });
  });

  group('4 MLS unknown fields / epoch / seen FIFO', () {
    MlsCoordinator coordinator(
      Future<dynamic> Function(String, Map<String, dynamic>) rpc, {
      int seenIdCap = 10000,
    }) => MlsCoordinator(
      engine: FakeMlsEngine(),
      stateStore: FakeMlsStateStore(),
      rpc: rpc,
      accountId: 'a1',
      deviceId: 'd1',
      credentialThumbprint: 'a' * 43,
      gate: MlsFeatureGate.lab,
      seenIdCap: seenIdCap,
    );

    Map<String, dynamic> groupJson(int epoch, [Map<String, dynamic>? extra]) =>
        {
          'room': 'r1',
          'epoch': epoch,
          'rosterHash': 'h$epoch',
          'suspended': false,
          ...?extra,
        };

    test('create: unknown field and non-zero epoch rejected', () async {
      for (final bad in [
        groupJson(0, {'extra': 1}),
        groupJson(1),
      ]) {
        final c = coordinator((op, data) async => bad);
        await expectLater(c.createGroup('r1'), throwsA(isA<MlsUnavailable>()));
        expect(c.groupState('r1'), isNull);
      }
      final ok = coordinator((op, data) async => groupJson(0));
      expect((await ok.createGroup('r1')).epoch, 0);
    });

    test('commit: only prior+1, unknown fields rejected', () async {
      Future<MlsCoordinator> seeded(Map<String, dynamic> commit) async {
        final c = coordinator((op, data) async {
          switch (op) {
            case 'mls_group_create':
              return groupJson(0);
            case 'mls_key_package_claim':
              return {'package': 'c3ludGhldGljLWtw', 'lastResort': false};
            case 'mls_commit':
              return commit;
            case 'mls_welcome_queue':
              return {'queued': true};
            default:
              throw StateError(op);
          }
        });
        await c.createGroup('r1');
        return c;
      }

      for (final bad in [
        groupJson(0),
        groupJson(2),
        groupJson(1, {'x': 1}),
      ]) {
        final c = await seeded(bad);
        await expectLater(
          c.addMembers('r1', [(accountId: 'a2', deviceId: 'd2')]),
          throwsA(isA<MlsUnavailable>()),
        );
        expect(c.groupState('r1')!.epoch, 0);
      }
      final ok = await seeded(groupJson(1));
      final next = await ok.addMembers('r1', [
        (accountId: 'a2', deviceId: 'd2'),
      ]);
      expect(next.epoch, 1);
    });

    test('seen ids evict oldest FIFO, never clear-all', () async {
      final c = coordinator((op, data) async => groupJson(0), seenIdCap: 3);
      await c.createGroup('r1');
      final envelope = await c.encryptMessage('r1', 'hi');
      for (final id in ['m1', 'm2', 'm3']) {
        expect(await c.decryptMessage('r1', id, envelope, epoch: 0), 'hi');
      }
      // Recent ids still replay-protected at capacity.
      await expectLater(
        c.decryptMessage('r1', 'm3', envelope, epoch: 0),
        throwsA(isA<MlsDecryptFailure>()),
      );
      // m4 evicts only m1 (oldest); m2/m3 stay protected.
      expect(await c.decryptMessage('r1', 'm4', envelope, epoch: 0), 'hi');
      await expectLater(
        c.decryptMessage('r1', 'm2', envelope, epoch: 0),
        throwsA(isA<MlsDecryptFailure>()),
      );
      expect(await c.decryptMessage('r1', 'm1', envelope, epoch: 0), 'hi');
    });
  });

  group('5 call gaps filtered; cursor authoritative', () {
    Map<String, dynamic> signal(int seq) => {
      'seq': seq,
      'kind': 'ice',
      'payload': encodeCallSignalPayload([seq]),
    };
    BackendCallSignallingRepository repo(List<Object?> pages) {
      var page = 0;
      return BackendCallSignallingRepository(
        gateway((op, data) async => pages[page++]),
      );
    }

    test('next past filtered tail is the cursor, even empty page', () async {
      final page = await repo([
        {
          'signals': [signal(1), signal(3)],
          'next': 5,
        },
        {
          'signals': [signal(1), signal(3)],
          'next': 5,
        },
      ]).pollSignalsPage('c1');
      expect(page.signals.map((s) => s.seq), [1, 3]);
      expect(page.nextCursor, 5);

      final empty = await repo([
        {'signals': <dynamic>[], 'next': 7},
      ]).pollSignalsPage('c1', after: 5);
      expect(empty.signals, isEmpty);
      expect(empty.nextCursor, 7);
    });

    test('next behind a returned seq is malformed', () async {
      await expectLater(
        repo([
          {
            'signals': [signal(3)],
            'next': 2,
          },
        ]).pollSignalsPage('c1'),
        throwsA(isA<CallSignallingUnavailable>()),
      );
    });

    test('session advances over filtered seqs', () async {
      final session = CallSignalSession(
        repository: repo([
          {
            'signals': [signal(2)],
            'next': 4,
          },
          {
            'signals': [signal(2)],
            'next': 4,
          },
        ]),
        callId: 'c1',
        boundDeviceId: 'd1',
      );
      final fresh = await session.poll(deviceId: 'd1');
      expect(fresh.map((s) => s.seq), [2]);
      expect(session.cursor, 4);
    });
  });

  group('6 attachment extra fields fail closed', () {
    final redeemed = <String, dynamic>{
      'id': 'att-1',
      'room': 'r1',
      'sizeBytes': 10,
      'kind': 'file',
      'blobRef': 'blobref1',
      'sha256': 'a' * 43,
    };
    test('RedeemedAttachment exact keys', () {
      expect(RedeemedAttachment.parse(redeemed).id, 'att-1');
      for (final bad in [
        {...redeemed, 'status': 'ready'},
        {...redeemed, 'owner': 'x'},
        {...redeemed}..remove('sha256'),
      ]) {
        expect(
          () => RedeemedAttachment.parse(bad),
          throwsA(isA<AttachmentUnavailable>()),
        );
      }
    });

    test('grant extra fields fail closed', () async {
      final repo = BackendAttachmentRepository(
        gateway((op, data) async => {'grant': 'a' * 43, 'extra': 1}),
      );
      await expectLater(
        repo.grant('att-1'),
        throwsA(isA<AttachmentUnavailable>()),
      );
    });
  });

  group('8 synchronize partial -> bad_response, rev monotonic', () {
    Map<String, dynamic> room(int rev, [String alias = 'Nila']) => {
      'room': 'r1',
      'kind': 'direct',
      'rev': rev,
      'unread': 1,
      'members': ['me', 'nila'],
      'people': [
        {'uid': 'me', 'alias': 'Rokib'},
        {'uid': 'nila', 'alias': alias},
      ],
    };
    OrbitStore storeWith(PhoneInbox inbox) {
      final s = OrbitStore.linked(inbox);
      addTearDown(s.dispose);
      return s;
    }

    PhoneInbox inbox() => PhoneInbox(
      {
        'session': '123e4567-e89b-42d3-a456-426614174000',
        'uid': 'me',
        'alias': 'Rokib',
      },
      (_) async => throw StateError('offline'),
      (_) async {},
      () {},
    );

    test('partial/malformed is bad_response, state intact', () {
      final box = inbox()..rooms = [room(2)];
      final s = storeWith(box);
      box.rooms = [
        room(3, 'Changed'),
        {'room': 'r2', 'kind': 'direct', 'rev': 1},
      ];
      expect(
        s.synchronize,
        throwsA(
          isA<SynchronizeFailure>().having(
            (e) => e.code,
            'code',
            'bad_response',
          ),
        ),
      );
      expect(s.names['nila'], 'Nila');
      expect(s.serverRooms.keys, ['r1']);
    });

    test('rev rollback is bad_response; equal/higher rev applies', () {
      final box = inbox()..rooms = [room(2)];
      final s = storeWith(box);
      box.rooms = [room(1, 'Changed')];
      expect(s.synchronize, throwsA(isA<SynchronizeFailure>()));
      expect(s.names['nila'], 'Nila');
      box.rooms = [room(2, 'Changed')];
      s.synchronize();
      expect(s.names['nila'], 'Changed');
      box.rooms = [room(3, 'Again')];
      s.synchronize();
      expect(s.names['nila'], 'Again');
    });
  });

  group('10 stable codes: unknown generic, never raw server text', () {
    test('errorCodeMessage / sendFailureMessage generic', () {
      for (final code in [
        'weird_code',
        'x y; DROP--secret',
        'quota_exceeded',
      ]) {
        expect(errorCodeMessage(code), isNot(contains(code)));
        expect(errorCodeMessage(code, bangla: true), isNot(contains(code)));
        expect(sendFailureMessage(code), isNot(contains(code)));
      }
      expect(
        errorCodeMessage('weird_code'),
        'Something went wrong. Your text is kept here.',
      );
      // Known stable codes keep their mapped copy.
      expect(errorCodeMessage('unavailable'), contains('not available'));
      expect(errorCodeMessage('bad_response'), contains('Could not refresh'));
    });

    test('mediaErrorText generic for unknown codes', () {
      expect(
        mediaErrorText(ApiException.fromCode('weird_code')),
        'Request failed — nothing was changed',
      );
      expect(
        mediaErrorText(ApiException.fromCode('quota_exceeded')),
        contains('Storage quota exceeded'),
      );
      expect(
        mediaErrorText(ApiException.fromCode('quota_exceeded')),
        isNot(contains('quota_exceeded')),
      );
    });
  });
}
