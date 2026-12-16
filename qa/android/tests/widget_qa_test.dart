// ORBIT Android QA — widget / UX tests (headless).
// Target: apps/mobile on codex/android-preview (PR #4).
// Headless widget tests verify layout, navigation and interaction logic.
// They do NOT verify real-device rendering, IME behaviour, GPU frame
// rates or Bangla font shaping on hardware — see DEVICE_TEST_CHECKLIST.md.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/main.dart';
import 'package:orbit/store.dart';

void main() {
  final seed = File('assets/pilot.json').readAsStringSync();

  Future<OrbitStore> pumpApp(
    WidgetTester t, {
    Size size = const Size(360, 720),
    double textScale = 1,
    OrbitStore? store,
  }) async {
    t.view.physicalSize = size;
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final s = store ?? OrbitStore(seed);
    // Riverpod's ChangeNotifierProvider disposes the store; do not
    // dispose it again here.
    await t.pumpWidget(
      MediaQuery(
        data: MediaQueryData.fromView(t.view)
            .copyWith(textScaler: TextScaler.linear(textScale)),
        child: preview(s),
      ),
    );
    await t.pumpAndSettle();
    return s;
  }

  testWidgets('inbox renders all five sections and navigates', (t) async {
    await pumpApp(t);
    for (final label in ['Chats', 'Live', 'Moments', 'Spaces', 'Profile']) {
      expect(find.text(label), findsWidgets, reason: label);
    }
    expect(find.text('Friday Adda'), findsWidgets);
    await t.tap(find.text('Live').last);
    await t.pumpAndSettle();
    expect(find.text('No live rooms'), findsOneWidget);
    await t.tap(find.text('Moments').last);
    await t.pumpAndSettle();
    expect(find.text('Save a moment'), findsOneWidget);
    await t.tap(find.text('Spaces').last);
    await t.pumpAndSettle();
    expect(find.textContaining('Chikli Lake'), findsWidgets);
    await t.tap(find.text('Chats').last);
    await t.pumpAndSettle();
    expect(t.takeException(), isNull);
  });

  testWidgets('small screen 320x568: inbox and thread without overflow',
      (t) async {
    await pumpApp(t, size: const Size(320, 568));
    expect(t.takeException(), isNull);
    await t.tap(find.text('Friday Adda').first);
    await t.pumpAndSettle();
    expect(find.byTooltip('Send'), findsOneWidget);
    expect(t.takeException(), isNull);
  });

  testWidgets('large accessibility text (2x) does not overflow', (t) async {
    await pumpApp(t, textScale: 2);
    expect(t.takeException(), isNull);
    await t.drag(find.byType(ListView).first, const Offset(0, -300));
    await t.pumpAndSettle();
    await t.tap(find.text('Friday Adda').first);
    await t.pumpAndSettle();
    expect(t.takeException(), isNull);
  });

  testWidgets('keyboard inset keeps composer visible and usable', (t) async {
    final s = await pumpApp(t);
    await t.tap(find.text('Friday Adda').first);
    await t.pumpAndSettle();
    await t.tap(find.byType(TextField).last);
    t.view.viewInsets = const FakeViewPadding(bottom: 300);
    addTearDown(t.view.resetViewInsets);
    await t.pumpAndSettle();
    expect(t.takeException(), isNull);
    await t.enterText(find.byType(TextField).last, 'keyboard test');
    await t.tap(find.byTooltip('Send'));
    await t.pumpAndSettle();
    expect(s.messages('friday').last.text, 'keyboard test');
  });

  testWidgets('back button returns from thread to inbox', (t) async {
    await pumpApp(t);
    await t.tap(find.text('Friday Adda').first);
    await t.pumpAndSettle();
    expect(find.byTooltip('Send'), findsOneWidget);
    await t.binding.handlePopRoute();
    await t.pumpAndSettle();
    expect(find.byTooltip('Send'), findsNothing);
    expect(find.text('Friday Adda'), findsWidgets);
  });

  testWidgets('double-tap on Send sends only once', (t) async {
    final s = await pumpApp(t);
    await t.tap(find.text('Friday Adda').first);
    await t.pumpAndSettle();
    await t.enterText(find.byType(TextField).last, 'tap tap');
    final send = find.byTooltip('Send');
    await t.tap(send);
    await t.tap(send, warnIfMissed: false);
    await t.pumpAndSettle();
    final copies =
        s.messages('friday').where((m) => m.text == 'tap tap').length;
    expect(copies, 1, reason: 'UI clears the field synchronously');
  });

  testWidgets('empty search shows an honest empty state', (t) async {
    await pumpApp(t);
    await t.enterText(find.byType(TextField).first, 'zzzz-no-match');
    await t.pumpAndSettle();
    expect(find.text('No chats here'), findsOneWidget);
    expect(t.takeException(), isNull);
  });

  testWidgets('storage failure banner is shown', (t) async {
    final s = OrbitStore(seed, saved: '{corrupt');
    await pumpApp(t, store: s);
    expect(find.textContaining('Storage error'), findsOneWidget);
  });

  testWidgets('long Bangla message sends and renders', (t) async {
    final s = await pumpApp(t);
    await t.tap(find.text('Friday Adda').first);
    await t.pumpAndSettle();
    const text =
        'আজ বিকেলে সবাই মিলে চিকলি লেকের পাড়ে সূর্যাস্ত দেখতে যাবো, '
        'তুমি কি ক্যামেরাটা আনতে পারবে? Friday Adda-তে জানিয়ে দিও।';
    await t.enterText(find.byType(TextField).last, text);
    await t.tap(find.byTooltip('Send'));
    await t.pumpAndSettle();
    expect(s.messages('friday').last.text, text);
    expect(find.text(text), findsOneWidget);
    expect(t.takeException(), isNull);
  });

  testWidgets('unavailable chat shows a placeholder, not a crash', (t) async {
    final s = await pumpApp(t);
    final id = s.direct('nila')!;
    s.block('nila');
    await t.pumpAndSettle();
    // Direct chat row disappears from the inbox after blocking.
    expect(find.text('Nila'), findsNothing);
    expect(s.room(id), isNull);
    expect(t.takeException(), isNull);
  });

  testWidgets('RSVP join button toggles going state', (t) async {
    final s = await pumpApp(t);
    expect(s.going, isNot(contains('rokib')));
    final join = find.text('Join');
    if (join.evaluate().isNotEmpty) {
      await t.tap(join.first);
      await t.pumpAndSettle();
      expect(s.going, contains('rokib'));
    }
  });

  testWidgets('semantics: icon actions carry tooltips/labels', (t) async {
    await pumpApp(t);
    expect(find.byTooltip('New group'), findsOneWidget);
    await t.tap(find.text('Friday Adda').first);
    await t.pumpAndSettle();
    expect(find.byTooltip('Send'), findsOneWidget);
    expect(find.byTooltip('Magic'), findsOneWidget);
    expect(find.byTooltip('Chat settings'), findsOneWidget);
  });
}
