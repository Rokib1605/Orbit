// M02 conversation design + gesture/accessibility tests.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m02/cards.dart';
import 'package:orbit/m02/message_bubble.dart';
import 'package:orbit/main.dart';
import 'package:orbit/store.dart';

final seed = File('assets/pilot.json').readAsStringSync();

Widget bubbleHarness({
  bool mine = false,
  VoidCallback? onReply,
  VoidCallback? onActions,
  VoidCallback? onHeart,
  bool reduced = false,
  double textScale = 1,
  Size size = const Size(360, 720),
}) => MaterialApp(
  home: MediaQuery(
    data: MediaQueryData(
      size: size,
      disableAnimations: reduced,
      textScaler: TextScaler.linear(textScale),
    ),
    child: Scaffold(
      body: MessageBubble(
        text: 'চলো! See you at five ✨',
        mine: mine,
        senderName: mine ? null : 'Nila',
        timeLabel: '3:58 PM',
        heartCount: 2,
        onReply: onReply,
        onActions: onActions,
        onHeart: onHeart,
      ),
    ),
  ),
);

void main() {
  group('grouping rule', () {
    final t = DateTime(2026, 12, 20, 16, 0);
    test('run positions', () {
      expect(groupPosition(sender: 'nila', time: t), GroupPosition.single);
      expect(
        groupPosition(
          sender: 'nila',
          time: t,
          newerSender: 'nila',
          newerTime: t.add(const Duration(minutes: 2)),
        ),
        GroupPosition.first,
      );
      expect(
        groupPosition(
          sender: 'nila',
          time: t,
          olderSender: 'nila',
          olderTime: t.subtract(const Duration(minutes: 2)),
          newerSender: 'nila',
          newerTime: t.add(const Duration(minutes: 2)),
        ),
        GroupPosition.middle,
      );
      expect(
        groupPosition(
          sender: 'nila',
          time: t,
          olderSender: 'nila',
          olderTime: t.subtract(const Duration(minutes: 2)),
        ),
        GroupPosition.last,
      );
      // Long gap breaks the run.
      expect(
        groupPosition(
          sender: 'nila',
          time: t,
          olderSender: 'nila',
          olderTime: t.subtract(const Duration(hours: 2)),
        ),
        GroupPosition.single,
      );
    });
  });

  group('gestures', () {
    testWidgets('swipe right on other message replies', (t) async {
      var replies = 0;
      await t.pumpWidget(bubbleHarness(onReply: () => replies++));
      await t.drag(find.textContaining('See you at five'), const Offset(90, 0));
      await t.pumpAndSettle();
      expect(replies, 1);
    });

    testWidgets('multi-frame swipe and cancel', (t) async {
      var replies = 0;
      await t.pumpWidget(bubbleHarness(onReply: () => replies++));
      final target = find.textContaining('See you at five');
      for (final cancel in [true, false]) {
        final finger = await t.startGesture(t.getCenter(target));
        for (var i = 0; i < 7; i++) {
          await finger.moveBy(const Offset(18, 0));
          await t.pump(const Duration(milliseconds: 32));
        }
        expect(replies, 0);
        if (cancel) {
          await finger.cancel();
        } else {
          await finger.up();
        }
        await t.pumpAndSettle();
        expect(replies, cancel ? 0 : 1);
      }
    });

    testWidgets('short swipe does not reply', (t) async {
      var replies = 0;
      await t.pumpWidget(bubbleHarness(onReply: () => replies++));
      await t.drag(find.textContaining('See you at five'), const Offset(30, 0));
      await t.pumpAndSettle();
      expect(replies, 0);
    });

    testWidgets('swipe left on own message replies', (t) async {
      var replies = 0;
      await t.pumpWidget(bubbleHarness(mine: true, onReply: () => replies++));
      await t.drag(
        find.textContaining('See you at five'),
        const Offset(-90, 0),
      );
      await t.pumpAndSettle();
      expect(replies, 1);
    });

    testWidgets('long press opens actions, double tap hearts', (t) async {
      var actions = 0, hearts = 0;
      await t.pumpWidget(
        bubbleHarness(onActions: () => actions++, onHeart: () => hearts++),
      );
      await t.longPress(find.textContaining('See you at five'));
      await t.pumpAndSettle();
      expect(actions, 1);
      await t.tap(find.textContaining('See you at five'));
      await t.pump(const Duration(milliseconds: 50));
      await t.tap(find.textContaining('See you at five'));
      await t.pumpAndSettle();
      expect(hearts, 1);
    });
  });

  group('accessibility', () {
    testWidgets('semantics exposes Reply / Message actions / Heart', (t) async {
      final handle = t.ensureSemantics();
      var replies = 0;
      await t.pumpWidget(
        bubbleHarness(
          onReply: () => replies++,
          onActions: () {},
          onHeart: () {},
        ),
      );
      final node = t.getSemantics(find.textContaining('See you at five'));
      final actions = node.getSemanticsData().customSemanticsActionIds ?? [];
      expect(actions.length, 3);
      // Invoke the Reply custom action the way TalkBack would.
      final replyId = CustomSemanticsAction.getIdentifier(
        const CustomSemanticsAction(label: 'Reply'),
      );
      node.owner!.performAction(node.id, SemanticsAction.customAction, replyId);
      await t.pumpAndSettle();
      expect(replies, 1);
      handle.dispose();
    });

    testWidgets('large text at 360x720 and larger phone, no overflow', (
      t,
    ) async {
      for (final size in [const Size(360, 720), const Size(412, 915)]) {
        await t.pumpWidget(
          bubbleHarness(size: size, textScale: 1.6, onReply: () {}),
        );
        await t.pumpAndSettle();
        expect(t.takeException(), isNull, reason: '$size');
      }
    });

    testWidgets('reduced motion: entrance is instant', (t) async {
      await t.pumpWidget(
        const MaterialApp(
          home: MediaQuery(
            data: MediaQueryData(disableAnimations: true),
            child: MessageEntrance(child: Text('hi')),
          ),
        ),
      );
      expect(find.byType(TweenAnimationBuilder<double>), findsNothing);
      expect(find.text('hi'), findsOneWidget);
    });
  });

  group('cards', () {
    testWidgets('meetup card expands to attendees and RSVPs', (t) async {
      var toggles = 0;
      await t.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: MeetupCard(
              title: 'Chikli Lake',
              timeLabel: '5 PM',
              attendees: const [
                Attendee(avatar: Icon(Icons.person), name: 'Nila'),
                Attendee(avatar: Icon(Icons.person), name: 'Maya'),
              ],
              joined: false,
              onToggleRsvp: () => toggles++,
            ),
          ),
        ),
      );
      expect(find.text('5 PM  ·  2 going'), findsOneWidget);
      await t.tap(find.byTooltip('Show attendees'));
      await t.pumpAndSettle();
      expect(find.text('Nila'), findsOneWidget);
      expect(find.text('Maya'), findsOneWidget);
      await t.tap(find.text('Join'));
      expect(toggles, 1);
    });
  });

  group('thread integration', () {
    Future<void> pumpApp(
      WidgetTester t, {
      Size size = const Size(360, 720),
      double textScale = 1,
    }) async {
      t.view.physicalSize = size;
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      await t.pumpWidget(
        MediaQuery(
          data: MediaQueryData.fromView(
            t.view,
          ).copyWith(textScaler: TextScaler.linear(textScale)),
          child: preview(
            OrbitStore(seed, now: () => DateTime(2026, 12, 20, 16, 0)),
          ),
        ),
      );
      await t.pumpAndSettle();
    }

    testWidgets('direct chat shows friend intro, swipe replies', (t) async {
      await pumpApp(t);
      await t.tap(find.text('Nila').first);
      await t.pumpAndSettle();
      expect(
        find.text('Local preview · Sample friend on this phone'),
        findsOneWidget,
      );
      await t.drag(
        find.textContaining('Can you bring your camera?'),
        const Offset(90, 0),
      );
      await t.pumpAndSettle();
      expect(find.textContaining('Reply to Nila'), findsOneWidget);
      await t.tap(find.byTooltip('Cancel reply'));
      await t.pumpAndSettle();
      expect(find.textContaining('Reply to Nila'), findsNothing);
      expect(t.takeException(), isNull);
      await t.pump(const Duration(seconds: 1));
    });

    testWidgets('group chat: meetup expands, day divider, no chevrons', (
      t,
    ) async {
      await pumpApp(t);
      await t.tap(find.text('Friday Adda'));
      await t.pumpAndSettle();
      expect(find.byTooltip('Message actions'), findsNothing);
      // Day divider sits above the oldest message; scroll to it.
      await t.drag(find.byType(ListView), const Offset(0, 600));
      await t.pumpAndSettle();
      expect(find.byType(DayDivider), findsWidgets);
      await t.drag(find.byType(ListView), const Offset(0, -600));
      await t.pumpAndSettle();
      await t.tap(find.byTooltip('Show attendees'));
      await t.pumpAndSettle();
      expect(find.text('Nila'), findsWidgets);
      expect(t.takeException(), isNull);
      await t.pump(const Duration(seconds: 1));
    });

    testWidgets('larger phone + large text group thread', (t) async {
      await pumpApp(t, size: const Size(412, 915), textScale: 1.4);
      await t.tap(find.text('Friday Adda'));
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
      await t.pump(const Duration(seconds: 1));
    });
  });
}
