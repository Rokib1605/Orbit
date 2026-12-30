import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m04/connected.dart';
import 'package:orbit/m04/storage.dart' hide Json;

/// MA42 offline resilience: bounded deterministic backoff +
/// jitter, idempotent duplicate handling, sync merge under
/// gaps/duplicates/out-of-order, draft/outbox restart, and
/// flaky-network sends (fail N then succeed, timeout, partial
/// ack). Synthetic data and fake transport only; a failed or
/// unacked send is never marked sent/delivered.
String enc(String t) => base64Url.encode(utf8.encode(t)).replaceAll('=', '');

Json roomJson(String id, {int seq = 1}) => {
  'room': id,
  'kind': 'group',
  'owner': 'me',
  'rev': 1,
  'seq': seq,
  'floor': 0,
  'members': ['me', 'nila'],
  'unread': 0,
  'pinned': false,
  'archived': false,
  'muteUntil': null,
  'lastMessage': null,
};

Json eventJson(String room, int seq, {String? clientId, String? id}) => {
  'id': id ?? 'e$seq-$room',
  'room': room,
  'seq': seq,
  'kind': 'message',
  'sender': clientId == null ? 'nila' : 'me',
  'envelope': enc('synthetic $seq'),
  if (clientId != null) 'clientId': clientId,
};

class Rpc {
  final List<Json> sent = [];
  int seq = 10;
  Future<dynamic> Function(String op, Json data)? handler;

  Future<dynamic> call(String op, Json data) async {
    if (handler != null) return handler!(op, data);
    switch (op) {
      case 'inbox':
        return {
          'rooms': [roomJson('g1')],
          'nextCursor': null,
        };
      case 'sync_all':
        final cursors = (data['cursors'] as Map).cast<String, dynamic>();
        return {
          'rooms': {
            for (final r in cursors.keys)
              r: {
                'rev': 1,
                'floor': 0,
                'events': <dynamic>[],
                'next': cursors[r],
                'more': false,
                'receipts': <dynamic>[],
              },
          },
        };
      case 'send':
        sent.add(data);
        return {
          'event': eventJson(
            data['room'] as String,
            ++seq,
            clientId: data['clientId'] as String,
          ),
        };
      default:
        return {};
    }
  }
}

