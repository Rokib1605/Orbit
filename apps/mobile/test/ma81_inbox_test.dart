// MA81 — inbox honesty/comfort.
//
// Pins: delivery labels are allowlisted + localized (unknown
// store strings render no delivered/read claim; Bangla rows
// no longer show raw English Sent/Queued/Review required);
// the Sent announcement keeps the not-yet-delivered boundary;
// a draft preview never carries the previous message's
// delivery state; the empty-room preview is Bangla too; the
// sample plan card and the search-empty hint name their
// on-this-phone scope; MessageHitRow archived+time no longer
// overflows 360dp at 2.5x text (EN+BN, was ~200px); the
// delivery label stacks instead of truncating at large text;
// banner/loading/hit/row are single TalkBack announcements
// with >=48dp targets at 360x720, 2.5x.
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/chrome_l10n.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/main.dart';
import 'package:orbit/m03/components/design.dart';
import 'package:orbit/m03/inbox/inbox.dart';
import 'package:orbit/m03/onboarding/onboarding.dart';
import 'package:orbit/m04/inbox.dart';
import 'package:orbit/m04/inbox_projection.dart';
import 'package:orbit/store.dart';

String get _seed => File('assets/pilot.json').readAsStringSync();
final _now = DateTime(2026, 12, 18, 16);

void _phone(WidgetTester t) {
  t.view.physicalSize = const Size(360, 720);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.reset);
}

Widget _scoped({required bool bangla, required Widget child}) => MaterialApp(
  theme: orbitTheme(Brightness.light),
  home: AddaStringsScope(
    language: bangla ? AppLanguage.bangla : AppLanguage.english,
    child: MediaQuery(
      data: const MediaQueryData(
        size: Size(360, 720),
        textScaler: TextScaler.linear(2.5),
      ),
      child: Scaffold(
        body: SingleChildScrollView(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: child,
        ),
      ),
    ),
  ),
);

/// Synthetic store: one direct room, optionally with my last
/// message (delivery state injected like the connected
/// projection does).
OrbitStore _store({bool withMine = false}) {
  final s = OrbitStore(
    _seed,
    saved: jsonEncode({
      'people': [
        {'id': 'rokib', 'name': 'Rokib'},
        {'id': 'u0', 'name': 'Person Zero'},
      ],
      'rooms': [
        {
          'id': 'r0',
          'name': '',
          'members': ['rokib', 'u0'],
        },
      ],
      'messages': [
        if (withMine)
          {
            'id': 'm0',
            'room': 'r0',
            'from': 'rokib',
            'text': 'Synthetic hello',
            'time': _now.millisecondsSinceEpoch,
          },
      ],
    }),
    savedMeta: jsonEncode({'me': 'rokib', 'read': <String, int>{}}),
    now: () => _now,
  );
  if (withMine) s.delivery['m0'] = 'Sent';
  return s;
}

Future<OrbitStore> _pumpHome(
  WidgetTester t, {
  bool bangla = false,
  double textScale = 2.5,
}) async {
  _phone(t);
  final store = OrbitStore(_seed, now: () => _now);
  final prefs = AppearancePrefs()
    ..language = bangla ? 'বাংলা' : 'English'
    ..textScale = textScale
    ..reducedMotion = true;
  await t.pumpWidget(previewWithPrefs(store, prefs));
  await t.pump(const Duration(milliseconds: 300));
  expect(t.takeException(), isNull);
  return store;
}

Future<void> _scrollHome(WidgetTester t, [int times = 3]) async {
  for (var i = 0; i < times; i++) {
    await t.drag(find.byType(CustomScrollView), const Offset(0, -500));
    await t.pump(const Duration(milliseconds: 200));
    expect(t.takeException(), isNull);
  }
}

