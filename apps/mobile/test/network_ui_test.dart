import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/call_screen.dart';
import 'package:orbit/main.dart';
import 'package:orbit/network_lab.dart' show NetworkRoom;
import 'package:orbit/network_ui.dart';
import 'package:orbit/store.dart' hide Json;
import 'package:orbit_network_contract/client.dart';
import 'package:orbit_network_contract/lab_chat.dart';

/// Recording fake transport: returns canned results per op, or an
/// error envelope for ops in [failures].
class FakeTransport {
  final ops = <(String, Map<String, dynamic>)>[];
  final Map<String, Object?> results;
  final Map<String, String> failures;
  FakeTransport({this.results = const {}, this.failures = const {}});

  Future<Json> call(String access, Json request) async {
    final op = request['op'] as String;
    ops.add((op, (request['data'] as Json?) ?? {}));
    final failure = failures[op];
    if (failure != null) {
      return {
        'version': 1,
        'error': {'code': failure},
      };
    }
    return {'version': 1, 'result': results[op] ?? <String, dynamic>{}};
  }

  List<String> get opNames => [for (final o in ops) o.$1];
  Map<String, dynamic> dataOf(String op) => ops.lastWhere((o) => o.$1 == op).$2;
}

NetworkUiController controller(
  FakeTransport fake, {
  Duration typingThrottle = const Duration(milliseconds: 40),
  Duration heartbeat = const Duration(milliseconds: 50),
}) => NetworkUiController(
  client: NetworkClient('synthetic', fake.call),
  room: 'r1',
  me: 'me',
  names: const {'nila': 'Nila', 'me': 'Rokib'},
  typingThrottle: typingThrottle,
  heartbeatInterval: heartbeat,
);