void main() {
  var now = DateTime.utc(2026, 12, 26, 12);
  setUp(() => now = DateTime.utc(2026, 12, 26, 12));

  MultiRoomController controller(
    Rpc rpc, {
    AccountLocalStore? store,
    double jitter = 0,
    Duration sendTimeout = const Duration(seconds: 30),
  }) => MultiRoomController(
    rpc: rpc.call,
    accountId: 'me',
    localStore: store,
    clock: () => now,
    jitterSource: () => jitter,
    sendTimeout: sendTimeout,
  );

  test('backoff is exponential, bounded, and overflow-safe', () {
    expect(OutboxEntry.backoffFor(0), const Duration(seconds: 2));
    expect(OutboxEntry.backoffFor(1), const Duration(seconds: 2));
    expect(OutboxEntry.backoffFor(2), const Duration(seconds: 4));
    expect(OutboxEntry.backoffFor(3), const Duration(seconds: 8));
    expect(OutboxEntry.backoffFor(5), const Duration(seconds: 32));
    expect(OutboxEntry.backoffFor(6), OutboxEntry.maxBackoff);
    // Corrupt/restored counts never wrap into a small delay.
    expect(OutboxEntry.backoffFor(999), OutboxEntry.maxBackoff);
    expect(OutboxEntry.backoffFor(-3), const Duration(seconds: 2));
  });

  test('recordFailure: deterministic jitter, cap, exhaustion', () {
    final e = OutboxEntry(
      clientId: 'c',
      room: 'g1',
      envelope: enc('x'),
      createdAt: now,
    );
    e.recordFailure(now, code: 'network_unavailable', jitter: 0.25);
    expect(e.attempts, 1);
    expect(e.state, OutboxState.queued);
    // 2s backoff + 25% jitter, exactly.
    expect(e.nextRetryAt, now.add(const Duration(milliseconds: 2500)));
    // Rate-limit floor plus jitter still respects the cap.
    e.recordFailure(
      now,
      code: 'rate_limited',
      minDelay: const Duration(seconds: 90),
      jitter: 1,
    );
    expect(e.nextRetryAt, now.add(OutboxEntry.maxBackoff));
    // Exhaustion: failed honestly, no further auto-retry time.
    for (var i = 0; i < 3; i++) {
      e.recordFailure(now, code: 'network_unavailable');
    }
    expect(e.attempts, OutboxEntry.maxAttempts);
    expect(e.state, OutboxState.failed);
    expect(e.nextRetryAt, isNull);
    expect(e.dueAt(now.add(const Duration(days: 1))), isFalse);
  });

  test('restored attempt count is clamped; exhausted restores failed', () {
    final over = OutboxEntry.fromJson({
      'clientId': 'a',
      'room': 'g1',
      'envelope': enc('x'),
      'attempts': 999,
      'state': 'queued',
      'createdAt': now.toIso8601String(),
    })!;
    expect(over.attempts, OutboxEntry.maxAttempts);
    expect(over.state, OutboxState.failed);
    final under = OutboxEntry.fromJson({
      'clientId': 'b',
      'room': 'g1',
      'envelope': enc('x'),
      'attempts': -3,
      'state': 'queued',
      'createdAt': now.toIso8601String(),
    })!;
    expect(under.attempts, 0);
    expect(under.state, OutboxState.queued);
  });

  test('flaky network: fail twice, then succeed, same clientId, '
      'exact deterministic retry times', () async {
    final rpc = Rpc();
    var failuresLeft = 2;
    rpc.handler = (op, data) async {
      if (op == 'inbox') {
        return {
          'rooms': [roomJson('g1')],
          'nextCursor': null,
        };
      }
      if (op == 'send') {
        rpc.sent.add(data);
        if (failuresLeft-- > 0) {
          throw const ConnectedFailure('network_unavailable');
        }
        return {
          'event': eventJson('g1', 11, clientId: data['clientId'] as String),
        };
      }
      return {};
    };
    final c = controller(rpc); // jitter 0: fully deterministic
    await c.loadInbox(refresh: true);
    expect(await c.sendMessage('g1', 'hi', clientId: 'flaky-1'), isFalse);
    var entry = c.outboxEntries.single;
    expect(entry.state, OutboxState.queued);
    expect(entry.nextRetryAt, now.add(const Duration(seconds: 2)));
    final bubble = c.messagesFor('g1').single;
    expect(bubble.pending, isTrue);
    expect(bubble.queued, isTrue); // queued, never sent/delivered

    // Not due yet: flush is a no-op.
    expect(await c.flushOutbox(), 0);
    expect(rpc.sent.length, 1);

    now = now.add(const Duration(seconds: 2));
    expect(await c.flushOutbox(), 0); // second failure
    entry = c.outboxEntries.single;
    expect(entry.attempts, 2);
    expect(entry.nextRetryAt, now.add(const Duration(seconds: 4)));

    now = now.add(const Duration(seconds: 4));
    expect(await c.flushOutbox(), 1); // succeeds
    expect(c.outboxEntries, isEmpty);
    expect(rpc.sent.map((s) => s['clientId']).toSet(), {'flaky-1'});
    final done = c.messagesFor('g1').single;
    expect(done.pending, isFalse);
    expect(done.queued, isFalse);
  });

  test('injected jitter source drives retry delay exactly', () async {
    final rpc = Rpc();
    rpc.handler = (op, data) async {
      if (op == 'inbox') {
        return {
          'rooms': [roomJson('g1')],
          'nextCursor': null,
        };
      }
      throw const ConnectedFailure('network_unavailable');
    };
    final c = controller(rpc, jitter: 1); // max jitter: +25%
    await c.loadInbox(refresh: true);
    expect(await c.sendMessage('g1', 'hi', clientId: 'jit-1'), isFalse);
    expect(
      c.outboxEntries.single.nextRetryAt,
      now.add(const Duration(milliseconds: 2500)),
    );
  });

  test('send timeout: stays queued, late ack ignored, retry dedupes', () async {
    final rpc = Rpc();
    final gate = Completer<dynamic>();
    var sends = 0;
    rpc.handler = (op, data) async {
      if (op == 'inbox') {
        return {
          'rooms': [roomJson('g1')],
          'nextCursor': null,
        };
      }
      if (op == 'send') {
        rpc.sent.add(data);
        sends++;
        if (sends == 1) return gate.future; // transport hangs
        return {
          'event': eventJson('g1', 11, clientId: data['clientId'] as String),
        };
      }
      return {};
    };
    final c = controller(rpc, sendTimeout: const Duration(milliseconds: 20));
    await c.loadInbox(refresh: true);
    expect(await c.sendMessage('g1', 'hi', clientId: 'slow-1'), isFalse);
    final entry = c.outboxEntries.single;
    expect(entry.state, OutboxState.queued);
    expect(entry.lastErrorCode, 'timeout');
    expect(c.messagesFor('g1').single.queued, isTrue);

    // The hung submission finally acks: it must not retroactively
    // mark the entry sent or create a bubble out of band.
    gate.complete({'event': eventJson('g1', 11, clientId: 'slow-1')});
    await Future<void>.delayed(Duration.zero);
    await Future<void>.delayed(Duration.zero);
    expect(c.outboxEntries.length, 1);
    expect(c.messagesFor('g1').single.pending, isTrue);

    // Retry reuses the clientId; server dedupe yields one bubble.
    expect(await c.retryPending('g1', 'slow-1'), isTrue);
    expect(rpc.sent.map((s) => s['clientId']).toSet(), {'slow-1'});
    expect(c.outboxEntries, isEmpty);
    expect(c.messagesFor('g1').length, 1);
    expect(c.messagesFor('g1').single.pending, isFalse);
  });

  test('partial/malformed acks never confirm a send', () async {
    final badAcks = <dynamic>[
      <String, dynamic>{}, // no event at all
      {'event': eventJson('g1', 11, clientId: 'someone-else')},
      {
        'event': {
          'id': 'e11',
          'room': 'g1',
          'sender': 'me',
          'clientId': 'partial-1',
          // seq missing: not a server acceptance we can trust
        },
      },
      {'event': eventJson('other-room', 11, clientId: 'partial-1')},
    ];
    for (final ack in badAcks) {
      final rpc = Rpc();
      rpc.handler = (op, data) async {
        if (op == 'inbox') {
          return {
            'rooms': [roomJson('g1')],
            'nextCursor': null,
          };
        }
        if (op == 'send') return ack;
        return {};
      };
      final c = controller(rpc);
      await c.loadInbox(refresh: true);
      expect(
        await c.sendMessage('g1', 'hi', clientId: 'partial-1'),
        isFalse,
        reason: 'ack: $ack',
      );
      final entry = c.outboxEntries.single;
      expect(entry.state, OutboxState.queued);
      expect(entry.lastErrorCode, 'bad_ack');
      expect(c.messagesFor('g1').single.pending, isTrue);
      expect(c.messagesFor('g1').single.queued, isTrue);
    }
  });

  test(
    'sync echo confirms ack-lost send; outbox cleared, one bubble',
    () async {
      final rpc = Rpc();
      rpc.handler = (op, data) async {
        if (op == 'inbox') {
          return {
            'rooms': [roomJson('g1')],
            'nextCursor': null,
          };
        }
        if (op == 'send') {
          rpc.sent.add(data);
          // Server accepted, ack lost on the wire.
          throw const ConnectedFailure('network_unavailable');
        }
        if (op == 'sync_all') {
          return {
            'rooms': {
              'g1': {
                'rev': 1,
                'floor': 0,
                'events': [eventJson('g1', 1, clientId: 'echo-1')],
                'next': 1,
                'more': false,
                'receipts': <dynamic>[],
              },
            },
          };
        }
        return {};
      };
      final c = controller(rpc);
      await c.loadInbox(refresh: true);
      expect(await c.sendMessage('g1', 'hi', clientId: 'echo-1'), isFalse);
      expect(c.outboxEntries.length, 1);
      await c.syncAll();
      expect(c.outboxEntries, isEmpty);
      expect(c.messagesFor('g1').length, 1);
      expect(c.messagesFor('g1').single.pending, isFalse);
      // Nothing left to resend.
      now = now.add(const Duration(minutes: 5));
      expect(await c.flushOutbox(), 0);
      expect(rpc.sent.length, 1);
    },
  );

  test('sync merge: out-of-order + duplicates in one batch', () async {
    final rpc = Rpc();
    rpc.handler = (op, data) async {
      if (op == 'inbox') {
        return {
          'rooms': [roomJson('g1', seq: 3)],
          'nextCursor': null,
        };
      }
      if (op == 'sync_all') {
        return {
          'rooms': {
            'g1': {
              'rev': 1,
              'floor': 0,
              'events': [
                eventJson('g1', 3),
                eventJson('g1', 1),
                eventJson('g1', 2),
                eventJson('g1', 2),
                eventJson('g1', 1),
              ],
              'next': 3,
              'more': false,
              'receipts': <dynamic>[],
            },
          },
        };
      }
      return {};
    };
    final c = controller(rpc);
    await c.loadInbox(refresh: true);
    await c.syncAll();
    expect(c.roomError('g1'), isNull);
    expect(c.cursorFor('g1'), 3);
    expect(c.messagesFor('g1').map((m) => m.seq), [1, 2, 3]);
    expect(c.droppedDuplicates, greaterThanOrEqualTo(2));
  });

  test('sync gap filled by out-of-order duplicate slice', () async {
    final rpc = Rpc();
    rpc.handler = (op, data) async {
      if (op == 'inbox') {
        return {
          'rooms': [roomJson('g1', seq: 3)],
          'nextCursor': null,
        };
      }
      if (op == 'sync_all') {
        return {
          'rooms': {
            'g1': {
              'rev': 1,
              'floor': 0,
              'events': [eventJson('g1', 2), eventJson('g1', 3)],
              'next': 3,
              'more': false,
              'receipts': <dynamic>[],
            },
          },
        };
      }
      if (op == 'sync') {
        return {
          'events': [
            eventJson('g1', 3),
            eventJson('g1', 1),
            eventJson('g1', 2),
            eventJson('g1', 2),
          ],
        };
      }
      return {};
    };
    final c = controller(rpc);
    await c.loadInbox(refresh: true);
    await c.syncAll();
    expect(c.roomError('g1'), isNull);
    expect(c.cursorFor('g1'), 3);
    expect(c.messagesFor('g1').map((m) => m.seq), [1, 2, 3]);
  });

  test('pre-ingested seq ahead of cursor does not stall sync; '
      'server copy wins', () async {
    final store = AccountLocalStore(InMemoryStorageBackend());
    await store.save(
      'me',
      PersistedAccountState(
        rooms: [roomJson('g1')],
        cursors: const {'g1': 0},
        events: {
          'g1': [eventJson('g1', 1, id: 'stale-local')],
        },
      ),
    );
    final rpc = Rpc();
    rpc.handler = (op, data) async {
      if (op == 'sync_all') {
        return {
          'rooms': {
            'g1': {
              'rev': 1,
              'floor': 0,
              'events': [
                {
                  'id': 'srv-1',
                  'room': 'g1',
                  'seq': 1,
                  'kind': 'message',
                  'sender': 'nila',
                  'envelope': enc('server version'),
                },
                eventJson('g1', 2),
              ],
              'next': 2,
              'more': false,
              'receipts': <dynamic>[],
            },
          },
        };
      }
      return {};
    };
    final c = controller(rpc, store: store);
    await c.restoreLocal();
    await c.syncAll();
    expect(c.roomError('g1'), isNull);
    expect(c.cursorFor('g1'), 2);
    expect(c.messagesFor('g1').map((m) => m.seq), [1, 2]);
    expect(c.messagesFor('g1').first.text, 'server version');
  });

  test('restart: draft + failed entry restored honestly, '
      'manual retry reuses clientId', () async {
    final store = AccountLocalStore(InMemoryStorageBackend());
    final rpc1 = Rpc();
    rpc1.handler = (op, data) async {
      if (op == 'inbox') {
        return {
          'rooms': [roomJson('g1')],
          'nextCursor': null,
        };
      }
      if (op == 'send') throw const ConnectedFailure('invalid_request');
      return {};
    };
    final c1 = controller(rpc1, store: store);
    await c1.loadInbox(refresh: true);
    c1.setDraft('g1', 'draft across restart');
    expect(await c1.sendMessage('g1', 'hi', clientId: 'keep-1'), isFalse);
    await c1.persistLocal();

    // Simulate process death: in-session vault gone.
    DraftVault.clearAccount('me');
    final rpc2 = Rpc();
    final c2 = controller(rpc2, store: store);
    await c2.restoreLocal();
    expect(c2.draftFor('g1'), 'draft across restart');
    expect(c2.failedOutboxCount, 1);
    expect(c2.queuedCount, 0);
    final bubble = c2.messagesFor('g1').single;
    expect(bubble.pending, isTrue);
    expect(bubble.failed, isTrue);
    expect(bubble.queued, isFalse); // failed, not delivered/sent

    expect(await c2.retryPending('g1', 'keep-1'), isTrue);
    expect(rpc2.sent.single['clientId'], 'keep-1');
    expect(c2.outboxEntries, isEmpty);
  });

  test('restart: outbox entry already confirmed in restored '
      'events is dropped, never resent', () async {
    final store = AccountLocalStore(InMemoryStorageBackend());
    await store.save(
      'me',
      PersistedAccountState(
        rooms: [roomJson('g1')],
        cursors: const {'g1': 1},
        events: {
          'g1': [eventJson('g1', 1, clientId: 'done-1')],
        },
        outbox: [
          OutboxEntry(
            clientId: 'done-1',
            room: 'g1',
            revision: 1,
            envelope: enc('synthetic 1'),
            attempts: 1,
            createdAt: now,
          ),
        ],
      ),
    );
    final rpc = Rpc();
    final c = controller(rpc, store: store);
    await c.restoreLocal();
    expect(c.outboxEntries, isEmpty);
    expect(await c.flushOutbox(force: true), 0);
    expect(rpc.sent, isEmpty);
    expect(c.messagesFor('g1').length, 1);
    expect(c.messagesFor('g1').single.pending, isFalse);
  });

  test('persisted state serialize/restore round-trip keeps '
      'drafts and failed outbox honest', () {
    final state = PersistedAccountState(
      rooms: [roomJson('g1')],
      cursors: const {'g1': 4},
      drafts: const {'g1': 'round trip draft'},
      outbox: [
        OutboxEntry(
          clientId: 'rt-1',
          room: 'g1',
          revision: 1,
          envelope: enc('hi'),
          attempts: 2,
          state: OutboxState.failed,
          createdAt: now,
          lastErrorCode: 'invalid_request',
        ),
      ],
    );
    final decoded = PersistedAccountState.fromJson(
      (jsonDecode(jsonEncode(state.toJson())) as Map).cast<String, dynamic>(),
    );
    expect(decoded.cursors['g1'], 4);
    expect(decoded.drafts['g1'], 'round trip draft');
    final entry = decoded.outbox.single;
    expect(entry.clientId, 'rt-1');
    expect(entry.state, OutboxState.failed);
    expect(entry.attempts, 2);
    expect(entry.lastErrorCode, 'invalid_request');
  });

  test('exhausted auto-retry stops; manual retry still works', () async {
    final rpc = Rpc();
    var failing = true;
    rpc.handler = (op, data) async {
      if (op == 'inbox') {
        return {
          'rooms': [roomJson('g1')],
          'nextCursor': null,
        };
      }
      if (op == 'send') {
        rpc.sent.add(data);
        if (failing) throw const ConnectedFailure('network_unavailable');
        return {
          'event': eventJson('g1', 11, clientId: data['clientId'] as String),
        };
      }
      return {};
    };
    final c = controller(rpc);
    await c.loadInbox(refresh: true);
    expect(await c.sendMessage('g1', 'hi', clientId: 'tired-1'), isFalse);
    for (var i = 0; i < OutboxEntry.maxAttempts; i++) {
      now = now.add(const Duration(minutes: 2));
      await c.flushOutbox();
    }
    expect(rpc.sent.length, OutboxEntry.maxAttempts);
    expect(c.failedOutboxCount, 1);
    expect(c.messagesFor('g1').single.failed, isTrue);
    expect(c.messagesFor('g1').single.queued, isFalse);
    // No further automatic attempts, however much time passes.
    now = now.add(const Duration(days: 1));
    expect(await c.flushOutbox(), 0);
    expect(rpc.sent.length, OutboxEntry.maxAttempts);

    failing = false;
    expect(await c.retryPending('g1', 'tired-1'), isTrue);
    expect(rpc.sent.last['clientId'], 'tired-1');
    expect(c.outboxEntries, isEmpty);
  });

  test('persisted drafts share the DraftStore bound', () async {
    final store = AccountLocalStore(InMemoryStorageBackend());
    final c = controller(Rpc(), store: store);
    await c.loadInbox(refresh: true);
    for (var i = 0; i < DraftStore.defaultMaxEntries + 5; i++) {
      c.setDraft('room$i', 'draft $i');
    }
    await c.persistLocal();
    final persisted = (await store.load('me')).state;
    expect(persisted.drafts.length, DraftStore.defaultMaxEntries);
    expect(persisted.drafts.containsKey('room0'), isFalse);
    expect(
      persisted.drafts['room${DraftStore.defaultMaxEntries + 4}'],
      'draft ${DraftStore.defaultMaxEntries + 4}',
    );
  });
}
