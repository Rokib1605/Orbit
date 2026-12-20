import 'dart:async';
import 'dart:convert';
import 'dart:io';
import '../lib/delivery.dart';
import '../lib/phone.dart';

void check(bool ok) {
  if (!ok) throw StateError('Unexpected phone state');
}

Future<void> until(bool Function() ready) async {
  for (var i = 0; i < 180; i++) {
    if (ready()) return;
    await Future<void>.delayed(const Duration(milliseconds: 50));
  }
  throw StateError('Phone event failed to arrive');
}

Future<void> main() async {
  final data = jsonDecode(await stdin.transform(utf8.decoder).join()) as Json;
  final phones = <PhoneConnection>[];
  final inboxes = <PhoneInbox>[];
  String? disk;
  var online = true;
  try {
    for (final code in data['codes']) {
      final phone = PhoneConnection(port: data['port']);
      phones.add(phone);
      final identity = await phone.pair(code);
      check(!identity.containsKey('token'));
      final owner = inboxes.isEmpty;
      final inbox = PhoneInbox(
        identity,
        (req) async {
          if (owner && !online) throw const SocketException('disconnected');
          return phone.call(req);
        },
        (value) async {
          if (owner) disk = value;
        },
        () {},
      );
      inboxes.add(inbox);
      await inbox.refresh();
    }
    final a = inboxes.first, b = inboxes[1];
    final friends = (await a.control('profile'))['friends'] as List;
    check(friends.length == 4);
    final room = newRoomId();
    await a.client.create(room, friends.map((f) => f['id'] as String).toList());
    await until(
      () => inboxes.every((p) => p.rooms.any((r) => r["room"] == room)),
    );
    for (final p in inboxes) {
      await p.select(room);
    }
    online = false;
    await a.send(room, 1, 'বাংলা 🌙');
    await until(() => a.status == 'Reconnecting');
    check((jsonDecode(disk!)['queue'] as List).length == 1);
    online = true;
    await a.refresh();
    await until(() => inboxes.every((p) => p.events.length == 1));
    check(
      a.client.pending.isEmpty &&
          decodeMessage(b.events.first['payload']) == 'বাংলা 🌙',
    );
    await b.send(room, 1, 'Reply', reply: b.events.first['id']);
    await until(() => a.events.length == 2);
    check(a.events.last['reply'] == a.events.first['id']);
    await b.setHeart(room, 1, b.events.first['id'], true);
    await until(() => a.current!['hearts'].length == 1);
    check(a.current!['hearts'].first['uid'] == b.uid);
    check(a.events.length == 2);
    await a.markRead();
    await until(
      () => b.current!['people'].any(
        (p) => p['uid'] == a.uid && p['through'] == 2,
      ),
    );
    await a.removeMember(room, 1, b.uid);
    await until(
      () => !b.rooms.any((r) => r["room"] == room) && b.events.isEmpty,
    );
    await until(() => a.current!['hearts'].isEmpty);
    final c = inboxes[2];
    await until(() => c.current?['rev'] == 2);
    await c.removeMember(room, 2, c.uid);
    await until(() => c.current == null && a.current?['rev'] == 3);
    check(a.current!['members'].length == 3);
    final invite = (await b.control('invite'))['token'] as String;
    await c.control('accept', code: invite);
    final profile = await b.control('profile');
    check(profile['friends'].any((p) => p['id'] == c.uid));
    await b.control('block', id: c.uid);
    final blocked = await b.control('profile');
    check(blocked['blocked'].any((p) => p['id'] == c.uid));
    check(!blocked['friends'].any((p) => p['id'] == c.uid));
    await b.control('unblock', id: c.uid);
    check((await b.control('profile'))['blocked'].isEmpty);
    await a.control('unlink');
    await until(() => a.closed);
    stdout.writeln(
      'PASS Android transport: five linked clients, offline queue, sync, reply, hearts, read, remove, leave, friends and unlink',
    );
  } finally {
    for (final p in inboxes) {
      p.suspend();
    }
    for (final p in phones) {
      p.close();
    }
  }
}
