// MA01b — genuine connected-mode tests with a scripted fake RPC
// transport (beyond local-preview widget tests): verified retry,
// revocation, account isolation, multi-room inbox/sync_all,
// private unread vs public receipts, reconnect cursor resume.
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m04/connected.dart';
import 'package:orbit/m04/connected_panel.dart';
import 'package:orbit/m04/inbox_state.dart';
import 'package:orbit/m04/thread_extras.dart';

String env(String text) =>
    base64Url.encode(utf8.encode(text)).replaceAll('=', '');

Json roomJson(
  String room, {
  String kind = 'direct',
  int seq = 0,
  int unread = 0,
  bool pinned = false,
  bool archived = false,
  String? muteUntil,
  Json? lastMessage,
}) => {
  'room': room,
  'kind': kind,
  'owner': 'me',
  'rev': 1,
  'seq': seq,
  'floor': 0,
  'members': ['me', 'peer'],
  'unread': unread,
  'pinned': pinned,
  'archived': archived,
  'muteUntil': muteUntil,
  'lastMessage': lastMessage,
};

Json lastMsg(String id, int seq, String text, {String sender = 'peer'}) => {
  'id': id,
  'seq': seq,
  'sender': sender,
  'envelope': env(text),
  'at': '2026-12-21T18:00:00.000Z',
};

Json event(
  String room,
  String id,
  int seq, {
  String kind = 'message',
  String sender = 'peer',
  String? text,
  String? target,
}) => {
  'room': room,
  'id': id,
  'seq': seq,
  'kind': kind,
  'sender': sender,
  if (text != null) 'envelope': env(text),
  if (target != null) 'target': target,
};

/// Scripted transport: queue of handlers per op, records calls.
class FakeRpc {
  final calls = <({String op, Json data})>[];
  final _handlers = <String, List<Future<dynamic> Function(Json)>>{};

  void on(String op, Future<dynamic> Function(Json data) handler) =>
      (_handlers[op] ??= []).add(handler);

  void reply(String op, dynamic result) => on(op, (_) async => result);
  void fail(String op, String code) =>
      on(op, (_) async => throw ConnectedFailure(code));

  Future<dynamic> call(String op, Json data) {
    calls.add((op: op, data: data));
    final queue = _handlers[op];
    if (queue == null || queue.isEmpty) {
      throw StateError('unexpected RPC $op');
    }
    return queue.removeAt(0)(data);
  }
}

MultiRoomController controller(FakeRpc fake, {String account = 'me'}) =>
    MultiRoomController(rpc: fake.call, accountId: account);

