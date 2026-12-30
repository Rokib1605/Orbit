import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/network.dart';
import 'package:orbit/m04/poll_backend.dart';

/// MA51 poll addendum: exact poll result shape incl. `myVote`
/// (Muse 1 message shape, pending docs delta check). Fake
/// transports only; flag b05 off by default; no live backend,
/// E2EE or delivery claim.
void main() {
  const pollId = '123e4567-e89b-42d3-a456-426614174000';
  const roomId = '123e4567-e89b-42d3-a456-426614174001';
  final now = DateTime.utc(2026, 12, 26, 12);

  Map<String, dynamic> pollJson({
    Object? question = 'Lake or hills?',
    Object? options = const ['Lake', 'Hills'],
    Object? counts = const [3, 1],
    Object? myVote,
    Object? closed = false,
    Object? closesAt,
    Object? rev = 1,
  }) => {
    'id': pollId,
    'room': roomId,
    'rev': rev,
    'question': question,
    'options': options,
    'counts': counts,
    'myVote': myVote,
    'closed': closed,
    'closesAt': closesAt,
  };

  AddaRpcGateway gateway(
    Future<dynamic> Function(String, Map<String, dynamic>) t,
  ) => AddaRpcGateway(t, sleep: (_) async {});

  BackendPollRepository repo(
    Future<dynamic> Function(String, Map<String, dynamic>) t, {
    PollBackendFlags flags = const PollBackendFlags(backendPolls: true),
  }) => BackendPollRepository(gateway(t), flags: flags, clock: () => now);

  group('exact parser + myVote', () {
    test('live poll with myVote parses; helpers honest', () {
      final p = BackendPoll.parse(pollJson(myVote: 1));
      expect(p.myVote, 1);
      expect(p.myVoteOption, 'Hills');
      expect(p.totalVotes, 4);
      expect(p.minimized, isFalse);
      expect(p.isClosedAt(now), isFalse);
    });

    test('myVote null = never voted; stays after close', () {
      expect(BackendPoll.parse(pollJson()).myVote, isNull);
      final closed = BackendPoll.parse(pollJson(myVote: 0, closed: true));
      expect(closed.myVote, 0);
      expect(closed.isClosedAt(now), isTrue);
    });

    test('closesAt passed means effectively closed', () {
      final p = BackendPoll.parse(pollJson(closesAt: '2026-12-26T11:00:00Z'));
      expect(p.closed, isFalse);
      expect(p.isClosedAt(now), isTrue);
    });

    test('minimized stub: myVote retained, totals not served', () {
      final p = BackendPoll.parse(
        pollJson(
          question: null,
          options: const [],
          counts: const [],
          myVote: 2,
          closed: true,
        ),
      );
      expect(p.minimized, isTrue);
      expect(p.myVote, 2);
      expect(p.myVoteOption, isNull);
      expect(p.totalVotes, isNull);
    });

    test('malformed / extra / out-of-bounds fail closed', () {
      final bad = <Object?>[
        {...pollJson(), 'extra': 1},
        pollJson()..remove('myVote'),
        pollJson(myVote: 2), // == options.length
        pollJson(myVote: -1),
        pollJson(myVote: '1'),
        pollJson(myVote: 1.0),
        pollJson(
          question: null,
          options: const [],
          counts: const [],
          myVote: 8, // beyond 8-option contract max
          closed: true,
        ),
        // Minimized form must be complete and closed.
        pollJson(question: null, options: const ['Lake'], counts: const [1]),
        pollJson(
          question: null,
          options: const [],
          counts: const [],
          closed: false,
        ),
        // Live form bounds.
        pollJson(options: const ['Only'], counts: const [0]),
        pollJson(
          options: List.generate(9, (i) => 'o$i'),
          counts: List.filled(9, 0),
        ),
        pollJson(counts: const [1]),
        pollJson(counts: const [1, -1]),
        pollJson(options: const ['Lake', 'lake']),
        pollJson(options: const ['Lake', ' Hills']),
        pollJson(question: 'x' * 301),
        pollJson(question: ''),
        pollJson(options: ['Lake', 'y' * 81]),
        pollJson(question: 'Lake\u202e or hills?'),
        pollJson(rev: -1),
        pollJson(rev: '1'),
        pollJson(closed: 'false'),
        pollJson(closesAt: '2026-12-26'),
        pollJson(closesAt: 1766745600000),
        {...pollJson(), 'id': 'not-a-uuid'},
        // UUID v1 is not v4.
        {...pollJson(), 'id': '123e4567-e89b-12d3-a456-426614174000'},
        'poll',
        null,
      ];
      for (final raw in bad) {
        expect(
          () => BackendPoll.parse(raw),
          throwsA(isA<PollBackendUnavailable>()),
          reason: '$raw',
        );
      }
    });

    test('expected id/room mismatch rejected', () {
      expect(
        () => BackendPoll.parse(pollJson(), expectedId: roomId),
        throwsA(isA<PollBackendUnavailable>()),
      );
      expect(
        () => BackendPoll.parse(pollJson(), expectedRoom: pollId),
        throwsA(isA<PollBackendUnavailable>()),
      );
    });
  });

  group('repository (flag b05)', () {
    test('flag off: no transport call, fails closed', () async {
      var calls = 0;
      final r = repo((op, data) async {
        calls++;
        return pollJson();
      }, flags: const PollBackendFlags());
      await expectLater(r.get(pollId), throwsA(isA<PollBackendUnavailable>()));
      expect(calls, 0);
    });

    test('production forced off; staging needs synthetic ack', () {
      expect(
        const PollBackendFlags(
          backendPolls: true,
          environment: AddaEnvironment.production,
          syntheticAck: true,
        ).effectiveBackendPolls,
        isFalse,
      );
      expect(
        const PollBackendFlags(
          backendPolls: true,
          environment: AddaEnvironment.staging,
        ).effectiveBackendPolls,
        isFalse,
      );
      expect(
        const PollBackendFlags(
          backendPolls: true,
          environment: AddaEnvironment.staging,
          syntheticAck: true,
        ).effectiveBackendPolls,
        isTrue,
      );
    });

    test('poll_get sends exactly {poll}, validates uuid v4', () async {
      late String seenOp;
      late Map<String, dynamic> seenData;
      final r = repo((op, data) async {
        seenOp = op;
        seenData = data;
        return pollJson(myVote: 0);
      });
      final p = await r.get(pollId);
      expect(seenOp, 'poll_get');
      expect(seenData, {'poll': pollId});
      expect(p.myVote, 0);
      await expectLater(
        r.get('poll-1'),
        throwsA(isA<PollBackendUnavailable>()),
      );
    });

    test('unavailable propagates indistinguishable', () async {
      final r = repo(
        (op, data) async => throw ApiException.fromCode('unavailable'),
      );
      await expectLater(
        r.get(pollId),
        throwsA(
          isA<ApiException>().having((e) => e.code, 'code', 'unavailable'),
        ),
      );
    });

    test('vote sends {poll, option}; echo mismatch fails closed', () async {
      late Map<String, dynamic> seenData;
      final ok = repo((op, data) async {
        seenData = data;
        return pollJson(myVote: 1, counts: const [3, 2]);
      });
      expect((await ok.vote(pollId, 1)).myVote, 1);
      expect(seenData, {'poll': pollId, 'option': 1});

      final wrong = repo((op, data) async => pollJson(myVote: 0));
      await expectLater(
        wrong.vote(pollId, 1),
        throwsA(isA<PollBackendUnavailable>()),
      );
      await expectLater(
        ok.vote(pollId, 8),
        throwsA(isA<PollBackendUnavailable>()),
      );
    });

    test('create exact payload, epoch-ms closesAt, echo checked', () async {
      late Map<String, dynamic> seenData;
      final closes = now.add(const Duration(days: 2));
      final r = repo((op, data) async {
        seenData = data;
        return pollJson(
          myVote: null,
          counts: const [0, 0],
          closesAt: closes.toIso8601String(),
        );
      });
      final p = await r.create(
        pollId: pollId,
        room: roomId,
        rev: 1,
        question: ' Lake or hills? ',
        options: ['Lake', 'Hills'],
        closesAtUtc: closes,
      );
      expect(seenData, {
        'poll': pollId,
        'room': roomId,
        'rev': 1,
        'question': 'Lake or hills?',
        'options': ['Lake', 'Hills'],
        'closesAt': closes.millisecondsSinceEpoch,
      });
      expect(p.myVote, isNull);

      // Differing replay under same id is not adopted.
      final replay = repo(
        (op, data) async => pollJson(question: 'Other?', counts: const [0, 0]),
      );
      await expectLater(
        replay.create(
          pollId: pollId,
          room: roomId,
          rev: 1,
          question: 'Lake or hills?',
          options: ['Lake', 'Hills'],
        ),
        throwsA(isA<PollBackendUnavailable>()),
      );
      // Client-side guards mirror the contract.
      await expectLater(
        r.create(
          pollId: pollId,
          room: roomId,
          rev: 1,
          question: 'Q?',
          options: ['A', 'a'],
        ),
        throwsA(isA<PollBackendUnavailable>()),
      );
      await expectLater(
        r.create(
          pollId: pollId,
          room: roomId,
          rev: 1,
          question: 'Q?',
          options: ['A', 'B'],
          closesAtUtc: now.add(const Duration(days: 91)),
        ),
        throwsA(isA<PollBackendUnavailable>()),
      );
    });
  });

  group('poll_close / poll_convert (flag b05)', () {
    const meetupId = '123e4567-e89b-42d3-a456-426614174002';
    final starts = now.add(const Duration(days: 3));

    Map<String, dynamic> convertJson({
      Object? id = meetupId,
      Object? room = roomId,
      Object? poll = pollId,
      Object? option = 0,
      Object? startsAt,
      Object? duplicate = false,
    }) => {
      'id': id,
      'room': room,
      'poll': poll,
      'option': option,
      'startsAt': startsAt ?? starts.toIso8601String(),
      'duplicate': duplicate,
    };

    test('close sends exactly {poll}; result must be closed', () async {
      late String seenOp;
      late Map<String, dynamic> seenData;
      final r = repo((op, data) async {
        seenOp = op;
        seenData = data;
        return pollJson(myVote: 0, closed: true);
      });
      final p = await r.close(pollId);
      expect(seenOp, 'poll_close');
      expect(seenData, {'poll': pollId});
      expect(p.closed, isTrue);
      expect(p.myVote, 0);

      // Not-closed result is not a close result.
      final open = repo((op, data) async => pollJson(closed: false));
      await expectLater(
        open.close(pollId),
        throwsA(isA<PollBackendUnavailable>()),
      );
      // Flag off / bad id: no call.
      var calls = 0;
      final off = repo((op, data) async {
        calls++;
        return pollJson(closed: true);
      }, flags: const PollBackendFlags());
      await expectLater(
        off.close(pollId),
        throwsA(isA<PollBackendUnavailable>()),
      );
      await expectLater(
        r.close('poll-1'),
        throwsA(isA<PollBackendUnavailable>()),
      );
      expect(calls, 0);
    });

    test('convert exact payload + result; duplicate retry honest', () async {
      late String seenOp;
      late Map<String, dynamic> seenData;
      final r = repo((op, data) async {
        seenOp = op;
        seenData = data;
        return convertJson();
      });
      final c = await r.convert(pollId, option: 0, startsAtUtc: starts);
      expect(seenOp, 'poll_convert');
      expect(seenData, {
        'poll': pollId,
        'option': 0,
        'startsAt': starts.millisecondsSinceEpoch,
      });
      expect(c.id, meetupId);
      expect(c.room, roomId);
      expect(c.poll, pollId);
      expect(c.option, 0);
      expect(c.startsAtUtc, starts);
      expect(c.duplicate, isFalse);

      final dup = repo((op, data) async => convertJson(duplicate: true));
      expect(
        (await dup.convert(pollId, option: 0, startsAtUtc: starts)).duplicate,
        isTrue,
      );
    });

    test('convert malformed / echo mismatch fail closed', () async {
      final bad = <Object?>[
        {...convertJson(), 'extra': 1},
        convertJson()..remove('duplicate'),
        convertJson(duplicate: 'false'),
        convertJson(duplicate: 0),
        convertJson(option: '0'),
        convertJson(option: -1),
        convertJson(option: 8),
        convertJson(option: 1), // echo mismatch vs request 0
        convertJson(poll: roomId), // echo mismatch
        convertJson(id: 'not-a-uuid'),
        convertJson(room: '123e4567-e89b-12d3-a456-426614174001'),
        convertJson(startsAt: starts.millisecondsSinceEpoch),
        convertJson(startsAt: '2026-12-29'),
        // Different instant than requested.
        convertJson(
          startsAt: starts.add(const Duration(hours: 1)).toIso8601String(),
        ),
        'convert',
        null,
      ];
      for (final raw in bad) {
        final r = repo((op, data) async => raw);
        await expectLater(
          r.convert(pollId, option: 0, startsAtUtc: starts),
          throwsA(isA<PollBackendUnavailable>()),
          reason: '$raw',
        );
      }
      // Client-side guards: option range, startsAt future ≤90d, flag off.
      final r = repo((op, data) async => convertJson());
      await expectLater(
        r.convert(pollId, option: 8, startsAtUtc: starts),
        throwsA(isA<PollBackendUnavailable>()),
      );
      await expectLater(
        r.convert(pollId, option: 0, startsAtUtc: now),
        throwsA(isA<PollBackendUnavailable>()),
      );
      await expectLater(
        r.convert(
          pollId,
          option: 0,
          startsAtUtc: now.add(const Duration(days: 91)),
        ),
        throwsA(isA<PollBackendUnavailable>()),
      );
      var calls = 0;
      final off = repo((op, data) async {
        calls++;
        return convertJson();
      }, flags: const PollBackendFlags());
      await expectLater(
        off.convert(pollId, option: 0, startsAtUtc: starts),
        throwsA(isA<PollBackendUnavailable>()),
      );
      expect(calls, 0);
    });
  });
}
