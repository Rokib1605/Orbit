// MA92 — presence freshness fail-closed client.
//
// Pins: an `online` flag/list without freshness bounds never
// reads Online. PresenceInfo needs bounded evidence within
// presenceOnlineFreshnessWindow (5m: lastSeen in [now-5m, now],
// or expiry-only in (now, now+5m]); missing/future/unbounded
// timestamps read unknown EN/BN, stale-but-valid last-seen
// falls back to last-seen (MA89), and privacy-hidden stays
// null. The live room_state path stamps snapshots on receipt
// and trusts them for NetworkUiController.onlineFreshnessWindow
// (15s) only; direct assignment, stale/future stamps, poll
// failure, and session clear all fail closed, and a rebuild is
// scheduled at the boundary. Flags unchanged/off; synthetic
// transport only.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m04/advanced_chat.dart';
import 'package:orbit/network_ui.dart';
import 'package:orbit_network_contract/client.dart';

final _t0 = DateTime.utc(2026, 12, 26, 10);

class _FakeTransport {
  final Map<String, Object?> results;
  final Map<String, String> failures;
  _FakeTransport({this.results = const {}, this.failures = const {}});

  Future<Json> call(String access, Json request) async {
    final op = request['op'] as String;
    final failure = failures[op];
    if (failure != null) {
      return {
        'version': 1,
        'error': {'code': failure},
      };
    }
    return {'version': 1, 'result': results[op] ?? <String, dynamic>{}};
  }
}

