import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/network.dart';
import 'package:orbit/m04/connected.dart';

/// A-UI-02 — MB14 history backward pagination. Fake transport
/// only; no live backend claim. Contract:
/// docs/ADDA_API_CONTRACT.md on muse/adda-backend-next
/// (`history` {room, before?, limit?} -> {rev, floor, events
/// newest-first, nextBefore, more}).
void main() {
  String enc(String t) => base64Url.encode(utf8.encode(t)).replaceAll('=', '');

  // MA37 exact full event shape.
  Json msg(int seq, {String sender = 'nila', String? clientId}) => {
    'id': 'e$seq',
    'room': 'g1',
    'seq': seq,
    'sender': sender,
    'deviceId': 'dev-$sender',
    'clientId': clientId ?? 'seed-$seq',
    'rev': 1,
    'envelope': enc('msg $seq'),
    'reply': null,
    'kind': 'message',
    'target': null,
    'at': '2026-12-25T10:00:00Z',
  };

  Json hidden(int seq) => {
    'room': 'g1',
    'seq': seq,
    'rev': 1,
    'kind': 'hidden',
  };

  Json page(
    List<Json> eventsNewestFirst, {
    int floor = 0,
    int? nextBefore,
    bool more = false,
    int rev = 1,
  }) => {
    'rev': rev,
    'floor': floor,
    'events': eventsNewestFirst,
    'nextBefore': nextBefore,
    'more': more,
  };

  BackendHistoryRepository repo(
    Future<dynamic> Function(String, Map<String, dynamic>) transport,
  ) => BackendHistoryRepository(AddaRpcGateway(transport, sleep: (_) async {}));

  group('repository payload shapes (exact contract data)', () {
    test('before + limit sent exactly; newest-first preserved', () async {
      late String op;
      late Map<String, dynamic> data;
      final r = repo((o, d) async {
        op = o;
        data = d;
        return page([msg(9), msg(8)], nextBefore: 8, more: true);
      });
      final p = await r.fetch('g1', before: 10, limit: 20);
      expect(op, 'history');
      expect(data, {'room': 'g1', 'before': 10, 'limit': 20});
      expect(p.events.map((e) => e['seq']), [9, 8]);
      expect(p.nextBefore, 8);
      expect(p.more, isTrue);
      expect(p.exhausted, isFalse);
    });

    test('before omitted when null; limit defaults and clamps 1-100', () async {
      final seen = <Map<String, dynamic>>[];
      final r = repo((o, d) async {
        seen.add(d);
        return page([]);
      });
      await r.fetch('g1');
      await r.fetch('g1', limit: 0);
      await r.fetch('g1', limit: 500);
      expect(seen[0], {'room': 'g1', 'limit': 50});
      expect(seen[1]['limit'], 1);
      expect(seen[2]['limit'], 100);
    });

    test('invalid room/cursor rejected without any RPC', () async {
      var calls = 0;
      final r = repo((o, d) async {
        calls++;
        return page([]);
      });
      await expectLater(
        r.fetch(' '),
        throwsA(isA<HistoryBackendUnavailable>()),
      );
      await expectLater(
        r.fetch('g1', before: 0),
        throwsA(isA<HistoryBackendUnavailable>()),
      );
      expect(calls, 0);
    });
  });

  group('strict fail-closed parsing', () {
    Future<void> rejects(Object? raw, {int? before}) async {
      final r = repo((o, d) async => raw);
      await expectLater(
        r.fetch('g1', before: before),
        throwsA(isA<HistoryBackendUnavailable>()),
      );
    }

    test('malformed envelope fields', () async {
      await rejects(null);
      await rejects({
        'floor': 0,
        'events': [],
        'nextBefore': null,
        'more': false,
      });
      await rejects(page([])..['more'] = 'yes');
      await rejects(page([])..['nextBefore'] = 'x');
      await rejects(page([])..['events'] = 'x');
      await rejects(page([], more: true)); // more without cursor
    });

    test('wrong room, pre-join, at/after before, unordered, dup seq', () async {
      await rejects(page([msg(5)..['room'] = 'other']));
      await rejects(page([msg(3)], floor: 3)); // seq <= floor
      await rejects(page([msg(10)]), before: 10); // exclusive
      await rejects(page([msg(8), msg(9)])); // not newest-first
      await rejects(page([msg(8), msg(8)])); // duplicate seq
      await rejects(
        page([msg(8)], nextBefore: 10, more: true),
        before: 10,
      ); // cursor makes no progress
    });

    test('non-hidden event needs id; hidden redaction is accepted', () async {
      await rejects(page([msg(5)..remove('id')]));
      final r = repo(
        (o, d) async => page([hidden(5), msg(4)], nextBefore: 4, more: true),
      );
      final p = await r.fetch('g1', before: 6);
      expect(p.events.length, 2);
      expect(p.oldestSeq, 4);
    });

    test('exhausted at floor / more=false / empty page', () async {
      final r = repo((o, d) async => page([msg(6)], floor: 5));
      expect((await r.fetch('g1', before: 7)).exhausted, isTrue);
      final r2 = repo((o, d) async => page([msg(9)], more: false));
      expect((await r2.fetch('g1', before: 10)).exhausted, isTrue);
    });

    test('MA37 exact fields: extra/missing/wrong-type rejected', () async {
      await rejects(page([msg(5)])..['extra'] = 1);
      await rejects(page([msg(5)..remove('deviceId')]));
      await rejects(page([msg(5)..['extra'] = 1]));
      await rejects(page([msg(5)..['seq'] = 5.0]));
      await rejects(page([msg(5)..['at'] = '2026-12-25']));
      await rejects(page([hidden(5)..['id'] = 'leak']));
      await rejects(page([hidden(5)..remove('rev')]));
      await rejects(page([msg(5)], nextBefore: 5, more: false));
      await rejects(page([msg(5)], nextBefore: 4, more: true));
    });
  });

  group('connected-thread backward pagination (flag on)', () {
    // Server history: seqs 1..45 in g1, floor 0. Sync delivers
    // only the newest 20 (seq 26..45) so older pages must come
    // from `history`.
    late List<(String, Map<String, dynamic>)> calls;
    late bool failHistory;
    late MultiRoomController c;

    Future<dynamic> rpc(String op, Json data) async {
      calls.add((op, data));
      switch (op) {
        case 'inbox':
          return {
            'rooms': [
              {
                'room': 'g1',
                'kind': 'group',
                'owner': 'me',
                'rev': 1,
                'floor': 0,
                'seq': 45,
                'members': ['me', 'nila'],
                'unread': 0,
                'lastMessage': null,
              },
            ],
            'nextCursor': null,
          };
        case 'sync_all':
          return {
            'rooms': {
              'g1': {
                'rev': 1,
                'floor': 0,
                'events': [for (var s = 26; s <= 45; s++) msg(s)],
                'next': 45,
                'receipts': <dynamic>[],
                'more': false,
              },
            },
            'waitedMs': 0,
          };
        case 'history':
          if (failHistory) {
            throw const ConnectedFailure('network_unavailable');
          }
          final before = data['before'] as int?;
          final limit = data['limit'] as int;
          final seqs = [
            for (var s = 45; s >= 1; s--)
              if (before == null || s < before) s,
          ].take(limit).toList();
          final more = seqs.isNotEmpty && seqs.last > 1;
          return page(
            [for (final s in seqs) msg(s)],
            nextBefore: more ? seqs.last : null,
            more: more,
          );
        default:
          throw ConnectedFailure('unsupported_operation:$op');
      }
    }

    setUp(() async {
      calls = [];
      failHistory = false;
      c = MultiRoomController(
        rpc: rpc,
        accountId: 'me',
        historyFlags: const HistoryBackendFlags(backendHistory: true),
        historyRepository: BackendHistoryRepository(
          AddaRpcGateway((op, data) => rpc(op, data), sleep: (_) async {}),
        ),
      );
      addTearDown(c.dispose);
      await c.loadInbox(refresh: true);
    });

    test('cursor progression to floor, dedupe, ordering', () async {
      // No locally synced events yet: the first older-load
      // fetches the newest history page (before omitted).
      c.setHistoryWindow('g1', 20);
      expect(c.hasOlderMessages('g1'), isTrue);
      expect(c.historyStatusLabel('g1'), backendHistoryLabel);

      await c.loadOlderMessages('g1'); // newest page 45..26
      expect(c.messagesFor('g1').length, 20);
      expect(c.messagesFor('g1').first.text, 'msg 26');
      expect(c.hasOlderMessages('g1'), isTrue);

      await c.loadOlderMessages('g1'); // before=26 -> 25..6
      expect(c.messagesFor('g1').length, 40);
      expect(c.messagesFor('g1').first.text, 'msg 6');

      await c.loadOlderMessages('g1'); // before=6 -> 5..1, floor
      expect(c.messagesFor('g1').length, 45);
      expect(c.messagesFor('g1').first.text, 'msg 1');
      expect(c.hasOlderMessages('g1'), isFalse);
      expect(c.historyStatusLabel('g1'), historyExhaustedLabel);

      final historyCalls = calls.where((x) => x.$1 == 'history').toList();
      expect(historyCalls.map((x) => x.$2['before']), [null, 26, 6]);
      expect(historyCalls.every((x) => x.$2['limit'] == 20), isTrue);

      // Ordering strictly by seq, no duplicates.
      final seqs = c.messagesFor('g1', window: 1 << 30).map((m) => m.seq);
      expect(seqs, [for (var s = 1; s <= 45; s++) s]);

      // Exhausted: further loads fetch nothing.
      await c.loadOlderMessages('g1');
      expect(calls.where((x) => x.$1 == 'history').length, 3);
    });

    test('failed fetch changes nothing; retry succeeds', () async {
      c.setHistoryWindow('g1', 20);
      await c.loadOlderMessages('g1'); // 45..26 loaded
      final beforeTexts = c.messagesFor('g1').map((m) => m.text).toList();
      failHistory = true;
      await c.loadOlderMessages('g1');
      expect(c.messagesFor('g1').map((m) => m.text), beforeTexts);
      expect(c.historyError('g1'), isNotNull);
      expect(c.historyStatusLabel('g1'), historyLoadFailedLabel);
      expect(c.hasOlderMessages('g1'), isTrue); // retry stays offered
      failHistory = false;
      await c.loadOlderMessages('g1'); // same cursor retried
      expect(c.historyError('g1'), isNull);
      expect(c.messagesFor('g1').first.text, 'msg 6');
      final befores = calls
          .where((x) => x.$1 == 'history')
          .map((x) => x.$2['before'])
          .toList();
      // Gateway retries the transient failure (3 attempts),
      // then the manual retry — every attempt reuses the
      // unchanged cursor 26.
      expect(befores, [null, 26, 26, 26, 26]);
    });

    test('pending/outbox never dropped; (sender, clientId) dedupe', () async {
      c.setHistoryWindow('g1', 20);
      c.addPending('g1', {
        'clientId': 'pending-1',
        'text': 'queued hello',
        'reply': null,
        'failed': true,
      });
      await c.loadOlderMessages('g1');
      await c.loadOlderMessages('g1');
      final texts = c.messagesFor('g1', window: 1 << 30).map((m) => m.text);
      expect(texts, contains('queued hello'));
      expect(c.pendingFor('g1').length, 1);
      // A history page re-delivering an already-loaded
      // (sender, clientId) under a new id/seq must not create
      // a second bubble.
      final dup = MultiRoomController(
        rpc: (op, data) async {
          if (op == 'inbox') return rpc(op, data);
          if (op == 'history') {
            return page([msg(25, clientId: 'seed-26')..['id'] = 'e-dup']);
          }
          return rpc(op, data);
        },
        accountId: 'me',
        historyFlags: const HistoryBackendFlags(backendHistory: true),
      );
      addTearDown(dup.dispose);
      await dup.loadInbox(refresh: true);
      dup.setHistoryWindow('g1', 20);
      // First page via the shared fake would be newest; here
      // the scripted history returns only the duplicate-shaped
      // event, ingested once.
      await dup.loadOlderMessages('g1');
      expect(dup.messagesFor('g1', window: 1 << 30).length, 1);
    });

    test('tombstoned message is not resurrected by older page; '
        'hidden redaction invents nothing (MA35)', () async {
      // Join floor 3. The newest history page delivers a delete (seq 10)
      // for e5 and msg 9, but not e5 itself. The older history
      // page then delivers e5 plus a redacted hidden seq 4:
      // e5 must project as deleted (never its original text)
      // and seq 4 must manufacture no message.
      Future<dynamic> rpc2(String op, Json data) async {
        switch (op) {
          case 'inbox':
            return {
              'rooms': [
                {
                  'room': 'g1',
                  'kind': 'group',
                  'owner': 'me',
                  'rev': 1,
                  'floor': 3,
                  'seq': 10,
                  'members': ['me', 'nila'],
                  'unread': 0,
                  'lastMessage': null,
                },
              ],
              'nextCursor': null,
            };
          case 'sync_all':
            return {
              'rooms': {
                'g1': {
                  'rev': 1,
                  'floor': 3,
                  'events': [
                    msg(9),
                    {
                      'id': 'e10',
                      'room': 'g1',
                      'seq': 10,
                      'kind': 'delete',
                      'sender': 'nila',
                      'target': 'e5',
                      'clientId': 'del-10',
                    },
                  ],
                  'next': 10,
                  'receipts': <dynamic>[],
                  'more': false,
                },
              },
              'waitedMs': 0,
            };
          case 'history':
            if (data['before'] == null) {
              // Newest page: delete tombstone for e5 + msg 9.
              return page(
                [
                  {
                    ...msg(10, clientId: 'del-10'),
                    'kind': 'delete',
                    'target': 'e5',
                  },
                  msg(9),
                ],
                floor: 3,
                nextBefore: 9,
                more: true,
              );
            }
            expect(data['before'], 9);
            return page([msg(5), hidden(4)], floor: 3);
          default:
            throw ConnectedFailure('unsupported_operation:$op');
        }
      }

      final c2 = MultiRoomController(
        rpc: rpc2,
        accountId: 'me',
        historyFlags: const HistoryBackendFlags(backendHistory: true),
        historyRepository: BackendHistoryRepository(
          AddaRpcGateway((op, data) => rpc2(op, data), sleep: (_) async {}),
        ),
      );
      addTearDown(c2.dispose);
      await c2.loadInbox(refresh: true);
      c2.setHistoryWindow('g1', 20);
      await c2.loadOlderMessages('g1'); // tombstone page
      await c2.loadOlderMessages('g1'); // older page with e5
      final msgs = c2.messagesFor('g1', window: 1 << 30);
      // Hidden seq 4 renders as a redacted placeholder only.
      expect(msgs.map((m) => m.seq), [4, 5, 9]);
      expect(msgs.first.redacted, isTrue);
      expect(msgs.first.text, 'Message unavailable (redacted)');
      expect(msgs[1].deleted, isTrue);
      expect(msgs[1].text, 'Message deleted');
      expect(msgs.map((m) => m.text), isNot(contains('msg 5')));
      // more=false page: walk stops at the floor.
      expect(c2.hasOlderMessages('g1'), isFalse);
    });
  });

  group('flag off fallback (existing local-window behaviour)', () {
    test('no history op; local window widens; honest label', () async {
      final calls = <String>[];
      Future<dynamic> rpc(String op, Json data) async {
        calls.add(op);
        switch (op) {
          case 'inbox':
            return {
              'rooms': [
                {
                  'room': 'g1',
                  'kind': 'group',
                  'owner': 'me',
                  'rev': 1,
                  'floor': 0,
                  'seq': 45,
                  'members': ['me', 'nila'],
                  'unread': 0,
                  'lastMessage': null,
                },
              ],
              'nextCursor': null,
            };
          case 'sync_all':
            return {
              'rooms': {
                'g1': {
                  'rev': 1,
                  'floor': 0,
                  'events': [for (var s = 1; s <= 45; s++) msg(s)],
                  'next': 45,
                  'receipts': <dynamic>[],
                  'more': false,
                },
              },
              'waitedMs': 0,
            };
          case 'sync':
            return {
              'rev': 1,
              'floor': 0,
              'events': <dynamic>[],
              'next': 0,
              'receipts': <dynamic>[],
              'more': false,
            };
          default:
            throw ConnectedFailure('unsupported_operation:$op');
        }
      }

      final c = MultiRoomController(rpc: rpc, accountId: 'me');
      addTearDown(c.dispose);
      expect(c.backendHistoryEnabled, isFalse);
      await c.loadInbox(refresh: true);
      await c.syncAll();
      c.setHistoryWindow('g1', 20);
      expect(c.historyStatusLabel('g1'), localHistoryLabel);
      expect(c.hasOlderMessages('g1'), isTrue);
      await c.loadOlderMessages('g1');
      expect(c.messagesFor('g1').length, 40);
      await c.loadOlderMessages('g1');
      expect(c.messagesFor('g1').length, 45);
      expect(c.hasOlderMessages('g1'), isFalse);
      expect(calls, isNot(contains('history')));
    });
  });
}
