// MA17 — inbox/conversation list: indexed projection, privacy
// previews, pagination window, virtualized rendering and measured
// 10/50/100/500-conversation scenarios. Synthetic data only.
import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m03/inbox/inbox.dart';
import 'package:orbit/m04/connected.dart';
import 'package:orbit/m04/connected_panel.dart';
import 'package:orbit/m04/inbox_projection.dart';
import 'package:orbit/m04/inbox_state.dart';
import 'package:orbit/main.dart';
import 'package:orbit/store.dart';

void main() {
  final seed = File('assets/pilot.json').readAsStringSync();
  final now = DateTime(2026, 12, 22, 12, 0);

  /// Synthetic store with [count] direct conversations, one unread
  /// message each, last activity increasing with the index.
  OrbitStore synthetic(int count) {
    final people = [
      {'id': 'rokib', 'name': 'Rokib'},
      for (var i = 0; i < count; i++)
        {'id': 'u$i', 'name': 'Person $i with a fairly long display name'},
    ];
    final rooms = [
      for (var i = 0; i < count; i++)
        {
          'id': 'r$i',
          'name': '',
          'members': ['rokib', 'u$i'],
        },
    ];
    final messages = [
      for (var i = 0; i < count; i++)
        {
          'id': 'm$i',
          'room': 'r$i',
          'from': 'u$i',
          'text': 'Synthetic message $i',
          'time': now
              .subtract(Duration(minutes: count - i))
              .millisecondsSinceEpoch,
        },
    ];
    return OrbitStore(
      seed,
      saved: jsonEncode({
        'people': people,
        'rooms': rooms,
        'messages': messages,
      }),
      savedMeta: jsonEncode({'me': 'rokib', 'read': <String, int>{}}),
      now: () => now,
    );
  }

  setUpAll(() async {
    final root = Platform.environment['FLUTTER_ROOT'];
    if (root != null) {
      for (final (family, path) in [
        ('Roboto', 'bin/cache/artifacts/material_fonts/Roboto-Regular.ttf'),
        (
          'MaterialIcons',
          'bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf',
        ),
      ]) {
        final file = File('$root/$path');
        if (file.existsSync()) {
          await (FontLoader(family)..addFont(
                Future.value(ByteData.sublistView(file.readAsBytesSync())),
              ))
              .load();
        }
      }
    }
  });

  group('performance scenarios (measured)', () {
    for (final count in [10, 50, 100, 500]) {
      test('$count conversations: projection correct + timed', () {
        final s = synthetic(count);
        addTearDown(s.dispose);
        var best = 1 << 62;
        late List<InboxEntry> entries;
        for (var i = 0; i < 5; i++) {
          final sw = Stopwatch()..start();
          entries = buildInboxEntries(s, s.inbox);
          sw.stop();
          if (sw.elapsedMicroseconds < best) best = sw.elapsedMicroseconds;
        }
        // ignore: avoid_print
        print(
          'BENCH ma17_inbox_$count '
          '${(best / 1000).toStringAsFixed(2)}ms',
        );
        expect(entries.length, count);
        // Most recent activity first, unread preserved per row.
        expect(entries.first.id, 'r${count - 1}');
        expect(entries.last.id, 'r0');
        expect(entries.every((e) => e.unread == 1), isTrue);
        expect(s.totalUnread, count);
        // Generous ceiling: guards against O(n*m) regressions
        // without flaking on a loaded CI box.
        expect(best, lessThan(500 * 1000));
      });
    }
  });

  group('projection + privacy', () {
    test('pinned first, then last activity; draft indicator', () {
      final s = synthetic(5);
      addTearDown(s.dispose);
      s.pin('r0');
      s.type('r1', 'unsent draft text');
      final entries = buildInboxEntries(s, s.inbox);
      expect(entries.first.id, 'r0', reason: 'pinned wins over recency');
      expect(entries[1].id, 'r4');
      final draft = entries.firstWhere((e) => e.id == 'r1');
      expect(draft.isDraft, isTrue);
      expect(draft.preview, 'unsent draft text');
    });

    test('previews hidden masks message and draft text, persists', () {
      final s = synthetic(3);
      addTearDown(s.dispose);
      s.type('r2', 'secret draft');
      s.setShowPreviews(false);
      final entries = buildInboxEntries(s, s.inbox);
      expect(entries.every((e) => e.preview == hiddenPreview), isTrue);
      expect(entries.firstWhere((e) => e.id == 'r2').isDraft, isTrue);
      // Persisted in meta and restored on reload.
      final meta = s.encodeMeta();
      expect(jsonDecode(meta)['showPreviews'], isFalse);
      final restored = OrbitStore(
        seed,
        saved: s.encodeHistory(),
        savedMeta: meta,
        now: () => now,
      );
      addTearDown(restored.dispose);
      expect(restored.showPreviews, isFalse);
    });

    test('index stays correct after send/remove/revise', () {
      final s = synthetic(3);
      addTearDown(s.dispose);
      expect(s.send('r0', 'hello from me'), isTrue);
      expect(s.lastMessage('r0')!.text, 'hello from me');
      expect(s.inbox.first.id, 'r0', reason: 'activity bumped');
      final mine = s.lastMessage('r0')!;
      expect(s.revise(mine.id, 'edited hello'), isTrue);
      expect(s.lastMessage('r0')!.text, 'edited hello');
      s.remove(mine.id);
      expect(s.lastMessage('r0')!.text, 'Synthetic message 0');
      expect(s.message(mine.id), isNull);
    });

    test('pager window grows and resets on key change', () {
      final pager = InboxPager(pageSize: 50);
      pager.syncKey('a');
      expect(pager.window(List.generate(500, (i) => i)).length, 50);
      expect(pager.hasMore(500), isTrue);
      expect(pager.grow(500), isTrue);
      expect(pager.visible, 100);
      pager.syncKey('b');
      expect(pager.visible, 50);
      expect(pager.grow(30), isFalse);
    });
  });

  group('widget', () {
    Future<void> pumpApp(WidgetTester t, OrbitStore s) async {
      t.view.physicalSize = const Size(360, 720);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      await t.pumpWidget(
        MediaQuery(data: MediaQueryData.fromView(t.view), child: preview(s)),
      );
      await t.pumpAndSettle();
    }

    testWidgets('500 conversations: only visible rows built', (t) async {
      final s = synthetic(500);
      addTearDown(s.dispose);
      await pumpApp(t, s);
      final built = find.byType(InboxRow).evaluate().length;
      // ignore: avoid_print
      print('BENCH ma17_rows_built_500 $built');
      expect(built, greaterThan(0));
      expect(built, lessThan(40));
      // Most recent conversation is at the top.
      expect(find.textContaining('Person 499'), findsWidgets);
      // Scrolling reveals older conversations (pagination grows).
      await t.fling(
        find.byType(CustomScrollView),
        const Offset(0, -3000),
        4000,
      );
      await t.pumpAndSettle();
      expect(find.byType(InboxRow).evaluate().length, lessThan(40));
    });

    testWidgets('unread clears after opening and returning', (t) async {
      final s = synthetic(3);
      addTearDown(s.dispose);
      await pumpApp(t, s);
      expect(s.unread('r2'), 1);
      await t.tap(find.textContaining('Person 2').first);
      await t.pumpAndSettle();
      expect(s.unread('r2'), 0);
      await t.pageBack();
      await t.pumpAndSettle();
      expect(s.unread('r2'), 0);
      expect(s.totalUnread, 2);
    });

    testWidgets('hidden previews: no message text in list or search', (
      t,
    ) async {
      final s = synthetic(3);
      addTearDown(s.dispose);
      s.setShowPreviews(false);
      await pumpApp(t, s);
      expect(find.text(hiddenPreview), findsWidgets);
      expect(find.textContaining('Synthetic message'), findsNothing);
      await t.enterText(find.byType(TextField).first, 'Synthetic');
      await t.pumpAndSettle();
      expect(find.textContaining('Synthetic message'), findsNothing);
    });

    testWidgets('long title truncates without overflow', (t) async {
      await t.pumpWidget(
        const MaterialApp(
          home: Scaffold(
            body: InboxRow(
              avatar: CircleAvatar(child: Text('P')),
              data: InboxRowData(
                title:
                    'An extremely long conversation title that must '
                    'truncate instead of breaking the row layout at '
                    'narrow widths',
                preview: 'preview',
                timeLabel: 'now',
                unread: 3,
              ),
              onTap: _noop,
            ),
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
    });

    testWidgets('connected panel caps rows, archived section, draft', (
      t,
    ) async {
      Map<String, dynamic> roomJson(int i) => {
        'room': 'cr$i',
        'kind': 'direct',
        'owner': 'me',
        'rev': 1,
        'seq': 1,
        'floor': 0,
        'members': ['me', 'peer'],
        'unread': 1,
        'pinned': i == 0,
        'archived': i == 1,
        'muteUntil': null,
        'lastMessage': {
          'id': 'cm$i',
          'seq': 1,
          'sender': 'peer',
          'envelope': base64Url
              .encode(utf8.encode('hello $i'))
              .replaceAll('=', ''),
          'at': '2026-12-22T11:00:00.000Z',
        },
      };
      // MA44: inbox pages are bounded by the requested limit
      // (1..50); load 120 rooms as 50/50/20 cursor pages.
      final controller = MultiRoomController(
        accountId: 'me',
        rpc: (op, data) async {
          final limit = data['limit'] as int;
          final offset = int.tryParse(data['cursor'] as String? ?? '') ?? 0;
          final end = (offset + limit).clamp(0, 120);
          return {
            'rooms': [for (var i = offset; i < end; i++) roomJson(i)],
            'nextCursor': end < 120 ? '$end' : null,
          };
        },
      );
      addTearDown(controller.dispose);
      await controller.loadInbox(limit: 50, refresh: true);
      await controller.loadInbox(limit: 50);
      await controller.loadInbox(limit: 50);
      expect(controller.rooms.length, 120);
      controller.setDraft('cr2', 'connected draft');
      await t.pumpWidget(
        MaterialApp(
          home: Scaffold(
            body: SingleChildScrollView(
              child: ConnectedInboxPanel(
                controller: controller,
                inboxState: InboxController(),
              ),
            ),
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('PINNED'), findsOneWidget);
      expect(find.text('ARCHIVED'), findsOneWidget);
      expect(find.textContaining('Draft'), findsWidgets);
      expect(find.textContaining('connected draft'), findsNothing);
      expect(find.textContaining('Show more rooms'), findsOneWidget);
    });

    testWidgets(
      'screenshot: inbox with previews hidden',
      (t) async {
        final s = synthetic(8);
        addTearDown(s.dispose);
        s.setShowPreviews(false);
        s.type('r7', 'hidden draft text');
        await pumpApp(t, s);
        await expectLater(
          find.byType(MaterialApp),
          matchesGoldenFile('goldens/ma17_inbox_hidden.png'),
        );
      },
      skip: !File('test/goldens/ma17_inbox_hidden.png').existsSync(),
    );
  });
}

void _noop() {}
