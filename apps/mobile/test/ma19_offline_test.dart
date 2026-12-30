import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m04/connected.dart';
import 'package:orbit/m04/storage.dart' hide Json;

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

Json eventJson(String room, int seq, {String? clientId}) => {
  'id': 'e$seq-$room',
  'room': room,
  'seq': seq,
  'kind': 'message',
  'sender': clientId == null ? 'nila' : 'me',
  'envelope': enc('synthetic $seq'),
  if (clientId != null) 'clientId': clientId,
};

/// Scripted synthetic RPC for MA19 failure scenarios.
class Rpc {
  final List<String> rooms;
  final List<Json> sent = [];
  String? sendError;
  int seq = 10;
  Future<dynamic> Function(String op, Json data)? handler;
  Rpc([this.rooms = const ['g1']]);

  Future<dynamic> call(String op, Json data) async {
    if (handler != null) return handler!(op, data);
    switch (op) {
      case 'inbox':
        return {
          'rooms': [for (final r in rooms) roomJson(r)],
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
        if (sendError != null) throw ConnectedFailure(sendError!);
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

class ThrowingBackend extends InMemoryStorageBackend {
  @override
  Future<void> write(String key, String value) async =>
      throw StateError('disk full (synthetic)');
}

void main() {
  var now = DateTime.utc(2026, 12, 22, 12);
  MultiRoomController controller(
    Rpc rpc, {
    String account = 'me',
    AccountLocalStore? store,
  }) => MultiRoomController(
    rpc: rpc.call,
    accountId: account,
    localStore: store,
    clock: () => now,
  );

  setUp(() => now = DateTime.utc(2026, 12, 22, 12));

  test('permanent server rejection fails immediately, manual retry '
      'reuses clientId', () async {
    final rpc = Rpc()..sendError = 'invalid_request';
    final c = controller(rpc);
    await c.loadInbox(refresh: true);
    expect(await c.sendMessage('g1', 'hi', clientId: 'cid-p'), isFalse);
    expect(c.failedOutboxCount, 1);
    expect(c.queuedCount, 0);
    expect(c.outboxEntries.single.lastErrorCode, 'invalid_request');
    // No automatic retry burns attempts on a permanent rejection.
    now = now.add(const Duration(minutes: 5));
    expect(await c.flushOutbox(), 0);
    rpc.sendError = null;
    expect(await c.retryPending('g1', 'cid-p'), isTrue);
    expect(rpc.sent.single['clientId'], 'cid-p');
    expect(c.outboxEntries, isEmpty);
  });

  test('rate_limited waits out the window, stays queued', () async {
    final rpc = Rpc()..sendError = 'rate_limited';
    final c = controller(rpc);
    await c.loadInbox(refresh: true);
    expect(await c.sendMessage('g1', 'hi', clientId: 'cid-r'), isFalse);
    final entry = c.outboxEntries.single;
    expect(entry.state, OutboxState.queued);
    expect(
      entry.nextRetryAt!.difference(now).inSeconds,
      greaterThanOrEqualTo(30),
    );
    expect(c.messagesFor('g1').single.queued, isTrue);
  });

  test('queue full rejects new send, keeps queued entries', () async {
    final rpc = Rpc();
    final c = controller(rpc);
    await c.loadInbox(refresh: true);
    for (var i = 0; i < OutboxEntry.maxOutboxEntries; i++) {
      c.addPending('g1', {
        'clientId': 'q$i',
        'text': 'synthetic',
        'failed': false,
        'outbox': OutboxEntry(
          clientId: 'q$i',
          room: 'g1',
          revision: 1,
          envelope: enc('synthetic'),
          createdAt: now,
        ),
      });
    }
    expect(c.outboxFull, isTrue);
    expect(await c.sendMessage('g1', 'one more'), isFalse);
    expect(c.outboxEntries.length, OutboxEntry.maxOutboxEntries);
    expect(rpc.sent, isEmpty);
  });

  test('duplicate clientId never creates a second outbox entry', () async {
    final rpc = Rpc()..sendError = 'network_unavailable';
    final c = controller(rpc);
    await c.loadInbox(refresh: true);
    expect(await c.sendMessage('g1', 'hi', clientId: 'dup'), isFalse);
    expect(await c.sendMessage('g1', 'hi', clientId: 'dup'), isFalse);
    expect(c.outboxEntries.length, 1);
  });

  test('clock skew: far-future retry is due, clamp and labels sane', () {
    final entry = OutboxEntry(
      clientId: 's',
      room: 'g1',
      envelope: enc('x'),
      attempts: 1,
      createdAt: now,
      nextRetryAt: now.add(const Duration(days: 2)),
    );
    expect(entry.dueAt(now), isTrue);
    expect(entry.clampRetryWindow(now), isTrue);
    expect(
      entry.nextRetryAt!.isAfter(now.add(OutboxEntry.maxBackoff)),
      isFalse,
    );
    expect(
      formatLastSynced(now.add(const Duration(hours: 3)), now),
      'just now',
    );
  });

  test('cursor_ahead resets room and resyncs from floor', () async {
    final rpc = Rpc();
    var syncCalls = 0;
    rpc.handler = (op, data) async {
      if (op == 'inbox') {
        return {
          'rooms': [roomJson('g1', seq: 5)],
          'nextCursor': null,
        };
      }
      if (op == 'sync_all') {
        syncCalls++;
        if (syncCalls == 1) {
          return {
            'rooms': {
              'g1': {'error': 'cursor_ahead'},
            },
          };
        }
        return {
          'rooms': {
            'g1': {
              'rev': 1,
              'floor': 0,
              'events': [eventJson('g1', 1)],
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
    await c.syncAll();
    expect(c.cursorResetRooms, contains('g1'));
    expect(c.cursorFor('g1'), 1);
    expect(c.messagesFor('g1').length, 1);
    expect(c.roomError('g1'), isNull);
  });

  test(
    'sync gap is filled via sync op, cursor advances contiguously',
    () async {
      final rpc = Rpc();
      rpc.handler = (op, data) async {
        if (op == 'inbox') {
          return {
            'rooms': [roomJson('g1', seq: 3)],
            'nextCursor': null,
          };
        }
        if (op == 'sync_all') {
          // Event seq 1 missing: gap at expected 1.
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
          expect(data['after'], 0);
          return {
            'events': [
              eventJson('g1', 1),
              eventJson('g1', 2),
              eventJson('g1', 3),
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
    },
  );

  test('partial sync persists applied batch before later failure', () async {
    final rooms = [for (var i = 0; i < 21; i++) 'r$i'];
    final rpc = Rpc(rooms);
    var syncCalls = 0;
    rpc.handler = (op, data) async {
      if (op == 'inbox') {
        return {
          'rooms': [for (final r in rooms) roomJson(r)],
          'nextCursor': null,
        };
      }
      if (op == 'sync_all') {
        syncCalls++;
        if (syncCalls > 1) throw const ConnectedFailure('network_unavailable');
        final cursors = (data['cursors'] as Map).cast<String, dynamic>();
        return {
          'rooms': {
            for (final r in cursors.keys)
              r: {
                'rev': 1,
                'floor': 0,
                'events': [eventJson(r, 1)],
                'next': 1,
                'more': false,
                'receipts': <dynamic>[],
              },
          },
        };
      }
      return {};
    };
    final store = AccountLocalStore(InMemoryStorageBackend());
    final c = controller(rpc, store: store);
    // MA44: 21 rooms need an explicit limit within 1..50.
    await c.loadInbox(limit: 50, refresh: true);
    await expectLater(c.syncAll(), throwsA(isA<ConnectedFailure>()));
    await c.persistLocal();
    final persisted = (await store.load('me')).state;
    expect(persisted.cursors['r0'], 1);
    expect(persisted.events['r0']?.length, 1);
  });

  test('account switch mid-flush never sends previous account queue', () async {
    final rpc = Rpc(['g1', 'g2']);
    late MultiRoomController c;
    rpc.handler = (op, data) async {
      if (op == 'inbox') {
        return {
          'rooms': [roomJson('g1'), roomJson('g2')],
          'nextCursor': null,
        };
      }
      if (op == 'send') {
        rpc.sent.add(data);
        unawaited(c.switchAccount('other'));
        return {
          'event': eventJson(
            data['room'] as String,
            11,
            clientId: data['clientId'] as String,
          ),
        };
      }
      return {};
    };
    c = controller(rpc);
    await c.loadInbox(refresh: true);
    for (final (room, id) in [('g1', 'a1'), ('g2', 'a2')]) {
      c.addPending(room, {
        'clientId': id,
        'text': 'synthetic',
        'failed': false,
        'outbox': OutboxEntry(
          clientId: id,
          room: room,
          revision: 1,
          envelope: enc('synthetic'),
          createdAt: now,
        ),
      });
    }
    await c.flushOutbox(force: true);
    expect(rpc.sent.length, 1);
    expect(c.accountId, 'other');
    expect(c.outboxEntries, isEmpty);
  });

  test('concurrent flush submits an entry only once', () async {
    final rpc = Rpc();
    final gate = Completer<void>();
    rpc.handler = (op, data) async {
      if (op == 'inbox') {
        return {
          'rooms': [roomJson('g1')],
          'nextCursor': null,
        };
      }
      if (op == 'send') {
        rpc.sent.add(data);
        await gate.future;
        return {
          'event': eventJson('g1', 11, clientId: data['clientId'] as String),
        };
      }
      return {};
    };
    final c = controller(rpc);
    await c.loadInbox(refresh: true);
    c.addPending('g1', {
      'clientId': 'once',
      'text': 'synthetic',
      'failed': false,
      'outbox': OutboxEntry(
        clientId: 'once',
        room: 'g1',
        revision: 1,
        envelope: enc('synthetic'),
        createdAt: now,
      ),
    });
    final first = c.flushOutbox(force: true);
    final second = c.flushOutbox(force: true);
    gate.complete();
    await Future.wait([first, second]);
    expect(rpc.sent.length, 1);
    expect(c.outboxEntries, isEmpty);
  });

  test(
    'ack lost mid-send: retry same clientId, server dedupe, one bubble',
    () async {
      final rpc = Rpc();
      final accepted = <String, Json>{};
      var dropAck = true;
      rpc.handler = (op, data) async {
        if (op == 'inbox') {
          return {
            'rooms': [roomJson('g1')],
            'nextCursor': null,
          };
        }
        if (op == 'send') {
          final id = data['clientId'] as String;
          final event = accepted.putIfAbsent(
            id,
            () => eventJson('g1', 11, clientId: id),
          );
          if (dropAck) {
            dropAck = false;
            throw const ConnectedFailure('network_unavailable');
          }
          return {'event': event};
        }
        return {};
      };
      final c = controller(rpc);
      await c.loadInbox(refresh: true);
      expect(await c.sendMessage('g1', 'hi', clientId: 'ack-1'), isFalse);
      expect(await c.retryPending('g1', 'ack-1'), isTrue);
      expect(accepted.length, 1);
      expect(c.messagesFor('g1').length, 1);
      expect(c.messagesFor('g1').single.pending, isFalse);
    },
  );

  test(
    'kill/restart: queued entry restored once, flush reuses clientId',
    () async {
      final store = AccountLocalStore(InMemoryStorageBackend());
      final entry = OutboxEntry(
        clientId: 'restart-1',
        room: 'g1',
        revision: 1,
        envelope: enc('synthetic'),
        attempts: 1,
        createdAt: now,
        nextRetryAt: now.add(const Duration(days: 1)), // clock moved
      );
      await store.save(
        'me',
        PersistedAccountState(
          rooms: [roomJson('g1')],
          cursors: const {'g1': 1},
          outbox: [entry, entry], // duplicated persisted entry
        ),
      );
      final rpc = Rpc();
      final c = controller(rpc, store: store);
      await c.restoreLocal();
      expect(c.outboxEntries.length, 1);
      expect(
        c.outboxEntries.single.dueAt(now.add(const Duration(minutes: 2))),
        isTrue,
      );
      now = now.add(const Duration(minutes: 2));
      expect(await c.flushOutbox(), 1);
      expect(rpc.sent.single['clientId'], 'restart-1');
    },
  );

  test('revocation mid-flush stops cleanly and wipes durable state', () async {
    final store = AccountLocalStore(InMemoryStorageBackend());
    final rpc = Rpc(['g1', 'g2']);
    var sends = 0;
    rpc.handler = (op, data) async {
      if (op == 'inbox') {
        return {
          'rooms': [roomJson('g1'), roomJson('g2')],
          'nextCursor': null,
        };
      }
      if (op == 'send') {
        sends++;
        if (sends > 1) throw const ConnectedFailure('sign_in');
        return {
          'event': eventJson(
            data['room'] as String,
            11,
            clientId: data['clientId'] as String,
          ),
        };
      }
      return {};
    };
    final c = controller(rpc, store: store);
    await c.loadInbox(refresh: true);
    await c.persistLocal();
    for (final (room, id) in [('g1', 'v1'), ('g2', 'v2')]) {
      c.addPending(room, {
        'clientId': id,
        'text': 'synthetic',
        'failed': false,
        'outbox': OutboxEntry(
          clientId: id,
          room: room,
          revision: 1,
          envelope: enc('synthetic'),
          createdAt: now,
        ),
      });
    }
    expect(await c.flushOutbox(force: true), 1);
    expect(c.isRevoked, isTrue);
    expect(c.outboxEntries, isEmpty);
    await c.persistLocal();
    expect((await store.load('me')).state.rooms, isEmpty);
  });

  test('durable write failure is surfaced, not hidden', () async {
    final store = AccountLocalStore(ThrowingBackend());
    final c = controller(Rpc(), store: store);
    await c.loadInbox(refresh: true);
    await c.persistLocal();
    expect(c.persistFailed, isTrue);
  });
}
