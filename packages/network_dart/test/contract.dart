import 'dart:convert';
import 'dart:io';
import '../lib/client.dart';
import '../lib/http_transport.dart';
import 'recovery.dart';
import 'room.dart';

void check(bool ok) {
  if (!ok) throw StateError('Network v1 contract mismatch');
}

Future<void> main() async {
  final fixture =
      jsonDecode(await stdin.transform(utf8.decoder).join()) as Json;
  final url = Uri.parse('http://127.0.0.1:${fixture['port']}');
  final transport = httpTransport(url);
  final a = NetworkClient(fixture['a'], transport);
  final b = NetworkClient(fixture['b'], transport);
  try {
    final invitation = await a.call('invite');
    final friends = await b.call('accept', {'code': invitation['code']});
    check(friends['friends'].contains(fixture['aid']));
    final room = (await a.call('create', {
      'room': fixture['room'],
      'members': [fixture['bid']],
    }))['room'];
    final same = await b.call('create', {
      'room': fixture['otherRoom'],
      'members': [fixture['aid']],
    });
    check(same['room'] == room);
    final payload = base64Url
        .encode(utf8.encode('শুক্রবার?'))
        .replaceAll('=', '');
    final sent = await a.send(room, 1, fixture['clientId'], payload);
    final duplicate = await a.send(room, 1, fixture['clientId'], payload);
    check(
      duplicate['duplicate'] && sent['event']['id'] == duplicate['event']['id'],
    );
    final received = await b.sync(room, 0);
    check(
      received['next'] == 1 && received['events'][0]['envelope'] == payload,
    );
    await b.send(
      room,
      1,
      fixture['replyId'],
      payload,
      reply: sent['event']['id'],
    );
    final page = await a.sync(room, 1);
    check(
      page['next'] == 2 && page['events'][0]['reply'] == sent['event']['id'],
    );
    final edited = await a.edit(
      room,
      1,
      fixture['editId'],
      payload,
      sent['event']['id'],
    );
    check(edited['event']['kind'] == 'edit');
    final deleted = await a.deleteMessage(
      room,
      1,
      fixture['deleteId'],
      sent['event']['id'],
    );
    check(deleted['event']['kind'] == 'delete');
    final updated = await b.sync(room, 2);
    check(updated['next'] == 4 && updated['events'].length == 2);
    final pair = await refreshSession(url, fixture['refresh']);
    final rotated = NetworkClient(pair['access'], transport);
    try {
      check((await rotated.call('rooms') as List).length == 1);
    } finally {
      rotated.close();
    }
    try {
      await a.call('rooms');
      throw StateError('Old access still valid');
    } on NetworkFailure catch (e) {
      check(e.code == 'sign_in');
    }
    await b.call('read', {'room': room, 'rev': 1, 'through': 4});
    final observer = NetworkClient(pair['access'], transport);
    try {
      final state = await observer.sync(room, 4);
      final receipt = (state['receipts'] as List).single;
      check(receipt['accountId'] == fixture['bid'] && receipt['through'] == 4);
      await recovery(transport, b, pair['access'], room, fixture['recoveryId']);
      final last = await b.sync(room, 4);
      final target = last['events'][0]['id'] as String;
      final heartId = fixture['heartId'] as String;
      await b.heart(room, 1, heartId, target, active: true);
      final retry = await b.heart(room, 1, heartId, target, active: true);
      check(retry['duplicate'] == true);
      await b.heart(room, 1, fixture['undoId'], target, active: false);
      final changes = await observer.sync(room, 5);
      check(changes['next'] == 7);
      check(changes['events'][0]['kind'] == 'heart');
      check(changes['events'][1]['kind'] == 'unheart');
      await exerciseRoom(transport, pair['access'], fixture['b']);
    } finally {
      observer.close();
    }
    await b.call('block', {'id': fixture['aid']});
    check((await b.call('rooms') as List).isEmpty);
    try {
      await b.sync(room, 0);
      throw StateError('Blocked history exposed');
    } on NetworkFailure catch (e) {
      check(e.code == 'unavailable');
    }
    print(
      'PASS network v1 Dart: invite, convergent room, retry, reply, sync, read and block',
    );
  } finally {
    a.close();
    b.close();
  }
}
