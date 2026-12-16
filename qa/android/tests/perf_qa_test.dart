// ORBIT Android QA — performance benchmarks (headless host).
// Target: apps/mobile on codex/android-preview (PR #4).
//
// IMPORTANT: these numbers are measured on the CI/dev host running
// `flutter test`, NOT on an Android device. They compare algorithmic
// behaviour at 1,000 vs 10,000 messages and catch order-of-magnitude
// regressions. Device startup, memory and frame rates must be measured
// on hardware — see DEVICE_TEST_CHECKLIST.md. Never quote these as
// device results.
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/main.dart';
import 'package:orbit/store.dart';

String seedWith(int count) {
  final base = jsonDecode(File('assets/pilot.json').readAsStringSync())
      as Map<String, dynamic>;
  const senders = ['rokib', 'nila', 'farhan', 'maya', 'ayan'];
  base['messages'] = [
    for (var i = 0; i < count; i++)
      {
        'id': 'm${1000 + i}',
        'room': 'friday',
        'from': senders[i % senders.length],
        'text': i % 97 == 0
            ? 'needle message $i চলো'
            : 'Sample message number $i about Friday plans',
        'minutes': count - i,
      },
  ];
  base['next'] = 1000 + count;
  return jsonEncode(base);
}

int bench(String label, void Function() body, {int reps = 5}) {
  var best = 1 << 62;
  for (var i = 0; i < reps; i++) {
    final sw = Stopwatch()..start();
    body();
    sw.stop();
    if (sw.elapsedMicroseconds < best) best = sw.elapsedMicroseconds;
  }
  // ignore: avoid_print
  print('BENCH $label best=${(best / 1000).toStringAsFixed(2)}ms reps=$reps');
  return best;
}

void main() {
  for (final count in [1000, 10000]) {
    group('$count messages', () {
      late String seed;
      setUpAll(() => seed = seedWith(count));

      test('store load / inbox / search / send / encode', () {
        bench('load_$count', () => OrbitStore(seed).dispose());
        final s = OrbitStore(seed);
        addTearDown(s.dispose);
        bench('inbox_$count', () => s.inbox);
        s.setSearch('needle');
        bench('search_hit_$count', () => s.inbox);
        s.setSearch('zzzz-no-match');
        bench('search_miss_$count', () => s.inbox);
        s.setSearch('');
        bench('messages_list_$count', () => s.messages('friday'));
        bench('unread_$count', () => s.unread('friday'));
        var n = 0;
        bench('send_$count', () => s.send('friday', 'bench ${n++}'));
        late String encoded;
        bench('encode_$count', () => encoded = s.encode());
        // ignore: avoid_print
        print('BENCH encoded_bytes_$count=${encoded.length}');
        // Sanity: data is intact at this scale.
        expect(s.messages('friday').length, greaterThanOrEqualTo(count));
      });

      test('local storage round-trip reliability', () async {
        String? stored;
        final s = OrbitStore(seed, save: (v) async => stored = v);
        addTearDown(s.dispose);
        s.type('friday', 'draft at scale $count');
        s.flush();
        await Future<void>.delayed(Duration.zero);
        expect(stored, isNotNull);
        final restored = OrbitStore(seed, saved: stored);
        addTearDown(restored.dispose);
        expect(restored.draft('friday'), 'draft at scale $count');
        expect(restored.messages('friday').length, count);
        expect(restored.failed, isFalse);
      });
    });
  }

  testWidgets('first frame + thread scroll with 10,000 messages (headless)',
      (t) async {
    t.view.physicalSize = const Size(360, 720);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final rssBefore = ProcessInfo.currentRss;
    final s = OrbitStore(seedWith(10000));
    final sw = Stopwatch()..start();
    await t.pumpWidget(preview(s));
    await t.pump();
    sw.stop();
    // ignore: avoid_print
    print('BENCH first_frame_headless_ms=${sw.elapsedMilliseconds}');
    await t.pumpAndSettle();
    await t.tap(find.text('Friday Adda').first);
    await t.pumpAndSettle();
    expect(find.byTooltip('Send'), findsOneWidget);

    // Scroll through history; ListView.builder should only build the
    // visible window. Measure wall time for 20 drag+pump cycles.
    final scrollSw = Stopwatch()..start();
    for (var i = 0; i < 20; i++) {
      await t.drag(find.byType(ListView).last, const Offset(0, 600));
      await t.pump(const Duration(milliseconds: 16));
    }
    scrollSw.stop();
    // ignore: avoid_print
    print('BENCH scroll_20_drags_headless_ms=${scrollSw.elapsedMilliseconds}');
    expect(t.takeException(), isNull);
    await t.pump(const Duration(seconds: 1)); // drain debounce timers
    final rssAfter = ProcessInfo.currentRss;
    // ignore: avoid_print
    print('BENCH rss_delta_headless_mb='
        '${((rssAfter - rssBefore) / 1048576).toStringAsFixed(1)}');
  });
}