void main() {
  group('verified retry (ChatGPT CP1 review point 1)', () {
    test('refresh completes but not live stays offline', () async {
      final c = InboxController();
      addTearDown(c.dispose);
      c.setOffline();
      // Probe mirrors connected wiring: refresh returns normally
      // yet status is not Live.
      final ok = await c.retryVerified(() async => RetryOutcome.stillOffline);
      expect(ok, isFalse);
      expect(c.state, InboxLoadState.offline);
      expect(c.verifiedLive, isFalse);
      expect(c.lastOutcome, RetryOutcome.stillOffline);
    });

    test('verified live clears offline and sets verifiedLive', () async {
      final c = InboxController();
      addTearDown(c.dispose);
      c.setOffline();
      expect(
        await c.retryVerified(() async => RetryOutcome.verifiedLive),
        isTrue,
      );
      expect(c.state, InboxLoadState.ready);
      expect(c.verifiedLive, isTrue);
      c.setOffline();
      expect(c.verifiedLive, isFalse);
    });

    test('throw -> error; session throw -> revoked distinct', () async {
      final c = InboxController();
      addTearDown(c.dispose);
      c.setOffline();
      expect(
        await c.retryVerified(() async => throw StateError('boom')),
        isFalse,
      );
      expect(c.state, InboxLoadState.error);
      expect(
        await c.retryVerified(
          () async => throw const ConnectedFailure('sign_in'),
        ),
        isFalse,
      );
      expect(c.state, InboxLoadState.revoked);
      expect(c.lastOutcome, RetryOutcome.revoked);
      expect(c.verifiedLive, isFalse);
    });

    test('local reload never claims verified live', () async {
      final c = InboxController();
      addTearDown(c.dispose);
      c.setOffline();
      expect(await c.retry(() async {}), isTrue);
      expect(c.state, InboxLoadState.ready);
      expect(c.verifiedLive, isFalse);
      expect(c.lastOutcome, RetryOutcome.localReloaded);
    });

    test('installed verified probe cannot be bypassed by retry()', () async {
      final c = InboxController();
      addTearDown(c.dispose);
      c.onVerifyRetry = () async => RetryOutcome.stillOffline;
      c.setOffline();
      expect(await c.retry(() async {}), isFalse);
      expect(c.state, InboxLoadState.offline);
    });

    test('verifyLive probe: round-trip success vs soft vs revoked', () async {
      final fake = FakeRpc();
      final mc = controller(fake);
      addTearDown(mc.dispose);
      fake.reply('inbox', {'rooms': [], 'nextCursor': null});
      expect(await mc.verifyLive(), RetryOutcome.verifiedLive);
      expect(mc.isLive, isTrue);
      fake.fail('inbox', 'network_unavailable');
      expect(await mc.verifyLive(), RetryOutcome.stillOffline);
      expect(mc.isLive, isFalse);
      fake.fail('inbox', 'sign_in');
      expect(await mc.verifyLive(), RetryOutcome.revoked);
      expect(mc.isRevoked, isTrue);
    });
  });

  group('multi-room inbox', () {
    test('pagination dedupes rooms, refresh restarts', () async {
      final fake = FakeRpc();
      final mc = controller(fake);
      addTearDown(mc.dispose);
      fake.reply('inbox', {
        'rooms': [
          roomJson(
            'r1',
            unread: 2,
            pinned: true,
            lastMessage: lastMsg('m1', 4, 'hello'),
          ),
          roomJson('r2', kind: 'group', archived: true),
        ],
        'nextCursor': 'page2',
      });
      await mc.loadInbox(refresh: true);
      expect(mc.rooms.map((r) => r.room), ['r1', 'r2']);
      expect(mc.room('r1')!.unread, 2);
      expect(mc.room('r1')!.pinned, isTrue);
      expect(mc.room('r1')!.previewText, 'hello');
      expect(mc.room('r2')!.archived, isTrue);
      expect(mc.inboxHasMore, isTrue);

      // Page 2 repeats r2 (live pages shift) and adds r3.
      fake.reply('inbox', {
        'rooms': [roomJson('r2', kind: 'group', unread: 5), roomJson('r3')],
        'nextCursor': null,
      });
      await mc.loadInbox();
      expect(mc.rooms.map((r) => r.room), ['r1', 'r2', 'r3']);
      expect(mc.room('r2')!.unread, 5);
      expect(fake.calls.last.data['cursor'], 'page2');
      expect(mc.inboxHasMore, isFalse);

      // Refresh restarts pagination and drops vanished rooms.
      fake.reply('inbox', {
        'rooms': [roomJson('r3')],
        'nextCursor': null,
      });
      await mc.loadInbox(refresh: true);
      expect(mc.rooms.map((r) => r.room), ['r3']);
      expect(fake.calls.last.data['cursor'], isNull);
    });

    test('muteUntil maps into summary state', () async {
      final fake = FakeRpc();
      final mc = controller(fake);
      addTearDown(mc.dispose);
      fake.reply('inbox', {
        'rooms': [
          roomJson('r1', muteUntil: '2999-01-01T00:00:00.000Z'),
          roomJson('r2', muteUntil: '2000-01-01T00:00:00.000Z'),
        ],
        'nextCursor': null,
      });
      await mc.loadInbox(refresh: true);
      expect(mc.room('r1')!.mutedAt(DateTime.now()), isTrue);
      expect(mc.room('r2')!.mutedAt(DateTime.now()), isFalse);
    });
  });

  group('multi-room sync_all', () {
    Future<MultiRoomController> seeded(FakeRpc fake) async {
      final mc = controller(fake);
      fake.reply('inbox', {
        'rooms': [roomJson('r1'), roomJson('r2', kind: 'group')],
        'nextCursor': null,
      });
      await mc.loadInbox(refresh: true);
      return mc;
    }

    test('cursors advance per room; per-room error isolated', () async {
      final fake = FakeRpc();
      final mc = await seeded(fake);
      addTearDown(mc.dispose);
      fake.reply('sync_all', {
        'rooms': {
          'r1': {
            'rev': 1,
            'floor': 0,
            'events': [
              event('r1', 'a', 1, text: 'one'),
              event('r1', 'b', 2, text: 'two'),
            ],
            'next': 2,
            'receipts': [],
            'more': false,
          },
          'r2': {'error': 'unavailable'},
        },
        'waitedMs': 0,
      });
      await mc.syncAll();
      expect(mc.cursorFor('r1'), 2);
      expect(mc.cursorFor('r2'), 0);
      expect(mc.roomError('r2'), 'unavailable');
      expect(mc.eventsFor('r1').map((e) => e['id']), ['a', 'b']);
      expect(mc.room('r1')!.previewText, 'two');
      expect(mc.room('r1')!.unread, 2);
      expect(mc.isLive, isTrue);
      // Contract batching limits respected.
      final data = fake.calls.last.data;
      expect((data['cursors'] as Map).length, lessThanOrEqualTo(20));
      expect(
        (data['cursors'] as Map).length * (data['limit'] as int),
        lessThanOrEqualTo(200),
      );
    });

    test(
      'wrong-room events dropped; duplicates suppressed; gap held',
      () async {
        final fake = FakeRpc();
        final mc = await seeded(fake);
        addTearDown(mc.dispose);
        fake.reply('sync_all', {
          'rooms': {
            'r1': {
              'rev': 1,
              'floor': 0,
              'events': [
                event('r2', 'x', 1, text: 'wrong room'),
                event('r1', 'a', 1, text: 'one'),
                event('r1', 'a', 1, text: 'one again'),
                event('r1', 'c', 3, text: 'gap'),
              ],
              'next': 3,
              'receipts': [],
              'more': false,
            },
            'r2': {
              'rev': 1,
              'floor': 0,
              'events': [],
              'next': 0,
              'receipts': [],
              'more': false,
            },
            // Unsolicited room payload must never apply.
            'evil': {
              'rev': 1,
              'floor': 0,
              'events': [event('evil', 'e', 1, text: 'nope')],
              'next': 1,
              'receipts': [],
              'more': false,
            },
          },
          'waitedMs': 0,
        });
        await mc.syncAll();
        expect(mc.eventsFor('r1').map((e) => e['id']), ['a']);
        expect(mc.eventsFor('r2'), isEmpty);
        expect(mc.droppedWrongRoom, 2);
        expect(mc.droppedDuplicates, 1);
        expect(mc.cursorFor('r1'), 1); // not advanced past the gap
        expect(mc.roomError('r1'), 'sync_gap');
      },
    );

    test('edit supplies preview, delete never previews', () async {
      final fake = FakeRpc();
      final mc = await seeded(fake);
      addTearDown(mc.dispose);
      fake.reply('sync_all', {
        'rooms': {
          'r1': {
            'rev': 1,
            'floor': 0,
            'events': [
              event('r1', 'a', 1, text: 'original'),
              event('r1', 'e1', 2, kind: 'edit', text: 'edited', target: 'a'),
            ],
            'next': 2,
            'receipts': [],
            'more': false,
          },
          'r2': {
            'rev': 1,
            'floor': 0,
            'events': [],
            'next': 0,
            'receipts': [],
            'more': false,
          },
        },
        'waitedMs': 0,
      });
      await mc.syncAll();
      expect(mc.room('r1')!.previewText, 'edited');
      expect(mc.room('r1')!.lastMessageId, 'a');

      fake.reply('sync_all', {
        'rooms': {
          'r1': {
            'rev': 1,
            'floor': 0,
            'events': [event('r1', 'd1', 3, kind: 'delete', target: 'a')],
            'next': 3,
            'receipts': [],
            'more': false,
          },
          'r2': {
            'rev': 1,
            'floor': 0,
            'events': [],
            'next': 0,
            'receipts': [],
            'more': false,
          },
        },
        'waitedMs': 0,
      });
      await mc.syncAll();
      expect(mc.room('r1')!.previewText, isNull);
      expect(mc.room('r1')!.previewStale, isTrue);
    });

    test('more loops until drained', () async {
      final fake = FakeRpc();
      final mc = await seeded(fake);
      addTearDown(mc.dispose);
      fake.reply('sync_all', {
        'rooms': {
          'r1': {
            'rev': 1,
            'floor': 0,
            'events': [event('r1', 'a', 1, text: 'one')],
            'next': 1,
            'receipts': [],
            'more': true,
          },
          'r2': {
            'rev': 1,
            'floor': 0,
            'events': [],
            'next': 0,
            'receipts': [],
            'more': false,
          },
        },
        'waitedMs': 0,
      });
      fake.reply('sync_all', {
        'rooms': {
          'r1': {
            'rev': 1,
            'floor': 0,
            'events': [event('r1', 'b', 2, text: 'two')],
            'next': 2,
            'receipts': [],
            'more': false,
          },
          'r2': {
            'rev': 1,
            'floor': 0,
            'events': [],
            'next': 0,
            'receipts': [],
            'more': false,
          },
        },
        'waitedMs': 0,
      });
      await mc.syncAll();
      expect(mc.cursorFor('r1'), 2);
      expect(fake.calls.where((c) => c.op == 'sync_all').length, 2);
    });
  });

  group('private unread vs public receipts', () {
    test('private progress clears unread, never counts as public', () async {
      final fake = FakeRpc();
      final mc = controller(fake);
      addTearDown(mc.dispose);
      fake.reply('inbox', {
        'rooms': [roomJson('r1', seq: 5, unread: 3)],
        'nextCursor': null,
      });
      await mc.loadInbox(refresh: true);
      mc.markPrivateRead('r1', 5);
      expect(mc.room('r1')!.unread, 0);
      expect(mc.privateReadThrough('r1'), 5);
      expect(mc.publicReadCount('r1', 5), 0);
      expect(publicReceiptLabel(mc.publicReadCount('r1', 5)), 'Sent');
    });

    test('only sync_all public receipts produce Read by N', () async {
      final fake = FakeRpc();
      final mc = controller(fake);
      addTearDown(mc.dispose);
      fake.reply('inbox', {
        'rooms': [roomJson('r1', seq: 2)],
        'nextCursor': null,
      });
      await mc.loadInbox(refresh: true);
      fake.reply('sync_all', {
        'rooms': {
          'r1': {
            'rev': 1,
            'floor': 0,
            'events': [
              event('r1', 'a', 1, sender: 'me', text: 'hi'),
              event('r1', 'b', 2, sender: 'me', text: 'there'),
            ],
            'next': 2,
            'receipts': [
              {'accountId': 'peer', 'through': 2},
              {'accountId': 'me', 'through': 2},
            ],
            'more': false,
          },
        },
        'waitedMs': 0,
      });
      await mc.syncAll();
      expect(mc.publicReadCount('r1', 2), 1); // peer only, not me
      expect(publicReceiptLabel(1), 'Read by 1');
      // Receipt derivation downgrades non-public sources.
      expect(
        receiptFor(
          mine: true,
          connected: true,
          delivery: 'Read by 1',
          source: ReceiptSource.privateProgress,
        )?.label,
        'Sent',
      );
      expect(
        receiptFor(
          mine: true,
          connected: true,
          delivery: 'Read by 1',
          source: ReceiptSource.unknownProjection,
        )?.label,
        'Sent',
      );
      expect(
        receiptFor(mine: true, connected: true, delivery: 'Read by 1')?.label,
        'Read by 1',
      );
    });
  });

  group('revocation and account isolation', () {
    test('401-class sync failure revokes and clears sensitive state', () async {
      final fake = FakeRpc();
      final mc = controller(fake);
      addTearDown(mc.dispose);
      fake.reply('inbox', {
        'rooms': [roomJson('r1', unread: 1)],
        'nextCursor': null,
      });
      await mc.loadInbox(refresh: true);
      mc.setDraft('r1', 'secret draft');
      mc.addPending('r1', {'clientId': 'c1', 'text': 'pending'});
      fake.fail('sync_all', 'sign_in');
      await expectLater(mc.syncAll(), throwsA(isA<ConnectedFailure>()));
      expect(mc.isRevoked, isTrue);
      expect(mc.isLive, isFalse);
      expect(mc.rooms, isEmpty);
      expect(mc.draftFor('r1'), '');
      expect(mc.pendingFor('r1'), isEmpty);
      expect(mc.cursorFor('r1'), 0);
    });

    test('switching account exposes none of the previous data', () async {
      final fake = FakeRpc();
      final mc = controller(fake, account: 'alice');
      addTearDown(mc.dispose);
      fake.reply('inbox', {
        'rooms': [roomJson('alice-room', unread: 4)],
        'nextCursor': null,
      });
      await mc.loadInbox(refresh: true);
      mc.setDraft('alice-room', 'alice draft');
      mc.addPending('alice-room', {'clientId': 'a1'});

      mc.switchAccount('bob');
      expect(mc.rooms, isEmpty);
      expect(mc.draftFor('alice-room'), '');
      expect(mc.pendingFor('alice-room'), isEmpty);
      expect(mc.totalUnread, 0);
      expect(mc.state, ConnectedState.unknown);

      fake.reply('inbox', {
        'rooms': [roomJson('bob-room')],
        'nextCursor': null,
      });
      await mc.loadInbox(refresh: true);
      expect(mc.rooms.map((r) => r.room), ['bob-room']);
    });

    test('reconnect resumes cursors after soft failure', () async {
      final fake = FakeRpc();
      final mc = controller(fake);
      addTearDown(mc.dispose);
      fake.reply('inbox', {
        'rooms': [roomJson('r1')],
        'nextCursor': null,
      });
      await mc.loadInbox(refresh: true);
      fake.reply('sync_all', {
        'rooms': {
          'r1': {
            'rev': 1,
            'floor': 0,
            'events': [event('r1', 'a', 1, text: 'one')],
            'next': 1,
            'receipts': [],
            'more': false,
          },
        },
        'waitedMs': 0,
      });
      await mc.syncAll();
      expect(mc.cursorFor('r1'), 1);

      final delays = <Duration>[];
      fake.fail('sync_all', 'network_unavailable');
      fake.on('sync_all', (data) async {
        // Cursor resumed, not restarted.
        expect((data['cursors'] as Map)['r1'], 1);
        return {
          'rooms': {
            'r1': {
              'rev': 1,
              'floor': 0,
              'events': [event('r1', 'b', 2, text: 'two')],
              'next': 2,
              'receipts': [],
              'more': false,
            },
          },
          'waitedMs': 0,
        };
      });
      final ok = await mc.reconnect(
        attempts: 3,
        sleep: (d) async => delays.add(d),
      );
      expect(ok, isTrue);
      expect(mc.cursorFor('r1'), 2);
      expect(delays.length, 1);
      expect(mc.isLive, isTrue);
    });

    test('reconnect stops on revocation', () async {
      final fake = FakeRpc();
      final mc = controller(fake);
      addTearDown(mc.dispose);
      fake.fail('sync_all', 'session_revoked');
      final ok = await mc.reconnect(attempts: 3, sleep: (_) async {});
      expect(ok, isFalse);
      expect(mc.isRevoked, isTrue);
      expect(fake.calls.length, 1);
    });
  });

  testWidgets('connected panel labels mode and shows rooms/unread', (t) async {
    final fake = FakeRpc();
    final mc = controller(fake);
    final inboxState = InboxController();
    addTearDown(mc.dispose);
    addTearDown(inboxState.dispose);
    fake.reply('inbox', {
      'rooms': [
        roomJson(
          'r1',
          unread: 2,
          pinned: true,
          lastMessage: lastMsg('m1', 1, 'Assalamu alaikum'),
        ),
        roomJson(
          'r2',
          kind: 'group',
          lastMessage: lastMsg('m2', 1, 'Friday plan'),
        ),
      ],
      'nextCursor': null,
    });
    await mc.loadInbox(refresh: true);
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: ConnectedInboxPanel(controller: mc, inboxState: inboxState),
        ),
      ),
    );
    expect(
      find.textContaining('connected multi-room (synthetic)'),
      findsOneWidget,
    );
    expect(find.textContaining('Assalamu alaikum'), findsOneWidget);
    expect(find.textContaining('Friday plan'), findsOneWidget);
    expect(find.text('2'), findsOneWidget);

    // Offline banner retry is verified: soft failure keeps banner.
    inboxState.setOffline();
    fake.fail('inbox', 'network_unavailable');
    await t.pump();
    expect(find.textContaining('Offline —'), findsOneWidget);
    await t.tap(find.text('Retry'));
    await t.pumpAndSettle();
    expect(inboxState.state, InboxLoadState.offline);
    expect(inboxState.verifiedLive, isFalse);

    // Verified round-trip clears it.
    fake.reply('inbox', {'rooms': [], 'nextCursor': null});
    await t.tap(find.text('Retry'));
    await t.pumpAndSettle();
    expect(inboxState.state, InboxLoadState.ready);
    expect(inboxState.verifiedLive, isTrue);
  });

  testWidgets('Sync all drains only a due send after the roster check', (
    t,
  ) async {
    var now = DateTime.utc(2026);
    final fake = FakeRpc();
    final mc = MultiRoomController(
      rpc: fake.call,
      accountId: 'me',
      clock: () => now,
    );
    final inboxState = InboxController();
    addTearDown(mc.dispose);
    addTearDown(inboxState.dispose);
    fake.reply('inbox', {
      'rooms': [roomJson('r')],
    });
    await mc.loadInbox();
    fake.fail('send', 'network_unavailable');
    expect(await mc.sendMessage('r', 'queued', clientId: 'stable'), isFalse);
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: ConnectedInboxPanel(controller: mc, inboxState: inboxState),
        ),
      ),
    );
    for (final elapsed in [0, 120]) {
      now = now.add(Duration(seconds: elapsed));
      fake.reply('sync_all', {
        'rooms': {
          'r': {
            'rev': 1,
            'floor': 0,
            'events': [],
            'next': 0,
            'more': false,
            'receipts': [],
          },
        },
      });
      if (elapsed > 0) {
        fake.reply('send', {
          'event': {
            ...event('r', 'ack', 1, sender: 'me', text: 'queued'),
            'clientId': 'stable',
          },
          'duplicate': false,
        });
      }
      await t.tap(find.text('Sync all'));
      await t.pumpAndSettle();
      expect(mc.queuedCount, elapsed == 0 ? 1 : 0);
    }
    expect(fake.calls.map((e) => e.op), [
      'inbox',
      'send',
      'sync_all',
      'sync_all',
      'send',
    ]);
    expect(fake.calls.last.data['clientId'], 'stable');
    expect(mc.messagesFor('r').single.pending, isFalse);
  });
}
