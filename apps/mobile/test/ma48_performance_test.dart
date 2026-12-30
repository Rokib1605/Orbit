// MA48 — entry-level performance guards. Headless VM only:
// no FPS/device claims. Synthetic data only.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/performance.dart';
import 'package:orbit/m04/attachments.dart';
import 'package:orbit/m04/connected.dart';
import 'package:orbit/store.dart' hide Json;

void main() {
  final seed = File('assets/pilot.json').readAsStringSync();
  final now = DateTime(2026, 12, 26, 12);

  OrbitStore synthetic(int rooms, int perRoom) => OrbitStore(
    seed,
    saved: jsonEncode({
      'people': [
        {'id': 'rokib', 'name': 'Rokib'},
        for (var i = 0; i < rooms; i++) {'id': 'u$i', 'name': 'Person $i'},
      ],
      'rooms': [
        for (var i = 0; i < rooms; i++)
          {
            'id': 'r$i',
            'name': '',
            'members': ['rokib', 'u$i'],
          },
      ],
      'messages': [
        for (var i = 0; i < rooms; i++)
          for (var j = 0; j < perRoom; j++)
            {
              'id': 'm$i-$j',
              'room': 'r$i',
              'from': j.isEven ? 'u$i' : 'rokib',
              'text': 'Synthetic message $j in room $i with body text',
              'time': now
                  .subtract(Duration(minutes: (rooms - i) * perRoom - j))
                  .millisecondsSinceEpoch,
            },
      ],
    }),
    savedMeta: jsonEncode({'me': 'rokib', 'read': <String, int>{}}),
    now: () => now,
  );

  test('inbox projection cached, invalidated by search/send/shed', () {
    final s = synthetic(20, 50);
    final first = s.inbox;
    expect(identical(first, s.inbox), isTrue);
    s.setSearch('person 3');
    expect(identical(first, s.inbox), isFalse);
    expect(s.inbox.map((r) => r.id), contains('r3'));
    s.setSearch('');
    final before = s.inbox;
    expect(s.send('r0', 'fresh synthetic'), isTrue);
    expect(identical(before, s.inbox), isFalse);
    expect(s.inbox.first.id, 'r0'); // newest activity first
    final cached = s.inbox;
    s.shedDerivedCaches();
    expect(identical(cached, s.inbox), isFalse);
    expect(s.inbox.length, cached.length);
  });

  test('cached inbox reads are far cheaper than recompute (VM)', () {
    final s = synthetic(50, 200);
    s.setSearch('synthetic message 199');
    double timeUsPerOp(void Function() body, int n) {
      final sw = Stopwatch()..start();
      for (var i = 0; i < n; i++) {
        body();
      }
      return sw.elapsedMicroseconds / n;
    }

    // MA115: median of 5 interleaved runs (alternating
    // order cancels host drift; warm runs 10x iterations
    // for timer resolution, compared per-op). Threshold
    // unchanged: warm must still be >5x cheaper.
    void coldBody() {
      s.shedDerivedCaches();
      s.inbox;
    }

    s.inbox; // warm-up: JIT/first-touch outside samples
    final coldSamples = <double>[];
    final warmSamples = <double>[];
    for (var run = 0; run < 5; run++) {
      if (run.isEven) {
        coldSamples.add(timeUsPerOp(coldBody, 20));
        s.inbox;
        warmSamples.add(timeUsPerOp(() => s.inbox, 200));
      } else {
        s.inbox;
        warmSamples.add(timeUsPerOp(() => s.inbox, 200));
        coldSamples.add(timeUsPerOp(coldBody, 20));
      }
    }
    final cold = medianValue(coldSamples);
    final warm = medianValue(warmSamples);
    // ignore: avoid_print
    print(
      'MA48 inbox 50x200 search: cold/op median=${cold}us '
      'warm/op median=${warm}us '
      '(cold=$coldSamples warm=$warmSamples)',
    );
    expect(warm * 5, lessThan(cold)); // generous bound, unchanged
  });

  test('BoundedLruCache stored null is a hit, refreshes recency', () {
    final c = BoundedLruCache<String, int?>(maxEntries: 2);
    c.put('a', null);
    c.put('b', 1);
    expect(c.get('a'), isNull);
    expect(c.length, 2);
    c.put('c', 2); // evicts b (a was refreshed)
    expect(c.get('b'), isNull);
    expect(c.length, 2);
    expect(c.get('c'), 2);
  });

  test('attachment queue caps retained terminal, keeps queued', () {
    final q = AttachmentQueue(accountId: 'synthetic');
    AttachmentTransfer entry(String id) => AttachmentTransfer(
      clientId: id,
      room: 'r',
      direction: TransferDirection.upload,
      manifest: const AttachmentManifest(
        kind: AttachmentKind.photo,
        name: 'sample.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 10,
        width: 8,
        height: 8,
      ),
      createdAt: DateTime.utc(2026, 12, 26),
    );
    q.enqueue(entry('queued-keep'));
    for (var i = 0; i < AttachmentQueue.maxRetainedTerminal + 50; i++) {
      q.enqueue(entry('done-$i')).state = TransferState.completed;
    }
    q.enqueue(entry('trigger-prune'));
    final terminal = q.entries.where((e) => e.isTerminal).length;
    expect(terminal, lessThanOrEqualTo(AttachmentQueue.maxRetainedTerminal));
    expect(q.entries.map((e) => e.clientId), contains('queued-keep'));
  });

  test('messagesFor cached; sync apply coalesces notifies', () async {
    String enc(String t) =>
        base64Url.encode(utf8.encode(t)).replaceAll('=', '');
    final events = <Json>[
      for (var i = 1; i <= 60; i++)
        {
          'id': 'e$i',
          'room': 'g1',
          'seq': i,
          'kind': 'message',
          'sender': 'me',
          'envelope': enc('synthetic $i'),
          'clientId': 'c$i',
        },
    ];
    Future<dynamic> rpc(String op, Json data) async {
      if (op == 'inbox') {
        return {
          'rooms': [
            {
              'room': 'g1',
              'kind': 'group',
              'owner': 'me',
              'rev': 1,
              'floor': 0,
              'members': ['me', 'nila'],
              'seq': 0,
              'unread': 0,
              'pinned': false,
              'archived': false,
              'muteUntil': null,
              'lastMessage': null,
            },
          ],
          'nextCursor': null,
        };
      }
      if (op == 'sync_all') {
        final cursors = (data['cursors'] as Map).cast<String, dynamic>();
        return {
          'rooms': {
            for (final e in cursors.entries)
              e.key: <String, dynamic>{
                'rev': 1,
                'floor': 0,
                'events': events
                    .where((ev) => (ev['seq'] as int) > (e.value as int))
                    .toList(),
                'next': events.length,
                'receipts': <dynamic>[],
                'more': false,
              },
          },
          'waitedMs': 0,
        };
      }
      return <String, dynamic>{};
    }

    final c = MultiRoomController(rpc: rpc, accountId: 'me');
    await c.loadInbox(refresh: true);
    // Pending echoes: each ingest removes one pending (was one
    // notify per echo before MA48 batching).
    for (var i = 1; i <= 60; i++) {
      c.addPending('g1', {'clientId': 'c$i', 'text': 'synthetic $i'});
    }
    var notifies = 0;
    c.addListener(() => notifies++);
    await c.syncAll();
    // ignore: avoid_print
    print('MA48 syncAll 60 echoes: notifies=$notifies');
    expect(notifies, lessThanOrEqualTo(3));
    final first = c.messagesFor('g1');
    expect(first.length, 60);
    expect(identical(first, c.messagesFor('g1')), isTrue);
    c.addPending('g1', {'clientId': 'new', 'text': 'later'});
    expect(identical(first, c.messagesFor('g1')), isFalse);
    expect(c.messagesFor('g1').length, 61);
    c.dispose();
  });
}
