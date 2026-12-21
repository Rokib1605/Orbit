import '../lib/client.dart';
import '../lib/lab_chat.dart';

void _check(bool result) {
  if (!result) throw StateError('Android lab conversation mismatch');
}

Future<void> exerciseRoom(Transport transport, String a, String b) async {
  var lost = false;
  final flaky = NetworkClient(a, (token, request) async {
    final result = await transport(token, request);
    if (request['op'] == 'send' && !lost) {
      lost = true;
      throw const NetworkFailure('network_unavailable');
    }
    return result;
  });
  final first = LabChat(flaky);
  final second = LabChat(NetworkClient(b, transport));
  try {
    await first.run();
    await second.run();
    final before = first.messages.length;
    try {
      await first.run('send');
      throw StateError('Expected a lost acknowledgement');
    } on NetworkFailure catch (e) {
      _check(e.code == 'network_unavailable' && first.pending);
    }
    await first.run();
    _check(first.messages.length == before + 1 && !first.pending);
    final sent = first.messages.first;
    await second.run();
    final received = second.messages.first;
    _check(received.id == sent.id && received.text.contains('চলো'));
    await second.run('read');
    await second.run('heart', received);
    await first.run();
    _check(first.seen(sent) && sent.hearts.length == 1);
    await second.run('heart', received);
    await first.run('edit', sent);
    await second.run();
    _check(received.edited && received.text == 'See you at six!');
    _check(sent.hearts.isEmpty);
    await first.run('delete', sent);
    await second.run();
    _check(received.deleted && received.text == 'Message deleted');
    print('PASS Android room: retry, Bangla, seen, hearts, edit and delete');
  } finally {
    first.close();
    second.close();
  }
}
