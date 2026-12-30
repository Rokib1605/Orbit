// MA27 — measured performance only. All numbers are headless
// (flutter test on this VM): NOT emulator, NOT physical-device
// FPS/startup. Budgets are regression guards with wide headroom
// over the measured best-of-5 values recorded in
// MUSE2_NEXT_REPORT.md, so slow CI does not flake them.
// Synthetic data only.
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/performance.dart';
import 'package:orbit/m04/inbox.dart';
import 'package:orbit/m04/inbox_projection.dart';
import 'package:orbit/store.dart';

void main() {
  final seed = File('assets/pilot.json').readAsStringSync();
  final now = DateTime(2026, 12, 22, 12, 0);

  /// [rooms] direct conversations x [perRoom] messages each.
  OrbitStore synthetic(int rooms, int perRoom) {
    final people = [
      {'id': 'rokib', 'name': 'Rokib'},
      for (var i = 0; i < rooms; i++) {'id': 'u$i', 'name': 'Person $i'},
    ];
    final roomList = [
      for (var i = 0; i < rooms; i++)
        {
          'id': 'r$i',
          'name': '',
          'members': ['rokib', 'u$i'],
        },
    ];
    final messages = [
      for (var i = 0; i < rooms; i++)
        for (var j = 0; j < perRoom; j++)
          {
            'id': 'm$i-$j',
            'room': 'r$i',
            'from': j.isEven ? 'u$i' : 'rokib',
            'text': j % 97 == 0
                ? 'needle synthetic message $j in room $i'
                : 'Synthetic message $j in room $i with some body text',
            'time': now
                .subtract(Duration(minutes: (rooms - i) * perRoom - j))
                .millisecondsSinceEpoch,
          },
    ];
    return OrbitStore(
      seed,
      saved: jsonEncode({
        'people': people,
        'rooms': roomList,
        'messages': messages,
      }),
      savedMeta: jsonEncode({'me': 'rokib', 'read': <String, int>{}}),
      now: () => now,
    );
  }

  double bestMs(void Function() body, {int runs = 5}) {
    body(); // warm up
    var best = double.infinity;
    for (var i = 0; i < runs; i++) {
      final sw = Stopwatch()..start();
      body();
      sw.stop();
      final ms = sw.elapsedMicroseconds / 1000;
      if (ms < best) best = ms;
    }
    return best;
  }

  test('startup: store hydration from saved history is bounded', () {
    // 500 rooms x 20 = 10k messages of saved JSON, decoded+indexed.
    final big = synthetic(500, 20);
    final saved = big.encodeHistory();
    final meta = big.encodeMeta();
    late OrbitStore restored;
    final ms = bestMs(() {
      restored = OrbitStore(
        seed,
        saved: saved,
        savedMeta: meta,
        now: () => now,
      );
    });
    // ignore: avoid_print
    print('MA27 startup hydrate 10k msgs: ${ms.toStringAsFixed(2)}ms');
    expect(restored.visibleRooms.length, 500);
    expect(ms, lessThan(2000));
  });

  test('inbox 500: projection + unread badge within budget', () {
    final s = synthetic(500, 20);
    late List<InboxEntry> entries;
    final projMs = bestMs(() {
      entries = buildInboxEntries(s, s.inbox);
    });
    late int badge;
    final badgeMs = bestMs(() => badge = s.totalUnread);
    // ignore: avoid_print
    print(
      'MA27 inbox500 projection: ${projMs.toStringAsFixed(2)}ms, '
      'totalUnread: ${badgeMs.toStringAsFixed(2)}ms',
    );
    expect(entries.length, 500);
    expect(badge, 5000);
    expect(projMs, lessThan(250));
    expect(badgeMs, lessThan(100));
  });

  test('thread 1000: visible list + window within budget, cached', () {
    final s = synthetic(1, 1000);
    late List<Message> msgs;
    final ms = bestMs(() => msgs = s.messages('r0'));
    // ignore: avoid_print
    print('MA27 thread1000 messages(): ${ms.toStringAsFixed(3)}ms');
    expect(msgs.length, 1000);
    expect(ms, lessThan(50));
    // Repeated reads in one build return the cached list instance;
    // a mutation invalidates it.
    expect(identical(s.messages('r0'), s.messages('r0')), isTrue);
    s.send('r0', 'one more synthetic');
    expect(s.messages('r0').length, 1001);
    expect(identical(s.messages('r0'), msgs), isFalse);
  });

  test('search across 10k messages: bounded hits, within budget', () {
    final s = synthetic(500, 20);
    late List<MessageSearchHit> hits;
    final ms = bestMs(() => hits = searchLocalMessages(s, 'needle'));
    // ignore: avoid_print
    print(
      'MA27 search 10k msgs: ${ms.toStringAsFixed(2)}ms, '
      '${hits.length} hits',
    );
    expect(hits.length, lessThanOrEqualTo(50));
    expect(hits, isNotEmpty);
    // Newest first.
    for (var i = 1; i < hits.length; i++) {
      expect(hits[i - 1].message.time.isBefore(hits[i].message.time), isFalse);
    }
    expect(ms, lessThan(500));
  });

  test('bounded LRU cache never exceeds its bound', () {
    final cache = BoundedLruCache<String, int>(maxEntries: 3);
    for (var i = 0; i < 100; i++) {
      cache.put('k$i', i);
    }
    expect(cache.length, 3);
    expect(cache.get('k99'), 99);
    expect(cache.get('k0'), isNull);
    // Access refreshes recency.
    cache.put('a', 1);
    cache.get('k99');
    cache.put('b', 2);
    expect(cache.get('k99'), 99);
    expect(cache.length, 3);
  });

  test('image cache bounds are explicit and finite', () {
    expect(imageCacheMaxEntries, greaterThan(0));
    expect(imageCacheMaxEntries, lessThanOrEqualTo(200));
    expect(imageCacheMaxBytes, greaterThan(0));
    expect(imageCacheMaxBytes, lessThanOrEqualTo(64 << 20));
    configureImageCacheBounds();
    final cache = PaintingBinding.instance.imageCache;
    expect(cache.maximumSize, imageCacheMaxEntries);
    expect(cache.maximumSizeBytes, imageCacheMaxBytes);
  });

  testWidgets('rebuild count: inbox rows built stay windowed at 500', (
    tester,
  ) async {
    final s = synthetic(500, 2);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(body: InboxPerfHarness(store: s)),
      ),
    );
    await tester.pump();
    // Only viewport rows are built, never all 500.
    expect(find.byType(ListTile).evaluate().length, lessThan(60));
  });
}

/// Minimal harness mirroring the MA17 sliver inbox row building.
class InboxPerfHarness extends StatelessWidget {
  final OrbitStore store;
  const InboxPerfHarness({super.key, required this.store});

  @override
  Widget build(BuildContext context) {
    final entries = buildInboxEntries(store, store.inbox);
    return CustomScrollView(
      slivers: [
        SliverList.builder(
          itemCount: entries.length,
          itemBuilder: (_, i) => ListTile(title: Text(entries[i].title)),
        ),
      ],
    );
  }
}
