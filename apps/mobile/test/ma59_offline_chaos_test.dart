import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/network.dart';
import 'package:orbit/m04/connected.dart';
import 'package:orbit/m04/storage.dart' hide Json;

/// MA59 offline chaos: multi-message / multi-room flaky
/// transport over the existing outbox, sync, history and draft
/// code. Synthetic data and scripted fake transport only.
/// Invariants under chaos: a failed, partial, timed-out or
/// unacked send is never marked sent/delivered; duplicate
/// acks/events never create a second bubble; per-room order
/// is preserved; drafts survive failures, sync gaps, history
/// paging and restarts. Shipped feature flags stay off (the
/// one history-controller test injects the flag in the test
/// harness only, as a_ui_02 does; the default is asserted).
String enc(String t) => base64Url.encode(utf8.encode(t)).replaceAll('=', '');

Json roomJson(String id, {int seq = 0, int floor = 0}) => {
  'room': id,
  'kind': 'group',
  'owner': 'me',
  'rev': 1,
  'seq': seq,
  'floor': floor,
  'members': ['me', 'nila'],
  'unread': 0,
  'pinned': false,
  'archived': false,
  'muteUntil': null,
  'lastMessage': null,
};

Json eventJson(
  String room,
  int seq, {
  String? clientId,
  String? id,
  String sender = 'nila',
  String? text,
}) => {
  'id': id ?? 'e$seq-$room',
  'room': room,
  'seq': seq,
  'kind': 'message',
  'sender': clientId == null ? sender : 'me',
  'envelope': enc(text ?? 'synthetic $seq'),
  if (clientId != null) 'clientId': clientId,
};

Json syncPayload(List<Json> events, {int? next, bool more = false}) => {
  'rev': 1,
  'floor': 0,
  'events': events,
  'next': next ?? (events.isEmpty ? 0 : events.last['seq']),
  'more': more,
  'receipts': <dynamic>[],
};

/// Exact MA37 history event shape.
Json histMsg(int seq) => {
  'id': 'e$seq',
  'room': 'g1',
  'seq': seq,
  'sender': 'nila',
  'deviceId': 'dev-nila',
  'clientId': 'seed-$seq',
  'rev': 1,
  'envelope': enc('msg $seq'),
  'reply': null,
  'kind': 'message',
  'target': null,
  'at': '2026-12-26T10:00:00Z',
};

Json histPage(List<Json> newestFirst, {int? nextBefore, bool more = false}) => {
  'rev': 1,
  'floor': 0,
  'events': newestFirst,
  'nextBefore': nextBefore,
  'more': more,
};

class ChaosRpc {
  ChaosRpc(this.rooms);
  final List<Json> rooms;
  final List<Json> sent = [];
  final List<(String, Json)> calls = [];
  Future<dynamic> Function(String op, Json data)? handler;

  List<String> get sentIds => [for (final s in sent) s['clientId'] as String];

  Future<dynamic> call(String op, Json data) async {
    calls.add((op, data));
    if (handler != null) return handler!(op, data);
    if (op == 'inbox') return {'rooms': rooms, 'nextCursor': null};
    return {};
  }
}

