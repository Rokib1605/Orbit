import 'dart:convert';
import 'dart:io';
import '../lib/client.dart';

void check(bool ok) {
  if (!ok) throw StateError('Network v1 contract mismatch');
}

Future<void> main() async {
  final fixture =
      jsonDecode(await stdin.transform(utf8.decoder).join()) as Json;
  final http = HttpClient()
    ..connectionTimeout = const Duration(seconds: 5)
    ..findProxy = (_) => 'DIRECT';
  final url = Uri.parse('http://127.0.0.1:${fixture['port']}/test-only');
  Future<Json> transport(String access, Json request) async {
    final r = await http.postUrl(url);
    r.followRedirects = false;
    r.headers.contentType = ContentType.json;
    r.headers.set('authorization', 'Bearer $access');
    r.write(jsonEncode(request));
    final response = await r.close();
    return jsonDecode(await response.transform(utf8.decoder).join()) as Json;
  }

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
    await b.call('read', {'room': room, 'rev': 1, 'through': 2});
    await a.call('block', {'id': fixture['bid']});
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
    http.close(force: true);
  }
}
