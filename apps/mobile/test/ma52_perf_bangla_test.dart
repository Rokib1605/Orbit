// MA52 — perf/Bangla remainders. Headless VM only: no
// FPS/device claims. Synthetic data only. English defaults
// asserted byte-identical where a Bangla variant was added.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/call_screen.dart';
import 'package:orbit/chrome_l10n.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/core/performance.dart';
import 'package:orbit/m03/onboarding/onboarding.dart';
import 'package:orbit/main.dart';
import 'package:orbit/network_lab.dart' show NetworkRoom;
import 'package:orbit/network_ui.dart';
import 'package:orbit/store.dart' hide Json;
import 'package:orbit_network_contract/client.dart';

String get _seed => File('assets/pilot.json').readAsStringSync();

AppearancePrefs _bnPrefs() => AppearancePrefs()
  ..language = 'বাংলা'
  ..reducedMotion = true;

Widget _bnScope(Widget child) => MaterialApp(
  home: AddaStringsScope(language: AppLanguage.bangla, child: child),
);

void main() {
  group('MA52 perf: startup guarded loads', () {
    test('value, null value and failure are distinguishable', () async {
      expect(await guardedLoad(Future.value(3)), (3, false));
      expect(await guardedLoad(Future<String?>.value(null)), (null, false));
      expect(await guardedLoad(Future<String>.error(StateError('synthetic'))), (
        null,
        true,
      ));
    });

    test('independent loads run concurrently, not sequentially', () async {
      final a = Completer<String>();
      final b = Completer<String>();
      final fa = guardedLoad(a.future);
      final fb = guardedLoad(b.future);
      var aDone = false;
      unawaited(fa.then((_) => aDone = true));
      // Completing the second load first must not block on the
      // first (the old startup awaited each in turn).
      b.complete('b');
      expect(await fb, ('b', false));
      expect(aDone, isFalse);
      a.complete('a');
      expect(await fa, ('a', false));
    });
  });

  group('MA52 perf: poll throttles', () {
    test('defaults are the throttled intervals', () {
      final ui = NetworkUiController();
      addTearDown(ui.dispose);
      expect(ui.pollInterval, roomStatePollInterval);
      expect(roomStatePollInterval, const Duration(seconds: 4));
      expect(callStatePollInterval, const Duration(seconds: 3));
    });

    test('unchanged room-state poll does not notify', () async {
      final results = <String, Object?>{
        'room_state': {
          'typing': ['nila'],
          'online': ['nila'],
        },
      };
      Future<Json> transport(String access, Json request) async => {
        'version': 1,
        'result': results[request['op']] ?? <String, dynamic>{},
      };

      final ui = NetworkUiController(
        client: NetworkClient('synthetic', transport),
        room: 'r1',
        me: 'me',
        names: const {'nila': 'Nila'},
      );
      addTearDown(ui.dispose);
      var notifies = 0;
      ui.addListener(() => notifies++);
      await ui.refreshRoomState();
      expect(notifies, 1);
      expect(ui.typingLabel, 'Nila is typing…');
      await ui.refreshRoomState();
      await ui.refreshRoomState();
      expect(notifies, 1, reason: 'unchanged polls must not rebuild');
      results['room_state'] = {
        'typing': <String>[],
        'online': ['nila'],
      };
      await ui.refreshRoomState();
      expect(notifies, 2);
      expect(ui.typingLabel, isNull);
    });
  });

  group('MA52 perf: totalUnread cache + draft typing', () {
    test('mute expiry is not masked by the cache', () {
      var now = DateTime(2026, 12, 26, 12);
      final s = OrbitStore(
        _seed,
        saved: jsonEncode({
          'people': [
            {'id': 'rokib', 'name': 'Rokib'},
            {'id': 'nila', 'name': 'Nila'},
            {'id': 'arif', 'name': 'Arif'},
          ],
          'rooms': [
            {
              'id': 'r1',
              'name': '',
              'members': ['rokib', 'nila'],
            },
            {
              'id': 'r2',
              'name': '',
              'members': ['rokib', 'arif'],
            },
          ],
          'messages': [
            for (var i = 0; i < 3; i++)
              {
                'id': 'a$i',
                'room': 'r1',
                'from': 'nila',
                'text': 'Synthetic $i',
                'time': now.millisecondsSinceEpoch - i,
              },
            {
              'id': 'b0',
              'room': 'r2',
              'from': 'arif',
              'text': 'Synthetic',
              'time': now.millisecondsSinceEpoch,
            },
          ],
        }),
        savedMeta: jsonEncode({'me': 'rokib', 'read': <String, int>{}}),
        now: () => now,
      );
      final room = s.visibleRooms.firstWhere((r) => s.unread(r.id) > 0);
      final before = s.totalUnread;
      expect(before, greaterThan(0));
      expect(s.totalUnread, before); // cached read, same value
      s.muteFor(room.id, const Duration(hours: 1));
      final mutedTotal = s.totalUnread;
      expect(mutedTotal, before - s.unread(room.id));
      // No mutation, only the clock passes the mute expiry:
      // the cached value must not be served past it.
      now = now.add(const Duration(hours: 2));
      expect(s.totalUnread, before);
      final roomUnread = s.unread(room.id);
      s.mark(room.id);
      expect(s.totalUnread, before - roomUnread);
      s.shedDerivedCaches();
      expect(s.totalUnread, greaterThanOrEqualTo(0));
    });

    test('cached totalUnread reads are far cheaper (VM)', () {
      final now = DateTime(2026, 12, 26, 12);
      final s = OrbitStore(
        _seed,
        saved: jsonEncode({
          'people': [
            {'id': 'rokib', 'name': 'Rokib'},
            for (var i = 0; i < 50; i++) {'id': 'u$i', 'name': 'Person $i'},
          ],
          'rooms': [
            for (var i = 0; i < 50; i++)
              {
                'id': 'r$i',
                'name': '',
                'members': ['rokib', 'u$i'],
              },
          ],
          'messages': [
            for (var i = 0; i < 50; i++)
              for (var j = 0; j < 200; j++)
                {
                  'id': 'm$i-$j',
                  'room': 'r$i',
                  'from': 'u$i',
                  'text': 'Synthetic $j',
                  'time': now.millisecondsSinceEpoch - j,
                },
          ],
        }),
        savedMeta: jsonEncode({'me': 'rokib', 'read': <String, int>{}}),
        now: () => now,
      );
      double timeUsPerOp(void Function() body, int n) {
        final sw = Stopwatch()..start();
        for (var i = 0; i < n; i++) {
          body();
        }
        return sw.elapsedMicroseconds / n;
      }

      // MA115: median of 5 interleaved runs (alternating
      // order; warm 10x iterations, per-op). Threshold
      // unchanged: warm must still be >5x cheaper.
      void coldBody() {
        s.shedDerivedCaches();
        s.totalUnread;
      }

      expect(s.totalUnread, 50 * 200); // warm-up + value
      final coldSamples = <double>[];
      final warmSamples = <double>[];
      for (var run = 0; run < 5; run++) {
        if (run.isEven) {
          coldSamples.add(timeUsPerOp(coldBody, 20));
          s.totalUnread;
          warmSamples.add(timeUsPerOp(() => s.totalUnread, 200));
        } else {
          s.totalUnread;
          warmSamples.add(timeUsPerOp(() => s.totalUnread, 200));
          coldSamples.add(timeUsPerOp(coldBody, 20));
        }
      }
      expect(s.totalUnread, 50 * 200);
      final cold = medianValue(coldSamples);
      final warm = medianValue(warmSamples);
      // ignore: avoid_print
      print(
        'MA52 totalUnread 50x200: cold/op median=${cold}us '
        'warm/op median=${warm}us '
        '(cold=$coldSamples warm=$warmSamples)',
      );
      expect(warm * 5, lessThan(cold)); // generous bound, unchanged
    });

    test('draft typing never notifies; repeats are no-ops', () async {
      final saved = <String, String>{};
      final s = OrbitStore(
        _seed,
        save: (key, v) async => saved[key] = v,
        now: () => DateTime(2026, 12, 26, 12),
      );
      final room = s.visibleRooms.first.id;
      var notifies = 0;
      s.addListener(() => notifies++);
      s.type(room, 'h');
      final pending = s.pendingClientId(room);
      expect(pending, isNotNull);
      s.type(room, 'he');
      s.type(room, 'he'); // unchanged repeat
      s.type(room, 'hello');
      expect(notifies, 0);
      expect(s.draft(room), 'hello');
      expect(s.pendingClientId(room), pending);
      // Debounced flush still persists the draft.
      await Future<void>.delayed(const Duration(milliseconds: 300));
      expect(saved[OrbitStore.metaKey], contains('hello'));
      s.type(room, '');
      expect(s.draft(room), '');
      expect(s.pendingClientId(room), isNull);
      expect(notifies, 0);
    });
  });

  group('MA52 Bangla formatters', () {
    test('formatWhen English unchanged, Bangla digits/month/ampm', () {
      final d = DateTime(2026, 12, 26, 16, 5);
      expect(formatWhen(d), '26 Dec 2026, 4:05 PM');
      expect(formatWhen(d, bangla: true), '২৬ ডিসে ২০২৬, ৪:০৫ অপরাহ্ণ');
      final morning = DateTime(2026, 1, 2, 9, 0);
      expect(formatWhen(morning), '2 Jan 2026, 9:00 AM');
      expect(formatWhen(morning, bangla: true), '২ জানু ২০২৬, ৯:০০ পূর্বাহ্ণ');
    });

    test('bnClockLabel converts digits and AM/PM only', () {
      expect(bnClockLabel('4:05 PM'), '৪:০৫ অপরাহ্ণ');
      expect(bnClockLabel('12:00 AM'), '১২:০০ পূর্বাহ্ণ');
      expect(bnClockLabel('no clock'), 'no clock');
    });

    test('typing label and error copy localize, English unchanged', () {
      final ui = NetworkUiController(
        me: 'me',
        names: const {'nila': 'Nila', 'a': 'A', 'b': 'B'},
      );
      addTearDown(ui.dispose);
      ui.debugSetRoomState(typing: ['nila']);
      expect(ui.typingLabel, 'Nila is typing…');
      ui.configure(bangla: true);
      expect(ui.typingLabel, 'Nila লিখছেন…');
      ui.debugSetRoomState(typing: ['a', 'b']);
      expect(ui.typingLabel, '২ জন লিখছেন…');
      expect(
        NetworkUiController.messageForCode('busy'),
        'Busy right now. Please try again in a moment.',
      );
      expect(
        NetworkUiController.messageForCode('busy', bangla: true),
        contains('ব্যস্ত'),
      );
      // MA62: unknown codes generic, never raw code disclosure.
      expect(
        NetworkUiController.messageForCode('weird', bangla: true),
        isNot(contains('weird')),
      );
    });
  });

  testWidgets('bubble timeOf: bn digits, English unchanged', (t) async {
    final m = Message('m', 'r', 'u', 'hi', DateTime(2026, 12, 26, 16, 5));
    String? en, bn;
    await t.pumpWidget(
      MaterialApp(
        home: Builder(
          builder: (c) {
            en = timeOf(c, m);
            return const SizedBox.shrink();
          },
        ),
      ),
    );
    await t.pumpWidget(
      _bnScope(
        Builder(
          builder: (c) {
            bn = timeOf(c, m);
            return const SizedBox.shrink();
          },
        ),
      ),
    );
    expect(en, contains('4:05'));
    expect(bn, '৪:০৫ অপরাহ্ণ');
  });

  testWidgets('bn thread chrome: header, tooltips, typing, bubble time', (
    t,
  ) async {
    t.view.physicalSize = const Size(720, 1440);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    final store = OrbitStore(_seed, now: () => DateTime(2026, 12, 18, 16));
    store.networkUi.debugSetRoomState(online: ['nila'], typing: ['nila']);
    await t.pumpWidget(previewWithPrefs(store, _bnPrefs()));
    await t.pumpAndSettle();
    await t.tap(find.text('Nila').first);
    await t.pumpAndSettle();
    expect(t.takeException(), isNull);
    expect(find.byTooltip('এই চ্যাটে খুঁজুন'), findsOneWidget);
    expect(find.byTooltip('চ্যাট সেটিংস'), findsOneWidget);
    expect(find.byTooltip('Search this chat'), findsNothing);
    expect(find.text('Nila লিখছেন…'), findsWidgets);
    // Bubble clock labels carry Bengali digits + am/pm word.
    expect(find.textContaining(RegExp(r'[০-৯]+:[০-৯][০-৯]')), findsWidgets);
  });

  testWidgets('bn network lab chrome; English without scope', (t) async {
    await t.pumpWidget(_bnScope(const NetworkRoom(chat: null)));
    await t.pump();
    expect(t.takeException(), isNull);
    expect(find.text('আড্ডা · নেটওয়ার্ক ল্যাব'), findsOneWidget);
    expect(find.text('পরীক্ষার সেশন প্রয়োজন'), findsOneWidget);
    await t.pumpWidget(const MaterialApp(home: NetworkRoom(chat: null)));
    await t.pump();
    expect(find.text('Adda · Network lab'), findsOneWidget);
    expect(find.text('Test session required'), findsOneWidget);
  });

  testWidgets('bn call screen chrome; English unchanged', (t) async {
    final ui = NetworkUiController();
    addTearDown(ui.dispose);
    await t.pumpWidget(
      _bnScope(
        IncomingCallScreen(controller: ui, callerName: 'Nila', synthetic: true),
      ),
    );
    await t.pump();
    expect(t.takeException(), isNull);
    expect(find.text('আগত কল (কৃত্রিম ডেমো)'), findsOneWidget);
    expect(find.text('গ্রহণ করুন'), findsOneWidget);
    expect(find.textContaining('শুধু সিগন্যালিং'), findsOneWidget);
    await t.pumpWidget(
      MaterialApp(
        home: IncomingCallScreen(
          controller: ui,
          callerName: 'Nila',
          synthetic: true,
        ),
      ),
    );
    await t.pump();
    expect(find.text('Incoming call (synthetic demo)'), findsOneWidget);
    expect(find.text('Accept'), findsOneWidget);
    expect(find.textContaining('Signalling only'), findsOneWidget);
  });

  testWidgets('bn schedule picker chrome', (t) async {
    await t.pumpWidget(
      _bnScope(
        Builder(
          builder: (c) => Scaffold(
            body: TextButton(
              onPressed: () => showSchedulePicker(c),
              child: const Text('open'),
            ),
          ),
        ),
      ),
    );
    await t.tap(find.text('open'));
    await t.pump(const Duration(milliseconds: 400));
    expect(t.takeException(), isNull);
    expect(find.text('বার্তা নির্ধারণ করুন (পরীক্ষামূলক)'), findsOneWidget);
    expect(find.text('১ ঘণ্টা পর'), findsOneWidget);
    expect(find.textContaining('base64'), findsWidgets);
  });
}
