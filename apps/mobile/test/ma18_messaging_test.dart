// MA18 direct/group messaging: lifecycle honesty, edit/delete/
// forward, pagination window, search/jump, group permissions.
// Fictional sample data only.
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m04/message_lifecycle.dart';
import 'package:orbit/main.dart';
import 'package:orbit/store.dart';

void main() {
  final seed = File('assets/pilot.json').readAsStringSync();
  final now = DateTime(2026, 12, 22, 14, 0);

  OrbitStore synthetic(int count) {
    final data = jsonEncode({
      'people': [
        {'id': 'rokib', 'name': 'Rokib'},
        {'id': 'nila', 'name': 'Nila'},
        {'id': 'arif', 'name': 'Arif'},
      ],
      'rooms': [
        {
          'id': 'nila-rokib',
          'name': '',
          'members': ['nila', 'rokib'],
        },
        {
          'id': 'arif-rokib',
          'name': '',
          'members': ['arif', 'rokib'],
        },
      ],
      'messages': [
        for (var i = 0; i < count; i++)
          {
            'id': 'm${100 + i}',
            'room': 'nila-rokib',
            'from': i.isEven ? 'nila' : 'rokib',
            'text': i == 3 ? 'needle in history' : 'message $i',
            'time': now
                .subtract(Duration(minutes: count - i))
                .millisecondsSinceEpoch,
          },
      ],
    });
    return OrbitStore(data, now: () => now);
  }

  group('lifecycle', () {
    test('optimistic states never read delivered/read', () {
      expect(
        lifecycleFor(connected: true, delivery: 'Queued', queued: true),
        MessageLifecycle.queued,
      );
      expect(
        lifecycleFor(connected: true, sending: true),
        MessageLifecycle.sending,
      );
      // Server-accepted projection: Sent, explicitly not delivered.
      final accepted = lifecycleFor(connected: true, delivery: 'Sent');
      expect(accepted, MessageLifecycle.accepted);
      expect(lifecycleLabel(accepted), 'Sent');
      expect(lifecycleSemantics(accepted), contains('Not yet'));
      expect(
        lifecycleFor(connected: false, delivery: 'Sent'),
        MessageLifecycle.localPreview,
      );
      expect(
        lifecycleFor(connected: true, delivery: 'Review required'),
        MessageLifecycle.failed,
      );
      expect(
        lifecycleFor(connected: true, deleted: true),
        MessageLifecycle.deleted,
      );
      expect(
        lifecycleFor(connected: true, publicReadCount: 2),
        MessageLifecycle.read,
      );
      expect(
        lifecycleLabel(MessageLifecycle.read, publicReadCount: 2),
        'Read by 2',
      );
    });

    test('transitions: no queued→delivered, deleted terminal', () {
      expect(
        canTransition(MessageLifecycle.draft, MessageLifecycle.queued),
        isTrue,
      );
      expect(
        canTransition(MessageLifecycle.queued, MessageLifecycle.delivered),
        isFalse,
      );
      expect(
        canTransition(MessageLifecycle.sending, MessageLifecycle.read),
        isFalse,
      );
      expect(
        canTransition(MessageLifecycle.accepted, MessageLifecycle.read),
        isTrue,
      );
      expect(
        canTransition(MessageLifecycle.failed, MessageLifecycle.queued),
        isTrue,
      );
      expect(
        canTransition(MessageLifecycle.deleted, MessageLifecycle.queued),
        isFalse,
      );
    });
  });

  group('window + search', () {
    test('pager grows and ensureVisible expands for jump', () {
      final w = ThreadWindow(pageSize: 50);
      expect(w.visibleCount(120), 50);
      expect(w.hasOlder(120), isTrue);
      expect(w.loadOlder(120), isTrue);
      expect(w.visibleCount(120), 100);
      expect(w.ensureVisible(115), isTrue);
      expect(w.visibleCount(120), 116);
      expect(w.loadOlder(116), isFalse);
    });

    test('search newest first, case-insensitive', () {
      final s = synthetic(10);
      final hits = searchMessages(s.messages('nila-rokib'), 'MESSAGE 1');
      expect(hits.map((m) => m.text), ['message 1']);
      expect(searchMessages(s.messages('nila-rokib'), '  '), isEmpty);
    });
  });

  group('group permissions', () {
    test('owner vs member reflection', () {
      const owner = GroupPermissions(isOwner: true, isMember: true);
      const member = GroupPermissions(isOwner: false, isMember: true);
      expect(owner.canRemoveOthers, isTrue);
      expect(member.canRemoveOthers, isFalse);
      expect(member.canLeave, isTrue);
      expect(owner.canLeave, isFalse);
      expect(member.canRemove('me', 'me', 'boss'), isTrue);
      expect(member.canRemove('boss', 'me', 'boss'), isFalse);
      expect(groupAuthzMessage('roster_changed'), contains('changed'));
      expect(groupAuthzMessage('unavailable'), contains('permission'));
    });
  });

  group('store actions', () {
    test('delete-for-me hides only mine, message still exists', () {
      final s = synthetic(5);
      final target = s.messages('nila-rokib')[1];
      s.deleteForMe(target.id);
      expect(s.messages('nila-rokib').any((m) => m.id == target.id), isFalse);
      expect(s.message(target.id), isNotNull);
      expect(s.hiddenForMe(target.id), isTrue);
    });

    test('edit + delete-for-everyone local', () {
      final s = OrbitStore(seed, now: () => now);
      final room = s.inbox.first;
      expect(s.send(room.id, 'hello ma18'), isTrue);
      final mine = s.messages(room.id).last;
      expect(s.revise(mine.id, 'hello edited'), isTrue);
      expect(s.message(mine.id)!.text, 'hello edited');
      expect(s.message(mine.id)!.edited, isTrue);
      s.remove(mine.id);
      expect(s.message(mine.id), isNull);
    });
  });

  testWidgets('thread: load older, search jump, forward, delete-for-me', (
    t,
  ) async {
    final s = synthetic(60);
    t.view.physicalSize = const Size(720, 1440);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    await t.pumpWidget(preview(s));
    await t.pumpAndSettle();
    await t.tap(find.text('Nila').first);
    await t.pumpAndSettle();
    expect(find.text('message 59'), findsOneWidget);
    expect(find.text('message 0'), findsNothing);

    // Search jumps to an old message outside the first window.
    await t.tap(find.byTooltip('Search this chat'));
    await t.pumpAndSettle();
    await t.enterText(find.byType(TextField).last, 'needle');
    await t.pumpAndSettle();
    await t.tap(find.text('needle in history'));
    await t.pumpAndSettle();
    // Window expanded past the match (index-from-newest 56);
    // dragging toward older messages reaches the load-older row.
    for (var i = 0; i < 12; i++) {
      await t.fling(find.byType(ListView), const Offset(0, 800), 2000);
      await t.pumpAndSettle();
      if (find.textContaining('Load older messages').evaluate().isNotEmpty) {
        break;
      }
    }
    expect(find.textContaining('Load older messages'), findsOneWidget);
    await t.tap(find.textContaining('Load older messages'));
    await t.pumpAndSettle();
    // Back to latest for the action-sheet checks.
    await t.tap(find.textContaining('Latest').first);
    await t.pumpAndSettle();

    // Long-press newest message: forward + delete-for-me present.
    await t.longPress(find.text('message 59'));
    await t.pumpAndSettle();
    expect(find.text('Forward…'), findsOneWidget);
    expect(find.text('Delete for me'), findsOneWidget);
    await t.tap(find.text('Forward…'));
    await t.pumpAndSettle();
    await t.tap(find.text('Arif').last);
    await t.pumpAndSettle();
    expect(
      s.messages('arif-rokib').any((m) => m.text.contains('message 59')),
      isTrue,
    );

    await t.longPress(find.text('message 59'));
    await t.pumpAndSettle();
    await t.tap(find.text('Delete for me'));
    await t.pumpAndSettle();
    expect(find.text('message 59'), findsNothing);
  });

  testWidgets(
    'screenshot: thread with search action',
    (t) async {
      final s = synthetic(12);
      t.view.physicalSize = const Size(720, 1440);
      t.view.devicePixelRatio = 2;
      addTearDown(t.view.reset);
      await t.pumpWidget(preview(s));
      await t.pumpAndSettle();
      await t.tap(find.text('Nila').first);
      await t.pumpAndSettle();
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('goldens/ma18_thread.png'),
      );
    },
    skip: !File('test/goldens/ma18_thread.png').existsSync(),
  );
}
