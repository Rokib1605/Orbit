import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit_mobile/app.dart';
import 'package:orbit_mobile/data/repository.dart';
import 'package:orbit_mobile/state/providers.dart';

final _clock = DateTime(2026, 12, 18, 16, 0);
late String _fixture;

Widget _app(TestFlutterView view, {double textScale = 1.0}) {
  return ProviderScope(
    overrides: [
      clockProvider.overrideWithValue(() => _clock),
      repositoryProvider.overrideWithValue(
        InlineFixtureRepository(_fixture, clock: () => _clock),
      ),
    ],
    child: MediaQuery(
      data: MediaQueryData.fromView(
        view,
      ).copyWith(textScaler: TextScaler.linear(textScale)),
      child: const OrbitApp(),
    ),
  );
}

Future<void> _pumpApp(
  WidgetTester tester, {
  Size size = const Size(360, 720),
  double textScale = 1.0,
}) async {
  tester.view.physicalSize = size;
  tester.view.devicePixelRatio = 1.0;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(_app(tester.view, textScale: textScale));
  await tester.pumpAndSettle();
}

Future<void> _scrollTo(WidgetTester tester, Finder finder) async {
  await tester.scrollUntilVisible(
    finder,
    200,
    scrollable: find.byType(Scrollable).last,
  );
  await tester.pumpAndSettle();
}

