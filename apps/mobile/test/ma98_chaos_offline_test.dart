// MA98 — chaos/offline bounds: server typing/online id
// lists capped + deduped + shape-filtered fail-closed
// (network_ui), TypingTracker rooms/users/TTL bounded
// (advanced_chat typing section), Spaces availability
// without a bounded expiry fails closed to hidden instead
// of reading forever. Flags off; synthetic ids only.
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m04/advanced_chat.dart';
import 'package:orbit/m04/spaces.dart';
import 'package:orbit/network_ui.dart';

final _t0 = DateTime.utc(2026, 12, 26, 12);

void main() {
  group('MA98 network_ui typing ids', () {
    test('direct assignment capped, deduped, shape-filtered', () {
      final ui = NetworkUiController(me: 'me');
      addTearDown(ui.dispose);
      ui.typingIds = [
        'nila',
        'nila', // duplicate
        '', // empty
        ' padded ', // untrimmed
        'bad\nid', // control char
        'x' * 129, // oversized
        for (var i = 0; i < 500; i++) 'user-$i',
      ];
      expect(ui.typingIds.length, maxTypingIds);
      expect(ui.typingIds.first, 'nila');
      expect(ui.typingIds.toSet().length, ui.typingIds.length);
      expect(ui.typingIds, isNot(contains(' padded ')));
      expect(ui.typingPeers.length, maxTypingIds);
      // Label count is bounded by the cap, never the raw list.
      expect(ui.typingLabel, '$maxTypingIds people are typing…');
    });

    test('debugSetRoomState injection is bounded the same way', () {
      final ui = NetworkUiController(me: 'me');
      addTearDown(ui.dispose);
      ui.debugSetRoomState(
        typing: [for (var i = 0; i < 1000; i++) 't-$i'],
        online: [for (var i = 0; i < 5000; i++) 'o-$i'],
      );
      expect(ui.typingIds.length, maxTypingIds);
      expect(ui.online.length, maxOnlineIds);
    });

    test('online direct assignment capped/deduped/shape-filtered', () {
      final ui = NetworkUiController(me: 'me');
      addTearDown(ui.dispose);
      ui.online = ['nila', 'nila', '', 'a b'.padRight(200, 'x')];
      // 'a b…' is oversized; only the one valid id survives,
      // and an unbounded direct list still never reads Online.
      expect(ui.online, ['nila']);
      expect(ui.isOnline('nila'), isFalse);
      expect(ui.onlinePresenceLabel('nila'), 'Online status unknown');
    });

    test('malformed-only typing reads as nobody typing', () {
      final ui = NetworkUiController(me: 'me', peerLabel: 'Nila');
      addTearDown(ui.dispose);
      ui.typingIds = ['', '  ', 'bad\tid', 'y' * 200];
      expect(ui.typingIds, isEmpty);
      expect(ui.typingLabel, isNull);
    });

    test('unbounded display name falls back, never renders raw', () {
      final ui = NetworkUiController(
        me: 'me',
        names: {'nila': 'N' * 500},
        peerLabel: 'P' * 500,
      );
      addTearDown(ui.dispose);
      ui.typingIds = ['nila'];
      expect(ui.typingLabel, 'Someone is typing…');
      ui.configure(names: {'nila': 'Nila\nInjected'});
      expect(ui.typingLabel, 'Someone is typing…');
      ui.configure(names: {'nila': 'Nila'});
      expect(ui.typingLabel, 'Nila is typing…');
    });

    test('boundedWireIds preserves first-seen order', () {
      expect(boundedWireIds(['b', 'a', 'b', 'c'], 2), ['b', 'a']);
      expect(boundedWireIds(const [], 5), isEmpty);
    });
  });

  group('MA98 TypingTracker bounds', () {
    test('per-room typists capped; existing typist still updates', () {
      final tracker = TypingTracker();
      for (var i = 0; i < 500; i++) {
        tracker.setTyping('r1', 'user-$i', _t0);
      }
      expect(
        tracker.typingUsers('r1', 'me', _t0).length,
        TypingTracker.maxUsersPerRoom,
      );
      // Refreshing an existing typist at the cap works and
      // extends expiry; a new typist beyond the cap drops.
      final later = _t0.add(const Duration(seconds: 5));
      tracker.setTyping('r1', 'user-0', later);
      tracker.setTyping('r1', 'latecomer', later);
      final at = _t0.add(const Duration(seconds: 7));
      expect(tracker.typingUsers('r1', 'me', at), ['user-0']);
    });

    test('rooms capped; expired rooms free space', () {
      final tracker = TypingTracker();
      for (var i = 0; i < 500; i++) {
        tracker.setTyping('room-$i', 'nila', _t0);
      }
      var roomsWithTypists = 0;
      for (var i = 0; i < 500; i++) {
        if (tracker.typingUsers('room-$i', 'me', _t0).isNotEmpty) {
          roomsWithTypists++;
        }
      }
      expect(roomsWithTypists, TypingTracker.maxRooms);
      // After expiry a new room is admitted again.
      final after = _t0.add(const Duration(seconds: 7));
      tracker.setTyping('fresh-room', 'nila', after);
      expect(tracker.typingUsers('fresh-room', 'me', after), ['nila']);
    });

    test('malformed room/user ids fail closed', () {
      final tracker = TypingTracker();
      for (final bad in ['', ' padded ', 'bad\nid', 'x' * 129]) {
        tracker.setTyping('r1', bad, _t0);
        tracker.setTyping(bad, 'nila', _t0);
      }
      expect(tracker.typingUsers('r1', 'me', _t0), isEmpty);
      expect(tracker.label('r1', 'me', _t0, nameOf: (u) => u), isNull);
    });

    test('TTL clamped: huge cannot read forever, zero is off', () {
      final huge = TypingTracker(ttl: const Duration(days: 365));
      expect(huge.ttl, TypingTracker.maxTtl);
      huge.setTyping('r1', 'nila', _t0);
      expect(
        huge.typingUsers(
          'r1',
          'me',
          _t0.add(TypingTracker.maxTtl + const Duration(seconds: 1)),
        ),
        isEmpty,
      );
      final zero = TypingTracker(ttl: Duration.zero);
      zero.setTyping('r1', 'nila', _t0);
      expect(zero.typingUsers('r1', 'me', _t0), isEmpty);
      final negative = TypingTracker(ttl: const Duration(seconds: -5));
      negative.setTyping('r1', 'nila', _t0);
      expect(negative.typingUsers('r1', 'me', _t0), isEmpty);
    });

    test('unbounded display name falls back to the id', () {
      final tracker = TypingTracker();
      tracker.setTyping('r1', 'nila', _t0);
      expect(
        tracker.label('r1', 'me', _t0, nameOf: (_) => 'N' * 500),
        'nila is typing…',
      );
      expect(
        tracker.label('r1', 'me', _t0, nameOf: (_) => 'Nila'),
        'Nila is typing…',
      );
    });
  });

  group('MA98 Spaces availability bounded expiry', () {
    test('null-expiry non-hidden status reads hidden, not forever', () {
      for (final status in AvailabilityStatus.values) {
        final a = Availability('nila', status);
        expect(
          a.effectiveAt(_t0),
          AvailabilityStatus.hidden,
          reason: '$status',
        );
        expect(
          a.effectiveAt(_t0.add(const Duration(days: 365))),
          AvailabilityStatus.hidden,
          reason: '$status',
        );
      }
    });

    test('far-future expiry is unbounded and fails closed', () {
      final a = Availability(
        'nila',
        AvailabilityStatus.available,
        expiresAtUtc: _t0.add(const Duration(days: 30)),
      );
      expect(a.hasBoundedExpiry(_t0), isFalse);
      expect(a.effectiveAt(_t0), AvailabilityStatus.hidden);
      // Once the remaining window is bounded it may show.
      final inWindow = _t0.add(const Duration(days: 30, hours: -1));
      expect(a.effectiveAt(inWindow), AvailabilityStatus.available);
    });

    test('bounded window edges: exactly 2h shows, expiry instant hides', () {
      final a = Availability(
        'nila',
        AvailabilityStatus.busy,
        expiresAtUtc: _t0.add(Availability.maxWindow),
      );
      expect(a.effectiveAt(_t0), AvailabilityStatus.busy);
      expect(
        a.effectiveAt(_t0.add(Availability.maxWindow)),
        AvailabilityStatus.hidden,
      );
      final justOver = Availability(
        'nila',
        AvailabilityStatus.busy,
        expiresAtUtc: _t0.add(
          Availability.maxWindow + const Duration(seconds: 1),
        ),
      );
      expect(justOver.effectiveAt(_t0), AvailabilityStatus.hidden);
    });

    test('summary excludes unbounded, caps each row at 50', () {
      final c = SpacesController(
        me: 'me',
        names: const {'me': 'Me'},
        clock: () => _t0,
      );
      addTearDown(c.dispose);
      c.availability['no-expiry'] = Availability(
        'no-expiry',
        AvailabilityStatus.available,
      );
      c.availability['far-future'] = Availability(
        'far-future',
        AvailabilityStatus.quiet,
        expiresAtUtc: _t0.add(const Duration(days: 7)),
      );
      for (var i = 0; i < 200; i++) {
        final id = 'friend-${i.toString().padLeft(3, '0')}';
        c.availability[id] = Availability(
          id,
          AvailabilityStatus.busy,
          expiresAtUtc: _t0.add(const Duration(hours: 1)),
        );
      }
      final summary = c.availabilitySummary();
      expect(summary.keys, [AvailabilityStatus.busy]);
      expect(summary[AvailabilityStatus.busy]!.length, 50);
      expect(summary[AvailabilityStatus.busy]!.first, 'friend-000');
    });

    test('own picker status still shows within its 2h window', () async {
      final c = SpacesController(
        me: 'me',
        names: const {'me': 'Me'},
        clock: () => _t0,
      );
      addTearDown(c.dispose);
      await c.setMyAvailability(AvailabilityStatus.quiet);
      expect(c.availability['me']!.effectiveAt(_t0), AvailabilityStatus.quiet);
      await c.setMyAvailability(AvailabilityStatus.hidden);
      expect(c.availability['me']!.effectiveAt(_t0), AvailabilityStatus.hidden);
    });
  });
}
