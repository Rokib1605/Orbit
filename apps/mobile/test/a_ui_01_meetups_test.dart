import 'package:orbit/core/network.dart';
import 'package:orbit/m04/meetup_backend.dart';
import 'package:orbit/m04/meetups.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

/// A-UI-01 — MB18 meetup backend wiring. Fake transport only;
/// no live backend claim. Contract: docs/ADDA_API_CONTRACT.md
/// on muse/adda-backend-next (meetup_create/list/rsvp/cancel).
void main() {
  final now = DateTime.utc(2026, 12, 25, 12);
  final start = DateTime.utc(2026, 12, 27, 10);

  Map<String, dynamic> meetupJson({
    String id = 'm1',
    bool cancelled = false,
    bool? myRsvp,
    String? location = 'Hatirjheel gate 2',
  }) => {
    'id': id,
    'room': 'room-1',
    'startsAt': start.toIso8601String(),
    'title': 'Adda picnic',
    if (location != null) 'location': location,
    'creator': 'host',
    'cancelled': cancelled,
    'goingCount': 3,
    if (myRsvp != null) 'myRsvp': myRsvp,
  };

  BackendMeetupRepository repo(
    Future<dynamic> Function(String, Map<String, dynamic>) transport,
  ) => BackendMeetupRepository(
    AddaRpcGateway(transport, sleep: (_) async {}),
    clock: () => now,
  );

  group('payload shapes (exact contract data)', () {
    test('create sends room/startsAt/title/location only', () async {
      late String op;
      late Map<String, dynamic> data;
      final r = repo((o, d) async {
        op = o;
        data = d;
        return meetupJson();
      });
      final created = await r.create(
        room: 'room-1',
        startsAtUtc: start,
        title: 'Adda picnic',
        location: 'Hatirjheel gate 2',
      );
      expect(op, 'meetup_create');
      expect(data, {
        'room': 'room-1',
        'startsAt': start.toIso8601String(),
        'title': 'Adda picnic',
        'location': 'Hatirjheel gate 2',
      });
      expect(created.id, 'm1');
      expect(created.goingCount, 3);
    });

    test('create omits empty optional fields', () async {
      late Map<String, dynamic> data;
      final r = repo((o, d) async {
        data = d;
        return {'id': 'm9'};
      });
      final created = await r.create(room: 'room-1', startsAtUtc: start);
      expect(data.keys, unorderedEquals(['room', 'startsAt']));
      expect(created.id, 'm9');
      expect(created.title, isNull);
    });

    test('list/rsvp/cancel exact payloads', () async {
      final seen = <(String, Map<String, dynamic>)>[];
      final r = repo((o, d) async {
        seen.add((o, d));
        return o == 'meetup_list' ? [meetupJson()] : null;
      });
      await r.list('room-1');
      await r.rsvp('m1', going: true);
      await r.cancel('m1');
      expect(seen.map((e) => e.$1), [
        'meetup_list',
        'meetup_rsvp',
        'meetup_cancel',
      ]);
      expect(seen[0].$2, {'room': 'room-1'});
      expect(seen[1].$2, {'id': 'm1', 'going': true});
      expect(seen[2].$2, {'id': 'm1'});
    });
  });

  group('client validation mirrors contract limits', () {
    test('past start, >1 year, long title/location rejected '
        'without any RPC', () async {
      var calls = 0;
      final r = repo((o, d) async {
        calls++;
        return meetupJson();
      });
      await expectLater(
        r.create(room: 'room-1', startsAtUtc: now),
        throwsA(isA<MeetupBackendUnavailable>()),
      );
      await expectLater(
        r.create(
          room: 'room-1',
          startsAtUtc: now.add(const Duration(days: 400)),
        ),
        throwsA(isA<MeetupBackendUnavailable>()),
      );
      await expectLater(
        r.create(room: 'room-1', startsAtUtc: start, title: 'x' * 121),
        throwsA(isA<MeetupBackendUnavailable>()),
      );
      await expectLater(
        r.create(room: 'room-1', startsAtUtc: start, location: 'x' * 201),
        throwsA(isA<MeetupBackendUnavailable>()),
      );
      await expectLater(
        r.create(room: ' ', startsAtUtc: start),
        throwsA(isA<MeetupBackendUnavailable>()),
      );
      expect(calls, 0);
    });
  });

  group('strict parsing', () {
    test('list accepts bare array and {meetups:[...]}, sorted', () async {
      final later = meetupJson(id: 'm2')
        ..['startsAt'] = start.add(const Duration(days: 1)).toIso8601String();
      final bare = repo((o, d) async => [later, meetupJson()]);
      expect((await bare.list('room-1')).map((m) => m.id), ['m1', 'm2']);
      final wrapped = repo(
        (o, d) async => {
          'meetups': [meetupJson(myRsvp: true)],
        },
      );
      final list = await wrapped.list('room-1');
      expect(list.single.myRsvpGoing, isTrue);
      expect(list.single.creatorId, 'host');
    });

    test('malformed entries fail closed', () async {
      for (final bad in [
        [
          {'startsAt': start.toIso8601String()},
        ], // no id
        [
          {'id': 'm1', 'startsAt': 'not-a-date'},
        ],
        [
          {...meetupJson(), 'goingCount': -1},
        ],
        [
          {...meetupJson(), 'cancelled': 'yes'},
        ],
        'not-a-list',
      ]) {
        final r = repo((o, d) async => bad);
        await expectLater(
          r.list('room-1'),
          throwsA(isA<MeetupBackendUnavailable>()),
        );
      }
    });

    test('create response without id is not treated as created', () async {
      final r = repo((o, d) async => {'ok': true});
      await expectLater(
        r.create(room: 'room-1', startsAtUtc: start),
        throwsA(isA<MeetupBackendUnavailable>()),
      );
    });
  });

  group('location privacy projection', () {
    final m = BackendMeetup.parse(meetupJson(), room: 'room-1');

    test('non-member never sees location, even if payload has it', () {
      expect(
        visibleBackendLocation(m, viewerIsMember: false, viewerId: 'guest'),
        isNull,
      );
    });

    test('member sees server location by contract default', () {
      expect(
        visibleBackendLocation(m, viewerIsMember: true, viewerId: 'guest'),
        'Hatirjheel gate 2',
      );
    });

    test('MA23 precision still applies when host chose it', () {
      final hidden = PlaceSharing(precision: LocationPrecision.hidden);
      expect(
        visibleBackendLocation(
          m,
          viewerIsMember: true,
          viewerId: 'guest',
          sharing: hidden,
        ),
        isNull,
      );
      final exact = PlaceSharing(
        precision: LocationPrecision.exact,
        areaLabel: 'Hatirjheel area',
      );
      // Member who has not RSVP'd going: area only.
      expect(
        visibleBackendLocation(
          m,
          viewerIsMember: true,
          viewerId: 'guest',
          sharing: exact,
        ),
        'Hatirjheel area',
      );
      // Organizer: exact.
      expect(
        visibleBackendLocation(
          m,
          viewerIsMember: true,
          viewerId: 'host',
          sharing: exact,
        ),
        'Hatirjheel gate 2',
      );
    });

    test('absent location stays absent', () {
      final noLoc = BackendMeetup.parse(
        meetupJson(location: null),
        room: 'room-1',
      );
      expect(
        visibleBackendLocation(noLoc, viewerIsMember: true, viewerId: 'host'),
        isNull,
      );
    });
  });

  group('controller honesty', () {
    MeetupBackendController controller(
      Future<dynamic> Function(String, Map<String, dynamic>) transport, {
      bool enabled = true,
    }) => MeetupBackendController(
      me: 'me',
      flags: MeetupBackendFlags(backendMeetups: enabled),
      repository: repo(transport),
      clock: () => now,
    );

    test('flag off: disabled, synthetic label, no RPC', () async {
      var calls = 0;
      final c = controller((o, d) async {
        calls++;
        return [];
      }, enabled: false);
      expect(c.state, MeetupBackendState.disabled);
      expect(c.statusLabel, syntheticMeetupBackendLabel);
      expect(await c.refresh('room-1'), isFalse);
      expect(await c.create(roomId: 'room-1', startsAtUtc: start), isNull);
      expect(calls, 0);
    });

    test('failed create/rsvp/cancel change nothing locally', () async {
      final c = controller((o, d) async {
        if (o == 'meetup_list') return [meetupJson()];
        throw ApiException.fromCode('unavailable');
      });
      expect(await c.refresh('room-1'), isTrue);
      expect(c.meetups.single.cancelled, isFalse);

      expect(await c.create(roomId: 'room-1', startsAtUtc: start), isNull);
      expect(c.meetups, hasLength(1));
      expect(c.error, isNotNull);

      expect(await c.rsvp(c.meetups.single, going: true), isFalse);
      expect(c.meetups.single.myRsvpGoing, isNull);

      expect(await c.cancel(c.meetups.single), isFalse);
      expect(c.meetups.single.cancelled, isFalse);
    });

    test('successful rsvp/cancel update only after server accepts', () async {
      final c = controller((o, d) async {
        if (o == 'meetup_list') return [meetupJson()];
        return null;
      });
      await c.refresh('room-1');
      expect(await c.rsvp(c.meetups.single, going: true), isTrue);
      expect(c.meetups.single.myRsvpGoing, isTrue);
      final m = c.meetups.single;
      expect(await c.cancel(m), isTrue);
      // REV-01: cancelled meetups are not listed server-side,
      // so it leaves the local list instead of staying marked.
      expect(c.meetups, isEmpty);
      // Cancelled meetups reject RSVP locally too (contract).
      expect(await c.rsvp(m.copyWith(cancelled: true), going: true), isFalse);
    });

    test('failed refresh is error state, list untouched', () async {
      final c = controller(
        (o, d) async => throw ApiException.fromCode('network_unavailable'),
      );
      expect(await c.refresh('room-1'), isFalse);
      expect(c.state, MeetupBackendState.error);
      expect(c.meetups, isEmpty);
    });
  });

  testWidgets('panel: disabled shows synthetic label, no actions', (
    tester,
  ) async {
    final c = MeetupBackendController(me: 'me');
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: BackendMeetupPanel(controller: c, roomId: 'room-1'),
        ),
      ),
    );
    expect(find.text(syntheticMeetupBackendLabel), findsOneWidget);
    expect(find.byKey(const Key('a-ui-01-refresh')), findsNothing);
  });

  testWidgets('panel: enabled lists meetups, hides place from '
      'non-member', (tester) async {
    final c = MeetupBackendController(
      me: 'me',
      flags: const MeetupBackendFlags(backendMeetups: true),
      repository: repo((o, d) async => [meetupJson()]),
    );
    await c.refresh('room-1');
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: BackendMeetupPanel(
            controller: c,
            roomId: 'room-1',
            viewerIsMember: false,
          ),
        ),
      ),
    );
    expect(find.text('Adda picnic'), findsOneWidget);
    expect(find.textContaining('Hatirjheel gate 2'), findsNothing);
    expect(find.text('Going'), findsOneWidget);
  });

  group('REV-01 list semantics + strict ISO (MA34)', () {
    test('list filters cancelled, past and starting-now', () async {
      final past = meetupJson(id: 'past')
        ..['startsAt'] = now
            .subtract(const Duration(hours: 1))
            .toIso8601String();
      final atNow = meetupJson(id: 'now')..['startsAt'] = now.toIso8601String();
      final cancelled = meetupJson(id: 'cx', cancelled: true);
      final r = repo((o, d) async => [past, cancelled, atNow, meetupJson()]);
      expect((await r.list('room-1')).map((m) => m.id), ['m1']);
    });

    test('strict ISO startsAt: T and timezone required', () async {
      for (final bad in [
        '2026-12-27', // date-only
        '2026-12-27 10:00:00Z', // space separator
        '2026-12-27T10:00:00', // no timezone
        '2026-12-27T10:00', // no timezone, no seconds
        '2026-13-27T10:00:00Z', // invalid month
        '2026-02-30T10:00:00Z', // invalid day
      ]) {
        final r = repo(
          (o, d) async => [
            {...meetupJson(), 'startsAt': bad},
          ],
        );
        await expectLater(
          r.list('room-1'),
          throwsA(isA<MeetupBackendUnavailable>()),
          reason: bad,
        );
      }
      // Explicit offset is accepted and converted to UTC.
      final ok = repo(
        (o, d) async => [
          {...meetupJson(), 'startsAt': '2026-12-27T16:00:00+06:00'},
        ],
      );
      expect((await ok.list('room-1')).single.startsAtUtc, start);
      expect(parseStrictIsoStartsAt('2026-12-27T10:00Z'), start);
    });

    test('draft text survives failed create, cleared on success', () async {
      var fail = true;
      final c = MeetupBackendController(
        me: 'me',
        flags: const MeetupBackendFlags(backendMeetups: true),
        repository: repo((o, d) async {
          if (fail) throw ApiException.fromCode('unavailable');
          return meetupJson();
        }),
        clock: () => now,
      );
      expect(
        await c.create(
          roomId: 'room-1',
          startsAtUtc: start,
          title: 'Adda picnic',
          location: 'Hatirjheel gate 2',
        ),
        isNull,
      );
      expect(c.draftTitle, 'Adda picnic');
      expect(c.draftLocation, 'Hatirjheel gate 2');
      fail = false;
      expect(
        await c.create(
          roomId: 'room-1',
          startsAtUtc: start,
          title: c.draftTitle,
          location: c.draftLocation,
        ),
        isNotNull,
      );
      expect(c.draftTitle, isEmpty);
      expect(c.draftLocation, isEmpty);
    });
  });
}
