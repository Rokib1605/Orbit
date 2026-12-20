// Alpha 1 M01 reliability tests.
//
// The first three tests are the previously skipped QA defects
// (qa/android/BUG_REPORT.md QA-BUG-01/02/03), now unskipped and
// modelled per docs/ALPHA1.md: a retry reuses one clientId, two
// deliberate sends use distinct clientIds.
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/main.dart';
import 'package:orbit/store.dart';

final seed = File('assets/pilot.json').readAsStringSync();
DateTime fixedClock() => DateTime(2026, 12, 18, 16, 0);

OrbitStore store({
  String? saved,
  String? savedMeta,
  Save? save,
  bool dispose = true,
}) {
  final s = OrbitStore(
    seed,
    saved: saved,
    savedMeta: savedMeta,
    save: save,
    now: fixedClock,
  );
  // Widget tests: Riverpod's ChangeNotifierProvider disposes the store.
  if (dispose) addTearDown(s.dispose);
  return s;
}

String mutateSaved(void Function(Map<String, dynamic>) edit) {
  final s = store();
  s.send('friday', 'kept history');
  final data = jsonDecode(s.encode()) as Map<String, dynamic>;
  edit(data);
  return jsonEncode(data);
}

void main() {
  group('QA-BUG-01 duplicate prevention (clientId contract)', () {
    test('retry with one clientId creates one message', () {
      final s = store();
      final id = s.newClientId();
      expect(id, matches(RegExp(r'^[0-9a-f]{32}$')));
      expect(s.send('friday', 'hello', clientId: id), isTrue);
      expect(s.send('friday', 'hello', clientId: id), isTrue);
      expect(s.messages('friday').where((m) => m.text == 'hello').length, 1);
    });

    test('deliberate identical text with distinct clientIds sends twice', () {
      final s = store();
      expect(s.send('friday', 'same', clientId: s.newClientId()), isTrue);
      expect(s.send('friday', 'same', clientId: s.newClientId()), isTrue);
      expect(s.messages('friday').where((m) => m.text == 'same').length, 2);
    });

    test('reusing a clientId with changed content fails (id_conflict)', () {
      final s = store();
      final id = s.newClientId();
      expect(s.send('friday', 'original', clientId: id), isTrue);
      expect(s.send('friday', 'changed', clientId: id), isFalse);
      expect(s.send('campus', 'original', clientId: id), isFalse);
    });

    test('pending clientId is stable across restart; retry dedupes', () async {
      final saved = <String, String>{};
      Future<void> save(String key, String value) async => saved[key] = value;
      final s1 = store(save: save);
      s1.type('friday', 'draft before restart');
      final pending = s1.pendingClientId('friday');
      expect(pending, isNotNull);
      s1.flush();
      await Future<void>.delayed(Duration.zero);

      // Restart from persisted history + meta.
      final s2 = store(
        saved: saved[OrbitStore.historyKey],
        savedMeta: saved[OrbitStore.metaKey],
        save: save,
      );
      expect(s2.draft('friday'), 'draft before restart');
      expect(s2.pendingClientId('friday'), pending);
      // Send after restart uses the same id; a retry still dedupes.
      expect(s2.send('friday', 'draft before restart'), isTrue);
      expect(
        s2.send('friday', 'draft before restart', clientId: pending),
        isTrue,
      );
      expect(
        s2
            .messages('friday')
            .where((m) => m.text == 'draft before restart')
            .length,
        1,
      );
    });
  });

  group('QA-BUG-02 corrupt direct conversation', () {
    test('solo direct room is dropped, valid history preserved', () {
      final saved = mutateSaved((data) {
        (data['rooms'] as List).add({
          'id': 'solo',
          'name': '',
          'members': ['rokib'],
        });
        (data['messages'] as List).add({
          'id': 'junk',
          'room': 'ghost',
          'from': 'rokib',
          'text': 'boo',
          'time': 0,
        });
      });
      final s = store(saved: saved);
      expect(s.recovered, isTrue);
      expect(s.room('solo'), isNull);
      expect(s.inbox, isNotEmpty); // no crash rendering inbox
      expect(s.messages('friday').any((m) => m.text == 'kept history'), isTrue);
    });

    test('undecodable storage falls back to fixture, no crash loop', () {
      final s = store(saved: '{not json');
      expect(s.failed, isTrue);
      expect(s.inbox, isNotEmpty);
    });
  });

  group('QA-BUG-03 unread counters', () {
    test('negative and oversized read counts are clamped', () {
      final saved = mutateSaved((data) {
        data['read'] = {'rokib:friday': -3, 'rokib:campus': 9999};
      });
      final s = store(saved: saved);
      expect(s.unread('friday'), greaterThanOrEqualTo(0));
      expect(s.unread('campus'), 0);
    });

    test('first launch: sample history has no unread badges', () {
      final s = store();
      for (final r in s.inbox) {
        expect(s.unread(r.id), 0, reason: r.id);
      }
      s.switchTo('nila');
      for (final r in s.inbox) {
        expect(s.unread(r.id), 0, reason: 'nila ${r.id}');
      }
    });
  });

  group('split persistence', () {
    test('draft typing writes meta only, never the history document', () async {
      final writes = <String, int>{};
      final sizes = <String, int>{};
      Future<void> save(String key, String value) async {
        writes[key] = (writes[key] ?? 0) + 1;
        sizes[key] = value.length;
      }

      final s = store(save: save);
      s.send('friday', 'history change');
      s.flush();
      await Future<void>.delayed(Duration.zero);
      expect(writes[OrbitStore.historyKey], 1);

      s.type('friday', 'typing a draft');
      s.flush();
      await Future<void>.delayed(Duration.zero);
      // History not rewritten for a draft; meta stays small.
      expect(writes[OrbitStore.historyKey], 1);
      expect(writes[OrbitStore.metaKey], greaterThanOrEqualTo(2));
      expect(sizes[OrbitStore.metaKey]!, lessThan(4000));
    });

    test('search matches sender names and older text', () {
      final s = store();
      s.setSearch('speaker');
      expect(s.inbox.map((r) => r.id), contains('friday'));
      s.setSearch('nila');
      expect(s.inbox.map((r) => r.id), contains('friday'));
    });
  });

  group('performance (headless host, not device)', () {
    for (final count in [1000, 10000]) {
      test('$count messages: load, inbox, search, meta vs history size', () {
        final base = store();
        final data = jsonDecode(base.encode()) as Map<String, dynamic>;
        data['messages'] = [
          for (var i = 0; i < count; i++)
            {
              'id': 'm$i',
              'room': 'friday',
              'from': 'nila',
              'text': 'Sample message $i চলো',
              'time': 1700000000000 + i * 60000,
              'clientId': i.toRadixString(16).padLeft(32, '0'),
            },
        ];
        data['next'] = count + 100;
        final saved = jsonEncode(data);

        int bench(String label, void Function() f) {
          var best = 1 << 62;
          for (var i = 0; i < 5; i++) {
            final sw = Stopwatch()..start();
            f();
            sw.stop();
            if (sw.elapsedMicroseconds < best) best = sw.elapsedMicroseconds;
          }
          // ignore: avoid_print
          print('BENCH $label ${(best / 1000).toStringAsFixed(2)}ms');
          return best;
        }

        late OrbitStore s;
        bench('load_$count', () => s = OrbitStore(seed, saved: saved));
        addTearDown(s.dispose);
        bench('inbox_$count', () => s.inbox);
        s.setSearch('zzzz-no-match');
        bench('search_miss_$count', () => s.inbox);
        s.setSearch('');
        bench('unread_$count', () => s.unread('friday'));
        bench('encode_history_$count', () => s.encodeHistory());
        bench('encode_meta_$count', () => s.encodeMeta());
        // ignore: avoid_print
        print(
          'BENCH bytes_$count history=${s.encodeHistory().length} '
          'meta=${s.encodeMeta().length}',
        );
        expect(s.messages('friday').length, count);
        expect(s.encodeMeta().length, lessThan(s.encodeHistory().length));
      });
    }
  });

  group('widget', () {
    Future<void> pump(WidgetTester t, {bool reducedMotion = false}) async {
      t.view.physicalSize = const Size(360, 720);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      await t.pumpWidget(
        MediaQuery(
          data: MediaQueryData.fromView(
            t.view,
          ).copyWith(disableAnimations: reducedMotion),
          child: preview(store(dispose: false)),
        ),
      );
      await t.pumpAndSettle();
    }

    testWidgets('360x720 Bangla + emoji send, actions discoverable', (t) async {
      await pump(t);
      await t.tap(find.text('Friday Adda'));
      await t.pumpAndSettle();
      // M02: no chevron buttons; long-press opens message actions.
      expect(find.byTooltip('Message actions'), findsNothing);
      await t.longPress(find.textContaining('See you at five'));
      await t.pumpAndSettle();
      expect(find.text('Reply'), findsOneWidget);
      await t.tap(find.text('Reply'));
      await t.pumpAndSettle();
      expect(find.textContaining('Reply to Nila'), findsOneWidget);
      await t.tap(find.byTooltip('Cancel reply'));
      await t.pumpAndSettle();
      const text = 'চলো! শুক্রবারে দেখা হবে ✨👨‍👩‍👧';
      await t.enterText(find.byType(TextField).last, text);
      await t.tap(find.byTooltip('Send'));
      await t.pumpAndSettle();
      expect(find.text(text), findsOneWidget);
      // Deliberate repeat of identical text sends again.
      await t.enterText(find.byType(TextField).last, text);
      await t.tap(find.byTooltip('Send'));
      await t.pumpAndSettle();
      expect(find.text(text), findsNWidgets(2));
      expect(t.takeException(), isNull);
      await t.pump(const Duration(seconds: 1));
    });

    testWidgets('failed send keeps text and shows Retry', (t) async {
      await pump(t);
      await t.tap(find.text('Friday Adda'));
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextField).last, 'a' * 4001);
      await t.tap(find.byTooltip('Send'));
      await t.pumpAndSettle();
      expect(find.textContaining('too long'), findsOneWidget);
      expect(find.text('Retry'), findsOneWidget);
      expect(t.takeException(), isNull);
      await t.pump(const Duration(seconds: 1));
    });

    testWidgets('reduced motion: thread renders without animation errors', (
      t,
    ) async {
      await pump(t, reducedMotion: true);
      await t.tap(find.text('Friday Adda'));
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextField).last, 'শান্ত বার্তা');
      await t.tap(find.byTooltip('Send'));
      await t.pumpAndSettle();
      expect(find.text('শান্ত বার্তা'), findsOneWidget);
      expect(t.takeException(), isNull);
      await t.pump(const Duration(seconds: 1));
    });
  });
}
