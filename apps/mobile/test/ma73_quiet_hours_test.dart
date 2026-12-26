// MA73 — quiet-hours UX: Bangla labels/summary with Bengali
// digits, overnight naming, invalid/equal-window handling,
// honest local-only copy (push not active, calls ring through
// quiet hours per decideNotification), a11y semantics and
// >=48dp targets at 360x720, Bangla, large text.
import 'dart:ui' show Tristate;

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/m03/components/design.dart' show orbitTheme;
import 'package:orbit/m04/attachments.dart';
import 'package:orbit/m04/notifications.dart';
import 'package:orbit/m04/spaces.dart';

SpacesController _controller() =>
    SpacesController(me: 'rokib', names: const {'rokib': 'Rokib'});

Widget _app(Widget home, {AppLanguage language = AppLanguage.bangla}) =>
    MaterialApp(
      theme: orbitTheme(Brightness.dark),
      locale: language.locale,
      supportedLocales: const [Locale('en'), Locale('bn')],
      localizationsDelegates: const [
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
      builder: (context, page) => MediaQuery(
        data: MediaQuery.of(
          context,
        ).copyWith(textScaler: const TextScaler.linear(2)),
        child: page!,
      ),
      home: AddaStringsScope(language: language, child: home),
    );

void _phone(WidgetTester tester) {
  tester.view.physicalSize = const Size(360, 720);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
}

/// All semantics nodes in traversal order (getSemantics on a
/// merged SwitchListTile returns an inner node without the
/// toggled state; TalkBack sees the merged node).
List<SemanticsNode> _semanticsNodes(WidgetTester tester) {
  // ignore: deprecated_member_use
  final root = tester.binding.pipelineOwner.semanticsOwner!.rootSemanticsNode!;
  final nodes = <SemanticsNode>[];
  void walk(SemanticsNode n) {
    nodes.add(n);
    for (final child in n.debugListChildrenInOrder(
      DebugSemanticsDumpOrder.traversalOrder,
    )) {
      walk(child);
    }
  }

  walk(root);
  return nodes;
}

void main() {
  group('MA73 quiet-hours summary/validity (unit)', () {
    test('overnight summary names next day, BN digits', () {
      final q = QuietHours(enabled: true); // 22:00-07:00 daily
      expect(q.isOvernight, isTrue);
      expect(
        q.summary(),
        'On · 10:00 PM – 7:00 AM next day (overnight) · every day',
      );
      final bn = q.summary(bangla: true);
      expect(
        bn,
        'চালু · ১০:০০ অপরাহ্ণ – পরের দিন ৭:০০ পূর্বাহ্ণ (রাতভর) · প্রতিদিন',
      );
      expect(bn, isNot(contains(RegExp(r'[0-9]'))));
      expect(q.labelFor(bangla: true), contains('পরের দিন'));
    });

    test('same-day subset and off summaries', () {
      final q = QuietHours(
        enabled: true,
        startMinute: 13 * 60,
        endMinute: 14 * 60,
        days: {2},
      );
      expect(q.isOvernight, isFalse);
      expect(q.summary(), 'On · 1:00 PM – 2:00 PM · Tue');
      expect(
        q.summary(bangla: true),
        'চালু · ১:০০ অপরাহ্ণ – ২:০০ অপরাহ্ণ · মঙ্গল',
      );
      q.enabled = false;
      expect(q.summary(), startsWith('Off · '));
      expect(q.summary(bangla: true), startsWith('বন্ধ · '));
    });

    test('equal start/end is inactive and says so, never all-day', () {
      final q = QuietHours(
        enabled: true,
        startMinute: 22 * 60,
        endMinute: 22 * 60,
      );
      expect(q.hasValidWindow, isFalse);
      expect(q.isQuiet(DateTime(2026, 12, 22, 22)), isFalse);
      expect(q.isQuiet(DateTime(2026, 12, 22, 12)), isFalse);
      expect(q.summary(), contains('Not active'));
      expect(q.summary(), contains('start and end are the same'));
      expect(q.summary(bangla: true), contains('সক্রিয় নয়'));
      expect(q.invalidMessage(bangla: true), contains('আলাদা সময়'));
    });

    test('no days / out-of-range minutes / bad day are inactive', () {
      final noDays = QuietHours(enabled: true, days: {});
      expect(noDays.hasValidWindow, isFalse);
      expect(noDays.isQuiet(DateTime(2026, 12, 22, 23)), isFalse);
      expect(noDays.summary(), contains('no days are selected'));
      expect(noDays.summary(bangla: true), contains('কোনো দিন'));

      for (final q in [
        QuietHours(enabled: true, startMinute: 1440),
        QuietHours(enabled: true, endMinute: -1),
        QuietHours(enabled: true, days: {8}),
      ]) {
        expect(q.hasValidWindow, isFalse);
        expect(q.isQuiet(DateTime(2026, 12, 22, 23)), isFalse);
        expect(q.summary(), contains('saved time is invalid'));
      }
      expect(QuietHours(startMinute: 1500).label, startsWith('--:--'));
    });

    test('valid overnight window still suppresses as before', () {
      final q = QuietHours(enabled: true);
      expect(q.isQuiet(DateTime(2026, 12, 22, 23)), isTrue);
      expect(q.isQuiet(DateTime(2026, 12, 23, 6, 59)), isTrue);
      expect(q.isQuiet(DateTime(2026, 12, 23, 12)), isFalse);
    });

    test('reminder labels localize with Bengali digits', () {
      expect(ReminderPrefs().labelFor(), '1 hour before');
      expect(ReminderPrefs().labelFor(bangla: true), '১ ঘণ্টা আগে');
      expect(
        ReminderPrefs(
          offset: ReminderOffset.custom,
          customMinutes: 45,
        ).labelFor(bangla: true),
        '৪৫ মিনিট আগে',
      );
    });

    test('honest-copy basis: calls ring, messages held in quiet', () {
      final quiet = QuietHours(enabled: true);
      final night = DateTime(2026, 12, 22, 23);
      NotificationDecision decide(NotificationKind kind) => decideNotification(
        kind: kind,
        prefs: NotificationPrefs(),
        permission: NotificationPermissionState.granted,
        previewsAllowed: false,
        quietHours: quiet,
        now: night,
      );
      expect(decide(NotificationKind.call).show, isTrue);
      expect(
        decide(NotificationKind.message).suppression,
        NotificationSuppression.quietHours,
      );
      expect(
        decide(NotificationKind.reminder).suppression,
        NotificationSuppression.quietHours,
      );
    });
  });

  group('MA73 quiet-hours screen 360x720 BN large text', () {
    testWidgets('Bangla labels/summary/honest copy, semantics, 48dp', (
      tester,
    ) async {
      _phone(tester);
      final handle = tester.ensureSemantics();
      final c = _controller()..quietHours.enabled = true;
      await tester.pumpWidget(_app(QuietHoursScreen(controller: c)));
      await tester.pump();

      expect(find.text('নীরব সময় ও রিমাইন্ডার'), findsOneWidget);
      expect(find.text('নীরব সময়'), findsOneWidget);
      expect(
        find.textContaining('পরের দিন ৭:০০ পূর্বাহ্ণ (রাতভর)'),
        findsOneWidget,
      );
      expect(
        find.textContaining('শুধু এই ফোনের স্থানীয় পছন্দ'),
        findsOneWidget,
      );
      expect(
        find.textContaining('পুশ ডেলিভারি এখনো চালু হয়নি'),
        findsOneWidget,
      );
      expect(find.textContaining('কল নীরব সময়েও বাজে'), findsOneWidget);
      expect(find.textContaining('Quiet hours'), findsNothing);
      expect(find.byKey(const Key('quiet-hours-invalid')), findsNothing);

      // Switch semantics: label carries summary, toggled state real.
      final switchSemantics = tester.getSemantics(
        find.byKey(const Key('quiet-hours-switch')),
      );
      expect(switchSemantics.label, contains('নীরব সময়'));
      expect(switchSemantics.label, contains('রাতভর'));
      final toggled = _semanticsNodes(tester)
          .map((n) => n.getSemanticsData())
          .where(
            (d) =>
                d.label.contains('নীরব সময়') &&
                d.flagsCollection.isToggled != Tristate.none,
          );
      expect(toggled, isNotEmpty);
      expect(toggled.first.flagsCollection.isToggled, Tristate.isTrue);
      expect(toggled.first.label, contains('রাতভর'));

      await tester.scrollUntilVisible(
        find.byKey(const Key('quiet-hours-start')),
        120,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pump();
      expect(find.text('শুরু ১০:০০ অপরাহ্ণ'), findsOneWidget);
      expect(find.text('শেষ ৭:০০ পূর্বাহ্ণ'), findsOneWidget);
      for (final key in ['quiet-hours-start', 'quiet-hours-end']) {
        final size = tester.getSize(find.byKey(Key(key)));
        expect(size.height, greaterThanOrEqualTo(48), reason: key);
        expect(size.width, greaterThanOrEqualTo(48), reason: key);
        expect(
          tester.getSemantics(find.byKey(Key(key))).label,
          contains(RegExp(r'[০-৯]')),
          reason: key,
        );
      }

      // Day chips: Bangla, selected semantics, >=48dp.
      await tester.scrollUntilVisible(
        find.byKey(const Key('quiet-hours-day-7')),
        120,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pump();
      for (var day = 1; day <= 7; day++) {
        final chip = find.byKey(Key('quiet-hours-day-$day'));
        expect(chip, findsOneWidget, reason: 'day $day');
        expect(
          tester.getSize(chip).height,
          greaterThanOrEqualTo(48),
          reason: 'day $day',
        );
      }
      final monday = tester.getSemantics(
        find.byKey(const Key('quiet-hours-day-1')),
      );
      expect(monday.label, contains('সোম'));
      expect(monday.flagsCollection.isSelected, Tristate.isTrue);

      // Meetup exception + reminder chips further down.
      await tester.scrollUntilVisible(
        find.byKey(const Key('quiet-hours-meetup-exception')),
        160,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pump();
      expect(find.text('নীরব সময়ে মিটআপ রিমাইন্ডার আসতে দিন'), findsOneWidget);
      await tester.scrollUntilVisible(
        find.byKey(const Key('quiet-reminder-custom')),
        160,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pump();
      expect(find.text('১ ঘণ্টা আগে'), findsOneWidget);
      expect(find.text('নিজের মতো (৩০ মিনিট)'), findsOneWidget);
      for (final offset in ReminderOffset.values) {
        final chip = find.byKey(Key('quiet-reminder-${offset.name}'));
        expect(
          tester.getSize(chip).height,
          greaterThanOrEqualTo(48),
          reason: offset.name,
        );
      }
      expect(tester.takeException(), isNull);
      handle.dispose();
    });

    testWidgets('equal window: live-region warning, not active (BN)', (
      tester,
    ) async {
      _phone(tester);
      final handle = tester.ensureSemantics();
      final c = _controller()
        ..quietHours = QuietHours(
          enabled: true,
          startMinute: 22 * 60,
          endMinute: 22 * 60,
        );
      await tester.pumpWidget(_app(QuietHoursScreen(controller: c)));
      await tester.pump();

      final warning = find.byKey(const Key('quiet-hours-invalid'));
      await tester.scrollUntilVisible(
        warning,
        120,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pump();
      expect(warning, findsOneWidget);
      expect(find.textContaining('সক্রিয় নয়'), findsWidgets);
      expect(find.textContaining('শুরু ও শেষ একই সময়'), findsWidgets);
      final semantics = tester.getSemantics(warning);
      expect(semantics.flagsCollection.isLiveRegion, isTrue);
      expect(semantics.label, contains('সক্রিয় নয়'));
      expect(tester.takeException(), isNull);
      handle.dispose();
    });

    testWidgets('no days selected: warning guides to pick a day (EN)', (
      tester,
    ) async {
      _phone(tester);
      final c = _controller()..quietHours = QuietHours(enabled: true, days: {});
      await tester.pumpWidget(
        _app(QuietHoursScreen(controller: c), language: AppLanguage.english),
      );
      await tester.pump();
      expect(
        find.textContaining('Push delivery is not active yet'),
        findsOneWidget,
      );
      expect(
        find.textContaining('calls still ring through quiet hours'),
        findsOneWidget,
      );
      await tester.scrollUntilVisible(
        find.byKey(const Key('quiet-hours-invalid')),
        120,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pump();
      expect(find.byKey(const Key('quiet-hours-invalid')), findsOneWidget);
      expect(find.textContaining('no days are selected'), findsWidgets);
      expect(tester.takeException(), isNull);
    });

    testWidgets('notification-settings tile: Bangla, honest, 48dp, taps', (
      tester,
    ) async {
      _phone(tester);
      var taps = 0;
      await tester.pumpWidget(
        _app(
          Scaffold(
            body: NotificationSettingsScreen(
              prefs: NotificationPrefs(),
              onQuietHours: () => taps++,
            ),
          ),
        ),
      );
      await tester.pump();
      final tile = find.byKey(const Key('quiet-hours-settings-tile'));
      await tester.scrollUntilVisible(
        tile,
        160,
        scrollable: find.byType(Scrollable).first,
      );
      await tester.pump();
      expect(find.text('নীরব সময়'), findsOneWidget);
      expect(
        find.textContaining('পুশ ডেলিভারি এখনো চালু হয়নি'),
        findsOneWidget,
      );
      expect(tester.getSize(tile).height, greaterThanOrEqualTo(48));
      await tester.tap(tile);
      await tester.pump();
      expect(taps, 1);
      expect(tester.takeException(), isNull);
    });
  });
}
