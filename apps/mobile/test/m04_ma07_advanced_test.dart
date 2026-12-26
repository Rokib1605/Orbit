import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m03/components/design.dart';
import 'package:orbit/m04/advanced_chat.dart';

void main() {
  final t0 = DateTime(2026, 12, 22, 12);

  setUpAll(() async {
    final flutterRoot = Platform.environment['FLUTTER_ROOT'];
    if (flutterRoot != null) {
      for (final (family, path) in [
        ('Roboto', 'bin/cache/artifacts/material_fonts/Roboto-Regular.ttf'),
        (
          'MaterialIcons',
          'bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf',
        ),
      ]) {
        final file = File('$flutterRoot/$path');
        if (file.existsSync()) {
          final loader = FontLoader(family)
            ..addFont(
              Future.value(ByteData.view(file.readAsBytesSync().buffer)),
            );
          await loader.load();
        }
      }
    }
  });

  group('typing', () {
    test('expiry, multi-typist labels, self excluded', () {
      final tracker = TypingTracker();
      String name(String u) =>
          {'rahim': 'Rahim', 'fatima': 'Fatima', 'karim': 'Karim'}[u] ?? u;
      tracker.setTyping('r1', 'rahim', t0);
      tracker.setTyping('r1', 'me', t0);
      expect(tracker.label('r1', 'me', t0, nameOf: name), 'Rahim is typing…');
      tracker.setTyping('r1', 'fatima', t0);
      expect(
        tracker.label('r1', 'me', t0, nameOf: name),
        'Rahim and Fatima are typing…',
      );
      tracker.setTyping('r1', 'karim', t0);
      expect(
        tracker.label('r1', 'me', t0, nameOf: name),
        '3 people are typing…',
      );
      // After TTL everyone expires.
      expect(
        tracker.label(
          'r1',
          'me',
          t0.add(const Duration(seconds: 7)),
          nameOf: name,
        ),
        isNull,
      );
      // Per-room isolation.
      tracker.setTyping('r2', 'rahim', t0);
      expect(tracker.typingUsers('r1', 'me', t0), isEmpty);
      expect(tracker.typingUsers('r2', 'me', t0), ['rahim']);
    });

    test('sender throttles, clears on empty, privacy toggle stops', () async {
      var now = t0;
      final sent = <String>[];
      final cleared = <String>[];
      final sender = TypingSender(
        onTyping: (r) async => sent.add(r),
        onClear: (r) async => cleared.add(r),
        now: () => now,
      );
      await sender.composerChanged('r1', 'h');
      await sender.composerChanged('r1', 'he');
      expect(sent, ['r1']); // throttled
      now = t0.add(const Duration(seconds: 4));
      await sender.composerChanged('r1', 'hel');
      expect(sent, ['r1', 'r1']);
      await sender.composerChanged('r1', '');
      expect(cleared, ['r1']);
      expect(sender.active, isFalse);
      // Privacy off: nothing is ever sent.
      await sender.setEnabled(false);
      await sender.composerChanged('r1', 'secret');
      expect(sent.length, 2);
      // Disabling mid-typing clears immediately.
      await sender.setEnabled(true);
      await sender.composerChanged('r1', 'hi');
      expect(sender.active, isTrue);
      await sender.setEnabled(false);
      expect(cleared.last, 'r1');
      expect(sender.active, isFalse);
    });
  });

  group('presence privacy', () {
    PresenceInfo info({
      bool visible = true,
      bool online = true,
      LastSeenAudience audience = LastSeenAudience.everyone,
      DateTime? expiresAt,
      DateTime? lastSeen,
    }) => PresenceInfo(
      user: 'rahim',
      visible: visible,
      online: online,
      audience: audience,
      expiresAt: expiresAt,
      // MA92: Online needs bounded freshness evidence; the
      // audience cases below corroborate it at t0.
      lastSeen: lastSeen ?? t0,
    );

    test('hidden presence is never shown', () {
      expect(
        presenceLabel(
          info(visible: false),
          viewer: 'me',
          now: t0,
          viewerIsContact: true,
          blockedEitherWay: false,
        ),
        isNull,
      );
    });

    test('last-seen audiences and block interplay', () {
      String? label(
        LastSeenAudience a, {
        bool contact = false,
        bool blocked = false,
      }) => presenceLabel(
        info(audience: a),
        viewer: 'me',
        now: t0,
        viewerIsContact: contact,
        blockedEitherWay: blocked,
      );
      expect(label(LastSeenAudience.everyone), 'Online');
      expect(label(LastSeenAudience.contacts), isNull);
      expect(label(LastSeenAudience.contacts, contact: true), 'Online');
      expect(label(LastSeenAudience.nobody, contact: true), isNull);
      expect(
        label(LastSeenAudience.everyone, contact: true, blocked: true),
        isNull,
      );
    });

    test('expiry/staleness renders nothing; last seen labels', () {
      expect(
        presenceLabel(
          info(expiresAt: t0.subtract(const Duration(minutes: 1))),
          viewer: 'me',
          now: t0,
          viewerIsContact: true,
          blockedEitherWay: false,
        ),
        isNull,
      );
      expect(
        presenceLabel(
          info(
            online: false,
            lastSeen: t0.subtract(const Duration(minutes: 5)),
          ),
          viewer: 'me',
          now: t0,
          viewerIsContact: true,
          blockedEitherWay: false,
        ),
        'Last seen 5m ago',
      );
    });
  });

  group('pin/archive/mute/mentions', () {
    test('pin limit and ordering', () {
      final prefs = AdvancedChatPrefs(pinLimit: 2);
      expect(prefs.togglePin('a'), PinResult.pinned);
      expect(prefs.togglePin('b'), PinResult.pinned);
      expect(prefs.togglePin('c'), PinResult.limitReached);
      expect(prefs.pinnedRooms, ['a', 'b']);
      expect(prefs.togglePin('a'), PinResult.unpinned);
      expect(prefs.togglePin('c'), PinResult.pinned);
      expect(prefs.pinnedRooms, ['b', 'c']);
    });

    test('archive on new message behaviour option', () {
      final prefs = AdvancedChatPrefs();
      expect(prefs.shouldUnarchiveOnNewMessage('r', archived: true), isTrue);
      prefs.keepArchivedOnNewMessage = true;
      expect(prefs.shouldUnarchiveOnNewMessage('r', archived: true), isFalse);
      expect(prefs.shouldUnarchiveOnNewMessage('r', archived: false), isFalse);
    });

    test('mention detection', () {
      bool m(String text) => AdvancedChatPrefs.mentionsMe(
        text,
        username: 'rokib',
        displayName: 'Rokib H',
      );
      expect(m('hi @rokib look'), isTrue);
      expect(m('@Rokib!'), isTrue);
      expect(m('@rokibuddin is someone else'), isFalse);
      expect(m('hi @Rokib H please'), isTrue);
      expect(m('no mention here'), isFalse);
      expect(m('email rokib@example.com'), isFalse);
    });

    test('notification levels honour mute/archive/mentions', () {
      final prefs = AdvancedChatPrefs();
      bool notify({
        String text = 'hello',
        bool muted = false,
        bool archived = false,
      }) => prefs.shouldNotify(
        room: 'r',
        text: text,
        username: 'rokib',
        displayName: 'Rokib',
        muted: muted,
        archived: archived,
        fromMe: false,
      );
      expect(notify(), isTrue);
      expect(notify(muted: true), isFalse);
      expect(notify(muted: true, text: '@rokib hi'), isFalse);
      expect(notify(archived: true), isFalse);
      expect(notify(archived: true, text: '@rokib hi'), isTrue);
      prefs.setLevel('r', ChatNotificationLevel.mentionsOnly);
      expect(notify(), isFalse);
      expect(notify(text: '@rokib hi'), isTrue);
      prefs.setLevel('r', ChatNotificationLevel.none);
      expect(notify(text: '@rokib hi'), isFalse);
    });
  });

  group('read-receipt privacy', () {
    test('off: private clears, nothing published', () {
      final receipts = ReceiptPrivacy()..setPublicReceipts(false);
      expect(receipts.markRead('r', 10), isNull);
      expect(receipts.privateThrough('r'), 10);
      expect(receipts.publicThrough('r'), 0);
    });

    test('re-enable never publishes past private progress', () {
      final receipts = ReceiptPrivacy();
      expect(receipts.markRead('r', 5), 5);
      receipts.setPublicReceipts(false);
      expect(receipts.markRead('r', 20), isNull);
      receipts.setPublicReceipts(true);
      // Baseline jumped to 20; reading the same point publishes
      // nothing, only new progress publishes.
      expect(receipts.publicThrough('r'), 20);
      expect(receipts.markRead('r', 20), isNull);
      expect(receipts.markRead('r', 21), 21);
    });

    test('per-chat override', () {
      final receipts = ReceiptPrivacy();
      receipts.setForChat('secret', false);
      expect(receipts.effectiveFor('secret'), isFalse);
      expect(receipts.effectiveFor('other'), isTrue);
      expect(receipts.markRead('secret', 3), isNull);
      expect(receipts.markRead('other', 3), 3);
      receipts.setForChat('secret', null);
      expect(receipts.effectiveFor('secret'), isTrue);
      expect(receipts.markRead('secret', 3), isNull); // past, not retro
      expect(receipts.markRead('secret', 4), 4);
    });
  });

  group('saved and Moments', () {
    SavedMomentsController seeded() => SavedMomentsController()..seedDemo(t0);

    test('save/unsave/star CRUD and Moments membership', () async {
      final c = seeded();
      expect(c.saved.length, 3);
      expect(c.moments.map((i) => i.id), containsAll(['demo-1', 'demo-2']));
      await c.setStarred('demo-3', true);
      expect(c.moments.length, 3);
      await c.unsave('demo-1');
      expect(c.isSaved('demo-1'), isFalse);
      expect(c.saved.length, 2);
    });

    test('search and filters by person/room/date', () {
      final c = seeded();
      expect(c.query(search: 'boat').single.id, 'demo-3');
      expect(c.query(person: 'fatima').single.id, 'demo-1');
      expect(c.query(room: 'friday').length, 2);
      expect(c.query(from: t0.subtract(const Duration(days: 2))).length, 2);
      expect(c.query(momentsOnly: true).length, 2);
      expect(c.query(search: 'nothing matches'), isEmpty);
    });

    test('offline queue flushes in order on reconnect', () async {
      final transport = FakeSavedTransport();
      final c = SavedMomentsController(transport: transport)..online = false;
      await c.save(
        SavedItem(
          id: 'x',
          room: 'r',
          roomTitle: 'R',
          sender: 'rahim',
          senderName: 'Rahim',
          text: 'hi',
          time: t0,
        ),
      );
      await c.setStarred('x', true);
      expect(c.pendingOps.length, 2);
      expect(transport.applied, isEmpty);
      c.online = true;
      expect(await c.flush(), 2);
      expect(transport.applied.map((e) => e.op), [
        SavedSyncOp.save,
        SavedSyncOp.star,
      ]);
      expect(c.pendingOps, isEmpty);
    });
  });

  group('multi-device chat-control sync', () {
    test('higher rev wins; read progress monotonic', () {
      final local = ChatControlState(
        pinned: true,
        rev: 2,
        readThrough: 50,
        updatedAt: t0,
        deviceId: 'phone',
      );
      final remote = ChatControlState(
        archived: true,
        rev: 3,
        readThrough: 40,
        updatedAt: t0,
        deviceId: 'tablet',
      );
      final merged = mergeChatControl(local, remote);
      expect(merged.archived, isTrue);
      expect(merged.pinned, isFalse);
      expect(merged.readThrough, 50); // never backwards
    });

    test('equal rev: last-write, device tiebreak converges', () {
      final a = ChatControlState(
        pinned: true,
        rev: 1,
        updatedAt: t0,
        deviceId: 'aaa',
      );
      final b = ChatControlState(
        archived: true,
        rev: 1,
        updatedAt: t0,
        deviceId: 'bbb',
      );
      expect(mergeChatControl(a, b).archived, isTrue);
      expect(mergeChatControl(b, a).archived, isTrue);
    });

    test('other-device change reflected; reconnect reconcile', () {
      var now = t0;
      final sync = ChatControlSync(deviceId: 'phone', now: () => now);
      sync.applyLocal('r', pinned: true);
      expect(sync.stateFor('r').pinned, isTrue);
      // Other device archives with higher rev.
      now = t0.add(const Duration(minutes: 1));
      sync.applyRemote(
        'r',
        ChatControlState(
          archived: true,
          rev: 5,
          updatedAt: now,
          deviceId: 'tablet',
        ),
      );
      expect(sync.stateFor('r').archived, isTrue);
      // Offline local mute, then reconnect against older server.
      sync.online = false;
      sync.applyLocal('r', muteUntil: now.add(const Duration(hours: 1)));
      expect(sync.dirtyRooms, {'r'});
      final pushBack = sync.reconcile({
        'r': ChatControlState(
          archived: true,
          rev: 5,
          updatedAt: now,
          deviceId: 'tablet',
        ),
      });
      expect(sync.dirtyRooms, isEmpty);
      expect(pushBack['r']?.mutedAt(now), isTrue);
      expect(sync.stateFor('r').archived, isTrue);
    });
  });

  group('widgets', () {
    Future<void> pump360(
      WidgetTester tester,
      Widget home, {
      Brightness brightness = Brightness.dark,
    }) async {
      tester.view.physicalSize = const Size(360, 720);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        MaterialApp(theme: orbitTheme(brightness), home: home),
      );
      await tester.pump();
    }

    testWidgets('privacy screen toggles + exact receipt copy', (tester) async {
      final receipts = ReceiptPrivacy();
      await pump360(tester, AdvancedPrivacyScreen(receipts: receipts));
      expect(find.text('Privacy & chat'), findsOneWidget);
      expect(find.textContaining('Off — hidden in preview'), findsOneWidget);
      await tester.scrollUntilVisible(find.text('Read receipts'), 100);
      expect(
        find.textContaining('never publish reads from while it was off'),
        findsOneWidget,
      );
      await tester.tap(find.text('Read receipts'));
      await tester.pump();
      expect(receipts.publicReceipts, isFalse);
    });

    testWidgets('saved & Moments search/filter/jump/remove', (tester) async {
      final c = SavedMomentsController()..seedDemo(t0);
      SavedItem? jumped;
      await pump360(
        tester,
        SavedMomentsScreen(
          controller: c,
          now: t0,
          onJumpToOriginal: (item) => jumped = item,
        ),
      );
      expect(find.textContaining('Chikli Lake'), findsOneWidget);
      await tester.tap(find.widgetWithText(ChoiceChip, 'Moments'));
      await tester.pump();
      expect(find.textContaining('booked the boat'), findsNothing);
      await tester.tap(find.widgetWithText(ChoiceChip, 'Saved'));
      await tester.pump();
      await tester.enterText(find.byType(TextField), 'boat');
      await tester.pump();
      expect(find.textContaining('booked the boat'), findsOneWidget);
      expect(find.textContaining('Chikli Lake'), findsNothing);
      await tester.tap(find.textContaining('booked the boat'));
      await tester.pump();
      expect(jumped?.id, 'demo-3');
    });

    testWidgets('swipe archive + undo; long-press alternative', (tester) async {
      await pump360(tester, const SwipeArchiveDemo());
      expect(find.text('Friday Adda'), findsOneWidget);
      // Long-press menu (accessible alternative, no gesture).
      await tester.longPress(find.text('Rahim'));
      await tester.pumpAndSettle();
      expect(find.text('Archive chat'), findsOneWidget);
      await tester.tap(find.text('Archive chat'));
      await tester.pumpAndSettle();
      expect(find.text('Rahim archived'), findsOneWidget);
      await tester.tap(find.text('Undo'));
      await tester.pumpAndSettle();
      expect(find.textContaining('swipe left to archive'), findsWidgets);
    });

    testWidgets('light theme privacy + saved render', (tester) async {
      final c = SavedMomentsController()..seedDemo(t0);
      await pump360(
        tester,
        SavedMomentsScreen(controller: c, now: t0),
        brightness: Brightness.light,
      );
      expect(find.text('Saved & Moments'), findsOneWidget);
      await pump360(
        tester,
        const AdvancedPrivacyScreen(),
        brightness: Brightness.light,
      );
      expect(find.text('Show my online status'), findsOneWidget);
    });
  });

  for (final name in ['privacy', 'saved', 'swipe']) {
    testWidgets(
      'screenshot ma07 $name',
      (tester) async {
        tester.view.physicalSize = const Size(360, 720);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        final c = SavedMomentsController()..seedDemo(t0);
        await tester.pumpWidget(
          MaterialApp(
            theme: orbitTheme(Brightness.dark),
            home: switch (name) {
              'saved' => SavedMomentsScreen(controller: c, now: t0),
              'swipe' => const SwipeArchiveDemo(),
              _ => const AdvancedPrivacyScreen(),
            },
          ),
        );
        await tester.pump();
        await expectLater(
          find.byType(MaterialApp),
          matchesGoldenFile('goldens/m04_ma07_$name.png'),
        );
      },
      skip: !File('test/goldens/m04_ma07_privacy.png').existsSync(),
    );
  }
}
