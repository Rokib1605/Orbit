import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m04/connected.dart';
import 'package:orbit/m04/connected_conversation.dart';

String enc(String t) => base64Url.encode(utf8.encode(t)).replaceAll('=', '');

/// Stateful scripted RPC v1 fake (synthetic). Implements the ops
/// MA01c uses with server-like dedupe by clientId.
class FakeServer {
  String me = 'me';
  final Map<String, Map<String, dynamic>> rooms = {};
  final Map<String, List<Json>> events = {};
  final Set<String> seenClientIds = {};
  List<String> friends = ['nila'];
  List<String> blocked = [];
  Map<String, Json> prefs = {};
  bool failNextSend = false;
  int _seq = 0;
  final List<Json> calls = [];

  void addRoom(
    String id, {
    String kind = 'group',
    String owner = 'me',
    List<String> members = const ['me', 'nila', 'farhan'],
  }) {
    rooms[id] = {
      'room': id,
      'kind': kind,
      'owner': owner,
      'rev': 1,
      'floor': 0,
      'members': List<String>.from(members),
    };
    events[id] = [];
  }

  Json seedMessage(String room, String sender, String text) {
    final e = <String, dynamic>{
      'id': 'e${++_seq}',
      'room': room,
      'seq': events[room]!.length + 1,
      'kind': 'message',
      'sender': sender,
      'envelope': enc(text),
      'clientId': 'seed-$_seq',
    };
    events[room]!.add(e);
    return e;
  }

  Json _event(String room, String kind, Json data) {
    final e = <String, dynamic>{
      'id': 'e${++_seq}',
      'room': room,
      'seq': events[room]!.length + 1,
      'kind': kind,
      'sender': me,
      'clientId': data['clientId'],
      if (data['envelope'] != null) 'envelope': data['envelope'],
      if (data['target'] != null) 'target': data['target'],
      if (data['reply'] != null) 'reply': data['reply'],
    };
    events[room]!.add(e);
    return e;
  }

  Future<dynamic> rpc(String op, Json data) async {
    calls.add({'op': op, ...data});
    switch (op) {
      case 'inbox':
        return {
          'rooms': [
            for (final r in rooms.values)
              if (r['kind'] == 'group' ||
                  !(r['members'] as List).any(blocked.contains))
                {
                  ...r,
                  'seq': events[r['room']]!.length,
                  'unread': 0,
                  'pinned': prefs[r['room']]?['pinned'] ?? false,
                  'archived': prefs[r['room']]?['archived'] ?? false,
                  'muteUntil': prefs[r['room']]?['muteUntil'],
                  'lastMessage': null,
                },
          ],
          'nextCursor': null,
        };
      case 'sync_all':
        final cursors = (data['cursors'] as Map).cast<String, dynamic>();
        return {
          'rooms': {
            for (final entry in cursors.entries)
              entry.key: {
                'rev': 1,
                'floor': 0,
                'events': events[entry.key]!
                    .where((e) => (e['seq'] as int) > (entry.value as int))
                    .toList(),
                'next': events[entry.key]!.length,
                'receipts': <dynamic>[],
                'more': false,
              },
          },
          'waitedMs': 0,
        };
      case 'sync':
        final room = data['room'] as String;
        final after = data['after'] as int;
        final limit = data['limit'] as int;
        final page = events[room]!
            .where((e) => (e['seq'] as int) > after)
            .take(limit)
            .toList();
        return {
          'rev': 1,
          'floor': 0,
          'events': page,
          'next': page.isEmpty ? after : page.last['seq'],
          'receipts': <dynamic>[],
          'more': false,
        };
      case 'send':
      case 'edit':
      case 'delete':
      case 'heart':
        if (op == 'send' && failNextSend) {
          failNextSend = false;
          throw const ConnectedFailure('network_unavailable');
        }
        final room = data['room'] as String;
        final clientId = data['clientId'] as String;
        if (seenClientIds.contains(clientId)) {
          final existing = events[room]!.firstWhere(
            (e) => e['clientId'] == clientId,
          );
          return {'event': existing, 'duplicate': true};
        }
        seenClientIds.add(clientId);
        final kind = op == 'heart'
            ? (data['active'] == true ? 'heart' : 'unheart')
            : op == 'send'
            ? 'message'
            : op;
        return {'event': _event(room, kind, data), 'duplicate': false};
      case 'read':
        return {'ok': true};
      case 'friends':
        return {'friends': friends, 'blocked': blocked};
      case 'invite':
        return {'code': 'invite-code-1'};
      case 'accept':
        if (data['code'] != 'invite-code-1') {
          throw const ConnectedFailure('invite_unavailable');
        }
        if (!friends.contains('farhan')) friends.add('farhan');
        return {'friends': friends, 'blocked': blocked};
      case 'block':
        blocked.add(data['id'] as String);
        friends.remove(data['id']);
        return {'friends': friends, 'blocked': blocked};
      case 'unblock':
        blocked.remove(data['id']);
        return {'friends': friends, 'blocked': blocked};
      case 'add_member':
        (rooms[data['room']]!['members'] as List).add(data['member']);
        return {'members': rooms[data['room']]!['members'], 'rev': 2};
      case 'remove':
        (rooms[data['room']]!['members'] as List).remove(data['member']);
        return {'members': rooms[data['room']]!['members'], 'rev': 2};
      case 'transfer_owner':
        rooms[data['room']]!['owner'] = data['member'];
        return {
          'members': rooms[data['room']]!['members'],
          'owner': data['member'],
          'rev': 2,
        };
      case 'chat_pref_list':
        return [
          for (final e in prefs.entries) {'room': e.key, ...e.value},
        ];
      default:
        return <String, dynamic>{};
    }
  }
}

