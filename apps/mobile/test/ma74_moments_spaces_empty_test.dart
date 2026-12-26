// MA74 — Moments/Spaces empty states.
//
// Pins: Bangla+English title+hint with an honest ≥48dp action
// on the Moments tab, Saved & Moments, and SpacesHome
// (meetups/spaces/polls); preview-labelled create hints (local
// synthetic controller, flags off — no fake shared-create or
// invite claims); friendship-first copy (no dating/couple/
// public-score language); header semantics; 360x720 at 2x text
// with no overflow. Also the two honesty fixes: a filtered
// Moments/Saved empty is "No results" (not "Save a moment"),
// Saved clear-filters clears the person filter too, and a
// truly-empty Saved offers Go back instead of a no-op clear.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/chrome_l10n.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/main.dart';
import 'package:orbit/m03/onboarding/onboarding.dart';
import 'package:orbit/m04/advanced_chat.dart';
import 'package:orbit/m04/spaces.dart';
import 'package:orbit/store.dart';

String get _seed => File('assets/pilot.json').readAsStringSync();

void _phone(WidgetTester t) {
  t.view.physicalSize = const Size(360, 720);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
}

Widget _app(Widget child, {AppLanguage language = AppLanguage.bangla}) =>
    MaterialApp(
      locale: language.locale,
      supportedLocales: const [Locale('en'), Locale('bn')],
      localizationsDelegates: const [
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
      // Scope in builder like the real app, so pushed routes
      // and dialogs inherit the chrome language too.
      builder: (context, page) => AddaStringsScope(
        language: language,
        child: MediaQuery(
          data: MediaQuery.of(
            context,
          ).copyWith(textScaler: const TextScaler.linear(2)),
          child: page!,
        ),
      ),
      home: Scaffold(body: SafeArea(child: child)),
    );

void _expect48(WidgetTester t, Finder button, String reason) {
  expect(button, findsWidgets, reason: reason);
  for (final e in button.evaluate()) {
    final size = t.getSize(find.byWidget(e.widget));
    expect(size.height, greaterThanOrEqualTo(48), reason: reason);
    expect(size.width, greaterThanOrEqualTo(48), reason: reason);
  }
}

SavedItem _item(
  String id,
  String sender,
  String name,
  String text, {
  bool hearted = false,
}) => SavedItem(
  id: id,
  room: 'room-$sender',
  roomTitle: 'Chat with $name',
  sender: sender,
  senderName: name,
  text: text,
  time: DateTime(2026, 12, 18, 10),
  hearted: hearted,
);

void main() {
  group('MA74 empty copy', () {
    test('spaces/meetups/polls hints are preview-labelled, both languages', () {
      for (final kind in [
        EmptyKind.spaces,
        EmptyKind.meetups,
        EmptyKind.polls,
      ]) {
        final en = emptyStateCopy(kind);
        final bn = emptyStateCopy(kind, bangla: true);
        expect(en.hint, contains('Preview only'), reason: '$kind en');
        expect(bn.hint, contains('শুধু প্রিভিউ'), reason: '$kind bn');
        expect(en.action, isNotNull, reason: '$kind action');
        expect(bn.action, isNotNull, reason: '$kind bn action');
      }
      // No fake sharing/invite claims in the create hints.
      expect(emptyStateCopy(EmptyKind.spaces).hint, contains('not shared yet'));
      expect(
        emptyStateCopy(EmptyKind.meetups).hint,
        contains('no invite is sent yet'),
      );
      expect(emptyStateCopy(EmptyKind.polls).hint, contains('not shared yet'));
      // Titles unchanged from MA61.
      expect(emptyStateCopy(EmptyKind.spaces).title, 'No spaces yet');
      expect(emptyStateCopy(EmptyKind.moments).title, 'Save a moment');
      expect(emptyStateCopy(EmptyKind.saved).title, 'No saved messages');
    });

    test('friendship-first: no dating/couple/public-score copy', () {
      const banned = [
        'dating',
        'couple',
        'match',
        'score',
        'leaderboard',
        'rank',
        'popular',
        'ডেটিং',
        'স্কোর',
      ];
      for (final kind in [
        EmptyKind.moments,
        EmptyKind.saved,
        EmptyKind.spaces,
        EmptyKind.meetups,
        EmptyKind.polls,
      ]) {
        for (final bangla in [false, true]) {
          final copy = emptyStateCopy(kind, bangla: bangla);
          final all = '${copy.title} ${copy.hint} ${copy.action ?? ''}'
              .toLowerCase();
          for (final word in banned) {
            expect(all, isNot(contains(word)), reason: '$kind/$bangla/$word');
          }
        }
      }
      // Spaces framing is friends-first.
      expect(emptyStateCopy(EmptyKind.spaces).hint, contains('friends'));
      expect(
        emptyStateCopy(EmptyKind.spaces, bangla: true).hint,
        contains('বন্ধু'),
      );
    });
  });

  group('MA74 SpacesHome empty 360x720 2x', () {
    testWidgets('bn: label/headers/empties Bangla, actions ≥48dp, dialog', (
      t,
    ) async {
      _phone(t);
      final c = SpacesController(me: 'me', names: const {'me': 'Me'});
      addTearDown(c.dispose);
      await t.pumpWidget(_app(ListView(children: [SpacesHome(controller: c)])));

      expect(find.textContaining('সিন্থেটিক স্পেসের তথ্য'), findsOneWidget);
      // Section headers are TalkBack headings in Bangla.
      expect(
        t.getSemantics(find.text('কর্মসূচি')),
        matchesSemantics(isHeader: true, label: 'কর্মসূচি'),
      );
      expect(find.text('আসন্ন কোনো মিটআপ নেই'), findsOneWidget);
      expect(find.textContaining('শুধু প্রিভিউ'), findsWidgets);
      _expect48(t, find.widgetWithText(FilledButton, 'নতুন মিটআপ'), 'meetup');
      _expect48(
        t,
        find.widgetWithText(OutlinedButton, 'নতুন স্পেস'),
        'space top',
      );
      _expect48(t, find.widgetWithText(OutlinedButton, 'নতুন পোল'), 'poll top');
      expect(t.takeException(), isNull);

      // Empty-state action lands in a Bangla, preview-labelled
      // dialog; cancelling creates nothing.
      final newSpace = find.widgetWithText(OutlinedButton, 'নতুন স্পেস');
      await t.ensureVisible(newSpace);
      await t.tap(newSpace);
      await t.pumpAndSettle();
      expect(find.textContaining('শুধু প্রিভিউ'), findsWidgets);
      expect(find.widgetWithText(TextField, ''), findsWidgets);
      expect(find.text('নাম'), findsOneWidget);
      _expect48(t, find.widgetWithText(TextButton, 'বাতিল'), 'cancel');
      _expect48(t, find.widgetWithText(FilledButton, 'তৈরি করুন'), 'create');
      await t.tap(find.widgetWithText(TextButton, 'বাতিল'));
      await t.pumpAndSettle();
      expect(c.activeSpaces, isEmpty);
      expect(t.takeException(), isNull);

      // Polls empty below the fold at 2x: scroll, still no overflow.
      await t.scrollUntilVisible(
        find.text('এখনো কোনো পোল নেই।'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.text('এখনো কোনো পোল নেই।'), findsOneWidget);
      expect(
        t.getSemantics(find.text('স্পেস')),
        matchesSemantics(isHeader: true, label: 'স্পেস'),
      );
      expect(t.takeException(), isNull);
    });

    testWidgets('en: titles/hints English, preview-labelled, no overflow', (
      t,
    ) async {
      _phone(t);
      final c = SpacesController(me: 'me', names: const {'me': 'Me'});
      addTearDown(c.dispose);
      await t.pumpWidget(
        _app(
          ListView(children: [SpacesHome(controller: c)]),
          language: AppLanguage.english,
        ),
      );
      expect(find.text(syntheticSpacesLabel), findsOneWidget);
      expect(
        t.getSemantics(find.text('Agenda')),
        matchesSemantics(isHeader: true, label: 'Agenda'),
      );
      expect(find.text('No upcoming meetups'), findsOneWidget);
      expect(find.textContaining('Preview only'), findsWidgets);
      _expect48(t, find.widgetWithText(FilledButton, 'New meetup'), 'meetup');
      await t.scrollUntilVisible(
        find.text('No spaces yet'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.text('No spaces yet'), findsOneWidget);
      _expect48(t, find.widgetWithText(FilledButton, 'New space'), 'space');
      expect(t.takeException(), isNull);
    });
  });

  group('MA74 Saved & Moments empty 360x720 2x', () {
    testWidgets('bn truly empty: Go back (no no-op clear), pops', (t) async {
      _phone(t);
      final c = SavedMomentsController();
      await t.pumpWidget(
        _app(
          Builder(
            builder: (context) => FilledButton(
              onPressed: () => Navigator.push(
                context,
                MaterialPageRoute<void>(
                  builder: (_) => AddaStringsScope(
                    language: AppLanguage.bangla,
                    child: SavedMomentsScreen(controller: c),
                  ),
                ),
              ),
              child: const Text('open'),
            ),
          ),
        ),
      );
      await t.tap(find.text('open'));
      await t.pumpAndSettle();
      expect(find.text('সংরক্ষিত ও মুহূর্ত'), findsOneWidget);
      expect(find.text('কোনো সংরক্ষিত বার্তা নেই'), findsOneWidget);
      expect(
        t.getSemantics(find.text('কোনো সংরক্ষিত বার্তা নেই')),
        matchesSemantics(isHeader: true, label: 'কোনো সংরক্ষিত বার্তা নেই'),
      );
      expect(find.textContaining('হার্ট বা স্টার'), findsOneWidget);
      expect(find.widgetWithText(FilledButton, 'ফিল্টার মুছুন'), findsNothing);
      final back = find.widgetWithText(FilledButton, 'ফিরে যান');
      _expect48(t, back, 'go back');
      await t.ensureVisible(back);
      await t.tap(back);
      await t.pumpAndSettle();
      expect(find.text('open'), findsOneWidget);
      expect(t.takeException(), isNull);
    });

    testWidgets('en search empty: No results + Clear search restores', (
      t,
    ) async {
      _phone(t);
      final c = SavedMomentsController();
      await c.save(_item('1', 'nila', 'Nila', 'tea at the lake gate'));
      await t.pumpWidget(
        _app(SavedMomentsScreen(controller: c), language: AppLanguage.english),
      );
      expect(find.text('tea at the lake gate'), findsOneWidget);
      await t.enterText(find.byType(TextField), 'zzzz');
      await t.pump();
      expect(find.text('No results'), findsOneWidget);
      expect(find.text('No saved messages'), findsNothing);
      final clear = find.widgetWithText(FilledButton, 'Clear search');
      _expect48(t, clear, 'clear search');
      await t.ensureVisible(clear);
      await t.tap(clear);
      await t.pump();
      expect(find.text('tea at the lake gate'), findsOneWidget);
      expect(t.takeException(), isNull);
    });

    testWidgets('en person+moments filter: Clear filters clears person too', (
      t,
    ) async {
      _phone(t);
      final c = SavedMomentsController();
      await c.save(_item('1', 'nila', 'Nila', 'plain saved note'));
      await c.save(
        _item('2', 'rafi', 'Rafi', 'hearted highlight', hearted: true),
      );
      await t.pumpWidget(
        _app(SavedMomentsScreen(controller: c), language: AppLanguage.english),
      );
      final nila = find.widgetWithText(ChoiceChip, 'Nila');
      await t.ensureVisible(nila);
      await t.tap(nila);
      await t.pump();
      final moments = find.widgetWithText(ChoiceChip, 'Moments');
      await t.ensureVisible(moments);
      await t.tap(moments);
      await t.pump();
      expect(find.text('No Moments yet'), findsOneWidget);
      final clear = find.widgetWithText(FilledButton, 'Clear filters');
      _expect48(t, clear, 'clear filters');
      await t.ensureVisible(clear);
      await t.tap(clear);
      await t.pump();
      // Rafi's item reappearing proves the person filter cleared.
      expect(find.text('plain saved note'), findsOneWidget);
      expect(find.text('hearted highlight'), findsOneWidget);
      expect(t.takeException(), isNull);
    });
  });

  group('MA74 Moments tab 360x720 2x', () {
    testWidgets('bn: empty title/hint/action, search empty is No results', (
      t,
    ) async {
      _phone(t);
      t.platformDispatcher.textScaleFactorTestValue = 2;
      addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
      final prefs = AppearancePrefs()
        ..language = 'বাংলা'
        ..reducedMotion = true;
      await t.pumpWidget(
        previewWithPrefs(
          OrbitStore(_seed, now: () => DateTime(2026, 12, 18, 16)),
          prefs,
        ),
      );
      await t.pump(const Duration(milliseconds: 300));
      await t.tap(find.text('মুহূর্ত').last);
      await t.pump(const Duration(milliseconds: 300));
      final listScrollable = find
          .descendant(
            of: find.byType(ListView),
            matching: find.byType(Scrollable),
          )
          .first;

      // Searching with nothing saved: No results, not
      // "Save a moment" (the pre-MA74 title/hint mismatch).
      // At 2x the search field is below the list cache extent
      // until scrolled into build range.
      await t.scrollUntilVisible(
        find.byType(TextField),
        200,
        scrollable: listScrollable,
      );
      await t.ensureVisible(find.byType(TextField).first);
      await t.pump(const Duration(milliseconds: 300));
      await t.enterText(find.byType(TextField).first, 'zzzz');
      await t.pump(const Duration(milliseconds: 300));
      await t.scrollUntilVisible(
        find.text('কোনো ফলাফল নেই'),
        200,
        scrollable: listScrollable,
      );
      expect(find.text('একটি মুহূর্ত সংরক্ষণ করুন'), findsNothing);
      final clear = find.widgetWithText(FilledButton, 'খোঁজা মুছুন');
      _expect48(t, clear, 'clear search');
      await t.ensureVisible(clear);
      await t.pump(const Duration(milliseconds: 300));
      await t.tap(clear);
      await t.pump(const Duration(milliseconds: 300));

      // Cleared: the true empty state returns, header
      // semantics, hint, honest Go-to-chats action ≥48dp.
      await t.scrollUntilVisible(
        find.text('একটি মুহূর্ত সংরক্ষণ করুন'),
        200,
        scrollable: listScrollable,
      );
      await t.ensureVisible(find.text('একটি মুহূর্ত সংরক্ষণ করুন'));
      await t.pump(const Duration(milliseconds: 300));
      expect(
        t.getSemantics(find.text('একটি মুহূর্ত সংরক্ষণ করুন')),
        matchesSemantics(isHeader: true, label: 'একটি মুহূর্ত সংরক্ষণ করুন'),
      );
      expect(
        find.textContaining('সংরক্ষিত বার্তা এখানে থাকবে'),
        findsOneWidget,
      );
      _expect48(t, find.widgetWithText(FilledButton, 'চ্যাটে যান'), 'to chats');
      expect(t.takeException(), isNull);
    });
  });
}
