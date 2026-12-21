// Two independent Dart processes. Only the queued draft file survives.
import 'dart:convert';
import 'dart:io';
import '../lib/delivery.dart';
import '../lib/phone.dart';

void check(bool value) {
  if (!value) throw StateError('Unexpected restart state');
}

Future<void> main() async {
  final data = jsonDecode(await stdin.transform(utf8.decoder).join()) as Json;
  final phone = PhoneConnection(port: data['port']);
  final disk = File(data['path']);
  final room = data['direct'] as String;
  final group = data['group'] as String;
  final restoring = data['restore'] as bool;
  PhoneInbox? inbox;
  try {
    final account = await phone.pair(data['code']);
    Future<void> save(String value) async {
      await disk.writeAsString(value, flush: true);
    }

    final saved = restoring ? await disk.readAsString() : null;
    if (saved != null) {
      try {
        DeliveryClient(newRoomId(), phone.call, save, snapshot: saved);
        throw StateError('Accepted drafts from another session');
      } on DeliveryFailure catch (e) {
        check(e.code == 'wrong_snapshot');
      }
    }
    final current = PhoneInbox(
      account,
      (req) async {
        final response = await phone.call(req);
        if (!restoring && req['op'] == 'send') {
          throw const SocketException('Lost acknowledgement');
        }
        return response;
      },
      save,
      () {},
      snapshot: saved,
    );
    inbox = current;
    if (!restoring) {
      await current.refresh();
      await current.select(room);
      current.pause(true);
      await current.send(room, 1, 'Only once');
      await current.select(group);
      await current.send(group, 1, 'Old group only');
      try {
        await current.client.flush(room, 1);
        throw StateError('Expected lost acknowledgement');
      } on SocketException {
        check(current.client.pending.length == 2);
      }
      return;
    }
    check(current.client.pending.length == 2);
    await current.refresh();
    await current.select(room);
    check(current.events.length == 1);
    check(decodeMessage(current.events.single['payload']) == 'Only once');
    check(current.issues[group] == 'roster_changed');
    check(current.client.pending.single.room == group);
    await current.select(group);
    check(current.events.isEmpty);
    await current.client.discard(current.client.pending.single.clientId);
    await current.refresh();
    check(current.client.pending.isEmpty);
    check((jsonDecode(await disk.readAsString())['queue'] as List).isEmpty);
    await current.control('unlink');
    stdout.writeln('PASS re-pair after process death, lost ack, session isolation and stale group draft');
  } finally {
    inbox?.suspend();
    phone.close();
  }
}
