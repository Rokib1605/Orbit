// MA91 — remaining EN strings: AdvancedPrivacy non-presence
// rows, connected "More features" menu, linkedPlan card.
//
// Pins: EN byte-identical, BN at display time (language switch
// re-renders), honesty copy kept in both languages (preview /
// server-enforcement-pending, prototype/synthetic/no-media,
// proposed never confirmed), stable menu/choice dispatch keys
// (labels are not values), unknown keys/reminders generic and
// never echoed, >=48dp dialog action, 360x720 (privacy/plan
// at 2x text; connected menu at 1x — the connected screen's
// composer hint overflows the body column by 577px at 2x,
// pre-existing and outside this string-only milestone).
// Flags unchanged/off; synthetic preview data only.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/chrome_l10n.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/m04/advanced_chat.dart';
import 'package:orbit/m04/connected_conversation.dart';
import 'package:orbit/main.dart';
import 'package:orbit/store.dart';
import 'package:orbit_delivery/meetup.dart';

final _bengali = RegExp(r'[\u0980-\u09FF]');
const _sentinel = 'RAW-SENTINEL-91';

void _phone(WidgetTester t) {
  t.view.physicalSize = const Size(360, 720);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
}

Widget _app(
  Widget child, {
  AppLanguage language = AppLanguage.bangla,
  double textScale = 2,
}) => MaterialApp(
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
      ).copyWith(textScaler: TextScaler.linear(textScale)),
      child: page!,
    ),
  ),
  home: Scaffold(body: SafeArea(child: child)),
);