void main() {
  group('MA92 PresenceInfo bounded freshness', () {
    PresenceInfo info({
      bool visible = true,
      bool online = true,
      DateTime? lastSeen,
      DateTime? expiresAt,
      LastSeenAudience audience = LastSeenAudience.everyone,
    }) => PresenceInfo(
      user: 'rahim',
      visible: visible,
      online: online,
      lastSeen: lastSeen,
      expiresAt: expiresAt,
      audience: audience,
    );

    String? label(
      PresenceInfo i, {
      String viewer = 'me',
      bool contact = true,
      bool blocked = false,
      bool bangla = false,
    }) => presenceLabel(
      i,
      viewer: viewer,
      now: _t0,
      viewerIsContact: contact,
      blockedEitherWay: blocked,
      bangla: bangla,
    );

    test('window is the documented 5 minutes', () {
      expect(presenceOnlineFreshnessWindow, const Duration(minutes: 5));
    });

    test('online without any timestamp is unknown EN/BN, never Online', () {
      expect(info().hasFreshOnlineEvidence(_t0), isFalse);
      expect(label(info()), 'Online status unknown');
      expect(label(info(), bangla: true), 'অনলাইন অবস্থা অজানা');
      expect(label(info(online: false)), 'Online status unknown');
      expect(label(info(online: false), bangla: true), 'অনলাইন অবস্থা অজানা');
    });

    test('lastSeen bounds: [now-5m, now] Online, outside is not', () {
      expect(label(info(lastSeen: _t0)), 'Online');
      expect(
        label(info(lastSeen: _t0.subtract(const Duration(minutes: 5)))),
        'Online',
      );
      // One second past the window: MA89 last-seen fallback.
      expect(
        label(
          info(lastSeen: _t0.subtract(const Duration(minutes: 5, seconds: 1))),
        ),
        'Last seen 5m ago',
      );
      expect(
        label(info(lastSeen: _t0.subtract(const Duration(days: 2)))),
        'Last seen 2d ago',
      );
      // Any future offset poisons the claim (no skew allowance).
      expect(
        label(info(lastSeen: _t0.add(const Duration(seconds: 1)))),
        'Online status unknown',
      );
      expect(
        label(
          info(online: false, lastSeen: _t0.add(const Duration(seconds: 1))),
          bangla: true,
        ),
        'অনলাইন অবস্থা অজানা',
      );
    });

    test('expiry-only bounds: (now, now+5m] Online, else not', () {
      expect(
        label(info(expiresAt: _t0.add(const Duration(seconds: 30)))),
        'Online',
      );
      expect(
        label(info(expiresAt: _t0.add(const Duration(minutes: 5)))),
        'Online',
      );
      expect(
        label(info(expiresAt: _t0.add(const Duration(minutes: 5, seconds: 1)))),
        'Online status unknown',
      );
      expect(
        label(info(expiresAt: _t0.add(const Duration(days: 365)))),
        'Online status unknown',
      );
      // Expired (including exactly now) stays hidden, not unknown.
      expect(label(info(expiresAt: _t0)), isNull);
      expect(
        label(info(expiresAt: _t0.subtract(const Duration(seconds: 1)))),
        isNull,
      );
    });

    test('unbounded expiry poisons even a fresh lastSeen', () {
      expect(
        label(
          info(lastSeen: _t0, expiresAt: _t0.add(const Duration(hours: 2))),
        ),
        'Online status unknown',
      );
      expect(
        label(
          info(lastSeen: _t0, expiresAt: _t0.add(const Duration(minutes: 1))),
        ),
        'Online',
      );
      // Bounded expiry cannot rescue a stale lastSeen (MA89).
      expect(
        label(
          info(
            lastSeen: _t0.subtract(const Duration(minutes: 30)),
            expiresAt: _t0.add(const Duration(minutes: 1)),
          ),
        ),
        'Last seen 30m ago',
      );
    });

    test('privacy-hidden stays null; unknown never leaks presence', () {
      final fresh = info(lastSeen: _t0);
      expect(label(info(visible: false, lastSeen: _t0)), isNull);
      expect(
        label(info(lastSeen: _t0, audience: LastSeenAudience.nobody)),
        isNull,
      );
      expect(
        label(
          info(lastSeen: _t0, audience: LastSeenAudience.contacts),
          contact: false,
        ),
        isNull,
      );
      expect(label(fresh, blocked: true), isNull);
      // Self: hidden still null, fresh Online, unbounded unknown.
      expect(label(info(visible: false), viewer: 'rahim'), isNull);
      expect(label(fresh, viewer: 'rahim'), 'Online');
      expect(label(info(), viewer: 'rahim'), 'Online status unknown');
    });

    test('offline valid lastSeen labels unchanged EN/BN', () {
      expect(
        label(
          info(
            online: false,
            lastSeen: _t0.subtract(const Duration(minutes: 5)),
          ),
        ),
        'Last seen 5m ago',
      );
      expect(
        label(
          info(online: false, lastSeen: _t0.subtract(const Duration(hours: 3))),
          bangla: true,
        ),
        'শেষ দেখা ৩ ঘণ্টা আগে',
      );
    });
  });

  group('MA92 room_state receipt bound', () {
    test('window is the documented 15 seconds', () {
      expect(
        NetworkUiController.onlineFreshnessWindow,
        const Duration(seconds: 15),
      );
    });

    test('direct assignment has no bound: unknown EN/BN', () {
      var now = _t0;
      final ui = NetworkUiController(me: 'me', clock: () => now);
      addTearDown(ui.dispose);
      ui.online = ['nila'];
      expect(ui.onlineReceivedAt, isNull);
      expect(ui.hasFreshOnlineSnapshot, isFalse);
      expect(ui.isOnline('nila'), isFalse);
      expect(ui.onlinePresenceLabel('nila'), 'Online status unknown');
      expect(
        ui.onlinePresenceLabel('nila', bangla: true),
        'অনলাইন অবস্থা অজানা',
      );
      expect(ui.onlinePresenceLabel('maya'), isNull);
      expect(ui.onlinePresenceLabel(null), isNull);
      now = now.add(const Duration(days: 1));
      expect(ui.isOnline('nila'), isFalse);
    });

    test('stamped snapshot: fresh, edge, stale, future', () {
      var now = _t0;
      final ui = NetworkUiController(me: 'me', clock: () => now);
      addTearDown(ui.dispose);
      ui.debugSetRoomState(online: ['nila']);
      expect(ui.onlineReceivedAt, _t0);
      expect(ui.isOnline('nila'), isTrue);
      expect(ui.onlinePresenceLabel('nila'), 'Online');
      expect(ui.onlinePresenceLabel('nila', bangla: true), 'অনলাইন');
      now = _t0.add(const Duration(seconds: 15));
      expect(ui.isOnline('nila'), isTrue, reason: 'edge is inclusive');
      now = _t0.add(const Duration(seconds: 15, milliseconds: 1));
      expect(ui.isOnline('nila'), isFalse);
      expect(ui.onlinePresenceLabel('nila'), 'Online status unknown');
      // Future receipt stamp (clock moved backwards) fails closed.
      ui.debugSetRoomState(
        online: ['nila'],
        receivedAt: now.add(const Duration(seconds: 1)),
      );
      expect(ui.hasFreshOnlineSnapshot, isFalse);
      expect(ui.isOnline('nila'), isFalse);
      // Already-stale injection likewise.
      ui.debugSetRoomState(
        online: ['nila'],
        receivedAt: now.subtract(const Duration(minutes: 1)),
      );
      expect(ui.isOnline('nila'), isFalse);
      expect(
        ui.onlinePresenceLabel('nila', bangla: true),
        'অনলাইন অবস্থা অজানা',
      );
    });

    test(
      'refresh stamps receipt; same-list re-poll restores freshness',
      () async {
        var now = _t0;
        final fake = _FakeTransport(
          results: {
            'room_state': {
              'typing': <String>[],
              'online': ['nila'],
            },
          },
        );
        final ui = NetworkUiController(
          client: NetworkClient('synthetic', fake.call),
          room: 'r1',
          me: 'me',
          clock: () => now,
        );
        addTearDown(ui.dispose);
        await ui.refreshRoomState();
        expect(ui.onlineReceivedAt, _t0);
        expect(ui.isOnline('nila'), isTrue);
        now = _t0.add(const Duration(minutes: 2));
        expect(ui.isOnline('nila'), isFalse);
        expect(ui.onlinePresenceLabel('nila'), 'Online status unknown');
        var notified = 0;
        ui.addListener(() => notified++);
        await ui.refreshRoomState();
        expect(ui.isOnline('nila'), isTrue);
        expect(notified, greaterThan(0), reason: 'unknown -> Online rebuilds');
      },
    );

    test('poll failure and session clear drop list and stamp', () async {
      final fake = _FakeTransport(failures: {'room_state': 'unavailable'});
      final ui = NetworkUiController(
        client: NetworkClient('synthetic', fake.call),
        room: 'r1',
        me: 'me',
        clock: () => _t0,
      );
      addTearDown(ui.dispose);
      ui.debugSetRoomState(online: ['nila']);
      expect(ui.isOnline('nila'), isTrue);
      await ui.refreshRoomState();
      expect(ui.online, isEmpty);
      expect(ui.onlineReceivedAt, isNull);
      expect(ui.isOnline('nila'), isFalse);
      expect(ui.onlinePresenceLabel('nila'), isNull);
      ui.debugSetRoomState(online: ['nila']);
      ui.clearSessionState();
      expect(ui.online, isEmpty);
      expect(ui.onlineReceivedAt, isNull);
      expect(ui.isOnline('nila'), isFalse);
    });
  });

  group('MA92 presence surface 360x720 2.5x', () {
    testWidgets('unknown drops the dot and label EN/BN; expiry rebuilds', (
      t,
    ) async {
      t.view.physicalSize = const Size(360, 720);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);
      var now = _t0;
      final ui = NetworkUiController(me: 'me', clock: () => now);
      addTearDown(ui.dispose);
      ui.debugSetRoomState(online: ['nila']);

      Widget app({required bool bangla}) => MaterialApp(
        home: MediaQuery(
          data: const MediaQueryData(textScaler: TextScaler.linear(2.5)),
          child: Scaffold(
            body: AnimatedBuilder(
              animation: ui,
              builder: (context, _) => Row(
                children: [
                  AvatarWithOnline(
                    online: ui.isOnline('nila'),
                    child: const CircleAvatar(radius: 18),
                  ),
                  Expanded(
                    child: Text(
                      ui.onlinePresenceLabel('nila', bangla: bangla) ?? '',
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      );

      await t.pumpWidget(app(bangla: false));
      expect(find.byType(OnlineDot), findsOneWidget);
      expect(find.text('Online'), findsOneWidget);

      // No further poll: the boundary rebuild alone must drop
      // Online to unknown (dot gone, honest label, no overflow).
      now = _t0.add(const Duration(seconds: 16));
      await t.pump(const Duration(seconds: 16));
      expect(find.byType(OnlineDot), findsNothing);
      expect(find.text('Online status unknown'), findsOneWidget);
      expect(find.text('Online'), findsNothing);
      expect(t.takeException(), isNull);

      await t.pumpWidget(app(bangla: true));
      expect(find.text('অনলাইন অবস্থা অজানা'), findsOneWidget);
      expect(t.takeException(), isNull);
    });
  });
}
