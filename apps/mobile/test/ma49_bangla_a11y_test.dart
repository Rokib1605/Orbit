// MA49 Bangla/accessibility deep pass: 360x720, bn locale,
// 2.5x text, chrome strings, bn digits/dates, touch targets,
// semantics/focus order.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/chrome_l10n.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/m03/components/design.dart';
import 'package:orbit/main.dart';
import 'package:orbit/m03/onboarding/onboarding.dart';
import 'package:orbit/m03/profile/profile.dart';
import 'package:orbit/m04/inbox.dart';
import 'package:orbit/store.dart';

String get _seed => File('assets/pilot.json').readAsStringSync();

void _phone(WidgetTester t) {
  t.view.physicalSize = const Size(720, 1440);
  t.view.devicePixelRatio = 2;
  t.platformDispatcher.textScaleFactorTestValue = 2.5;
  addTearDown(() {
    t.view.reset();
    t.platformDispatcher.clearTextScaleFactorTestValue();
  });
}

AppearancePrefs _bnPrefs() => AppearancePrefs()
  ..language = 'বাংলা'
  ..reducedMotion = true;

Future<void> _pumpHome(WidgetTester t) async {
  _phone(t);
  await t.pumpWidget(
    previewWithPrefs(
      OrbitStore(_seed, now: () => DateTime(2026, 12, 18, 16)),
      _bnPrefs(),
    ),
  );
  await t.pump(const Duration(milliseconds: 300));
}

