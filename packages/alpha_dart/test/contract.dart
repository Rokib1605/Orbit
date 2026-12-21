import 'dart:convert';
import 'dart:io';
import '../lib/delivery.dart';

void check(bool ok) {
  if (!ok) throw StateError('Unexpected delivery result');
}

Future<void> fails(String code, Future<void> Function() run) async {
  try {
    await run();
  } on DeliveryFailure catch (e) {
    if (e.code == code) return;
    rethrow;
  }
  throw StateError('Expected failure $code');
}

Future<void> main() async {
  final config = jsonDecode(await stdin.transform(utf8.decoder).join()) as Json;
  final origin = Uri.parse(config['origin']);
  check(origin.scheme == 'http' && origin.host == 'localhost' && origin.hasPort);
  final endpoint = origin.resolve('/v1/alpha/delivery');
  final people = (config['people'] as List).cast<Json>();
  final room = config['room'] as String;
  final http = HttpClient()..findProxy = (_) => 'DIRECT';
  final dir = await Directory.systemTemp.createTemp('orbit-contract-');
  final file = File('${dir.path}/queue.json');
  Future<void> save(String data) async {
    final tmp = await File('${file.path}.tmp').writeAsString(data, flush:true);
    await tmp.rename(file.path);
  }
  var loseAck = true;
  Rpc rpc(Json user) => (Json command) async {
    final req = await http.postUrl(endpoint);
    req.followRedirects = false;
    req.headers.set('origin',origin.toString());
    req.headers.set('content-type','application/json');
    req.headers.set('cookie','__Host-orbit-alpha1-access=${user["access"]}');
    req.add(utf8.encode(jsonEncode(command)));
    final res = await req.close();
    final result = jsonDecode(await res.transform(utf8.decoder).join()) as Json;
    if (res.statusCode != 200) throw DeliveryFailure(result['code']);
    if (loseAck && command['op'] == 'send') {
      loseAck = false;
      throw const DeliveryFailure('offline');
    }
    return result;
  };
  DeliveryClient open(Json p,{String? snapshot}) => DeliveryClient(
      p['session'],rpc(p),p == people.first ? save : (_) async {},snapshot:snapshot);
  try {
    final first = open(people.first);
    final peers = people.skip(1).map((p) => open(p)).toList();
    final created = await first.create(room,people.skip(1).map((p) => p['id'] as String).toList());
    check(created['rev'] == 1 && created['room'] == room);
    final state = await peers.first.list();
    final update = peers.first.watch(state['stamp']);
    final sent = await first.enqueue(room,1,'শুক্রবার 🥭');
    await fails('offline',() => first.flush(room,1));
    check((await update)['changed'] == true);
    final snapshot = await file.readAsString();
    check(!snapshot.contains(people.first['access']));
    await fails('wrong_snapshot',() async { open(people[1],snapshot:snapshot); });
    final second = open(people.first,snapshot:snapshot);
    check(second.pending.single.clientId == sent.clientId);
    await second.enqueue(room,1,'শুক্রবার 🥭');
    await Future.wait([second.flush(room,1),second.flush(room,1)]);
    check(second.pending.isEmpty);
    check(open(people.first,snapshot:await file.readAsString()).pending.isEmpty);
    String? parent;
    for (final peer in peers) {
      final log = <Json>[];
      final last = await peer.catchUp(room,1,0,(page,next) async {
        log.addAll(page);
        check(next == log.length);
      },limit:1);
      check(last == 2 && log.first['clientId'] == sent.clientId &&
          log.last['clientId'] != sent.clientId &&
          decodeMessage(log.first['payload']) == 'শুক্রবার 🥭');
      parent = log.first['id'];
    }
    await peers.first.enqueue(room,1,'Yes!',reply:parent);
    await peers.first.flush(room,1);
    await second.catchUp(room,1,2,(page,next) async {
      check(page.single['reply'] == parent && next == 3);
    });
    await second.read(room,1,3);
    check((await second.read(room,1,1))['through'] == 3);
    await second.enqueue(room,1,'Pending');
    await rpc(people.first)({'op':'remove','room':room,'rev':1,
      'session':first.session,'member':people.last['id']});
    await fails('roster_changed',() => second.flush(room,1));
    await fails('roster_changed',() => second.flush(room,2));
    check(second.pending.length == 1);
    await fails('unavailable',() async {
      await peers.last.catchUp(room,2,0,(_,__) async {});
    });
    await second.close();
    check(second.pending.isEmpty);
    stdout.writeln('PASS Dart to Node, five identities, lost response, restart, pagination, replies, receipts and removal');
  } finally {
    http.close(force:true);
    await dir.delete(recursive:true);
  }
}
