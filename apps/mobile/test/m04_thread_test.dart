// M04 Checkpoint 2 — complete messaging screen tests.
// Fictional sample data only (assets/pilot.json + synthetic rooms).
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m04/thread_extras.dart';
import 'package:orbit/main.dart';
import 'package:orbit/store.dart';

void main() {
  final seed = File('assets/pilot.json').readAsStringSync();
  final now = DateTime(2026, 12, 21, 17, 0);

  OrbitStore seeded() => OrbitStore(seed, now: () => now);

  /// Synthetic direct room with messages at explicit times.
  OrbitStore synthetic(List<({String from, String text, DateTime at})> msgs) {
    final data = jsonEncode({
      'people': [
        {'id': 'rokib', 'name': 'Rokib'},
        {'id': 'nila', 'name': 'Nila'},
      ],
      'rooms': [
        {
          'id': 'nila-rokib',
          'name': '',
          'members': ['nila', 'rokib'],
        },
      ],
      'messages': [
        for (var i = 0; i < msgs.length; i++)
          {
            'id': 'm${100 + i}',
            'room': 'nila-rokib',
            'from': msgs[i].from,
            'text': msgs[i].text,
            'time': msgs[i].at.millisecondsSinceEpoch,
          },
      ],
    });
    return OrbitStore(data, now: () => now);
  }

  Future<void> pumpApp(
    WidgetTester t,
    OrbitStore s, {
    double textScale = 1,
  }) async {
    t.view.physicalSize = const Size(720, 1440);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    await t.pumpWidget(
      MediaQuery(
        data: MediaQueryData.fromView(
          t.view,
        ).copyWith(textScaler: TextScaler.linear(textScale)),
        child: preview(s),
      ),
    );
    await t.pumpAndSettle();
  }

  Future<void> openNila(WidgetTester t) async {
    await t.tap(find.text('Nila').first);
    await t.pumpAndSettle();
  }

  Finder composer() => find.byType(TextField).last;
  Finder sendButton() => find.byTooltip('Send');

  /// Send-button state: disabled styling (panel background) when
  /// the composer has no non-whitespace text.
  bool sendEnabled(WidgetTester t) {
    final button = t.widget<IconButton>(
      find.ancestor(
        of: find.byIcon(Icons.arrow_upward),
        matching: find.byType(IconButton),
      ),
    );
    return button.style == null;
  }

  group('pure helpers', () {
    test('receipt states are honest per mode', () {
      // Local preview never invents server receipts.
      expect(receiptFor(mine: true, connected: false)?.label, 'Local preview');
      expect(receiptFor(mine: false, connected: false), isNull);
      expect(
        receiptFor(mine: false, connected: true, delivery: 'Sent'),
        isNull,
      );
      // Connected derives only from the server projection; there is
      // no delivered signal in the contract, so none appears.
      expect(
        receiptFor(mine: true, connected: true, delivery: 'Queued')?.state,
        ReceiptState.queued,
      );
      expect(
        receiptFor(
          mine: true,
          connected: true,
          delivery: 'Review required',
        )?.state,
        ReceiptState.reviewRequired,
      );
      expect(
        receiptFor(mine: true, connected: true, delivery: 'Sent')?.state,
        ReceiptState.sent,
      );
      final read = receiptFor(
        mine: true,
        connected: true,
        delivery: 'Read by 2',
      );
      expect(read?.state, ReceiptState.read);
      expect(read?.label, 'Read by 2');
    });

    test('day labels and separators across days', () {
      expect(dayLabelFor(DateTime(2026, 12, 21, 9), now), 'Today');
      expect(dayLabelFor(DateTime(2026, 12, 20, 23, 59), now), 'Yesterday');
      expect(dayLabelFor(DateTime(2026, 12, 19, 9), now), '19 Dec 2026');
      expect(
        dayLabelFor(DateTime(2027, 1, 1), DateTime(2026, 12, 31)),
        '1 Jan 2027',
      );
      Message m(DateTime at) => Message('x', 'r', 'nila', 'hi', at);
      expect(needsDaySeparator(m(now), null), isTrue);
      expect(
        needsDaySeparator(m(now), m(now.subtract(const Duration(hours: 2)))),
        isFalse,
      );
      expect(
        needsDaySeparator(
          m(DateTime(2026, 12, 21, 0, 1)),
          m(DateTime(2026, 12, 20, 23, 59)),
        ),
        isTrue,
      );
    });

    test('copy format: single bare, multiple named chronological', () {
      final a = Message('1', 'r', 'nila', 'first', DateTime(2026, 12, 21, 9));
      final b = Message(
        '2',
        'r',
        'rokib',
        'second',
        DateTime(2026, 12, 21, 10),
      );
      const names = {'nila': 'Nila', 'rokib': 'Rokib'};
      expect(copyTextFor([a], names), 'first');
      expect(copyTextFor([b, a], names), 'Nila: first\nRokib: second');
    });
  });

  group('composer', () {
    testWidgets('send state, Bangla/English/emoji multiline send', (t) async {
      final s = seeded();
      addTearDown(s.dispose);
      await pumpApp(t, s);
      await openNila(t);
      expect(sendEnabled(t), isFalse, reason: 'empty composer');
      await t.enterText(composer(), '   ');
      await t.pump();
      expect(sendEnabled(t), isFalse, reason: 'whitespace only');
      await t.enterText(composer(), 'আসসালামু আলাইকুম! Hello 👋\nSecond line');
      await t.pump();
      expect(sendEnabled(t), isTrue);
      await t.pump();
      await t.tap(sendButton());
      await t.pumpAndSettle();
      expect(find.textContaining('আসসালামু আলাইকুম'), findsOneWidget);
      expect(find.textContaining('Second line'), findsOneWidget);
      expect(t.widget<TextField>(composer()).controller!.text, isEmpty);
      expect(sendEnabled(t), isFalse);
      // Honest local receipt, no invented server state.
      expect(find.text('Local preview'), findsOneWidget);
      expect(find.text('Sent'), findsNothing);
      expect(find.textContaining('Delivered'), findsNothing);
      expect(t.takeException(), isNull);
    });

    testWidgets('draft preserved per room', (t) async {
      final s = seeded();
      addTearDown(s.dispose);
      await pumpApp(t, s);
      await openNila(t);
      await t.enterText(composer(), 'draft for Nila');
      await t.pump();
      await t.pageBack();
      await t.pumpAndSettle();
      await t.tap(find.text('Friday Adda'));
      await t.pumpAndSettle();
      expect(t.widget<TextField>(composer()).controller!.text, isEmpty);
      await t.pageBack();
      await t.pumpAndSettle();
      await openNila(t);
      expect(
        t.widget<TextField>(composer()).controller!.text,
        'draft for Nila',
      );
    });
  });

  group('reply / edit / delete / heart', () {
    testWidgets('reply via long-press shows quote in composer and bubble', (
      t,
    ) async {
      final s = seeded();
      addTearDown(s.dispose);
      await pumpApp(t, s);
      await openNila(t);
      await t.longPress(find.textContaining('Can you bring your camera?'));
      await t.pumpAndSettle();
      await t.tap(find.text('Reply'));
      await t.pumpAndSettle();
      expect(find.textContaining('Reply to Nila'), findsOneWidget);
      await t.enterText(composer(), 'Yes, bringing it 📷');
      await t.pump();
      await t.tap(sendButton());
      await t.pumpAndSettle();
      expect(find.textContaining('Yes, bringing it'), findsOneWidget);
      expect(
        find.textContaining('Nila · Can you bring your camera?'),
        findsOneWidget,
      );
    });

    testWidgets('swipe-to-reply with visual feedback', (t) async {
      final s = seeded();
      addTearDown(s.dispose);
      await pumpApp(t, s);
      await openNila(t);
      final gesture = await t.startGesture(
        t.getCenter(find.textContaining('Can you bring your camera?')),
      );
      for (var i = 0; i < 4; i++) {
        await gesture.moveBy(const Offset(12, 0));
        await t.pump(const Duration(milliseconds: 16));
      }
      // Reply icon feedback is visible mid-drag.
      expect(find.byIcon(Icons.reply), findsWidgets);
      await gesture.moveBy(const Offset(60, 0));
      await t.pump();
      await gesture.up();
      await t.pumpAndSettle();
      expect(find.textContaining('Reply to Nila'), findsOneWidget);
    });

    testWidgets('edit own message shows Edited marker; delete confirms', (
      t,
    ) async {
      final s = seeded();
      addTearDown(s.dispose);
      await pumpApp(t, s);
      await openNila(t);
      await t.enterText(composer(), 'Count me in!');
      await t.pump();
      await t.tap(sendButton());
      await t.pumpAndSettle();
      await t.longPress(find.textContaining('Count me in!'));
      await t.pumpAndSettle();
      await t.tap(find.text('Edit'));
      await t.pumpAndSettle();
      expect(find.text('Editing message'), findsOneWidget);
      await t.enterText(composer(), 'Count me in! Gate at five.');
      await t.tap(find.byTooltip('Apply edit'));
      await t.pumpAndSettle();
      expect(find.textContaining('Gate at five'), findsOneWidget);
      expect(find.textContaining('Edited ·'), findsOneWidget);

      await t.longPress(find.textContaining('Gate at five'));
      await t.pumpAndSettle();
      await t.tap(find.text('Delete for everyone'));
      await t.pumpAndSettle();
      expect(find.text('Delete for everyone?'), findsOneWidget);
      await t.tap(find.widgetWithText(FilledButton, 'Delete'));
      await t.pumpAndSettle();
      expect(find.textContaining('Gate at five'), findsNothing);
      expect(s.messages('nila-rokib').where((m) => m.from == 'rokib'), isEmpty);
    });

    testWidgets('heart toggles with count, double-tap and sheet', (t) async {
      final s = seeded();
      addTearDown(s.dispose);
      await pumpApp(t, s);
      await openNila(t);
      final msg = find.textContaining('Can you bring your camera?');
      await t.tap(msg);
      await t.pump(const Duration(milliseconds: 60));
      await t.tap(msg);
      await t.pumpAndSettle();
      expect(find.text('♥ 1'), findsOneWidget);
      expect(s.hearts('m5'), ['rokib']);
      await t.longPress(msg);
      await t.pumpAndSettle();
      expect(find.text('Remove heart'), findsOneWidget);
      await t.tap(find.text('Remove heart'));
      await t.pumpAndSettle();
      expect(find.text('♥ 1'), findsNothing);
      expect(s.hearts('m5'), isEmpty);
    });
  });

  group('presence and typing', () {
    testWidgets('hidden by default, opt-in toggle, typing indicator', (
      t,
    ) async {
      final s = seeded();
      addTearDown(s.dispose);
      await pumpApp(t, s);
      await openNila(t);
      expect(s.networkUi.presenceVisible, isFalse);
      expect(find.text('Online'), findsNothing);
      expect(find.text('Local only'), findsOneWidget);

      s.networkUi.debugSetRoomState(online: ['nila'], typing: ['nila']);
      await t.pumpAndSettle();
      expect(find.text('Nila is typing…'), findsWidgets);

      s.networkUi.debugSetRoomState(online: ['nila']);
      await t.pumpAndSettle();
      expect(find.text('Online'), findsOneWidget);

      await t.tap(find.byTooltip('Chat settings'));
      await t.pumpAndSettle();
      await t.tap(find.text('Show my online status (off by default)'));
      await t.pumpAndSettle();
      expect(s.networkUi.presenceVisible, isTrue);
    });
  });

  group('selection and copy', () {
    String? clipboard;
    setUp(() {
      clipboard = null;
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, (call) async {
            if (call.method == 'Clipboard.setData') {
              clipboard = (call.arguments as Map)['text'] as String?;
            }
            return null;
          });
    });
    tearDown(() {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(SystemChannels.platform, null);
    });

    testWidgets('single copy from sheet', (t) async {
      final s = seeded();
      addTearDown(s.dispose);
      await pumpApp(t, s);
      await openNila(t);
      await t.longPress(find.textContaining('Can you bring your camera?'));
      await t.pumpAndSettle();
      await t.tap(find.text('Copy'));
      await t.pumpAndSettle();
      expect(clipboard, 'Can you bring your camera?');
      expect(find.text('Message copied'), findsOneWidget);
    });

    testWidgets('selection mode copies multiple chronologically', (t) async {
      final s = synthetic([
        (from: 'nila', text: 'first sample', at: DateTime(2026, 12, 21, 16)),
        (
          from: 'rokib',
          text: 'second sample',
          at: DateTime(2026, 12, 21, 16, 5),
        ),
      ]);
      addTearDown(s.dispose);
      await pumpApp(t, s);
      await openNila(t);
      await t.longPress(find.text('second sample'));
      await t.pumpAndSettle();
      await t.tap(find.text('Select'));
      await t.pumpAndSettle();
      expect(find.text('1 selected'), findsOneWidget);
      await t.tap(find.text('first sample'));
      await t.pumpAndSettle();
      expect(find.text('2 selected'), findsOneWidget);
      // Tapping again deselects.
      await t.tap(find.text('first sample'));
      await t.pumpAndSettle();
      expect(find.text('1 selected'), findsOneWidget);
      await t.tap(find.text('first sample'));
      await t.pumpAndSettle();
      await t.tap(find.text('Copy'));
      await t.pumpAndSettle();
      expect(clipboard, 'Nila: first sample\nRokib: second sample');
      expect(find.text('2 messages copied'), findsOneWidget);
      expect(find.textContaining('selected'), findsNothing);
    });
  });

  group('jump to latest and date separators', () {
    testWidgets('button appears scrolled up, badges new, jumps back', (
      t,
    ) async {
      final s = synthetic([
        for (var i = 0; i < 30; i++)
          (
            from: i.isEven ? 'nila' : 'rokib',
            text: 'Sample message number $i',
            at: DateTime(2026, 12, 21, 10).add(Duration(minutes: i)),
          ),
      ]);
      addTearDown(s.dispose);
      await pumpApp(t, s);
      await openNila(t);
      expect(find.text('Sample message number 29'), findsOneWidget);
      expect(find.text('Latest'), findsNothing);

      await t.drag(find.byType(ListView), const Offset(0, 600));
      await t.pumpAndSettle();
      expect(find.text('Latest'), findsOneWidget);

      // Synthetic arrival while scrolled up badges the pill.
      s.send('nila-rokib', 'Arrived while reading history');
      await t.pumpAndSettle();
      expect(find.text('1 new'), findsOneWidget);

      await t.tap(find.text('1 new'));
      await t.pumpAndSettle();
      expect(find.text('Latest'), findsNothing);
      expect(find.text('1 new'), findsNothing);
      expect(
        find.textContaining('Arrived while reading history'),
        findsOneWidget,
      );
    });

    testWidgets('Today / Yesterday / date separators', (t) async {
      final s = synthetic([
        (from: 'nila', text: 'older sample', at: DateTime(2026, 12, 19, 10)),
        (
          from: 'nila',
          text: 'yesterday sample',
          at: DateTime(2026, 12, 20, 10),
        ),
        (from: 'rokib', text: 'today sample', at: DateTime(2026, 12, 21, 10)),
      ]);
      addTearDown(s.dispose);
      await pumpApp(t, s);
      await openNila(t);
      expect(find.text('19 Dec 2026'), findsOneWidget);
      expect(find.text('Yesterday'), findsOneWidget);
      expect(find.text('Today'), findsOneWidget);
    });
  });

  group('long messages and failed retry', () {
    testWidgets('very long + unbroken URL at 360dp, large text', (t) async {
      final long =
          '${'Long sample sentence. ' * 60}'
          'https://example.invalid/${'a' * 180}';
      final s = synthetic([
        (from: 'nila', text: long, at: DateTime(2026, 12, 21, 16)),
        (from: 'rokib', text: 'ok', at: DateTime(2026, 12, 21, 16, 1)),
      ]);
      addTearDown(s.dispose);
      t.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
      await pumpApp(t, s);
      await t.scrollUntilVisible(
        find.text('Nila'),
        120,
        scrollable: find.byType(Scrollable).first,
      );
      await t.pumpAndSettle();
      await openNila(t);
      expect(find.textContaining('Long sample sentence'), findsOneWidget);
      expect(t.takeException(), isNull);
      // Scroll through the whole bubble without overflow errors.
      await t.drag(find.byType(ListView), const Offset(0, 800));
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
    });

    testWidgets('failed send keeps text, retry reuses clientId, no dup', (
      t,
    ) async {
      final s = seeded();
      addTearDown(s.dispose);
      await pumpApp(t, s);
      await openNila(t);
      final before = s.messages('nila-rokib').length;
      await t.enterText(composer(), 'x' * 4001);
      await t.pump();
      final pendingId = s.pendingClientId('nila-rokib');
      expect(pendingId, isNotNull);
      await t.pump();
      await t.tap(sendButton());
      await t.pumpAndSettle();
      expect(find.textContaining('Message is too long'), findsOneWidget);
      expect(find.text('Retry'), findsOneWidget);
      expect(s.messages('nila-rokib').length, before);

      // Fix the text and Retry: same pending clientId, one bubble.
      await t.enterText(composer(), 'Recovered sample message');
      await t.pump();
      await t.tap(find.text('Retry'));
      await t.pumpAndSettle();
      final sent = s
          .messages('nila-rokib')
          .where((m) => m.text == 'Recovered sample message')
          .toList();
      expect(sent.length, 1);
      expect(sent.single.clientId, pendingId);
      expect(find.text('Recovered sample message'), findsOneWidget);

      // Idempotent re-send with the same clientId cannot duplicate.
      expect(
        s.send('nila-rokib', 'Recovered sample message', clientId: pendingId),
        isTrue,
      );
      expect(
        s
            .messages('nila-rokib')
            .where((m) => m.text == 'Recovered sample message')
            .length,
        1,
      );
    });
  });
}
