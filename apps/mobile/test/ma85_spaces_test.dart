// MA85 — Spaces comfort/honesty.
//
// Pins the MA74 follow-up gaps: meetup/poll form bodies,
// AvailabilityPicker, poll card, space/meetup detail and the
// meetup safety panel are Bangla chrome (English unchanged),
// honest preview/local/not-shared at every create/detail point
// (flags off, synthetic transport — no fake invite/share/sync
// claims), friendship-first (no dating/couple/public-score
// copy), >=48dp targets, TalkBack header/selected/button
// semantics, empty states (no friends to invite, no friend
// availability), 360x720 at 2x text with no overflow.
import 'dart:io';
import 'dart:ui' show Tristate;

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/m04/meetups.dart';
import 'package:orbit/m04/spaces.dart';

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

void _expect48(WidgetTester t, Finder f, String reason) {
  expect(f, findsWidgets, reason: reason);
  for (final e in f.evaluate()) {
    final size = t.getSize(find.byWidget(e.widget));
    expect(size.height, greaterThanOrEqualTo(48), reason: reason);
    expect(size.width, greaterThanOrEqualTo(48), reason: reason);
  }
}

Finder _btn<T extends Widget>(String label) =>
    find.ancestor(of: find.text(label), matching: find.bySubtype<T>());

Future<void> _scrollTo(WidgetTester t, Finder f) async {
  await t.scrollUntilVisible(f, 200, scrollable: find.byType(Scrollable).first);
  await t.pump();
}

SpacesController _controller({bool friends = true}) => SpacesController(
  me: 'me',
  names: friends
      ? const {'me': 'Me', 'nila': 'Nila', 'rafi': 'Rafi'}
      : const {'me': 'Me'},
  clock: () => DateTime.utc(2026, 12, 26, 10),
);

