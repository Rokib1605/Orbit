import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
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
}