void main() {
  group('bn digits and dates', () {
    test('digits convert, other text untouched', () {
      expect(bnDigits('12:30 PM'), '১২:৩০ PM');
      expect(bnDigits('no digits'), 'no digits');
    });

    test('inbox time is Bangla with bn digits', () {
      final now = DateTime(2026, 12, 21, 16);
      expect(formatInboxTime(now, now, bangla: true), 'এখনই');
      expect(
        formatInboxTime(
          now.subtract(const Duration(minutes: 5)),
          now,
          bangla: true,
        ),
        '৫ মি.',
      );
      expect(
        formatInboxTime(DateTime(2026, 12, 21, 9, 5), now, bangla: true),
        '৯:০৫ পূর্বাহ্ণ',
      );
      expect(
        formatInboxTime(DateTime(2026, 12, 20, 21), now, bangla: true),
        'গতকাল',
      );
      expect(
        formatInboxTime(DateTime(2026, 12, 18, 10), now, bangla: true),
        'শুক্র',
      );
      expect(
        formatInboxTime(DateTime(2026, 11, 30, 10), now, bangla: true),
        '৩০ নভে',
      );
      expect(
        formatInboxTime(DateTime(2025, 11, 30, 10), now, bangla: true),
        '৩০ নভে ২০২৫',
      );
      // English default unchanged.
      expect(formatInboxTime(DateTime(2026, 11, 30, 10), now), '30 Nov');
    });
  });

  testWidgets('360x720 bn 2.5x: inbox chrome Bangla, no overflow', (t) async {
    await _pumpHome(t);
    expect(t.takeException(), isNull);
    // Filter chips + section headers localized.
    expect(find.text('সব'), findsWidgets);
    expect(find.text('গ্রুপ'), findsWidgets);
    expect(find.text('অপঠিত'), findsWidgets);
    expect(find.text('All'), findsNothing);
    expect(find.text('Groups'), findsNothing);
    expect(find.text('Unread'), findsNothing);
    // Nav labels Bangla.
    expect(find.text('চ্যাট'), findsWidgets);
    expect(find.text('প্রোফাইল'), findsWidgets);
  });

  testWidgets('360x720 bn 2.5x: every tab reachable, no overflow', (t) async {
    await _pumpHome(t);
    expect(t.takeException(), isNull);
    for (final label in ['লাইভ', 'মুহূর্ত', 'স্পেস', 'প্রোফাইল', 'চ্যাট']) {
      await t.tap(find.text(label).last);
      await t.pump(const Duration(milliseconds: 300));
      expect(t.takeException(), isNull, reason: 'tab $label overflowed');
    }
  });

  testWidgets('inbox semantics: bn label, bn digits, traversal order', (
    t,
  ) async {
    final handle = t.ensureSemantics();
    await _pumpHome(t);
    expect(t.takeException(), isNull);
    // At 2.5x the header fills the first screens; scroll rows in.
    for (var i = 0; i < 3; i++) {
      await t.drag(find.byType(CustomScrollView), const Offset(0, -600));
      await t.pump(const Duration(milliseconds: 300));
      expect(t.takeException(), isNull);
    }
    expect(t.takeException(), isNull);
    final rows = find.bySemanticsLabel(RegExp(r'(গ্রুপ চ্যাট|সরাসরি চ্যাট)'));
    expect(rows, findsWidgets);
    // No English row announcement remains in bn locale.
    expect(find.bySemanticsLabel(RegExp(r'(group|direct) chat')), findsNothing);
    // Traversal: first row is above the second row.
    final rects = [
      for (final e in rows.evaluate()) t.getRect(find.byWidget(e.widget)),
    ];
    for (var i = 1; i < rects.length; i++) {
      expect(rects[i].top, greaterThanOrEqualTo(rects[i - 1].top));
    }
    handle.dispose();
  });

  testWidgets('touch targets >=48dp on inbox chrome', (t) async {
    await _pumpHome(t);
    expect(t.takeException(), isNull);
    for (final chip in find.byType(ChoiceChip).evaluate()) {
      final size = t.getSize(find.byWidget(chip.widget));
      expect(
        size.height,
        greaterThanOrEqualTo(48),
        reason: 'chip $size below 48dp',
      );
    }
    for (final btn in find.byType(IconButton).evaluate()) {
      final size = t.getSize(find.byWidget(btn.widget));
      expect(size.width, greaterThanOrEqualTo(48), reason: 'icon $size');
      expect(size.height, greaterThanOrEqualTo(48), reason: 'icon $size');
    }
    // Navigation destinations are full-height targets.
    final nav = t.getSize(find.byType(NavigationBar));
    expect(nav.height, greaterThanOrEqualTo(48));
  });

  testWidgets('settings bn 2.5x 360x720: chrome Bangla, no overflow', (
    t,
  ) async {
    _phone(t);
    await t.pumpWidget(
      MaterialApp(
        theme: orbitTheme(Brightness.dark),
        home: AddaStringsScope(
          language: AppLanguage.bangla,
          child: Scaffold(
            appBar: AppBar(title: const Text('সেটিংস')),
            body: SettingsScreen(prefs: _bnPrefs(), onLogout: () {}),
          ),
        ),
      ),
    );
    await t.pump(const Duration(milliseconds: 300));
    expect(t.takeException(), isNull);
    expect(find.text('রূপ'), findsWidgets);
    expect(find.text('Appearance'), findsNothing);
    expect(find.text('সিস্টেম'), findsWidgets);
    // Scroll settings list until language row: no overflow.
    var sawLanguage = false;
    var sawNotifications = false;
    for (var i = 0; i < 10 && !sawLanguage; i++) {
      await t.drag(find.byType(ListView), const Offset(0, -500));
      await t.pump(const Duration(milliseconds: 200));
      expect(t.takeException(), isNull);
      sawLanguage = find.text('ভাষা').evaluate().isNotEmpty;
      sawNotifications =
          sawNotifications || find.text('বিজ্ঞপ্তি').evaluate().isNotEmpty;
    }
    expect(sawLanguage, isTrue);
    expect(sawNotifications, isTrue);
    expect(find.text('Language'), findsNothing);
  });

  testWidgets('confirm dialog Cancel is Bangla in bn locale', (t) async {
    _phone(t);
    await t.pumpWidget(
      MaterialApp(
        theme: orbitTheme(Brightness.dark),
        home: AddaStringsScope(
          language: AppLanguage.bangla,
          child: Builder(
            builder: (c) => Scaffold(
              body: TextButton(
                onPressed: () => confirm(
                  c,
                  'প্রিভিউ রিসেট করবেন?',
                  'বিস্তারিত',
                  'রিসেট করুন',
                ),
                child: const Text('open'),
              ),
            ),
          ),
        ),
      ),
    );
    await t.tap(find.text('open'));
    await t.pump(const Duration(milliseconds: 300));
    expect(t.takeException(), isNull);
    expect(find.text('বাতিল'), findsOneWidget);
    expect(find.text('Cancel'), findsNothing);
    // Dialog actions keep >=48dp targets at 2.5x.
    for (final btn
        in find
            .descendant(
              of: find.byType(AlertDialog),
              matching: find.byType(TextButton),
            )
            .evaluate()) {
      expect(
        t.getSize(find.byWidget(btn.widget)).height,
        greaterThanOrEqualTo(48),
      );
    }
  });

  testWidgets('focus order: search field reachable, visible focus theme', (
    t,
  ) async {
    await _pumpHome(t);
    final field = find.byType(TextField).first;
    await t.tap(field);
    await t.pump();
    final editable = t.widget<EditableText>(find.byType(EditableText).first);
    expect(editable.focusNode.hasFocus, isTrue);
    final theme = Theme.of(t.element(field));
    expect(theme.focusColor, isNot(Colors.transparent));
    // Traversal/visual order: body search sits above the
    // bottom navigation destinations.
    final searchRect = t.getRect(field);
    final navRect = t.getRect(find.byType(NavigationBar));
    expect(navRect.top, greaterThan(searchRect.bottom));
    // Keyboard focus can move on from the search field.
    await t.sendKeyEvent(LogicalKeyboardKey.tab);
    await t.pump();
    expect(t.takeException(), isNull);
  });
}