void main() {
  setUpAll(() async {
    _fixture = await File('assets/pilot.json').readAsString();
  });

  testWidgets('360x720: lands on Chats, Friday Adda first, no overflow', (
    tester,
  ) async {
    await _pumpApp(tester);
    expect(find.text('Chats'), findsWidgets);
    expect(find.text('Friday Adda'), findsOneWidget);
    expect(find.textContaining('চলো'), findsOneWidget);
    expect(find.text('Live'), findsOneWidget);
    expect(find.text('Moments'), findsOneWidget);
    expect(find.text('Spaces'), findsOneWidget);
    expect(find.text('Profile'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('large text at 360x720 does not overflow', (tester) async {
    await _pumpApp(tester, textScale: 1.6);
    await _scrollTo(tester, find.text('Friday Adda'));
    expect(find.text('Friday Adda'), findsOneWidget);
    await tester.tap(find.text('Friday Adda'));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('composer')), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('long Bangla message wraps in the composer and thread', (
    tester,
  ) async {
    await _pumpApp(tester);
    await tester.tap(find.text('Friday Adda'));
    await tester.pumpAndSettle();
    const bangla =
        'আগামী শুক্রবার বিকেলে আমরা সবাই মিলে লেকের পাড়ে '
        'ঘুরতে যাব, তারপর একসাথে চা খাব আর গল্প করব অনেকক্ষণ ধরে।';
    await tester.enterText(find.byKey(const Key('composer')), bangla);
    await tester.tap(find.byKey(const Key('send-button')));
    await tester.pumpAndSettle();
    expect(find.text(bangla), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('empty search shows an honest empty state', (tester) async {
    await _pumpApp(tester);
    await tester.enterText(find.byKey(const Key('chat-search')), 'zzzz');
    await tester.pumpAndSettle();
    expect(find.text('No chats found'), findsOneWidget);
  });

  testWidgets('filters separate groups, direct and unread', (tester) async {
    await _pumpApp(tester);
    await tester.tap(find.text('Direct'));
    await tester.pumpAndSettle();
    expect(find.text('Friday Adda'), findsNothing);
    expect(find.text('Nila'), findsWidgets);
    await tester.tap(find.text('Groups'));
    await tester.pumpAndSettle();
    expect(find.text('Friday Adda'), findsOneWidget);
    await tester.ensureVisible(find.text('Unread'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Unread'));
    await tester.pumpAndSettle();
    expect(find.text('Movie night'), findsNothing);
  });

  testWidgets('group send, reply and save work locally', (tester) async {
    await _pumpApp(tester);
    await tester.tap(find.text('Friday Adda'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Sunset at Chikli Lake'), findsWidgets);

    await tester.enterText(
      find.byKey(const Key('composer')),
      'Bringing my camera too',
    );
    await tester.tap(find.byKey(const Key('send-button')));
    await tester.pumpAndSettle();
    expect(find.text('Bringing my camera too'), findsOneWidget);

    await tester.longPress(
      find.ancestor(
        of: find.textContaining('চলো'),
        matching: find.byType(GestureDetector),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('Reply'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('composer')), 'চলো চলো!');
    await tester.tap(find.byKey(const Key('send-button')));
    await tester.pumpAndSettle();
    expect(find.text('চলো চলো!'), findsOneWidget);

    await tester.drag(find.byType(ListView), const Offset(0, 240));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.text('Bringing my camera too'));
    await tester.pumpAndSettle();
    await tester.longPress(
      find.ancestor(
        of: find.text('Bringing my camera too'),
        matching: find.byType(GestureDetector),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('Save to Moments'));
    await tester.pumpAndSettle();
    await tester.pageBack();
    await tester.pumpAndSettle();
    await tester.tap(find.text('Moments'));
    await tester.pumpAndSettle();
    expect(find.text('Bringing my camera too'), findsOneWidget);
  });

  testWidgets('draft survives leaving and returning to a chat', (tester) async {
    await _pumpApp(tester);
    await tester.tap(find.text('Friday Adda'));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const Key('composer')),
      'half-written thought',
    );
    await tester.pumpAndSettle();
    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(find.textContaining('Draft: half-written'), findsOneWidget);
    await tester.tap(find.text('Friday Adda'));
    await tester.pumpAndSettle();
    final field = tester.widget<TextField>(find.byKey(const Key('composer')));
    expect(field.controller?.text, 'half-written thought');
  });

  testWidgets('blocked direct send is denied and text is retained', (
    tester,
  ) async {
    await _pumpApp(tester);
    await tester.tap(find.text('Profile'));
    await tester.pumpAndSettle();
    // Block Nila (first Block button in People list order after requests).
    await _scrollTo(tester, find.text('Block'));
    await tester.tap(find.widgetWithText(OutlinedButton, 'Block').first);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Chats'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Nila').first);
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('composer')), 'hello?');
    await tester.tap(find.byKey(const Key('send-button')));
    await tester.pumpAndSettle();
    expect(find.textContaining('Not sent'), findsOneWidget);
    final field = tester.widget<TextField>(find.byKey(const Key('composer')));
    expect(field.controller?.text, 'hello?');
    // Shared group stays intact and writable.
    await tester.pageBack();
    await tester.pumpAndSettle();
    await tester.tap(find.text('Friday Adda'));
    await tester.pumpAndSettle();
    await tester.enterText(
      find.byKey(const Key('composer')),
      'group still works',
    );
    await tester.tap(find.byKey(const Key('send-button')));
    await tester.pumpAndSettle();
    expect(find.text('group still works'), findsOneWidget);
  });

  testWidgets('two personas: switching clears navigation, titles flip', (
    tester,
  ) async {
    await _pumpApp(tester);
    await tester.tap(find.text('Profile'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(ChoiceChip, 'Nila'));
    await tester.pumpAndSettle();
    // Navigation cleared back to Chats.
    expect(find.text('Friday Adda'), findsOneWidget);
    // Direct chat now titled from Nila's side.
    await tester.tap(find.text('Direct'));
    await tester.pumpAndSettle();
    expect(find.text('Rokib'), findsWidgets);
    expect(tester.takeException(), isNull);
  });

  testWidgets('back navigation works while the keyboard is open', (
    tester,
  ) async {
    await _pumpApp(tester);
    await tester.tap(find.text('Friday Adda'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('composer')));
    await tester.pumpAndSettle();
    // Simulate an open keyboard.
    tester.view.viewInsets = const FakeViewPadding(bottom: 300);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('composer')), findsOneWidget);
    expect(tester.takeException(), isNull);
    await tester.pageBack();
    await tester.pumpAndSettle();
    expect(find.text('Chats'), findsWidgets);
    tester.view.viewInsets = FakeViewPadding.zero;
  });

  testWidgets('Magic sheet: RSVP and mute, previews labelled', (tester) async {
    await _pumpApp(tester);
    await tester.tap(find.text('Friday Adda'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Magic actions').first);
    await tester.pumpAndSettle();
    expect(find.text('HANG OUT'), findsOneWidget);
    expect(find.text('MAKE SOMETHING'), findsOneWidget);
    expect(find.text('ORGANIZE'), findsOneWidget);
    expect(find.text('Preview'), findsWidgets);
    await _scrollTo(tester, find.text('Going'));
    await tester.tap(find.text('Going'));
    await tester.pumpAndSettle();
    final segmented = tester.widget(
      find
          .byWidgetPredicate(
            (w) => w.runtimeType.toString().startsWith('SegmentedButton'),
          )
          .first,
    );
    expect((segmented as dynamic).selected, isNotEmpty);
    expect(tester.takeException(), isNull);
  });

  testWidgets('profile: request accept and session revoke', (tester) async {
    await _pumpApp(tester);
    await tester.tap(find.text('Profile'));
    await tester.pumpAndSettle();
    expect(find.text('Wants to be friends'), findsOneWidget);
    await _scrollTo(tester, find.text('Accept'));
    await tester.tap(find.text('Accept'));
    await tester.pumpAndSettle();
    expect(find.text('Wants to be friends'), findsNothing);
    await _scrollTo(tester, find.text('Revoke').first);
    await tester.tap(find.text('Revoke').first);
    await tester.pumpAndSettle();
    expect(find.text('Revoked'), findsWidgets);
  });

  testWidgets('all five destinations render without overflow', (tester) async {
    await _pumpApp(tester);
    for (final label in ['Live', 'Moments', 'Spaces', 'Profile', 'Chats']) {
      await tester.tap(find.text(label).last);
      await tester.pumpAndSettle();
      expect(tester.takeException(), isNull, reason: label);
    }
    await tester.tap(find.text('Spaces'));
    await tester.pumpAndSettle();
    expect(find.text('Sunset at Chikli Lake'), findsOneWidget);
  });
}
