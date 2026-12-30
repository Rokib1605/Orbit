// M04 Checkpoint 1 — connected inbox tests.
// Fictional sample data only (assets/pilot.json + synthetic rooms).
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m04/inbox.dart';
import 'package:orbit/main.dart';
import 'package:orbit/store.dart';

void main() {
  final seed = File('assets/pilot.json').readAsStringSync();
  final now = DateTime(2026, 12, 21, 17, 0);

  OrbitStore seeded() => OrbitStore(seed, now: () => now);

  /// Store where rokib has read nothing: unread badges are live.
  OrbitStore unreadStore() => OrbitStore(
    seed,
    saved: seed,
    savedMeta: jsonEncode({'me': 'rokib', 'read': <String, int>{}}),
    now: () => now,
  );

  Future<void> pumpApp(WidgetTester t, OrbitStore s) async {
    t.view.physicalSize = const Size(720, 1440);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    await t.pumpWidget(
      MediaQuery(data: MediaQueryData.fromView(t.view), child: preview(s)),
    );
    await t.pumpAndSettle();
  }

  Future<void> scrollTo(WidgetTester t, Finder f, double delta) async {
    await t.scrollUntilVisible(
      f,
      delta,
      scrollable: find.byType(Scrollable).first,
    );
    await t.pumpAndSettle();
  }

  group('formatInboxTime', () {
    test('now / minutes / today / yesterday / weekday / date', () {
      expect(formatInboxTime(now, now), 'now');
      expect(
        formatInboxTime(now.subtract(const Duration(seconds: 40)), now),
        'now',
      );
      expect(
        formatInboxTime(now.subtract(const Duration(minutes: 5)), now),
        '5m',
      );
      expect(formatInboxTime(DateTime(2026, 12, 21, 9, 5), now), '9:05 AM');
      expect(formatInboxTime(DateTime(2026, 12, 20, 21, 0), now), 'Yesterday');
      // 2026-12-18 is a Friday, three days before Monday 21 Dec.
      expect(formatInboxTime(DateTime(2026, 12, 18, 10), now), 'Fri');
      expect(formatInboxTime(DateTime(2026, 11, 30, 10), now), '30 Nov');
      expect(formatInboxTime(DateTime(2025, 11, 30, 10), now), '30 Nov 2025');
      // Future clock skew clamps instead of showing negative ages.
      expect(
        formatInboxTime(now.add(const Duration(minutes: 3)), now),
        '5:03 PM',
      );
    });
  });

  group('inbox controller states', () {
    test('retry success returns to ready, failure lands in error', () async {
      final c = InboxController();
      addTearDown(c.dispose);
      c.setOffline();
      expect(c.isOffline, isTrue);
      expect(await c.retry(() async {}), isTrue);
      expect(c.state, InboxLoadState.ready);

      c.setOffline();
      expect(await c.retry(() async => throw StateError('synthetic')), isFalse);
      expect(c.hasError, isTrue);
      c.setLoading();
      expect(c.isLoading, isTrue);
    });
  });

  group('store projection', () {
    test('multiple direct and group conversations with previews', () {
      final s = seeded();
      addTearDown(s.dispose);
      final groups = s.visibleRooms.where((r) => r.group).toList();
      final direct = s.visibleRooms.where((r) => !r.group).toList();
      expect(groups.length, 3);
      expect(direct.length, 3);
      expect(s.lastMessage('friday')!.text, contains('চলো'));
      expect(s.title(s.room('nila-rokib')!), 'Nila');
    });

    test('unread counts, total excludes muted/archived, clear on mark', () {
      final s = unreadStore();
      addTearDown(s.dispose);
      expect(s.unread('friday'), 4); // nila x2, maya, farhan
      expect(s.unread('nila-rokib'), 1);
      final total = totalUnread(s);
      expect(total, greaterThan(4));
      s.muteFor('friday', const Duration(hours: 1));
      expect(totalUnread(s), total - 4);
      expect(s.unread('friday'), 4, reason: 'row badge stays, greyed');
      s.unmute('friday');
      s.setArchived('friday', true);
      expect(totalUnread(s), total - 4);
      s.setArchived('friday', false);
      s.mark('friday');
      expect(s.unread('friday'), 0);
    });

    test('local message search: text, sender, archived, no match', () {
      final s = seeded();
      addTearDown(s.dispose);
      final hits = searchLocalMessages(s, 'speaker');
      expect(hits.length, 1);
      expect(hits.single.room.id, 'friday');
      expect(searchLocalMessages(s, 'চলো').single.room.id, 'friday');
      expect(
        searchLocalMessages(s, 'nila').map((h) => h.room.id),
        containsAll(['friday', 'nila-rokib']),
      );
      s.setArchived('friday', true);
      expect(searchLocalMessages(s, 'speaker').single.room.id, 'friday');
      expect(searchLocalMessages(s, 'zzzz-no-match'), isEmpty);
      expect(searchLocalMessages(s, '  '), isEmpty);
    });
  });

  group('inbox widget', () {
    testWidgets('lists direct + group, preview and relative time', (t) async {
      final s = seeded();
      addTearDown(s.dispose);
      await pumpApp(t, s);
      expect(find.text('Friday Adda'), findsOneWidget);
      await scrollTo(t, find.text('Campus crew'), 120);
      expect(find.text('Campus crew'), findsOneWidget);
      await scrollTo(t, find.text('Friday Adda'), -120);
      expect(find.text('Nila'), findsWidgets);
      expect(find.textContaining('চলো'), findsWidgets);
      expect(find.text('2m'), findsOneWidget); // friday, 2 minutes ago
      expect(
        find.bySemanticsLabel(RegExp('Friday Adda, group chat')),
        findsOneWidget,
      );
      expect(
        find.bySemanticsLabel(RegExp('Nila, direct chat')),
        findsOneWidget,
      );
    });

    testWidgets('unread badge shows, clears on open, selection kept', (
      t,
    ) async {
      final s = unreadStore();
      addTearDown(s.dispose);
      await pumpApp(t, s);
      expect(find.text('4'), findsWidgets); // friday row + tab badge
      await t.tap(find.text('Friday Adda'));
      await t.pumpAndSettle();
      expect(s.selectedRoomId, 'friday');
      expect(s.unread('friday'), 0);
      await t.pageBack();
      await t.pumpAndSettle();
      expect(s.selectedRoomId, 'friday');
      expect(
        find.bySemanticsLabel(RegExp('Friday Adda, group chat')),
        findsOneWidget,
      );
      // Switch to a direct chat and back: selection follows.
      await t.tap(find.text('Nila').first);
      await t.pumpAndSettle();
      expect(s.selectedRoomId, 'nila-rokib');
      expect(s.unread('nila-rokib'), 0);
      await t.pageBack();
      await t.pumpAndSettle();
      expect(find.text('Chats'), findsWidgets);
    });

    testWidgets('pin, mute and archive via long-press menu', (t) async {
      final s = seeded();
      addTearDown(s.dispose);
      await pumpApp(t, s);
      await scrollTo(t, find.text('Campus crew'), 120);
      await t.longPress(find.text('Campus crew'));
      await t.pumpAndSettle();
      await t.tap(find.text('Pin to top'));
      await t.pumpAndSettle();
      expect(s.pinned('campus'), isTrue);
      expect(find.text('PINNED'), findsOneWidget);

      await t.longPress(find.text('Campus crew'));
      await t.pumpAndSettle();
      await t.tap(find.text('Mute…'));
      await t.pumpAndSettle();
      await t.tap(find.text('Mute for 1 hour'));
      await t.pumpAndSettle();
      expect(s.muted('campus'), isTrue);

      await scrollTo(t, find.text('Movie night'), 120);
      await t.longPress(find.text('Movie night'));
      await t.pumpAndSettle();
      await t.tap(find.text('Archive'));
      await t.pumpAndSettle();
      expect(s.archived('film'), isTrue);
      expect(find.text('Movie night'), findsNothing);
      await t.drag(find.byType(CustomScrollView).first, const Offset(0, 600));
      await t.pumpAndSettle();
      await t.ensureVisible(find.text('Archived'));
      await t.pumpAndSettle();
      await t.tap(find.text('Archived'));
      await t.pumpAndSettle();
      expect(find.text('Movie night'), findsOneWidget);
      await t.longPress(find.text('Movie night'));
      await t.pumpAndSettle();
      await t.tap(find.text('Unarchive'));
      await t.pumpAndSettle();
      expect(s.archived('film'), isFalse);
      expect(find.text('Movie night'), findsNothing);
    });

    testWidgets('search conversations and messages, open hit, no results', (
      t,
    ) async {
      final s = seeded();
      addTearDown(s.dispose);
      await pumpApp(t, s);
      await t.enterText(find.byType(TextField).first, 'speaker');
      await t.pumpAndSettle();
      expect(find.text('MESSAGES'), findsOneWidget);
      expect(find.textContaining('bring the speaker'), findsOneWidget);
      await t.tap(find.textContaining('bring the speaker'));
      await t.pumpAndSettle();
      expect(s.selectedRoomId, 'friday');
      await t.pageBack();
      await t.pumpAndSettle();

      await t.enterText(find.byType(TextField).first, 'Campus');
      await t.pumpAndSettle();
      expect(find.text('CONVERSATIONS'), findsOneWidget);
      expect(find.text('Campus crew'), findsOneWidget);

      await t.enterText(find.byType(TextField).first, 'zzzz-no-match');
      await t.pumpAndSettle();
      expect(find.text('No results'), findsOneWidget);
      await t.tap(find.byTooltip('Clear search'));
      await t.pumpAndSettle();
      expect(find.text('Friday Adda'), findsOneWidget);
    });

    testWidgets('loading, offline + retry, error + retry states', (t) async {
      final s = seeded();
      addTearDown(s.dispose);
      s.inboxState.setLoading();
      await pumpApp(t, s);
      expect(
        find.bySemanticsLabel(RegExp('Loading conversations')),
        findsOneWidget,
      );
      expect(find.text('Friday Adda'), findsNothing);

      s.inboxState.setOffline();
      await t.pumpAndSettle();
      expect(find.textContaining('Offline (local preview)'), findsOneWidget);
      expect(find.text('Friday Adda'), findsOneWidget); // cached rows
      await t.tap(find.text('Retry'));
      await t.pumpAndSettle();
      expect(s.inboxState.state, InboxLoadState.ready);
      expect(find.textContaining('Offline'), findsNothing);

      s.inboxState.onRetry = () async => throw StateError('synthetic');
      s.inboxState.setOffline();
      await t.pumpAndSettle();
      await t.tap(find.text('Retry'));
      await t.pumpAndSettle();
      expect(s.inboxState.hasError, isTrue);
      expect(find.textContaining('Could not refresh'), findsOneWidget);
      s.inboxState.onRetry = null;
      await t.tap(find.text('Retry'));
      await t.pumpAndSettle();
      expect(s.inboxState.state, InboxLoadState.ready);
    });

    testWidgets('empty states: archived and unread filters', (t) async {
      final s = seeded();
      addTearDown(s.dispose);
      await pumpApp(t, s);
      await t.ensureVisible(find.text('Archived'));
      await t.pumpAndSettle();
      await t.tap(find.text('Archived'));
      await t.pumpAndSettle();
      expect(find.text('No chats here'), findsOneWidget);
      expect(
        find.textContaining('Archived chats will live here'),
        findsOneWidget,
      );
      await t.ensureVisible(find.text('Unread'));
      await t.pumpAndSettle();
      await t.tap(find.text('Unread'));
      await t.pumpAndSettle();
      expect(find.textContaining('all caught up'), findsOneWidget);
      await t.ensureVisible(find.text('Groups'));
      await t.pumpAndSettle();
      await t.tap(find.text('Groups'));
      await t.pumpAndSettle();
      expect(find.text('Friday Adda'), findsOneWidget);
      expect(find.text('Nila'), findsNothing);
      await t.ensureVisible(find.text('Direct'));
      await t.pumpAndSettle();
      await t.tap(find.text('Direct'));
      await t.pumpAndSettle();
      expect(find.text('Friday Adda'), findsNothing);
    });

    testWidgets('scroll and selection preserved across tabs and thread', (
      t,
    ) async {
      // Synthetic many-room inbox so the list actually scrolls.
      final people = [
        {'id': 'rokib', 'name': 'Rokib'},
        for (var i = 0; i < 14; i++) {'id': 'p$i', 'name': 'Person $i'},
      ];
      final rooms = [
        for (var i = 0; i < 14; i++)
          {
            'id': 'p$i-rokib',
            'name': '',
            'members': ['p$i', 'rokib'],
          },
      ];
      final messages = [
        for (var i = 0; i < 14; i++)
          {
            'id': 'm$i',
            'room': 'p$i-rokib',
            'from': 'p$i',
            'text': 'Sample message $i',
            'minutes': 100 - i,
          },
      ];
      final bigSeed = jsonEncode({
        'people': people,
        'rooms': rooms,
        'messages': messages,
      });
      final s = OrbitStore(bigSeed, now: () => now);
      addTearDown(s.dispose);
      await pumpApp(t, s);
      final list = find.byType(CustomScrollView).first;
      await t.drag(list, const Offset(0, -420));
      await t.pumpAndSettle();
      final offsetBefore = t
          .state<ScrollableState>(find.byType(Scrollable).first)
          .position
          .pixels;
      expect(offsetBefore, greaterThan(100));

      // Tab away and back: IndexedStack + PageStorageKey keep offset.
      await t.tap(find.text('Moments'));
      await t.pumpAndSettle();
      await t.tap(find.text('Chats').last);
      await t.pumpAndSettle();
      final offsetAfterTab = t
          .state<ScrollableState>(find.byType(Scrollable).first)
          .position
          .pixels;
      expect(offsetAfterTab, closeTo(offsetBefore, 1));

      // Open a visible conversation, return: offset + selection kept.
      await t.tap(find.text('Person 5'));
      await t.pumpAndSettle();
      expect(s.selectedRoomId, 'p5-rokib');
      await t.pageBack();
      await t.pumpAndSettle();
      expect(s.selectedRoomId, 'p5-rokib');
      final offsetAfterThread = t
          .state<ScrollableState>(find.byType(Scrollable).first)
          .position
          .pixels;
      expect(offsetAfterThread, closeTo(offsetBefore, 1));
    });
  });
}