void main() {
  final seed = File('assets/pilot.json').readAsStringSync();

  group('B01 presence/typing controller', () {
    test('presence hidden by default; opt-in sends presence_set', () async {
      final fake = FakeTransport();
      final ui = controller(fake);
      addTearDown(ui.dispose);
      expect(ui.presenceVisible, isFalse);
      expect(fake.ops, isEmpty, reason: 'no presence_set before opt-in');

      expect(await ui.setPresenceVisible(true), isTrue);
      expect(fake.opNames, ['presence_set']);
      expect(fake.dataOf('presence_set')['visible'], isTrue);

      // Heartbeat keeps presence alive while visible.
      await Future<void>.delayed(const Duration(milliseconds: 130));
      expect(
        fake.opNames.where((o) => o == 'presence_set').length,
        greaterThanOrEqualTo(3),
      );

      expect(await ui.setPresenceVisible(false), isTrue);
      expect(fake.dataOf('presence_set')['visible'], isFalse);
      final count = fake.ops.length;
      await Future<void>.delayed(const Duration(milliseconds: 130));
      expect(fake.ops.length, count, reason: 'heartbeat stops when hidden');
    });

    test('typing_set throttled, typing_clear on empty', () async {
      final fake = FakeTransport();
      final ui = controller(fake);
      addTearDown(ui.dispose);
      ui.onComposerChanged('h');
      ui.onComposerChanged('he');
      ui.onComposerChanged('hel');
      await Future<void>.delayed(Duration.zero);
      expect(fake.opNames, ['typing_set']);
      expect(fake.dataOf('typing_set')['room'], 'r1');

      await Future<void>.delayed(const Duration(milliseconds: 60));
      ui.onComposerChanged('hello');
      await Future<void>.delayed(Duration.zero);
      expect(fake.opNames, ['typing_set', 'typing_set']);

      ui.onComposerChanged('');
      await Future<void>.delayed(Duration.zero);
      expect(fake.opNames.last, 'typing_clear');
    });

    test('room_state drives online dot data and typing label', () async {
      final fake = FakeTransport(
        results: {
          'room_state': {
            'typing': ['nila', 'me'],
            'online': ['nila'],
          },
        },
      );
      final ui = controller(fake);
      addTearDown(ui.dispose);
      await ui.refreshRoomState();
      expect(ui.isOnline('nila'), isTrue);
      expect(ui.isOnline('me'), isFalse);
      expect(ui.typingLabel, 'Nila is typing…');
    });

    test('unavailable flag degrades honestly, stays hidden', () async {
      final fake = FakeTransport(failures: {'presence_set': 'unavailable'});
      final ui = controller(fake);
      addTearDown(ui.dispose);
      expect(await ui.setPresenceVisible(true), isFalse);
      expect(ui.presenceVisible, isFalse);
      expect(ui.error, contains('not available'));
    });

    test('local mode never invents online/typing', () {
      final ui = NetworkUiController(me: 'rokib');
      addTearDown(ui.dispose);
      expect(ui.isLocal, isTrue);
      expect(ui.isOnline('nila'), isFalse);
      expect(ui.typingLabel, isNull);
    });
  });

  testWidgets('thread shows online dot + typing indicator', (t) async {
    t.view.physicalSize = const Size(720, 1440);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    final store = OrbitStore(seed, now: () => DateTime(2026, 12, 18, 16));
    store.networkUi.debugSetRoomState(online: ['nila'], typing: ['nila']);
    await t.pumpWidget(preview(store));
    await t.pumpAndSettle();
    await t.tap(find.text('Nila').first);
    await t.pumpAndSettle();
    expect(find.byType(OnlineDot), findsOneWidget);
    expect(find.text('Nila is typing…'), findsWidgets);
    // Presence is opt-in from the thread menu, hidden by default.
    await t.tap(find.byTooltip('Chat settings'));
    await t.pumpAndSettle();
    expect(find.textContaining('Show my online status'), findsOneWidget);
  });

  testWidgets('network lab shows typing, dot and opt-in toggle', (t) async {
    final fake = FakeTransport(
      results: {
        'scope': {'accountId': 'a'},
        'rooms': [
          {'room': 'r', 'kind': 'direct', 'rev': 1},
        ],
        'sync': {
          'rev': 1,
          'floor': 0,
          'next': 1,
          'more': false,
          'receipts': [],
          'events': [
            {
              'room': 'r',
              'seq': 1,
              'sender': 'b',
              'id': 'm',
              'kind': 'message',
              'envelope': 'SGVsbG8',
            },
          ],
        },
        'room_state': {
          'typing': ['b'],
          'online': ['b'],
        },
      },
    );
    final chat = LabChat(NetworkClient('synthetic', fake.call));
    await t.pumpWidget(MaterialApp(home: NetworkRoom(chat: chat)));
    await t.pumpAndSettle();
    expect(find.text('Hello'), findsOneWidget);
    expect(find.text('Send sample'), findsOneWidget);
    expect(find.text('Mark read'), findsOneWidget);
    expect(find.byType(OnlineDot), findsOneWidget);
    expect(find.text('Nila is typing…'), findsWidgets);
    expect(fake.opNames, contains('room_state'));
    expect(fake.opNames, isNot(contains('presence_set')));

    await t.tap(find.byType(Switch));
    await t.pumpAndSettle();
    expect(fake.dataOf('presence_set')['visible'], isTrue);
  });
  group('B06 scheduled messages (Experimental)', () {
    test('schedule/reschedule/cancel/list ops + base64 envelope', () async {
      final sendAt = DateTime.now().add(const Duration(hours: 2));
      final fake = FakeTransport(
        results: {
          'schedule_list': [
            {
              'id': 'job1',
              'room': 'r1',
              'rev': 1,
              'clientId': 'c1',
              'sendAt': sendAt.toUtc().toIso8601String(),
              'status': 'pending',
            },
          ],
        },
      );
      final ui = controller(fake);
      addTearDown(ui.dispose);
      expect(
        await ui.scheduleMessage(
          room: 'r1',
          text: 'চলো at five',
          sendAt: sendAt,
        ),
        isTrue,
      );
      final data = fake.dataOf('schedule');
      expect(data['room'], 'r1');
      expect(
        data['clientId'],
        matches(
          RegExp(
            r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
          ),
        ),
      );
      final decoded = utf8.decode(
        base64Url.decode(base64Url.normalize(data['envelope'] as String)),
      );
      expect(decoded, 'চলো at five', reason: 'base64 encoding, not encryption');
      expect(data['sendAt'], sendAt.toUtc().toIso8601String());
      // List refreshed after scheduling; server returns no text.
      expect(ui.scheduledJobs.single.id, 'job1');
      expect(ui.scheduledJobs.single.text, isNull);

      final later = sendAt.add(const Duration(hours: 1));
      expect(await ui.rescheduleJob('job1', later), isTrue);
      expect(fake.dataOf('schedule_reschedule')['id'], 'job1');
      expect(
        fake.dataOf('schedule_reschedule')['sendAt'],
        later.toUtc().toIso8601String(),
      );

      expect(await ui.cancelScheduledJob('job1'), isTrue);
      expect(fake.dataOf('schedule_cancel')['id'], 'job1');
    });

    test('past time and unavailable flag fail without losing state', () async {
      final fake = FakeTransport(failures: {'schedule': 'unavailable'});
      final ui = controller(fake);
      addTearDown(ui.dispose);
      expect(
        await ui.scheduleMessage(
          room: 'r1',
          text: 'x',
          sendAt: DateTime.now().subtract(const Duration(minutes: 1)),
        ),
        isFalse,
      );
      expect(ui.error, contains('future'));
      expect(fake.ops, isEmpty);
      expect(
        await ui.scheduleMessage(
          room: 'r1',
          text: 'x',
          sendAt: DateTime.now().add(const Duration(hours: 1)),
        ),
        isFalse,
      );
      expect(ui.error, contains('not available'));
      expect(ui.scheduledJobs, isEmpty);
    });

    test('local mode stores preview text, cancel removes', () async {
      final ui = NetworkUiController(me: 'rokib');
      addTearDown(ui.dispose);
      final when = DateTime.now().add(const Duration(hours: 3));
      expect(
        await ui.scheduleMessage(room: 'nila-rokib', text: 'hi', sendAt: when),
        isTrue,
      );
      expect(ui.scheduledJobs.single.text, 'hi');
      expect(ui.scheduledJobs.single.status, contains('local preview'));
      expect(await ui.cancelScheduledJob(ui.scheduledJobs.single.id), isTrue);
      expect(ui.scheduledJobs, isEmpty);
    });
  });

  testWidgets('long-press send schedules (Experimental), clears composer', (
    t,
  ) async {
    t.view.physicalSize = const Size(720, 1440);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    final store = OrbitStore(seed, now: () => DateTime(2026, 12, 18, 16));
    await t.pumpWidget(preview(store));
    await t.pumpAndSettle();
    await t.tap(find.text('Nila').first);
    await t.pumpAndSettle();
    await t.enterText(find.byType(TextField), 'See you tomorrow');
    await t.pump();
    await t.longPress(find.byTooltip('Send'));
    await t.pumpAndSettle();
    expect(find.text('Schedule message (Experimental)'), findsOneWidget);
    expect(find.textContaining('not encryption'), findsOneWidget);
    await t.tap(find.text('In 1 hour'));
    await t.pumpAndSettle();
    expect(store.networkUi.scheduledJobs.single.text, 'See you tomorrow');
    expect(find.text('See you tomorrow'), findsNothing);
    // Pending list from the thread menu.
    await t.tap(find.byTooltip('Chat settings'));
    await t.pumpAndSettle();
    await t.tap(find.text('Scheduled messages (Experimental)'));
    await t.pumpAndSettle();
    expect(find.text('Scheduled (Experimental)'), findsOneWidget);
    expect(find.text('See you tomorrow'), findsOneWidget);
    expect(find.textContaining('Local preview only'), findsOneWidget);
  });
  testWidgets('network lab long-press Send sample schedules it', (t) async {
    final fake = FakeTransport(
      results: {
        'scope': {'accountId': 'a'},
        'rooms': [
          {'room': 'r', 'kind': 'direct', 'rev': 1},
        ],
        'sync': {
          'rev': 1,
          'floor': 0,
          'next': 0,
          'more': false,
          'receipts': [],
          'events': [],
        },
        'room_state': {'typing': [], 'online': []},
        'schedule_list': [],
      },
    );
    final chat = LabChat(NetworkClient('synthetic', fake.call));
    await t.pumpWidget(MaterialApp(home: NetworkRoom(chat: chat)));
    await t.pumpAndSettle();
    await t.longPress(find.text('Send sample'));
    await t.pumpAndSettle();
    expect(find.text('Schedule message (Experimental)'), findsOneWidget);
    await t.tap(find.text('In 1 hour'));
    await t.pumpAndSettle();
    expect(fake.opNames, contains('schedule'));
    expect(fake.dataOf('schedule')['room'], 'r');
  });
  group('B07 inbox pin/archive/mute', () {
    test('archive hides from inbox, Archived filter shows it', () {
      final store = OrbitStore(seed, now: () => DateTime(2026, 12, 18, 16));
      expect(store.inbox.map((r) => r.id), contains('nila-rokib'));
      store.setArchived('nila-rokib', true);
      expect(store.inbox.map((r) => r.id), isNot(contains('nila-rokib')));
      store.setFilter('Archived');
      expect(store.inbox.map((r) => r.id), ['nila-rokib']);
      store.setArchived('nila-rokib', false);
      expect(store.inbox, isEmpty);
      store.setFilter('All');
      expect(store.inbox.map((r) => r.id), contains('nila-rokib'));
    });

    test('mute expiry honoured; persisted in meta, backward compatible', () {
      var now = DateTime(2026, 12, 18, 16);
      final store = OrbitStore(seed, now: () => now);
      store.muteFor('nila-rokib', const Duration(hours: 1));
      expect(store.muted('nila-rokib'), isTrue);
      now = now.add(const Duration(hours: 2));
      expect(store.muted('nila-rokib'), isFalse);
      expect(store.muteUntil('nila-rokib'), isNull);

      store.setArchived('maya-rokib', true);
      store.muteFor('maya-rokib', const Duration(days: 7));
      final restored = OrbitStore(
        seed,
        saved: store.encodeHistory(),
        savedMeta: store.encodeMeta(),
        now: () => now,
      );
      expect(restored.archived('maya-rokib'), isTrue);
      expect(restored.muted('maya-rokib'), isTrue);

      // Old meta without muteUntil still loads; legacy mute flag works.
      final legacy = OrbitStore(
        seed,
        savedMeta: '{"me":"rokib","flags":["mute:rokib:nila-rokib"]}',
        now: () => now,
      );
      expect(legacy.muted('nila-rokib'), isTrue);
      legacy.unmute('nila-rokib');
      expect(legacy.muted('nila-rokib'), isFalse);
    });

    test('chat_pref_set payloads incl expectedVersion', () async {
      final fake = FakeTransport(
        results: {
          'chat_pref_list': [
            {
              'room': 'r1',
              'pinned': false,
              'archived': false,
              'muteUntil': null,
              'readReceipts': true,
              'version': 3,
            },
          ],
          'chat_pref_set': {
            'room': 'r1',
            'pinned': true,
            'archived': true,
            'muteUntil': '2026-12-19T00:00:00.000Z',
            'readReceipts': true,
            'version': 4,
          },
        },
      );
      final ui = controller(fake);
      addTearDown(ui.dispose);
      await ui.refreshChatPrefs();
      final until = DateTime.utc(2026, 12, 19);
      expect(
        await ui.syncChatPref(
          'r1',
          pinned: true,
          archived: true,
          muteUntil: until,
        ),
        isTrue,
      );
      final data = fake.dataOf('chat_pref_set');
      expect(data['pinned'], isTrue);
      expect(data['archived'], isTrue);
      expect(data['muteUntil'], until.toIso8601String());
      expect(data['expectedVersion'], 3);
      expect(ui.chatPrefsByRoom['r1']!.version, 4);

      expect(await ui.syncChatPref('r1', clearMute: true), isTrue);
      expect(fake.dataOf('chat_pref_set')['muteUntil'], isNull);
      expect(fake.dataOf('chat_pref_set')['expectedVersion'], 4);
    });

    test('version conflict reloads prefs and reports honestly', () async {
      final fake = FakeTransport(
        results: {
          'chat_pref_list': [
            {'room': 'r1', 'pinned': true, 'version': 9},
          ],
        },
        failures: {'chat_pref_set': 'version_conflict'},
      );
      final ui = controller(fake);
      addTearDown(ui.dispose);
      expect(await ui.syncChatPref('r1', pinned: false), isFalse);
      expect(ui.error, contains('another device'));
      expect(fake.opNames, ['chat_pref_set', 'chat_pref_list']);
      expect(ui.chatPrefsByRoom['r1']!.version, 9);
    });
  });

  testWidgets('inbox archive -> Archived chip -> unarchive', (t) async {
    t.view.physicalSize = const Size(720, 1440);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    final store = OrbitStore(seed, now: () => DateTime(2026, 12, 18, 16));
    await t.pumpWidget(preview(store));
    await t.pumpAndSettle();
    await t.longPress(find.text('Nila').first);
    await t.pumpAndSettle();
    await t.tap(find.text('Archive'));
    await t.pumpAndSettle();
    expect(store.archived('nila-rokib'), isTrue);
    await t.ensureVisible(find.text('Archived'));
    await t.pumpAndSettle();
    await t.tap(find.text('Archived'));
    await t.pumpAndSettle();
    expect(find.text('Nila'), findsWidgets);
    await t.longPress(find.text('Nila').first);
    await t.pumpAndSettle();
    await t.tap(find.text('Unarchive'));
    await t.pumpAndSettle();
    expect(store.archived('nila-rokib'), isFalse);
  });
  group('B03/B04 call signalling', () {
    Map<String, Object?> callResults() => {
      'call_invite': {
        'id': 'call1',
        'caller': 'me',
        'callee': 'nila',
        'video': true,
        'state': 'ringing',
      },
      'call_accept': {
        'id': 'call1',
        'caller': 'nila',
        'callee': 'me',
        'video': true,
        'state': 'accepted',
      },
      'call_decline': {
        'id': 'call1',
        'caller': 'nila',
        'callee': 'me',
        'video': false,
        'state': 'ended',
        'endReason': 'declined',
      },
      'call_hangup': {
        'id': 'call1',
        'caller': 'me',
        'callee': 'nila',
        'video': false,
        'state': 'ended',
        'endReason': 'cancelled',
      },
      'call_state': {
        'id': 'call1',
        'caller': 'me',
        'callee': 'nila',
        'video': false,
        'state': 'ringing',
      },
    };

    test('invite/accept/decline/hangup/state ops', () async {
      final fake = FakeTransport(results: callResults());
      final ui = controller(fake);
      addTearDown(ui.dispose);
      final view = await ui.inviteCall('nila', video: true);
      expect(view!.state, 'ringing');
      expect(fake.dataOf('call_invite'), {'callee': 'nila', 'video': true});

      await ui.acceptCall('call1', cameraConsent: true);
      expect(fake.dataOf('call_accept')['cameraConsent'], isTrue);
      await ui.acceptCall('call1');
      expect(
        fake.dataOf('call_accept').containsKey('cameraConsent'),
        isFalse,
        reason: 'no consent is never sent as consent',
      );

      expect((await ui.declineCall('call1'))!.endReason, 'declined');
      expect((await ui.hangupCall('call1'))!.ended, isTrue);
      expect((await ui.fetchCallState('call1'))!.state, 'ringing');
    });

    test('unavailable invite surfaces honest error', () async {
      final fake = FakeTransport(failures: {'call_invite': 'unavailable'});
      final ui = controller(fake);
      addTearDown(ui.dispose);
      expect(await ui.inviteCall('nila'), isNull);
      expect(ui.error, contains('not available'));
    });
  });

  testWidgets('incoming video: Accept gated on camera consent', (t) async {
    t.view.physicalSize = const Size(720, 1440);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    final fake = FakeTransport(
      results: {
        'call_accept': {
          'id': 'call1',
          'caller': 'nila',
          'callee': 'me',
          'video': true,
          'state': 'accepted',
        },
        'call_state': {
          'id': 'call1',
          'caller': 'nila',
          'callee': 'me',
          'video': true,
          'state': 'ringing',
        },
      },
    );
    final ui = controller(fake);
    addTearDown(ui.dispose);
    await t.pumpWidget(
      MaterialApp(
        home: IncomingCallScreen(
          controller: ui,
          callId: 'call1',
          callerName: 'Nila',
          video: true,
        ),
      ),
    );
    await t.pump();
    expect(find.textContaining('Signalling only'), findsOneWidget);
    expect(find.text('Video call · camera off'), findsOneWidget);
    // Accept is disabled until consent is checked.
    await t.tap(find.byIcon(Icons.videocam_outlined));
    await t.pump();
    expect(fake.opNames, isNot(contains('call_accept')));
    await t.tap(find.byType(Checkbox));
    await t.pump();
    await t.tap(find.byIcon(Icons.videocam_outlined));
    await t.pumpAndSettle();
    expect(fake.dataOf('call_accept')['cameraConsent'], isTrue);
    expect(find.textContaining('Connected (signalling only'), findsOneWidget);
    expect(find.text('End call'), findsOneWidget);
  });

  testWidgets('incoming voice decline + outgoing cancel', (t) async {
    t.view.physicalSize = const Size(720, 1440);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    final fake = FakeTransport(
      results: {
        'call_decline': {
          'id': 'c2',
          'caller': 'nila',
          'callee': 'me',
          'video': false,
          'state': 'ended',
          'endReason': 'declined',
        },
        'call_invite': {
          'id': 'c3',
          'caller': 'me',
          'callee': 'nila',
          'video': false,
          'state': 'ringing',
        },
        'call_hangup': {
          'id': 'c3',
          'caller': 'me',
          'callee': 'nila',
          'video': false,
          'state': 'ended',
          'endReason': 'cancelled',
        },
        'call_state': {
          'id': 'c3',
          'caller': 'me',
          'callee': 'nila',
          'video': false,
          'state': 'ringing',
        },
      },
    );
    final ui = controller(fake);
    addTearDown(ui.dispose);
    await t.pumpWidget(
      MaterialApp(
        home: IncomingCallScreen(
          controller: ui,
          callId: 'c2',
          callerName: 'Nila',
        ),
      ),
    );
    await t.pump();
    await t.tap(find.byIcon(Icons.call_end));
    await t.pumpAndSettle();
    expect(fake.opNames, contains('call_decline'));
    expect(find.text('Call declined'), findsOneWidget);

    await t.pumpWidget(
      MaterialApp(
        home: OutgoingCallScreen(
          controller: ui,
          calleeId: 'nila',
          calleeName: 'Nila',
        ),
      ),
    );
    await t.pumpAndSettle();
    expect(fake.dataOf('call_invite')['video'], isFalse);
    expect(find.text('Ringing…'), findsOneWidget);
    await t.tap(find.byIcon(Icons.call_end));
    await t.pumpAndSettle();
    expect(fake.opNames, contains('call_hangup'));
    expect(find.text('Call cancelled'), findsOneWidget);
  });

  testWidgets('thread video call asks consent, default No places no call', (
    t,
  ) async {
    t.view.physicalSize = const Size(720, 1440);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    final store = OrbitStore(seed, now: () => DateTime(2026, 12, 18, 16));
    await t.pumpWidget(preview(store));
    await t.pumpAndSettle();
    await t.tap(find.text('Nila').first);
    await t.pumpAndSettle();
    await t.tap(find.byTooltip('Video call (signalling only)'));
    await t.pumpAndSettle();
    expect(find.text('Start a video call?'), findsOneWidget);
    await t.tap(find.text('No'));
    await t.pumpAndSettle();
    expect(find.textContaining('Outgoing'), findsNothing);
    await t.tap(find.byTooltip('Video call (signalling only)'));
    await t.pumpAndSettle();
    await t.tap(find.text('Yes, signal video'));
    await t.pumpAndSettle();
    expect(
      find.textContaining('local preview — no call was placed'),
      findsOneWidget,
    );
    expect(find.textContaining('Signalling only'), findsOneWidget);
  });
  group('B05 availability', () {
    test('availability_set payload + clear + friends', () async {
      final fake = FakeTransport(
        results: {
          'availability_set': {
            'status': 'quiet',
            'expiresAt': '2026-12-21T20:00:00.000Z',
          },
          'availability_friends': [
            {'accountId': 'nila', 'status': 'busy'},
          ],
        },
      );
      final ui = controller(fake);
      addTearDown(ui.dispose);
      expect(await ui.setAvailabilityStatus('quiet', 240), isTrue);
      expect(fake.dataOf('availability_set'), {
        'status': 'quiet',
        'ttlMinutes': 240,
      });
      expect(ui.availabilityStatus, 'quiet');
      expect(ui.availabilityLabel, contains('Quiet until'));

      expect(await ui.clearAvailability(), isTrue);
      expect(fake.opNames, contains('availability_clear'));
      expect(ui.availabilityStatus, isNull);

      final friends = await ui.fetchFriendsAvailability();
      expect(friends.single['status'], 'busy');
    });

    test('invalid status/ttl and unavailable flag handled', () async {
      final fake = FakeTransport(failures: {'availability_set': 'unavailable'});
      final ui = controller(fake);
      addTearDown(ui.dispose);
      expect(await ui.setAvailabilityStatus('sleeping', 60), isFalse);
      expect(await ui.setAvailabilityStatus('busy', 2), isFalse);
      expect(fake.ops, isEmpty);
      expect(await ui.setAvailabilityStatus('busy', 60), isFalse);
      expect(ui.error, contains('not available'));
      expect(ui.availabilityStatus, isNull);
    });

    test('local mode sets expiry from clock, labelled local', () async {
      final ui = NetworkUiController(
        me: 'rokib',
        clock: () => DateTime(2026, 12, 18, 16),
      );
      addTearDown(ui.dispose);
      expect(await ui.setAvailabilityStatus('busy', 60), isTrue);
      expect(ui.availabilityExpiresAt, DateTime(2026, 12, 18, 17));
    });
  });

  testWidgets('availability picker applies status + expiry (local)', (t) async {
    t.view.physicalSize = const Size(720, 1440);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    final ui = NetworkUiController(me: 'rokib');
    addTearDown(ui.dispose);
    await t.pumpWidget(
      MaterialApp(home: AvailabilityPickerScreen(controller: ui)),
    );
    await t.pumpAndSettle();
    expect(find.textContaining('Local preview only'), findsOneWidget);
    await t.tap(find.text('Busy'));
    await t.pump();
    await t.ensureVisible(find.text('4 hours'));
    await t.pumpAndSettle();
    await t.tap(find.text('4 hours'));
    await t.pump();
    await t.tap(find.text('Set availability'));
    await t.pumpAndSettle();
    expect(ui.availabilityStatus, 'busy');
  });

  testWidgets('new screens survive 360x720 with large text', (t) async {
    t.view.physicalSize = const Size(720, 1440);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    final ui = NetworkUiController(me: 'rokib');
    addTearDown(ui.dispose);
    ui.scheduledJobs = [
      ScheduledJob(
        id: 'local-1',
        room: 'nila-rokib',
        sendAt: DateTime(2026, 12, 19, 9),
        status: 'pending (local preview)',
        text: 'See you at the lake tomorrow morning',
      ),
    ];
    for (final screen in <Widget>[
      AvailabilityPickerScreen(controller: ui),
      ScheduledListScreen(controller: ui),
      IncomingCallScreen(
        controller: ui,
        callerName: 'Nila',
        video: true,
        synthetic: true,
      ),
      OutgoingCallScreen(controller: ui, calleeId: 'nila', calleeName: 'Nila'),
    ]) {
      await t.pumpWidget(
        MaterialApp(
          builder: (context, child) => MediaQuery(
            data: MediaQuery.of(
              context,
            ).copyWith(textScaler: const TextScaler.linear(1.6)),
            child: child!,
          ),
          home: screen,
        ),
      );
      await t.pump();
      expect(t.takeException(), isNull);
    }
  });
}