void main() {
  late FakeServer server;
  late MultiRoomController c;

  setUp(() async {
    DraftVault.clearAll();
    server = FakeServer()..addRoom('g1');
    c = MultiRoomController(rpc: server.rpc, accountId: 'me');
    await c.loadInbox(refresh: true);
  });
  tearDown(() => c.dispose());

  test('connected send/receive/reply/edit/delete/heart/read', () async {
    server.seedMessage('g1', 'nila', 'Hello from Nila');
    await c.syncAll();
    expect(c.messagesFor('g1').single.text, 'Hello from Nila');

    expect(await c.sendMessage('g1', 'চলো! See you at five'), isTrue);
    var msgs = c.messagesFor('g1');
    expect(msgs.length, 2);
    expect(msgs.last.text, 'চলো! See you at five');
    expect(c.pendingFor('g1'), isEmpty);

    final target = msgs.first.id;
    expect(await c.sendMessage('g1', 'reply text', replyTo: target), isTrue);
    expect(c.messagesFor('g1').last.replyTo, target);

    final mine = c.messagesFor('g1')[1];
    expect(await c.editMessage('g1', mine.id, 'See you at six'), isTrue);
    final edited = c.messagesFor('g1').firstWhere((m) => m.id == mine.id);
    expect(edited.text, 'See you at six');
    expect(edited.edited, isTrue);

    expect(await c.heartMessage('g1', target, active: true), isTrue);
    expect(
      c.messagesFor('g1').firstWhere((m) => m.id == target).hearts,
      contains('me'),
    );

    expect(await c.deleteMessage('g1', mine.id), isTrue);
    final deleted = c.messagesFor('g1').firstWhere((m) => m.id == mine.id);
    expect(deleted.deleted, isTrue);
    expect(deleted.text, 'Message deleted');

    expect(await c.markRead('g1'), isTrue);
    expect(c.room('g1')!.unread, 0);
    // Private progress never becomes a public receipt for me.
    expect(c.publicReadCount('g1', 1), 0);
    expect(server.calls.any((x) => x['op'] == 'read'), isTrue);
  });

  test('failed send retry reuses clientId, echo deduped', () async {
    server.failNextSend = true;
    expect(
      await c.sendMessage('g1', 'retry me', clientId: 'stable-1'),
      isFalse,
    );
    var msgs = c.messagesFor('g1');
    expect(msgs.single.pending, isTrue);
    expect(msgs.single.failed, isTrue);

    expect(await c.retryPending('g1', 'stable-1'), isTrue);
    msgs = c.messagesFor('g1');
    expect(msgs.length, 1);
    expect(msgs.single.pending, isFalse);
    // Echo via sync_all must not duplicate.
    await c.syncAll();
    expect(c.messagesFor('g1').length, 1);
    // Server-side duplicate send returns same event.
    expect(await c.sendMessage('g1', 'retry me', clientId: 'stable-1'), isTrue);
    expect(c.messagesFor('g1').length, 1);
  });

  test('group membership ops and owner gating', () async {
    expect(c.canManageGroup('g1'), isTrue);
    expect(await c.addMember('g1', 'arif'), isTrue);
    expect(c.room('g1')!.members, contains('arif'));
    expect(await c.transferOwner('g1', 'nila'), isTrue);
    expect(c.room('g1')!.owner, 'nila');
    expect(c.canManageGroup('g1'), isFalse);
    expect(await c.removeMember('g1', 'arif'), isTrue);
    expect(c.room('g1')!.members, isNot(contains('arif')));
    expect(await c.leaveRoom('g1'), isTrue);
    expect(c.room('g1')!.members, isNot(contains('me')));
    final ops = server.calls.map((x) => x['op']).toList();
    expect(ops, containsAll(['add_member', 'transfer_owner', 'remove']));
  });

  test('friends invite/accept/block excludes direct, unblock', () async {
    server.addRoom('d1', kind: 'direct', owner: 'me', members: ['me', 'nila']);
    await c.loadInbox(refresh: true);
    expect(c.rooms.map((r) => r.room), containsAll(['g1', 'd1']));

    expect(await c.loadFriends(), isTrue);
    expect(c.friendIds, ['nila']);
    expect(await c.createInvite(), 'invite-code-1');
    expect(await c.acceptInvite('wrong'), isFalse);
    expect(await c.acceptInvite('invite-code-1'), isTrue);
    expect(c.friendIds, contains('farhan'));

    expect(await c.blockFriend('nila'), isTrue);
    expect(c.blockedIds, contains('nila'));
    // Direct room excluded at once; shared group remains.
    expect(c.rooms.map((r) => r.room), ['g1']);
    await c.loadInbox(refresh: true);
    expect(c.rooms.map((r) => r.room), ['g1']);

    expect(await c.unblockFriend('nila'), isTrue);
    expect(c.blockedIds, isEmpty);
    await c.loadInbox(refresh: true);
    expect(c.rooms.map((r) => r.room), contains('d1'));
  });

  test('history pagination windows older messages, no duplicates', () async {
    for (var i = 1; i <= 45; i++) {
      server.seedMessage('g1', 'nila', 'msg $i');
    }
    await c.syncAll();
    c.setHistoryWindow('g1', 20);
    expect(c.messagesFor('g1').length, 20);
    expect(c.messagesFor('g1').first.text, 'msg 26');
    expect(c.hasOlderMessages('g1'), isTrue);
    await c.loadOlderMessages('g1');
    expect(c.messagesFor('g1').length, 40);
    expect(c.messagesFor('g1').first.text, 'msg 6');
    await c.loadOlderMessages('g1');
    expect(c.messagesFor('g1').length, 45);
    expect(c.hasOlderMessages('g1'), isFalse);
    final ids = c.messagesFor('g1').map((m) => m.id).toSet();
    expect(ids.length, 45);
  });

  test(
    'draft restored after controller recreation, account-isolated',
    () async {
      c.setDraft('g1', 'draft text');
      final recreated = MultiRoomController(rpc: server.rpc, accountId: 'me');
      addTearDown(recreated.dispose);
      expect(recreated.draftFor('g1'), 'draft text');
      final other = MultiRoomController(rpc: server.rpc, accountId: 'bob');
      addTearDown(other.dispose);
      expect(other.draftFor('g1'), '');
    },
  );

  test('multi-device: prefs sync, remote send once, private read', () async {
    server.seedMessage('g1', 'nila', 'hi');
    await c.loadInbox(refresh: true);
    await c.syncAll();
    // Second device pins + mutes and reads; server state changes.
    server.prefs['g1'] = {
      'pinned': true,
      'archived': false,
      'muteUntil': DateTime.now()
          .add(const Duration(hours: 1))
          .toUtc()
          .toIso8601String(),
    };
    expect(await c.syncChatPrefs(), isTrue);
    expect(c.room('g1')!.pinned, isTrue);
    expect(c.room('g1')!.mutedAt(DateTime.now()), isTrue);

    // Message sent from my other device appears exactly once.
    server.seedMessage('g1', 'me', 'from my other device');
    await c.syncAll();
    await c.syncAll();
    expect(
      c.messagesFor('g1').where((m) => m.text == 'from my other device').length,
      1,
    );

    // Private read progress from another device clears unread via
    // inbox refresh without any public receipt appearing.
    c.room('g1')!.unread = 3;
    await c.loadInbox(refresh: true);
    expect(c.room('g1')!.unread, 0);
    expect(c.publicReadCount('g1', 1), 0);
  });

  testWidgets('connected conversation + members + friends at 360dp', (t) async {
    t.view.physicalSize = const Size(720, 1440);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    server.seedMessage('g1', 'nila', 'Hello from Nila');
    await c.syncAll();
    await c.sendMessage('g1', 'See you at five');

    await t.pumpWidget(
      MaterialApp(
        home: ConnectedConversationScreen(controller: c, room: 'g1'),
      ),
    );
    await t.pumpAndSettle();
    expect(find.text('Hello from Nila'), findsOneWidget);
    expect(find.text('See you at five'), findsOneWidget);
    expect(find.textContaining('Network Lab'), findsOneWidget);

    await t.enterText(find.byType(TextField), 'typed draft');
    expect(c.draftFor('g1'), 'typed draft');
    await t.tap(find.text('Send'));
    await t.pumpAndSettle();
    expect(find.text('typed draft'), findsOneWidget);
    expect(c.draftFor('g1'), '');

    await t.tap(find.byTooltip('Group members'));
    await t.pumpAndSettle();
    expect(find.text('Group members'), findsOneWidget);
    expect(find.text('Add member'), findsOneWidget);
    expect(find.text('Leave group'), findsOneWidget);
    await t.pageBack();
    await t.pumpAndSettle();

    await t.pumpWidget(
      MaterialApp(home: ConnectedFriendsScreen(controller: c)),
    );
    await t.pumpAndSettle();
    expect(find.text('Create friend invite'), findsOneWidget);
    expect(find.text('nila'), findsOneWidget);
    expect(t.takeException(), isNull);
  });

  testWidgets('preview members/friends are labelled fictional', (t) async {
    t.view.physicalSize = const Size(720, 1440);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    final preview = previewConnectedController();
    addTearDown(preview.dispose);
    await preview.loadInbox(refresh: true);
    await t.pumpWidget(
      MaterialApp(
        home: GroupMembersScreen(
          controller: preview,
          room: 'preview-group',
          preview: true,
        ),
      ),
    );
    await t.pumpAndSettle();
    expect(find.textContaining('Local preview'), findsOneWidget);
    expect(find.text('Add member'), findsOneWidget);

    await t.pumpWidget(
      MaterialApp(
        home: ConnectedFriendsScreen(controller: preview, preview: true),
      ),
    );
    await t.pumpAndSettle();
    expect(find.textContaining('fictional friends'), findsOneWidget);
    expect(find.text('Nila (fictional)'), findsOneWidget);
    expect(t.takeException(), isNull);
  });
}