void main() {
  group('MA81 delivery label helpers', () {
    test('known states: English byte-identical, Bangla rendered', () {
      expect(inboxDeliveryLabel('Sent'), 'Sent');
      expect(inboxDeliveryLabel('Queued'), 'Queued');
      expect(inboxDeliveryLabel('Review required'), 'Review required');
      expect(inboxDeliveryLabel('Sent', bangla: true), 'পাঠানো হয়েছে');
      expect(inboxDeliveryLabel('Queued', bangla: true), 'সারিতে আছে');
      expect(
        inboxDeliveryLabel('Review required', bangla: true),
        'পর্যালোচনা দরকার',
      );
    });

    test('unknown states render no claim at all', () {
      for (final raw in [
        null,
        '',
        'Delivered',
        'Read',
        'Read by 3',
        'Online',
        'Typing…',
      ]) {
        expect(inboxDeliveryLabel(raw), isNull, reason: '$raw');
        expect(inboxDeliveryLabel(raw, bangla: true), isNull);
        expect(inboxDeliverySemanticsLabel(raw), isNull);
        expect(inboxDeliverySemanticsLabel(raw, bangla: true), isNull);
      }
    });

    test('Sent announcement keeps not-yet-delivered boundary', () {
      expect(
        inboxDeliverySemanticsLabel('Sent'),
        contains('not yet confirmed delivered'),
      );
      expect(
        inboxDeliverySemanticsLabel('Sent', bangla: true),
        contains('পৌঁছানো এখনো নিশ্চিত নয়'),
      );
      expect(inboxDeliverySemanticsLabel('Queued'), contains('not yet sent'));
      expect(
        inboxDeliverySemanticsLabel('Review required', bangla: true),
        contains('এখনো পাঠানো হয়নি'),
      );
    });
  });

  group('MA81 inbox projection', () {
    test('empty room preview is localized with previews shown', () {
      final s = _store();
      addTearDown(s.dispose);
      expect(s.showPreviews, isTrue);
      expect(
        buildInboxEntries(s, s.inbox).single.preview,
        'Start a conversation',
      );
      expect(
        buildInboxEntries(s, s.inbox, bangla: true).single.preview,
        'কথোপকথন শুরু করুন',
      );
    });

    test('delivery label localized; unknown suppressed', () {
      final s = _store(withMine: true);
      addTearDown(s.dispose);
      final bn = buildInboxEntries(s, s.inbox, bangla: true).single;
      expect(bn.deliveryLabel, 'পাঠানো হয়েছে');
      expect(bn.deliverySemanticsLabel, contains('নিশ্চিত নয়'));
      s.delivery['m0'] = 'Delivered';
      final unknown = buildInboxEntries(s, s.inbox).single;
      expect(unknown.deliveryLabel, isNull);
      expect(unknown.deliverySemanticsLabel, isNull);
    });

    test('draft preview carries no delivery state', () {
      final s = _store(withMine: true);
      addTearDown(s.dispose);
      expect(s.type('r0', 'unsent draft text'), isTrue);
      final e = buildInboxEntries(s, s.inbox).single;
      expect(e.isDraft, isTrue);
      expect(e.preview, 'unsent draft text');
      expect(e.deliveryLabel, isNull);
      expect(e.deliverySemanticsLabel, isNull);
    });
  });

  group('MA81 comfort 360x720 2.5x', () {
    for (final bangla in [false, true]) {
      testWidgets('archived hit row: no overflow, one stop '
          '(bangla=$bangla)', (t) async {
        _phone(t);
        final handle = t.ensureSemantics();
        var taps = 0;
        await t.pumpWidget(
          _scoped(
            bangla: bangla,
            child: MessageHitRow(
              roomTitle: 'Friday Adda with a very long title here',
              senderName: 'Nila',
              snippet: 'Sunset at Chikli Lake today? Bring guitar',
              timeLabel: bangla ? 'গতকাল' : 'Yesterday',
              archived: true,
              onTap: () => taps++,
            ),
          ),
        );
        await t.pump();
        expect(t.takeException(), isNull);
        expect(
          t.getSize(find.byType(MessageHitRow)).height,
          greaterThanOrEqualTo(48),
        );
        // Single button announcement incl. archived state.
        expect(
          find.bySemanticsLabel(
            RegExp(bangla ? 'আর্কাইভ করা চ্যাট' : 'archived chat'),
          ),
          findsOneWidget,
        );
        await t.tap(find.byType(MessageHitRow));
        expect(taps, 1);
        handle.dispose();
      });

      testWidgets('row delivery label readable, one stop '
          '(bangla=$bangla)', (t) async {
        _phone(t);
        final handle = t.ensureSemantics();
        await t.pumpWidget(
          _scoped(
            bangla: bangla,
            child: InboxRow(
              avatar: const CircleAvatar(radius: 26),
              data: InboxRowData(
                title: 'Friday Adda with a very long title here',
                preview: 'You: Sunset at Chikli Lake today?',
                timeLabel: bangla ? 'গতকাল' : 'Yesterday',
                unread: 123,
                pinned: true,
                muted: true,
                deliveryLabel: inboxDeliveryLabel(
                  'Review required',
                  bangla: bangla,
                ),
                deliverySemanticsLabel: inboxDeliverySemanticsLabel(
                  'Review required',
                  bangla: bangla,
                ),
              ),
              onTap: () {},
              onLongPress: () {},
              onTogglePin: () {},
              onToggleMute: () {},
            ),
          ),
        );
        await t.pump();
        expect(t.takeException(), isNull);
        // Full label rendered (stacked), not a 90dp ellipsis.
        expect(
          find.text(bangla ? 'পর্যালোচনা দরকার' : 'Review required'),
          findsOneWidget,
        );
        expect(
          t.getSize(find.byType(InboxRow)).height,
          greaterThanOrEqualTo(48),
        );
        expect(
          find.bySemanticsLabel(
            RegExp(bangla ? 'এখনো পাঠানো হয়নি' : 'not sent yet'),
          ),
          findsOneWidget,
        );
        handle.dispose();
      });
    }

    testWidgets('banner + loading: single announcements, '
        'retry >=48dp (BN 2.5x)', (t) async {
      _phone(t);
      final handle = t.ensureSemantics();
      await t.pumpWidget(
        _scoped(
          bangla: true,
          child: Column(
            children: [
              InboxStateBanner(
                state: InboxLoadState.offline,
                connected: false,
                onRetry: () {},
              ),
              const InboxLoadingList(),
            ],
          ),
        ),
      );
      await t.pump();
      expect(t.takeException(), isNull);
      expect(find.bySemanticsLabel(RegExp('লোকাল প্রিভিউ')), findsOneWidget);
      expect(find.bySemanticsLabel('কথোপকথন লোড হচ্ছে'), findsOneWidget);
      final retry = find.bySubtype<TextButton>();
      expect(retry, findsOneWidget);
      expect(t.getSize(retry).height, greaterThanOrEqualTo(48));
      expect(t.getSize(retry).width, greaterThanOrEqualTo(48));
      handle.dispose();
    });
  });

  group('MA81 home inbox honesty', () {
    testWidgets('EN 2.5x: sample plan labelled, scrolls clean', (t) async {
      final handle = t.ensureSemantics();
      await _pumpHome(t);
      // Card sits below the 2.5x header/search/chips; scroll
      // until the sliver builds it, without scrolling past.
      for (
        var i = 0;
        i < 8 && find.textContaining('Sample plan').evaluate().isEmpty;
        i++
      ) {
        await t.drag(find.byType(CustomScrollView), const Offset(0, -250));
        await t.pump(const Duration(milliseconds: 200));
        expect(t.takeException(), isNull);
      }
      expect(find.textContaining('Sample plan'), findsWidgets);
      expect(
        find.bySemanticsLabel(RegExp(r'sample plan on this phone')),
        findsWidgets,
      );
      handle.dispose();
    });

    testWidgets('EN 2.5x: search-empty names on-this-phone scope, '
        'clear action >=48dp', (t) async {
      final store = await _pumpHome(t);
      store.setSearch('zzzzzzzzzzzzzzzzzzzzzzzzzzzz');
      await t.pump(const Duration(milliseconds: 300));
      expect(t.takeException(), isNull);
      await _scrollHome(t);
      expect(find.text('No results'), findsOneWidget);
      expect(
        find.textContaining('Nothing on this phone matches'),
        findsOneWidget,
      );
      final clear = find.widgetWithText(FilledButton, 'Clear search');
      expect(clear, findsOneWidget);
      expect(t.getSize(clear).height, greaterThanOrEqualTo(48));
      await t.ensureVisible(clear);
      await t.pump(const Duration(milliseconds: 200));
      await t.tap(clear);
      await t.pump(const Duration(milliseconds: 300));
      expect(store.search, isEmpty);
      expect(t.takeException(), isNull);
    });

    testWidgets('BN 2.5x: search-empty Bangla scope', (t) async {
      final store = await _pumpHome(t, bangla: true);
      store.setSearch('zzzzzzzzzzzzzzzzzzzzzzzzzzzz');
      await t.pump(const Duration(milliseconds: 300));
      expect(t.takeException(), isNull);
      await _scrollHome(t);
      expect(find.text('কোনো ফলাফল নেই'), findsOneWidget);
      expect(find.textContaining('এই ফোনে'), findsWidgets);
      expect(find.textContaining('Nothing'), findsNothing);
    });

    testWidgets('EN: archived filter empty state + show-all action', (t) async {
      final store = await _pumpHome(t, textScale: 1);
      store.setFilter('Archived');
      await t.pump(const Duration(milliseconds: 300));
      expect(t.takeException(), isNull);
      expect(find.text('No chats here'), findsOneWidget);
      expect(
        find.textContaining('Archived chats will live here'),
        findsOneWidget,
      );
      final showAll = find.widgetWithText(FilledButton, 'Show all chats');
      expect(showAll, findsOneWidget);
      expect(t.getSize(showAll).height, greaterThanOrEqualTo(48));
      await t.ensureVisible(showAll);
      await t.pump(const Duration(milliseconds: 200));
      await t.tap(showAll);
      await t.pump(const Duration(milliseconds: 300));
      expect(store.filter, 'All');
    });
  });
}