void main() {
  var now = DateTime.utc(2026, 12, 26, 12);
  setUp(() {
    now = DateTime.utc(2026, 12, 26, 12);
    DraftVault.clearAccount('me');
  });
  tearDown(() => DraftVault.clearAccount('me'));

  MultiRoomController controller(
    ChaosRpc rpc, {
    AccountLocalStore? store,
    Duration sendTimeout = const Duration(seconds: 30),
    HistoryBackendFlags historyFlags = const HistoryBackendFlags(),
    BackendHistoryRepository? historyRepository,
  }) {
    final c = MultiRoomController(
      rpc: rpc.call,
      accountId: 'me',
      localStore: store,
      clock: () => now,
      jitterSource: () => 0,
      sendTimeout: sendTimeout,
      historyFlags: historyFlags,
      historyRepository: historyRepository,
    );
    addTearDown(c.dispose);
    return c;
  }

  ChaosRpc rpcFor(List<String> roomIds, {int seq = 0}) =>
      ChaosRpc([for (final id in roomIds) roomJson(id, seq: seq)]);

  /// Pending bubbles for [room], in projected order. Every one
  /// must be honestly pending (queued or failed), never
  /// presented as confirmed.
  List<ConnectedMessage> pending(MultiRoomController c, String room) {
    final list = c
        .messagesFor(room, window: 1 << 30)
        .where((m) => m.pending)
        .toList();
    for (final m in list) {
      expect(m.queued || m.failed, isTrue, reason: '${m.clientId} honest');
    }
    return list;
  }

  test('shipped history flag default stays off', () {
    expect(const HistoryBackendFlags().effectiveBackendHistory, isFalse);
    final c = controller(rpcFor(['g1']));
    expect(c.backendHistoryEnabled, isFalse);
  });

  test('fail twice then succeed: later same-room send never '
      'overtakes, other room unblocked, drafts preserved', () async {
    final rpc = rpcFor(['g1', 'g2']);
    final seqByRoom = {'g1': 10, 'g2': 20};
    var a1Failures = 2;
    rpc.handler = (op, data) async {
      if (op == 'inbox') return {'rooms': rpc.rooms, 'nextCursor': null};
      if (op == 'send') {
        rpc.sent.add(data);
        if (data['clientId'] == 'a1' && a1Failures-- > 0) {
          throw const ConnectedFailure('network_unavailable');
        }
        final room = data['room'] as String;
        return {
          'event': eventJson(
            room,
            seqByRoom[room] = seqByRoom[room]! + 1,
            clientId: data['clientId'] as String,
          ),
        };
      }
      return {};
    };
    final c = controller(rpc);
    await c.loadInbox(refresh: true);
    c.setDraft('g1', 'draft g1');
    c.setDraft('g2', 'draft g2');

    expect(await c.sendMessage('g1', 'first', clientId: 'a1'), isFalse);
    // a2 must queue behind a1, not leapfrog it onto the wire
    // (that would invert per-room order once a1 lands).
    expect(await c.sendMessage('g1', 'second', clientId: 'a2'), isFalse);
    expect(rpc.sentIds, ['a1']);
    expect(pending(c, 'g1').map((m) => m.clientId), ['a1', 'a2']);
    expect(pending(c, 'g1').every((m) => m.queued), isTrue);
    expect(c.outboxEntries.map((e) => e.attempts), [1, 0]);

    // Another room is not blocked by g1's queue.
    expect(await c.sendMessage('g2', 'other', clientId: 'b1'), isTrue);
    expect(rpc.sentIds, ['a1', 'b1']);

    // Not due yet: nothing moves, a2 still unattempted.
    expect(await c.flushOutbox(), 0);
    expect(rpc.sentIds, ['a1', 'b1']);

    now = now.add(const Duration(seconds: 2));
    expect(await c.flushOutbox(), 0); // a1 fails a second time
    expect(rpc.sentIds, ['a1', 'b1', 'a1']);
    expect(pending(c, 'g1').map((m) => m.clientId), ['a1', 'a2']);

    now = now.add(const Duration(seconds: 4));
    expect(await c.flushOutbox(), 2); // a1 then a2, in order
    expect(rpc.sentIds, ['a1', 'b1', 'a1', 'a1', 'a2']);
    expect(c.outboxEntries, isEmpty);
    final g1 = c.messagesFor('g1');
    expect(g1.map((m) => m.clientId), ['a1', 'a2']);
    expect(g1.map((m) => m.seq), [11, 12]);
    expect(g1.every((m) => !m.pending && !m.queued && !m.failed), isTrue);
    expect(c.draftFor('g1'), 'draft g1');
    expect(c.draftFor('g2'), 'draft g2');
  });

  test('same-timestamp queue flushes in creation order', () async {
    final rpc = rpcFor(['g1']);
    var online = false;
    var seq = 0;
    rpc.handler = (op, data) async {
      if (op == 'inbox') return {'rooms': rpc.rooms, 'nextCursor': null};
      if (op == 'send') {
        rpc.sent.add(data);
        if (!online) throw const ConnectedFailure('network_unavailable');
        return {
          'event': eventJson(
            'g1',
            ++seq,
            clientId: data['clientId'] as String,
            text: 'm$seq',
          ),
        };
      }
      return {};
    };
    final c = controller(rpc);
    await c.loadInbox(refresh: true);
    // All eight created at the same clock instant: ordering
    // must come from queue position, not an unstable sort.
    for (var i = 1; i <= 8; i++) {
      expect(await c.sendMessage('g1', 'm$i', clientId: 'm$i'), isFalse);
    }
    expect(rpc.sentIds, ['m1']); // rest queued behind it
    expect(c.outboxEntries.map((e) => e.clientId), [
      for (var i = 1; i <= 8; i++) 'm$i',
    ]);
    online = true;
    now = now.add(const Duration(seconds: 2));
    expect(await c.flushOutbox(), 8);
    expect(rpc.sentIds, ['m1', for (var i = 1; i <= 8; i++) 'm$i']);
    expect(c.messagesFor('g1').map((m) => m.seq), [1, 2, 3, 4, 5, 6, 7, 8]);
    expect(c.messagesFor('g1').map((m) => m.clientId), [
      for (var i = 1; i <= 8; i++) 'm$i',
    ]);
  });

  test('partial acks in a flush block later same-room entries, '
      'never confirm, other room proceeds', () async {
    final rpc = rpcFor(['g1', 'g2']);
    var phase = 'offline';
    rpc.handler = (op, data) async {
      if (op == 'inbox') return {'rooms': rpc.rooms, 'nextCursor': null};
      if (op == 'send') {
        rpc.sent.add(data);
        final id = data['clientId'] as String;
        if (phase == 'offline') {
          throw const ConnectedFailure('network_unavailable');
        }
        if (phase == 'partial' && id == 'a2') {
          // Ack for somebody else: not a confirmation of a2.
          return {'event': eventJson('g1', 99, clientId: 'someone-else')};
        }
        if (phase == 'hidden' && id == 'a2') {
          // A redacted stub is not a send confirmation either.
          return {
            'event': {'room': 'g1', 'seq': 12, 'rev': 1, 'kind': 'hidden'},
          };
        }
        final seq = {'a1': 11, 'a2': 12, 'a3': 13, 'b1': 21}[id]!;
        return {'event': eventJson(data['room'] as String, seq, clientId: id)};
      }
      return {};
    };
    final c = controller(rpc);
    await c.loadInbox(refresh: true);
    c.setDraft('g1', 'keep me');
    await c.sendMessage('g1', 'a1', clientId: 'a1');
    await c.sendMessage('g1', 'a2', clientId: 'a2');
    await c.sendMessage('g1', 'a3', clientId: 'a3');
    await c.sendMessage('g2', 'b1', clientId: 'b1');
    expect(rpc.sentIds, ['a1', 'b1']);

    phase = 'partial';
    now = now.add(const Duration(seconds: 2));
    expect(await c.flushOutbox(), 2); // a1 + b1 only
    expect(rpc.sentIds, ['a1', 'b1', 'a1', 'a2', 'b1']); // a3 blocked
    expect(pending(c, 'g1').map((m) => m.clientId), ['a2', 'a3']);
    expect(
      c.outboxEntries.firstWhere((e) => e.clientId == 'a2').lastErrorCode,
      'bad_ack',
    );
    expect(c.publicReadCount('g1', 11), 0); // ack != delivered/read

    phase = 'hidden';
    now = now.add(const Duration(seconds: 2));
    expect(await c.flushOutbox(), 0);
    expect(rpc.sentIds.last, 'a2'); // a3 still never attempted
    expect(pending(c, 'g1').map((m) => m.clientId), ['a2', 'a3']);

    phase = 'healed';
    now = now.add(const Duration(seconds: 4));
    expect(await c.flushOutbox(), 2);
    expect(rpc.sentIds.sublist(6), ['a2', 'a3']);
    expect(c.messagesFor('g1').map((m) => m.seq), [11, 12, 13]);
    expect(c.outboxEntries, isEmpty);
    expect(c.draftFor('g1'), 'keep me');
  });

  test('duplicate ack, duplicate sync echo and duplicate '
      'clientId under a new seq make one bubble', () async {
    final rpc = rpcFor(['g1'], seq: 3);
    var syncCalls = 0;
    rpc.handler = (op, data) async {
      if (op == 'inbox') return {'rooms': rpc.rooms, 'nextCursor': null};
      if (op == 'send') {
        rpc.sent.add(data);
        return {'event': eventJson('g1', 1, clientId: 'dup-1')};
      }
      if (op == 'sync_all') {
        syncCalls++;
        return {
          'rooms': {
            'g1': {
              ...syncPayload([
                eventJson('g1', 1, clientId: 'dup-1'),
                // Same submission replayed under a new id/seq:
                // still the same message, never a second bubble.
                eventJson('g1', 2, clientId: 'dup-1', id: 'e2-replay'),
                eventJson('g1', 3),
              ], next: 3),
              'receipts': [
                {'accountId': 'nila', 'through': 3},
                {'accountId': 'nila', 'through': 3},
                {'accountId': 'me', 'through': 3},
              ],
            },
          },
        };
      }
      return {};
    };
    final c = controller(rpc);
    await c.loadInbox(refresh: true);
    expect(await c.sendMessage('g1', 'hi', clientId: 'dup-1'), isTrue);
    await c.syncAll();
    expect(c.cursorFor('g1'), 3); // advanced over the replay slot
    expect(c.messagesFor('g1').map((m) => m.seq), [1, 3]);
    expect(c.messagesFor('g1').where((m) => m.clientId == 'dup-1').length, 1);
    expect(c.droppedDuplicates, greaterThanOrEqualTo(2));
    expect(c.publicReadCount('g1', 1), 1); // duplicate receipt != 2
    // Replaying the whole sync payload changes nothing.
    await c.syncAll();
    expect(syncCalls, 2);
    expect(c.cursorFor('g1'), 3);
    expect(c.messagesFor('g1').map((m) => m.seq), [1, 3]);
  });

  test('reordered sync pages across more-rounds merge in seq '
      'order with duplicates dropped', () async {
    final rpc = rpcFor(['g1'], seq: 6);
    final pages = [
      // Future page first: gap at 1, nothing may apply yet.
      syncPayload(
        [
          eventJson('g1', 5),
          eventJson('g1', 4),
          eventJson('g1', 6),
          eventJson('g1', 5),
        ],
        next: 6,
        more: true,
      ),
      syncPayload(
        [
          eventJson('g1', 3),
          eventJson('g1', 1),
          eventJson('g1', 2),
          eventJson('g1', 2),
        ],
        next: 3,
        more: true,
      ),
      syncPayload([
        eventJson('g1', 6),
        eventJson('g1', 4),
        eventJson('g1', 5),
        eventJson('g1', 4),
      ], next: 6),
    ];
    var round = 0;
    final cursorsSent = <int>[];
    rpc.handler = (op, data) async {
      if (op == 'inbox') return {'rooms': rpc.rooms, 'nextCursor': null};
      if (op == 'sync_all') {
        cursorsSent.add((data['cursors'] as Map)['g1'] as int);
        return {
          'rooms': {'g1': pages[round++]},
        };
      }
      return {};
    };
    final c = controller(rpc);
    await c.loadInbox(refresh: true);
    c.setDraft('g1', 'sync draft');
    await c.syncAll();
    expect(cursorsSent, [0, 0, 3]); // gap page advanced nothing
    expect(c.roomError('g1'), isNull);
    expect(c.cursorFor('g1'), 6);
    expect(c.messagesFor('g1').map((m) => m.seq), [1, 2, 3, 4, 5, 6]);
    expect(c.draftFor('g1'), 'sync draft');
  });

  test('gap fill: wrong-room hidden stub cannot advance the '
      'cursor; partial fill stays honest, later fill completes', () async {
    final rpc = rpcFor(['g1'], seq: 4);
    var phase = 0;
    rpc.handler = (op, data) async {
      if (op == 'inbox') return {'rooms': rpc.rooms, 'nextCursor': null};
      if (op == 'sync_all') {
        return {
          'rooms': {
            'g1': phase == 0
                ? syncPayload([eventJson('g1', 4), eventJson('g1', 3)], next: 4)
                : syncPayload([
                    eventJson('g1', 3),
                    eventJson('g1', 2),
                    eventJson('g1', 4),
                    eventJson('g1', 3),
                  ], next: 4),
          },
        };
      }
      if (op == 'sync') {
        // Gap-fill slice: a wrong-room redacted stub at seq 1,
        // the real seq 1, then seq 3 (seq 2 still missing).
        return {
          'events': [
            {'room': 'other', 'seq': 1, 'rev': 1, 'kind': 'hidden'},
            eventJson('g1', 1),
            eventJson('g1', 3),
          ],
        };
      }
      return {};
    };
    final c = controller(rpc);
    await c.loadInbox(refresh: true);
    await c.syncAll();
    // Only the contiguous seq 1 landed; the stub manufactured
    // no message and did not skip the missing seq 2.
    expect(c.messagesFor('g1').map((m) => m.seq), [1]);
    expect(c.cursorFor('g1'), 1);
    expect(c.roomError('g1'), 'sync_gap');
    expect(c.droppedWrongRoom, greaterThanOrEqualTo(1));

    phase = 1;
    await c.syncAll();
    expect(c.roomError('g1'), isNull);
    expect(c.cursorFor('g1'), 4);
    expect(c.messagesFor('g1').map((m) => m.seq), [1, 2, 3, 4]);
  });

  test('partial per-room sync failure isolates rooms; unsolicited '
      'room ignored; queued entry and draft survive', () async {
    final rpc = rpcFor(['g1', 'g2', 'g3'], seq: 2);
    var phase = 0;
    rpc.handler = (op, data) async {
      if (op == 'inbox') return {'rooms': rpc.rooms, 'nextCursor': null};
      if (op == 'send') {
        rpc.sent.add(data);
        throw const ConnectedFailure('network_unavailable');
      }
      if (op == 'sync_all') {
        if (phase == 0) {
          return {
            'rooms': {
              'g1': syncPayload([
                eventJson('g1', 2),
                eventJson('g1', 1),
              ], next: 2),
              'g2': {'error': 'internal_error'},
              'g3': syncPayload([
                eventJson('g3', 1),
                eventJson('g3', 1),
                eventJson('g3', 2),
              ], next: 2),
              'gX': syncPayload([eventJson('gX', 1)], next: 1),
            },
          };
        }
        return {
          'rooms': {
            'g1': syncPayload([
              eventJson('g1', 1),
              eventJson('g1', 2),
            ], next: 2),
            'g2': syncPayload([
              eventJson('g2', 2),
              eventJson('g2', 1),
            ], next: 2),
            'g3': syncPayload([eventJson('g3', 2)], next: 2),
          },
        };
      }
      return {};
    };
    final c = controller(rpc);
    await c.loadInbox(refresh: true);
    c.setDraft('g2', 'g2 draft');
    expect(await c.sendMessage('g2', 'queued', clientId: 'q1'), isFalse);
    await c.syncAll();
    expect(c.messagesFor('g1').map((m) => m.seq), [1, 2]);
    expect(c.messagesFor('g3').map((m) => m.seq), [1, 2]);
    expect(c.cursorFor('g2'), 0);
    expect(c.roomError('g2'), 'internal_error');
    expect(c.room('gX'), isNull);
    expect(pending(c, 'g2').map((m) => m.clientId), ['q1']);
    expect(c.draftFor('g2'), 'g2 draft');

    phase = 1;
    await c.syncAll();
    expect(c.roomError('g2'), isNull);
    expect(c.cursorFor('g2'), 2);
    expect(
      c.messagesFor('g2', window: 1 << 30).map((m) => m.seq),
      [1, 2, 1 << 30], // synced order, pending last, no dupes
    );
    expect(c.messagesFor('g1').map((m) => m.seq), [1, 2]);
    expect(pending(c, 'g2').single.queued, isTrue);
  });

  test('timeout, retry succeeds, late ack with a different seq '
      'and duplicate echo change nothing', () async {
    final rpc = rpcFor(['g1']);
    final gate = Completer<dynamic>();
    var sends = 0;
    rpc.handler = (op, data) async {
      if (op == 'inbox') return {'rooms': rpc.rooms, 'nextCursor': null};
      if (op == 'send') {
        rpc.sent.add(data);
        sends++;
        if (sends == 1) return gate.future; // hangs past timeout
        return {'event': eventJson('g1', 11, clientId: 'slow-1')};
      }
      if (op == 'sync_all') {
        return {
          'rooms': {
            'g1': syncPayload([
              eventJson('g1', 11, clientId: 'slow-1'),
            ], next: 11),
          },
        };
      }
      return {};
    };
    final c = controller(rpc, sendTimeout: const Duration(milliseconds: 20));
    await c.loadInbox(refresh: true);
    c.setDraft('g1', 'timeout draft');
    expect(await c.sendMessage('g1', 'hi', clientId: 'slow-1'), isFalse);
    expect(c.outboxEntries.single.lastErrorCode, 'timeout');
    expect(pending(c, 'g1').single.queued, isTrue);

    expect(await c.retryPending('g1', 'slow-1'), isTrue);
    expect(rpc.sentIds, ['slow-1', 'slow-1']);
    expect(c.messagesFor('g1').single.seq, 11);

    // The hung first submission finally acks, claiming seq 12.
    gate.complete({'event': eventJson('g1', 12, clientId: 'slow-1')});
    await Future<void>.delayed(Duration.zero);
    await Future<void>.delayed(Duration.zero);
    expect(c.messagesFor('g1').length, 1);
    expect(c.messagesFor('g1').single.seq, 11);
    expect(c.outboxEntries, isEmpty);

    await c.syncAll(); // duplicate echo of the confirmed send
    expect(c.messagesFor('g1').length, 1);
    expect(c.draftFor('g1'), 'timeout draft');
  });

  test('manual retry cannot overtake an earlier queued entry', () async {
    final rpc = rpcFor(['g1']);
    var online = false;
    var seq = 10;
    rpc.handler = (op, data) async {
      if (op == 'inbox') return {'rooms': rpc.rooms, 'nextCursor': null};
      if (op == 'send') {
        rpc.sent.add(data);
        if (!online) throw const ConnectedFailure('network_unavailable');
        return {
          'event': eventJson('g1', ++seq, clientId: data['clientId'] as String),
        };
      }
      return {};
    };
    final c = controller(rpc);
    await c.loadInbox(refresh: true);
    await c.sendMessage('g1', 'first', clientId: 'a1');
    await c.sendMessage('g1', 'second', clientId: 'a2');
    online = true;
    // Retrying a2 first would invert the room order.
    expect(await c.retryPending('g1', 'a2'), isFalse);
    expect(rpc.sentIds, ['a1']);
    final a2 = c.outboxEntries.firstWhere((e) => e.clientId == 'a2');
    expect(a2.attempts, 0); // untouched by the refused retry
    expect(a2.state, OutboxState.queued);
    expect(await c.retryPending('g1', 'a1'), isTrue);
    now = now.add(const Duration(seconds: 2));
    expect(await c.flushOutbox(), 1);
    expect(rpc.sentIds, ['a1', 'a1', 'a2']);
    expect(c.messagesFor('g1').map((m) => m.clientId), ['a1', 'a2']);
  });

  test('revocation during predecessor flush: retry reports '
      'false, never sent', () async {
    final rpc = rpcFor(['g1']);
    final gate = Completer<dynamic>();
    var online = false;
    rpc.handler = (op, data) async {
      if (op == 'inbox') return {'rooms': rpc.rooms, 'nextCursor': null};
      if (op == 'send') {
        rpc.sent.add(data);
        if (!online) throw const ConnectedFailure('network_unavailable');
        return gate.future;
      }
      return {};
    };
    final c = controller(rpc);
    await c.loadInbox(refresh: true);
    await c.sendMessage('g1', 'first', clientId: 'a1');
    await c.sendMessage('g1', 'second', clientId: 'a2');
    online = true;
    now = now.add(const Duration(seconds: 2));
    // Retrying a2 first flushes due predecessor a1 (gated).
    final retry = c.retryPending('g1', 'a2');
    await Future<void>.delayed(Duration.zero);
    expect(rpc.sentIds, ['a1', 'a1']);
    await c.handleRevoked();
    gate.complete({'event': eventJson('g1', 11, clientId: 'a1')});
    expect(await retry, isFalse);
    expect(c.isRevoked, isTrue);
    expect(c.outboxEntries, isEmpty); // purged, not delivered
  });

  test('concurrent flushes submit one entry exactly once', () async {
    final rpc = rpcFor(['g1']);
    final gate = Completer<dynamic>();
    var online = false;
    rpc.handler = (op, data) async {
      if (op == 'inbox') return {'rooms': rpc.rooms, 'nextCursor': null};
      if (op == 'send') {
        rpc.sent.add(data);
        if (!online) throw const ConnectedFailure('network_unavailable');
        return gate.future;
      }
      return {};
    };
    final c = controller(rpc);
    await c.loadInbox(refresh: true);
    c.setDraft('g1', 'concurrent draft');
    await c.sendMessage('g1', 'hi', clientId: 'once-1');
    online = true;
    now = now.add(const Duration(seconds: 2));
    final first = c.flushOutbox();
    final second = c.flushOutbox();
    await Future<void>.delayed(Duration.zero);
    expect(rpc.sentIds, ['once-1', 'once-1']); // initial + one flush
    gate.complete({'event': eventJson('g1', 11, clientId: 'once-1')});
    expect(await first, 1);
    expect(await second, 0);
    expect(c.messagesFor('g1').length, 1);
    expect(c.messagesFor('g1').single.pending, isFalse);
    expect(c.draftFor('g1'), 'concurrent draft');
  });

  test('restart mid-outbox: multi-room queue, attempts and drafts '
      'restored; flush resumes in order only when due', () async {
    final store = AccountLocalStore(InMemoryStorageBackend());
    final rpc1 = rpcFor(['g1', 'g2']);
    rpc1.handler = (op, data) async {
      if (op == 'inbox') return {'rooms': rpc1.rooms, 'nextCursor': null};
      if (op == 'send') {
        rpc1.sent.add(data);
        throw const ConnectedFailure('network_unavailable');
      }
      return {};
    };
    final c1 = controller(rpc1, store: store);
    await c1.loadInbox(refresh: true);
    c1.setDraft('g1', 'restart draft g1');
    c1.setDraft('g2', 'restart draft g2');
    await c1.sendMessage('g1', 'a1', clientId: 'a1');
    await c1.sendMessage('g1', 'a2', clientId: 'a2');
    await c1.sendMessage('g2', 'b1', clientId: 'b1');
    await c1.persistLocal();

    DraftVault.clearAccount('me'); // process death
    final rpc2 = rpcFor(['g1', 'g2']);
    final seqByRoom = {'g1': 10, 'g2': 20};
    rpc2.handler = (op, data) async {
      if (op == 'inbox') return {'rooms': rpc2.rooms, 'nextCursor': null};
      if (op == 'send') {
        rpc2.sent.add(data);
        final room = data['room'] as String;
        return {
          'event': eventJson(
            room,
            seqByRoom[room] = seqByRoom[room]! + 1,
            clientId: data['clientId'] as String,
          ),
        };
      }
      return {};
    };
    final c2 = controller(rpc2, store: store);
    await c2.restoreLocal();
    expect(c2.draftFor('g1'), 'restart draft g1');
    expect(c2.draftFor('g2'), 'restart draft g2');
    expect(c2.outboxEntries.map((e) => e.clientId), ['a1', 'a2', 'b1']);
    expect(c2.outboxEntries.map((e) => e.attempts), [1, 0, 1]);
    expect(c2.queuedCount, 3);
    expect(pending(c2, 'g1').map((m) => m.clientId), ['a1', 'a2']);
    expect(pending(c2, 'g2').single.queued, isTrue);

    expect(await c2.flushOutbox(), 0); // backoff not yet due
    expect(rpc2.sent, isEmpty);
    now = now.add(const Duration(seconds: 2));
    expect(await c2.flushOutbox(), 3);
    expect(rpc2.sentIds, ['a1', 'a2', 'b1']);
    expect(c2.messagesFor('g1').map((m) => m.seq), [11, 12]);
    expect(c2.draftFor('g1'), 'restart draft g1');
  });

  test('restart while a send is in flight: restored entry resends '
      'with the same clientId, one bubble', () async {
    final store = AccountLocalStore(InMemoryStorageBackend());
    final gate = Completer<dynamic>();
    final rpc1 = rpcFor(['g1']);
    rpc1.handler = (op, data) async {
      if (op == 'inbox') return {'rooms': rpc1.rooms, 'nextCursor': null};
      if (op == 'send') {
        rpc1.sent.add(data);
        return gate.future; // never answers before the "kill"
      }
      return {};
    };
    final c1 = controller(rpc1, store: store);
    await c1.loadInbox(refresh: true);
    c1.setDraft('g1', 'in-flight draft');
    final inFlight = c1.sendMessage('g1', 'hi', clientId: 'flight-1');
    await c1.persistLocal(); // snapshot taken mid-flight

    DraftVault.clearAccount('me');
    final rpc2 = rpcFor(['g1']);
    rpc2.handler = (op, data) async {
      if (op == 'inbox') return {'rooms': rpc2.rooms, 'nextCursor': null};
      if (op == 'send') {
        rpc2.sent.add(data);
        return {'event': eventJson('g1', 11, clientId: 'flight-1')};
      }
      return {};
    };
    final c2 = controller(rpc2, store: store);
    await c2.restoreLocal();
    expect(c2.draftFor('g1'), 'in-flight draft');
    expect(c2.outboxEntries.single.clientId, 'flight-1');
    expect(c2.outboxEntries.single.attempts, 0);
    expect(pending(c2, 'g1').single.queued, isTrue);

    expect(await c2.flushOutbox(), 1);
    expect(rpc2.sentIds, ['flight-1']); // same id: server dedupes
    expect(c2.messagesFor('g1').length, 1);
    expect(c2.messagesFor('g1').single.pending, isFalse);

    // The pre-kill submission finally acks in the old process;
    // the restored process is unaffected and stays one bubble.
    gate.complete({'event': eventJson('g1', 11, clientId: 'flight-1')});
    expect(await inFlight, isTrue);
    expect(c2.messagesFor('g1').length, 1);
    expect(c2.outboxEntries, isEmpty);
  });

  test('restart with duplicated/confirmed/failed persisted entries: '
      'dedupe, honest states, failed never auto-sent', () async {
    final store = AccountLocalStore(InMemoryStorageBackend());
    OutboxEntry entry(
      String id,
      String room, {
      int attempts = 0,
      OutboxState state = OutboxState.queued,
      int offsetSeconds = 0,
      DateTime? nextRetryAt,
    }) => OutboxEntry(
      clientId: id,
      room: room,
      revision: 1,
      envelope: enc(id),
      attempts: attempts,
      state: state,
      createdAt: now.add(Duration(seconds: offsetSeconds)),
      nextRetryAt: nextRetryAt,
    );
    await store.save(
      'me',
      PersistedAccountState(
        rooms: [roomJson('g1', seq: 1), roomJson('g2')],
        cursors: const {'g1': 1},
        drafts: const {'g1': 'persisted draft', 'g2': 'other draft'},
        events: {
          'g1': [eventJson('g1', 1, clientId: 'done-1')],
        },
        outbox: [
          entry('done-1', 'g1'), // already confirmed in events
          entry(
            'keep-1',
            'g1',
            attempts: 1,
            offsetSeconds: 1,
            nextRetryAt: now.add(const Duration(seconds: 30)),
          ),
          entry('keep-1', 'g1', offsetSeconds: 2), // crash duplicate
          entry(
            'dead-1',
            'g1',
            attempts: OutboxEntry.maxAttempts,
            state: OutboxState.failed,
            offsetSeconds: 3,
          ),
          entry('b-keep', 'g2', offsetSeconds: 4),
        ],
      ),
    );
    final rpc = rpcFor(['g1', 'g2']);
    rpc.handler = (op, data) async {
      if (op == 'inbox') return {'rooms': rpc.rooms, 'nextCursor': null};
      if (op == 'send') {
        rpc.sent.add(data);
        return {
          'event': eventJson(
            data['room'] as String,
            data['clientId'] == 'keep-1' ? 2 : 21,
            clientId: data['clientId'] as String,
          ),
        };
      }
      return {};
    };
    final c = controller(rpc, store: store);
    await c.restoreLocal();
    expect(c.outboxEntries.map((e) => e.clientId), [
      'keep-1',
      'dead-1',
      'b-keep',
    ]);
    expect(c.draftFor('g1'), 'persisted draft');
    expect(c.draftFor('g2'), 'other draft');
    final g1 = c.messagesFor('g1', window: 1 << 30);
    expect(g1.where((m) => m.clientId == 'done-1').length, 1);
    expect(g1.first.pending, isFalse);
    expect(pending(c, 'g1').map((m) => m.clientId), ['keep-1', 'dead-1']);
    expect(pending(c, 'g1').last.failed, isTrue);
    expect(pending(c, 'g1').last.queued, isFalse);

    now = now.add(const Duration(seconds: 31));
    expect(await c.flushOutbox(), 2); // keep-1 + b-keep, not dead-1
    expect(rpc.sentIds, ['keep-1', 'b-keep']);
    expect(c.failedOutboxCount, 1);
    expect(pending(c, 'g1').single.clientId, 'dead-1');
  });

  test('flag-off older loading: reordered duplicate sync slice '
      'dedupes, gap slice then fills, pending/draft preserved', () async {
    final store = AccountLocalStore(InMemoryStorageBackend());
    await store.save(
      'me',
      PersistedAccountState(
        rooms: [roomJson('g1', seq: 45)],
        cursors: const {'g1': 45},
        drafts: const {'g1': 'history draft'},
        events: {
          'g1': [for (var s = 26; s <= 45; s++) eventJson('g1', s)],
        },
        outbox: [
          OutboxEntry(
            clientId: 'keep-1',
            room: 'g1',
            revision: 1,
            envelope: enc('queued'),
            attempts: 1,
            createdAt: now,
            nextRetryAt: now.add(const Duration(minutes: 5)),
          ),
        ],
      ),
    );
    final rpc = rpcFor(['g1'], seq: 45);
    rpc.handler = (op, data) async {
      if (op == 'inbox') return {'rooms': rpc.rooms, 'nextCursor': null};
      if (op == 'sync') {
        final limit = data['limit'] as int;
        if (limit == 1) {
          return {
            'events': [eventJson('g1', 1)],
          };
        }
        // Reordered slice seq 2..25 plus a duplicate of 25,
        // exactly filling the requested limit; seq 1 missing.
        return {
          'events': [
            for (var s = 25; s >= 2; s--) eventJson('g1', s),
            eventJson('g1', 25),
          ],
        };
      }
      return {};
    };
    final c = controller(rpc, store: store);
    await c.restoreLocal();
    expect(c.backendHistoryEnabled, isFalse);
    c.setHistoryWindow('g1', 20);
    await c.loadOlderMessages('g1');
    var seqs = c
        .messagesFor('g1', window: 1 << 30)
        .where((m) => !m.pending)
        .map((m) => m.seq)
        .toList();
    expect(seqs, [for (var s = 2; s <= 45; s++) s]); // dup dropped
    expect(pending(c, 'g1').single.clientId, 'keep-1');
    expect(c.draftFor('g1'), 'history draft');
    expect(rpc.calls.map((x) => x.$1), isNot(contains('history')));

    await c.loadOlderMessages('g1'); // fills seq 1
    seqs = c
        .messagesFor('g1', window: 1 << 30)
        .where((m) => !m.pending)
        .map((m) => m.seq)
        .toList();
    expect(seqs, [for (var s = 1; s <= 45; s++) s]);
    expect(c.hasOlderMessages('g1'), isFalse);
    expect(pending(c, 'g1').single.queued, isTrue);
    expect(c.draftFor('g1'), 'history draft');
  });

  test('history repository: fail twice then reordered page rejected, '
      'same cursor retry succeeds, duplicate page stable', () async {
    final befores = <Object?>[];
    var calls = 0;
    final repo = BackendHistoryRepository(
      AddaRpcGateway((op, data) async {
        calls++;
        befores.add(data['before']);
        if (calls <= 2) {
          throw const ConnectedFailure('network_unavailable');
        }
        if (calls == 3) {
          // Reordered (ascending) page: fail closed, never
          // coerced into plausible history.
          return histPage([histMsg(8), histMsg(9)], nextBefore: 8, more: true);
        }
        return histPage([histMsg(9), histMsg(8)], nextBefore: 8, more: true);
      }, sleep: (_) async {}),
    );
    await expectLater(
      repo.fetch('g1', before: 10, limit: 2),
      throwsA(isA<HistoryBackendUnavailable>()),
    );
    expect(calls, 3); // gateway retried the transient failures
    final page = await repo.fetch('g1', before: 10, limit: 2);
    expect(page.events.map((e) => e['seq']), [9, 8]);
    expect(page.nextBefore, 8);
    final duplicate = await repo.fetch('g1', before: 10, limit: 2);
    expect(duplicate.events.map((e) => e['seq']), [9, 8]);
    expect(befores, [10, 10, 10, 10, 10]); // cursor never moved
  });

  test('history paging (test-injected flag): overlapping page '
      'rejected whole, retry same cursor, order/dedupe, '
      'pending and draft preserved', () async {
    final rpc = rpcFor(['g1'], seq: 10);
    var before8Calls = 0;
    rpc.handler = (op, data) async {
      if (op == 'inbox') return {'rooms': rpc.rooms, 'nextCursor': null};
      if (op == 'send') {
        rpc.sent.add(data);
        throw const ConnectedFailure('network_unavailable');
      }
      if (op == 'history') {
        switch (data['before']) {
          case null:
            return histPage(
              [histMsg(10), histMsg(9), histMsg(8)],
              nextBefore: 8,
              more: true,
            );
          case 8:
            before8Calls++;
            if (before8Calls == 1) {
              // Overlapping page re-delivering seq 8 at the
              // exclusive cursor: rejected whole.
              return histPage(
                [histMsg(8), histMsg(7), histMsg(6)],
                nextBefore: 6,
                more: true,
              );
            }
            return histPage(
              [histMsg(7), histMsg(6), histMsg(5)],
              nextBefore: 5,
              more: true,
            );
          case 5:
            return histPage(
              [histMsg(4), histMsg(3), histMsg(2)],
              nextBefore: 2,
              more: true,
            );
          case 2:
            return histPage([histMsg(1)]);
        }
      }
      return {};
    };
    final c = controller(
      rpc,
      historyFlags: const HistoryBackendFlags(backendHistory: true),
      historyRepository: BackendHistoryRepository(
        AddaRpcGateway((op, data) => rpc.call(op, data), sleep: (_) async {}),
      ),
    );
    await c.loadInbox(refresh: true);
    c.setDraft('g1', 'paging draft');
    expect(await c.sendMessage('g1', 'queued', clientId: 'keep-1'), isFalse);
    c.setHistoryWindow('g1', 3);

    await c.loadOlderMessages('g1', pageSize: 3);
    expect(
      c
          .messagesFor('g1', window: 1 << 30)
          .where((m) => !m.pending)
          .map((m) => m.seq),
      [8, 9, 10],
    );
    await c.loadOlderMessages('g1', pageSize: 3); // overlap: rejected
    expect(c.historyError('g1'), isNotNull);
    expect(
      c
          .messagesFor('g1', window: 1 << 30)
          .where((m) => !m.pending)
          .map((m) => m.seq),
      [8, 9, 10], // nothing changed
    );
    expect(pending(c, 'g1').single.clientId, 'keep-1');
    expect(c.draftFor('g1'), 'paging draft');

    await c.loadOlderMessages('g1', pageSize: 3); // same cursor retry
    expect(c.historyError('g1'), isNull);
    await c.loadOlderMessages('g1', pageSize: 3);
    await c.loadOlderMessages('g1', pageSize: 3);
    expect(
      c
          .messagesFor('g1', window: 1 << 30)
          .where((m) => !m.pending)
          .map((m) => m.seq),
      [for (var s = 1; s <= 10; s++) s],
    );
    expect(c.hasOlderMessages('g1'), isFalse);
    expect(pending(c, 'g1').single.queued, isTrue);
    expect(c.draftFor('g1'), 'paging draft');
    final befores = rpc.calls
        .where((x) => x.$1 == 'history')
        .map((x) => x.$2['before'])
        .toList();
    expect(befores, [null, 8, 8, 5, 2]);
  });

  test('draft chaos: oversized rejection keeps prior draft through '
      'failed send, sync gap and restart', () async {
    final store = AccountLocalStore(InMemoryStorageBackend());
    final rpc = rpcFor(['g1', 'g2'], seq: 4);
    rpc.handler = (op, data) async {
      if (op == 'inbox') return {'rooms': rpc.rooms, 'nextCursor': null};
      if (op == 'send') {
        throw const ConnectedFailure('network_unavailable');
      }
      if (op == 'sync_all') {
        return {
          'rooms': {
            'g1': syncPayload([eventJson('g1', 4)], next: 4), // gap
            'g2': syncPayload([], next: 0),
          },
        };
      }
      if (op == 'sync') return {'events': <dynamic>[]};
      return {};
    };
    final c = controller(rpc, store: store);
    await c.loadInbox(refresh: true);
    expect(c.setDraft('g1', 'precious draft'), isTrue);
    expect(c.setDraft('g2', 'other room draft'), isTrue);
    expect(c.setDraft('g1', 'x' * (DraftStore.maxDraftRunes + 1)), isFalse);
    expect(c.draftFor('g1'), 'precious draft'); // never truncated
    expect(await c.sendMessage('g1', 'hi', clientId: 'd1'), isFalse);
    await c.syncAll();
    expect(c.roomError('g1'), 'sync_gap');
    expect(c.draftFor('g1'), 'precious draft');
    await c.persistLocal();

    DraftVault.clearAccount('me');
    final c2 = controller(rpcFor(['g1', 'g2']), store: store);
    await c2.restoreLocal();
    expect(c2.draftFor('g1'), 'precious draft');
    expect(c2.draftFor('g2'), 'other room draft');
    expect(pending(c2, 'g1').single.clientId, 'd1');
  });
}