void main() {
  group('MA85 labels', () {
    test('availability/precision/dhaka labels EN unchanged, BN real', () {
      expect(AvailabilityStatus.available.label, 'Available');
      expect(AvailabilityStatus.hidden.labelFor(bangla: true), 'লুকানো');
      expect(AvailabilityStatus.busy.labelFor(bangla: true), 'ব্যস্ত');
      expect(LocationPrecision.exact.label, 'Exact place (attendees only)');
      expect(
        LocationPrecision.approximate.labelFor(bangla: true),
        'আনুমানিক এলাকা',
      );
      final when = DateTime.utc(2026, 12, 22, 11);
      expect(dhakaLabel(when), '22 Dec · 5:00 PM (Dhaka)');
      expect(dhakaLabel(when, bangla: true), '২২ ডিসে · ৫:০০ অপরাহ্ণ (ঢাকা)');
    });

    test('friendship-first: no dating/couple/public-score copy', () {
      final src = [
        File('lib/m04/spaces.dart').readAsStringSync(),
        File('lib/m04/meetups.dart').readAsStringSync(),
      ].join('\n').toLowerCase();
      for (final banned in [
        'dating',
        'couple',
        'leaderboard',
        'public score',
        'popularity',
        'ডেটিং',
        'স্কোর',
      ]) {
        expect(src, isNot(contains(banned)), reason: banned);
      }
      // Invite framing is friends-first in both languages.
      expect(src, contains('invite friends'));
      expect(src, contains('বন্ধুদের আমন্ত্রণ'));
    });
  });

  group('MA85 SpacesHome populated bn 360x720 2x', () {
    testWidgets('rows/poll/availability BN, honest, 48dp, semantics', (
      t,
    ) async {
      _phone(t);
      final handle = t.ensureSemantics();
      final c = _controller()..seedDemo();
      c.offlineQueue.add(const QueuedSpaceAction('vote', 'p', '0', 1));
      addTearDown(c.dispose);
      await t.pumpWidget(_app(ListView(children: [SpacesHome(controller: c)])));

      // Agenda row: BN counts + BN Dhaka date, no English counts.
      expect(find.textContaining('জন যাচ্ছেন'), findsOneWidget);
      expect(find.textContaining('ডিসে'), findsWidgets);
      expect(find.textContaining('going'), findsNothing);
      // Space row: BN members/role.
      await _scrollTo(t, find.textContaining('জন সদস্য'));
      expect(find.textContaining('মালিক'), findsWidgets);
      expect(find.textContaining('members'), findsNothing);
      // Poll card: BN voted line, header semantics, option row
      // >=48dp with BN button semantics, actions >=48dp.
      await _scrollTo(t, find.textContaining('জন ভোট দিয়েছেন'));
      expect(
        t.getSemantics(find.text('Where should Friday Adda meet?')).label,
        contains('Where should Friday Adda meet?'),
      );
      final option = find.bySemanticsLabel(RegExp(r'Chikli Lake, .*টি ভোট'));
      expect(option, findsOneWidget);
      expect(t.getSize(option).height, greaterThanOrEqualTo(48));
      _expect48(t, find.widgetWithText(TextButton, 'পোল বন্ধ করুন'), 'close');
      _expect48(
        t,
        find.widgetWithText(FilledButton, 'বিজয়ী পছন্দ থেকে মিটআপ করুন'),
        'convert',
      );
      expect(find.text('Close poll'), findsNothing);
      // Availability: BN chips >=48dp, selected semantics,
      // honest preview/local note, BN summary.
      await _scrollTo(t, find.widgetWithText(ChoiceChip, 'উপলব্ধ'));
      for (final label in ['উপলব্ধ', 'ব্যস্ত', 'নীরব', 'অনুপস্থিত', 'লুকানো']) {
        _expect48(t, find.widgetWithText(ChoiceChip, label), label);
      }
      expect(find.text('Available'), findsNothing);
      expect(find.textContaining('এই অবস্থা এই ফোনেই থাকবে'), findsOneWidget);
      expect(find.textContaining('লুকানো অবস্থা বন্ধুদের'), findsOneWidget);
      // MA89: seeded demo no longer invents presence — Hidden
      // is selected by default and no friend status is claimed.
      final chip = t.getSemantics(find.widgetWithText(ChoiceChip, 'লুকানো'));
      expect(chip.flagsCollection.isSelected, Tristate.isTrue);
      expect(find.textContaining('উপলব্ধ:'), findsNothing);
      expect(
        find.text('বন্ধুদের উপস্থিতি এখনো দেখানোর মতো নেই।'),
        findsOneWidget,
      );
      // Offline queue: honest not-sent, no sync promise.
      await _scrollTo(t, find.textContaining('এখনো পাঠানো হয়নি'));
      expect(find.textContaining('will sync'), findsNothing);
      expect(t.takeException(), isNull);
      handle.dispose();
    });

    testWidgets('availability empty: hidden friend shows empty state', (
      t,
    ) async {
      _phone(t);
      final c = _controller();
      c.availability['nila'] = Availability('nila', AvailabilityStatus.hidden);
      addTearDown(c.dispose);
      await t.pumpWidget(
        _app(ListView(children: [AvailabilityPicker(controller: c)])),
      );
      expect(
        find.text('বন্ধুদের উপস্থিতি এখনো দেখানোর মতো নেই।'),
        findsOneWidget,
      );
      expect(find.textContaining('Nila'), findsNothing);
      final busy = find.widgetWithText(ChoiceChip, 'ব্যস্ত');
      _expect48(t, busy, 'busy chip');
      await t.tap(busy);
      await t.pump();
      expect(
        c.availability['me']?.effectiveAt(c.clock()),
        AvailabilityStatus.busy,
      );
      // MA89: my own status is not a friend-summary row, so
      // the honest empty state stays.
      expect(find.textContaining('ব্যস্ত:'), findsNothing);
      expect(
        find.text('বন্ধুদের উপস্থিতি এখনো দেখানোর মতো নেই।'),
        findsOneWidget,
      );
      expect(t.takeException(), isNull);
    });
  });

  group('MA85 create forms 360x720 2x', () {
    testWidgets('bn meetup form: preview, labels, BN error, 48dp', (t) async {
      _phone(t);
      final handle = t.ensureSemantics();
      final c = _controller();
      addTearDown(c.dispose);
      await t.pumpWidget(_app(CreateMeetupScreen(controller: c)));

      expect(find.textContaining('শুধু প্রিভিউ'), findsOneWidget);
      expect(find.textContaining('কোনো আমন্ত্রণ পাঠানো হয়নি'), findsOneWidget);
      expect(find.text('শিরোনাম'), findsOneWidget);
      expect(find.text('জায়গা'), findsOneWidget);
      expect(find.textContaining('কোনো মানচিত্র যুক্ত নেই'), findsOneWidget);
      expect(find.text('Title'), findsNothing);
      expect(find.text('Place'), findsNothing);
      await _scrollTo(t, find.text('বদলান'));
      _expect48(t, _btn<TextButton>('বদলান'), 'change');
      await _scrollTo(t, find.text('বন্ধুদের আমন্ত্রণ জানান'));
      expect(
        t.getSemantics(find.text('বন্ধুদের আমন্ত্রণ জানান')),
        matchesSemantics(isHeader: true, label: 'বন্ধুদের আমন্ত্রণ জানান'),
      );
      expect(find.text('Nila'), findsOneWidget);
      final create = find.widgetWithText(FilledButton, 'মিটআপ তৈরি করুন');
      await _scrollTo(t, create);
      _expect48(t, create, 'create meetup');
      await t.ensureVisible(create);
      await t.tap(create);
      await t.pump();
      // Validation error is Bangla, not the stored English.
      expect(find.text('মিটআপের একটি শিরোনাম দিন।'), findsOneWidget);
      expect(find.text('Give the meetup a title.'), findsNothing);
      expect(c.meetups, isEmpty);
      expect(t.takeException(), isNull);
      handle.dispose();
    });

    testWidgets('en meetup form: preview/no-invite, empty-friends state', (
      t,
    ) async {
      _phone(t);
      final c = _controller(friends: false);
      addTearDown(c.dispose);
      await t.pumpWidget(
        _app(CreateMeetupScreen(controller: c), language: AppLanguage.english),
      );
      expect(find.textContaining('Preview only'), findsOneWidget);
      expect(find.textContaining('no invite is sent yet'), findsOneWidget);
      await _scrollTo(t, find.text('Invite friends'));
      expect(find.text('Invite friends'), findsOneWidget);
      await _scrollTo(t, find.textContaining('No friends to invite yet'));
      _expect48(
        t,
        find.widgetWithText(FilledButton, 'Create meetup'),
        'create',
      );
      expect(t.takeException(), isNull);
    });

    testWidgets('bn poll form: preview, labels, honest anon, BN error', (
      t,
    ) async {
      _phone(t);
      final c = _controller();
      addTearDown(c.dispose);
      await t.pumpWidget(_app(CreatePollScreen(controller: c)));

      expect(find.textContaining('শুধু প্রিভিউ'), findsOneWidget);
      expect(find.textContaining('এখনো শেয়ার হয়নি'), findsOneWidget);
      expect(find.text('প্রশ্ন'), findsOneWidget);
      expect(find.text('বিকল্প ১'), findsOneWidget);
      expect(find.text('বিকল্প ২'), findsOneWidget);
      expect(find.text('Question'), findsNothing);
      final add = _btn<TextButton>('বিকল্প যোগ করুন');
      await _scrollTo(t, find.text('বিকল্প যোগ করুন'));
      _expect48(t, add, 'add option');
      await _scrollTo(t, find.text('বেনামি ভোট'));
      expect(find.text('একাধিক পছন্দ'), findsOneWidget);
      expect(find.textContaining('এই সংস্করণে ভোট দেখা যায়'), findsOneWidget);
      expect(find.text('Anonymous voting'), findsNothing);
      final create = find.widgetWithText(FilledButton, 'পোল তৈরি করুন');
      await _scrollTo(t, create);
      _expect48(t, create, 'create poll');
      await t.ensureVisible(create);
      await t.tap(create);
      await t.pump();
      expect(find.text('একটি প্রশ্ন যোগ করুন।'), findsOneWidget);
      expect(find.text('Add a question.'), findsNothing);
      expect(c.polls, isEmpty);
      expect(t.takeException(), isNull);
    });
  });

  group('MA85 detail screens bn 360x720 2x', () {
    testWidgets('meetup detail: preview, RSVP, safety, history, 48dp', (
      t,
    ) async {
      _phone(t);
      final handle = t.ensureSemantics();
      final c = _controller()..seedDemo();
      addTearDown(c.dispose);
      final m = c.meetups.single;
      m.rsvps['me'] = RsvpState.going;
      await t.pumpWidget(_app(MeetupDetailScreen(controller: c, meetup: m)));

      expect(find.text('মিটআপ'), findsOneWidget);
      expect(find.textContaining('শুধু প্রিভিউ'), findsOneWidget);
      expect(find.textContaining('কোনো আমন্ত্রণ পাঠানো হয়নি'), findsOneWidget);
      await _scrollTo(t, find.textContaining('Asia/Dhaka অনুযায়ী'));
      expect(find.textContaining('Asia/Dhaka অনুযায়ী'), findsOneWidget);
      await _scrollTo(t, find.text('আপনার উত্তর'));
      expect(
        t.getSemantics(find.text('আপনার উত্তর')),
        matchesSemantics(isHeader: true, label: 'আপনার উত্তর'),
      );
      for (final label in ['যাচ্ছি', 'হয়তো', 'যেতে পারব না']) {
        _expect48(t, find.widgetWithText(ChoiceChip, label), label);
      }
      expect(
        t
            .getSemantics(find.widgetWithText(ChoiceChip, 'যাচ্ছি'))
            .flagsCollection
            .isSelected,
        Tristate.isTrue,
      );
      expect(find.text('Your RSVP'), findsNothing);
      await _scrollTo(t, find.textContaining('অংশগ্রহণকারী'));
      expect(find.textContaining('জন যাচ্ছেন'), findsWidgets);
      // Actions sit above the safety panel.
      await _scrollTo(t, find.text('ক্যালেন্ডারে যোগ করুন'));
      _expect48(t, _btn<OutlinedButton>('ক্যালেন্ডারে যোগ করুন'), 'calendar');
      _expect48(
        t,
        find.widgetWithText(FilledButton, 'মিটআপ নিশ্চিত করুন'),
        'confirm',
      );
      expect(find.textContaining('সাধ্যমতো রিমাইন্ডার'), findsWidgets);
      // Safety panel (host): BN header/chips, honest labels.
      await _scrollTo(t, find.text('জায়গা ও নিরাপত্তা'));
      expect(
        t.getSemantics(find.text('জায়গা ও নিরাপত্তা')),
        matchesSemantics(isHeader: true, label: 'জায়গা ও নিরাপত্তা'),
      );
      expect(
        find.textContaining('একটানা অবস্থান অনুসরণ করে না'),
        findsOneWidget,
      );
      await _scrollTo(t, find.widgetWithText(ChoiceChip, 'আনুমানিক এলাকা'));
      _expect48(
        t,
        find.widgetWithText(ChoiceChip, 'আনুমানিক এলাকা'),
        'precision',
      );
      expect(find.text('উত্তর লক করুন'), findsOneWidget);
      expect(find.textContaining('রিপোর্ট/ব্লক শুধু স্থানীয়'), findsOneWidget);
      // History BN (actions checked above the safety panel).
      await _scrollTo(t, find.text('ইতিহাস'));
      expect(find.text('· তৈরি করা হয়েছে'), findsOneWidget);
      expect(t.takeException(), isNull);
      handle.dispose();
    });

    testWidgets('space detail: preview, members header, 48dp actions', (
      t,
    ) async {
      _phone(t);
      final handle = t.ensureSemantics();
      final c = _controller()..seedDemo();
      addTearDown(c.dispose);
      await t.pumpWidget(
        _app(SpaceDetailScreen(controller: c, space: c.spaces.single)),
      );
      expect(find.textContaining('শুধু প্রিভিউ'), findsOneWidget);
      expect(find.text('আপনি মালিক'), findsOneWidget);
      await _scrollTo(t, find.text('সদস্যরা'));
      expect(
        t.getSemantics(find.text('সদস্যরা')),
        matchesSemantics(isHeader: true, label: 'সদস্যরা'),
      );
      expect(find.text('Members'), findsNothing);
      final archive = find.widgetWithText(
        OutlinedButton,
        'স্পেস সংরক্ষণাগারে রাখুন',
      );
      await _scrollTo(t, archive);
      _expect48(t, archive, 'archive');
      _expect48(
        t,
        find.widgetWithText(OutlinedButton, 'স্পেস ছেড়ে যান'),
        'leave',
      );
      expect(
        find.textContaining('মালিকানা হস্তান্তরে ব্যাকএন্ড'),
        findsOneWidget,
      );
      expect(t.takeException(), isNull);
      handle.dispose();
    });

    testWidgets('en meetup detail unchanged + preview label', (t) async {
      _phone(t);
      final c = _controller()..seedDemo();
      addTearDown(c.dispose);
      await t.pumpWidget(
        _app(
          MeetupDetailScreen(controller: c, meetup: c.meetups.single),
          language: AppLanguage.english,
        ),
      );
      expect(find.textContaining('Preview only'), findsOneWidget);
      expect(find.textContaining('no invite is sent yet'), findsOneWidget);
      await _scrollTo(t, find.text('Your RSVP'));
      _expect48(t, find.widgetWithText(ChoiceChip, 'Going'), 'going chip');
      expect(t.takeException(), isNull);
    });
  });
}
