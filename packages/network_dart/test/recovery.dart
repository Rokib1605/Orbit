import 'dart:convert';
import 'dart:io';

import '../lib/client.dart';
import '../lib/outbox.dart';

/// Temporary synthetic storage only. Never put real content or keys here.
final class _LabStore implements PacketStore {
  final Directory dir;
  _LabStore(this.dir);

  @override
  Future<List<Json>> load(String scope) async {
    final file = File('${dir.path}/$scope');
    if (!await file.exists()) return [];
    return (jsonDecode(await file.readAsString()) as List).cast<Json>();
  }

  @override
  Future<void> replace(String scope, List<Json> packets) async {
    final file = File('${dir.path}/$scope');
    if (packets.isEmpty) {
      if (await file.exists()) await file.delete();
      return;
    }
    final tmp = File('${file.path}.tmp');
    await tmp.writeAsString(jsonEncode(packets), flush: true);
    await tmp.rename(file.path);
  }
}

Future<void> recovery(
  Transport transport,
  NetworkClient peer,
  String access,
  String room,
  String id,
) async {
  final dir = await Directory.systemTemp.createTemp('orbit-outbox-');
  final lost = NetworkClient(access, (token, request) async {
    final response = await transport(token, request);
    if (request['op'] == 'send' && response.containsKey('result')) {
      throw const NetworkFailure('network_unavailable');
    }
    return response;
  });
  final resumed = NetworkClient(access, transport);
  try {
    final box = await Outbox.open(lost, _LabStore(dir));
    await box.enqueue(room, 1, id, 'YWJj');
    try {
      await box.flush();
      throw StateError('Expected a lost acknowledgement');
    } on NetworkFailure catch (e) {
      if (e.code != 'network_unavailable') rethrow;
    }
    lost.close();
    final other = await Outbox.open(peer, _LabStore(dir));
    await other.flush();
    if (await dir.list().isEmpty) throw StateError('Wrong scope');
    final retry = await Outbox.open(resumed, _LabStore(dir));
    await retry.flush();
    if (!await dir.list().isEmpty) throw StateError('Still queued');
    final page = await peer.sync(room, 4);
    final event = (page['events'] as List).single;
    if (page['next'] != 5 || event['clientId'] != id) {
      throw StateError('Message duplicated or lost');
    }
    await retry.enqueue(room, 9, id, 'YWJj');
    try {
      await retry.flush();
      throw StateError('Roster change bypassed');
    } on NetworkFailure catch (e) {
      if (e.code != 'roster_changed') rethrow;
    }
    if (await dir.list().isEmpty) throw StateError('Pending packet lost');
    await retry.purge();
    if (!await dir.list().isEmpty) throw StateError('Purge failed');
  } finally {
    lost.close();
    resumed.close();
    await dir.delete(recursive: true);
  }
}