void main() {
  group('MA91 helpers EN/BN display-time', () {
    test('connected menu EN identical, BN real, unknown generic', () {
      const en = {
        'scheduled': 'Scheduled messages (Experimental)',
        'saved': 'Saved messages & Moments',
        'availability': 'Availability & quiet hours',
        'voice': 'Voice note (synthetic)',
        'attachment': 'Attachment (synthetic, no upload)',
        'call': 'Call signalling (no media)',
      };
      for (final e in en.entries) {
        expect(connectedMenuLabel(e.key), e.value, reason: e.key);
        final bn = connectedMenuLabel(e.key, bangla: true);
        expect(bn, contains(_bengali), reason: e.key);
        expect(bn, isNot(e.value), reason: e.key);
      }
      // Honesty boundaries survive translation.
      expect(connectedMenuLabel('voice', bangla: true), contains('কৃত্রিম'));
      expect(
        connectedMenuLabel('attachment', bangla: true),
        contains('আপলোড হয় না'),
      );
      expect(connectedMenuLabel('call', bangla: true), contains('মিডিয়া নেই'));
      expect(
        connectedMenuPrototypeDetail(),
        'Prototype entry point. This capability is not '
        'simulated as real here; see the marathon report '
        'for its checkpoint.',
      );
      expect(connectedMenuPrototypeDetail(bangla: true), contains('আসল বলে'));
      for (final bangla in [false, true]) {
        final label = connectedMenuLabel(_sentinel, bangla: bangla);
        expect(label, isNot(contains(_sentinel)));
        expect(label, connectedMenuLabel('unknown', bangla: bangla));
      }
    });

    test('linked plan state/choice/action EN identical, BN real', () {
      expect(linkedPlanStateLabel(confirmed: false), 'Proposed');
      expect(linkedPlanStateLabel(confirmed: true), 'Confirmed');
      expect(
        linkedPlanStateLabel(
          confirmed: true,
          reminder: 'Starting within 10 minutes',
        ),
        'Starting within 10 minutes',
      );
      expect(
        linkedPlanStateLabel(
          confirmed: true,
          reminder: 'Starting within 30 minutes',
          bangla: true,
        ),
        '৩০ মিনিটের মধ্যে শুরু হচ্ছে',
      );
      // Proposed is never upgraded, in either language.
      expect(
        linkedPlanStateLabel(confirmed: false, bangla: true),
        'প্রস্তাবিত',
      );
      // Unknown reminder: generic, raw value never echoed.
      for (final bangla in [false, true]) {
        final label = linkedPlanStateLabel(
          confirmed: true,
          reminder: _sentinel,
          bangla: bangla,
        );
        expect(label, isNot(contains(_sentinel)));
        expect(label, contains(bangla ? 'শীঘ্রই' : 'Starting soon'));
      }
      // Wire choice keys unchanged; EN matches alpha `choices`.
      for (final e in choices.entries) {
        expect(linkedPlanChoiceLabel(e.key), e.value, reason: e.key);
        expect(
          linkedPlanChoiceLabel(e.key, bangla: true),
          contains(_bengali),
          reason: e.key,
        );
      }
      expect(linkedPlanChoiceLabel(_sentinel), 'RSVP');
      expect(linkedPlanActionLabel(going: true), 'Going ✓');
      expect(linkedPlanActionLabel(going: false), 'RSVP');
      expect(linkedPlanActionLabel(going: true, bangla: true), 'যাচ্ছি ✓');
      expect(linkedPlanActionLabel(going: false, bangla: true), 'উত্তর দিন');
      expect(linkedPlanSheetLabel('confirm'), 'Confirm plan');
      expect(linkedPlanSheetLabel('cancel'), 'Cancel plan');
      expect(linkedPlanSheetLabel('mute'), 'Mute reminders');
      expect(linkedPlanSheetLabel('unmute'), 'Unmute reminders');
      for (final key in ['confirm', 'cancel', 'mute', 'unmute']) {
        expect(
          linkedPlanSheetLabel(key, bangla: true),
          contains(_bengali),
          reason: key,
        );
      }
      expect(linkedPlanSheetLabel(_sentinel), 'Plan actions');
      expect(linkedPlanFormerMemberLabel(), 'Former member');
      expect(linkedPlanFormerMemberLabel(bangla: true), 'সাবেক সদস্য');
    });

    test('dhaka time label: EN identical, BN digits + zone only', () {
      const formatted = '27/12/2026 · 16:00 Dhaka';
      expect(linkedPlanDhakaTimeLabel(formatted), formatted);
      expect(
        linkedPlanDhakaTimeLabel(formatted, bangla: true),
        '২৭/১২/২০২৬ · ১৬:০০ ঢাকা',
      );
      // Non-trailing "Dhaka" (e.g. in a title) survives.
      expect(
        linkedPlanDhakaTimeLabel('Dhaka adda · 16:00', bangla: true),
        'Dhaka adda · ১৬:০০',
      );
    });
  });

  group('MA91 AdvancedPrivacy non-presence rows 360x720 2x', () {
    testWidgets('bn rows + honesty, no EN titles, switch re-renders', (
      t,
    ) async {
      _phone(t);
      await t.pumpWidget(_app(const AdvancedPrivacyScreen()));
      await t.pump();
      // Assert each row's honesty copy while it is on screen
      // (ListView disposes rows scrolled past at 2x).
      await t.scrollUntilVisible(find.text('টাইপিং সংকেত পাঠান'), 120);
      expect(find.textContaining('সার্ভার প্রয়োগ বাকি'), findsWidgets);
      await t.scrollUntilVisible(find.text('পড়ার রসিদ'), 120);
      expect(find.textContaining('কখনো প্রকাশ হবে না'), findsOneWidget);
      await t.scrollUntilVisible(
        find.text('আর্কাইভ করা চ্যাট আর্কাইভেই রাখুন'),
        120,
      );
      expect(find.textContaining('উল্লেখ (মেনশন) তবু'), findsOneWidget);
      await t.scrollUntilVisible(find.text('সোয়াইপ অঙ্গভঙ্গি'), 120);
      expect(find.textContaining('লং-প্রেস মেনুতেও আছে'), findsOneWidget);
      for (final en in [
        'Send typing indicators',
        'Read receipts',
        'Keep archived chats archived',
        'Swipe gestures',
      ]) {
        expect(find.text(en), findsNothing, reason: en);
      }
      expect(t.takeException(), isNull);

      // Same screen, English chrome: display-time pick flips
      // and EN copy is byte-identical.
      await t.pumpWidget(
        _app(
          AdvancedPrivacyScreen(key: UniqueKey()),
          language: AppLanguage.english,
        ),
      );
      await t.pump();
      await t.scrollUntilVisible(find.text('Read receipts'), 120);
      expect(
        find.textContaining('never publish reads from while it was off'),
        findsOneWidget,
      );
      await t.scrollUntilVisible(find.text('Swipe gestures'), 120);
      expect(
        find.textContaining('also in the long-press menu'),
        findsOneWidget,
      );
      expect(t.takeException(), isNull);
    });
  });

  group('MA91 connected menu 360x720', () {
    Future<void> pumpMenu(WidgetTester t, AppLanguage language) async {
      final c = previewConnectedController();
      addTearDown(c.dispose);
      await c.loadInbox(refresh: true);
      await t.pumpWidget(
        _app(
          ConnectedConversationScreen(controller: c, room: 'preview-group'),
          language: language,
          textScale: 1,
        ),
      );
      await t.pump();
    }

    testWidgets('bn menu items + prototype dialog, 48dp OK', (t) async {
      _phone(t);
      await pumpMenu(t, AppLanguage.bangla);
      await t.tap(find.byTooltip('আরও সুবিধা (প্রোটোটাইপ)'));
      await t.pumpAndSettle();
      for (final label in [
        'নির্ধারিত বার্তা (পরীক্ষামূলক)',
        'সংরক্ষিত বার্তা ও মুহূর্ত',
        'উপলব্ধতা ও নীরব সময়',
        'ভয়েস নোট (কৃত্রিম)',
        'সংযুক্তি (কৃত্রিম, আপলোড হয় না)',
        'কল সিগন্যালিং (মিডিয়া নেই)',
      ]) {
        expect(find.text(label), findsOneWidget, reason: label);
      }
      expect(find.text('Scheduled messages (Experimental)'), findsNothing);
      expect(find.text('Call signalling (no media)'), findsNothing);

      await t.tap(find.text('নির্ধারিত বার্তা (পরীক্ষামূলক)'));
      await t.pumpAndSettle();
      // Dialog title is the BN label, not the dispatch key/EN.
      expect(find.text('নির্ধারিত বার্তা (পরীক্ষামূলক)'), findsOneWidget);
      expect(find.textContaining('আসল বলে'), findsOneWidget);
      final ok = find.widgetWithText(TextButton, 'ঠিক আছে');
      expect(ok, findsOneWidget);
      expect(t.getSize(ok).height, greaterThanOrEqualTo(48));
      expect(t.getSize(ok).width, greaterThanOrEqualTo(48));
      await t.tap(ok);
      await t.pumpAndSettle();
      expect(find.byType(AlertDialog), findsNothing);
      expect(t.takeException(), isNull);
    });

    testWidgets('en menu + dialog unchanged', (t) async {
      _phone(t);
      await pumpMenu(t, AppLanguage.english);
      await t.tap(find.byTooltip('More features (prototypes)'));
      await t.pumpAndSettle();
      expect(find.text('Scheduled messages (Experimental)'), findsOneWidget);
      expect(find.text('Attachment (synthetic, no upload)'), findsOneWidget);
      await t.tap(find.text('Call signalling (no media)'));
      await t.pumpAndSettle();
      expect(find.text('Call signalling (no media)'), findsOneWidget);
      expect(
        find.text(
          'Prototype entry point. This capability is not '
          'simulated as real here; see the marathon report '
          'for its checkpoint.',
        ),
        findsOneWidget,
      );
      await t.tap(find.widgetWithText(TextButton, 'OK'));
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
    });
  });

  group('MA91 linkedPlan card 360x720 2x', () {
    OrbitStore store() =>
        OrbitStore(File('assets/pilot.json').readAsStringSync());

    Meetup plan(OrbitStore s, {required String owner}) {
      final p = Meetup(
        {'id': 'p1', 'sender': owner, 'room': 'room-1', 'rev': 1},
        {
          'title': 'Adda picnic',
          'when': DateTime.utc(2026, 12, 27, 10).millisecondsSinceEpoch,
        },
      );
      p.votes['ghost-91'] = 'yes'; // unknown name -> former member
      s.plans['room-1'] = p;
      return p;
    }

    testWidgets('bn card: state/time/action + RSVP sheet labels', (t) async {
      _phone(t);
      final s = store();
      final p = plan(s, owner: s.me);
      await t.pumpWidget(
        _app(Builder(builder: (context) => linkedPlan(context, s, p))),
      );
      await t.pump();
      // User title as written; chrome around it Bangla, and a
      // proposed plan is not rendered as confirmed.
      expect(find.text('Adda picnic'), findsOneWidget);
      expect(
        find.textContaining('২৭/১২/২০২৬ · ১৬:০০ ঢাকা · প্রস্তাবিত'),
        findsOneWidget,
      );
      expect(find.textContaining('Confirmed'), findsNothing);
      expect(find.text('যাচ্ছি ✓'), findsOneWidget);
      expect(find.text('Going ✓'), findsNothing);

      await t.tap(find.byTooltip('অংশগ্রহণকারী দেখুন'));
      await t.pumpAndSettle();
      expect(find.textContaining('সাবেক সদস্য'), findsOneWidget);
      expect(find.textContaining('Former member'), findsNothing);

      await t.tap(find.text('যাচ্ছি ✓'));
      await t.pumpAndSettle();
      for (final label in [
        'যাচ্ছি',
        'হয়তো',
        'যেতে পারব না',
        'পরিকল্পনা নিশ্চিত করুন',
        'পরিকল্পনা বাতিল করুন',
        'রিমাইন্ডার নীরব করুন',
      ]) {
        expect(find.text(label), findsOneWidget, reason: label);
      }
      expect(find.text('Confirm plan'), findsNothing);
      expect(find.text('Mute reminders'), findsNothing);
      expect(t.takeException(), isNull);
    });

    testWidgets('en card unchanged: Proposed + RSVP', (t) async {
      _phone(t);
      final s = store();
      final p = plan(s, owner: 'someone-else');
      await t.pumpWidget(
        _app(
          Builder(builder: (context) => linkedPlan(context, s, p)),
          language: AppLanguage.english,
        ),
      );
      await t.pump();
      expect(
        find.textContaining('27/12/2026 · 16:00 Dhaka · Proposed'),
        findsOneWidget,
      );
      expect(find.text('RSVP'), findsOneWidget);
      await t.tap(find.text('RSVP'));
      await t.pumpAndSettle();
      expect(find.text('Going'), findsOneWidget);
      expect(find.text('Maybe'), findsOneWidget);
      expect(find.text('Can’t go'), findsOneWidget);
      expect(find.text('Mute reminders'), findsOneWidget);
      // Not the owner: no confirm/cancel offered.
      expect(find.text('Confirm plan'), findsNothing);
      expect(find.text('Cancel plan'), findsNothing);
      expect(t.takeException(), isNull);
    });
  });
}
