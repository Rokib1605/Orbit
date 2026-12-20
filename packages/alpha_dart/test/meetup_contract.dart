import 'dart:convert';
import 'dart:io';
import '../lib/delivery.dart';
import '../lib/meetup.dart';
import '../lib/phone.dart';

void check(bool ok) {
  if (!ok) throw StateError('Unexpected shared meetup state');
}

Future<void> main() async {
  final input = jsonDecode(await stdin.transform(utf8.decoder).join()) as Json;
  final connection = PhoneConnection(port: input['port']);
  PhoneInbox? session;
  try {
    final account = await connection.pair(input['code']);
    String? saved;
    Future<void> save(String data) async {
      saved = data;
    }

    final phone = PhoneInbox(account, connection.call, save, () {});
    session = phone;
    phone.syncInbox = true;
    await phone.refresh();
    final String id = input['group'];
    final group = phone.rooms.singleWhere((r) => r['room'] == id);
    final now = DateTime.now().millisecondsSinceEpoch;
    final captions = <String, String>{};
    final events = phone.history(id);
    final plan = projectMeetup(events, group, now, captions)!;
    check(plan.title == 'শুক্রবারের আড্ডা');
    check(plan.owner == input['owner']);
    check(dhakaTime(plan.when).endsWith('Dhaka'));
    check(projectMeetup(events, {...group, 'rev': 2}, now, {}) == null);
    check(projectMeetup(events, group, plan.when, {}) == null);
    check(projectMeetup(events, {...group, 'kind': 'direct'}, now, {}) == null);
    if (input['verify'] == true) {
      check(plan.attending == 2 && plan.confirmed);
      check(plan.reminder(phone.uid, now, false).contains('30 minutes'));
      check(plan.reminder(phone.uid, now, true).isEmpty);
      check(plan.reminder(phone.uid, plan.when - 1000, false).contains('10 minutes'));
      await phone.activity(id, 1, {'type': 'vote', 'id': plan.id, 'choice': 'maybe'});
      await phone.refresh();
      await phone.control('unlink');
      return;
    }
    check(plan.attending == 1 && !plan.confirmed);
    phone.pause(true);
    await phone.activity(id, 1, {'type': 'vote', 'id': plan.id, 'choice': 'yes'});
    final replay = DeliveryClient(phone.client.session, connection.call, save, snapshot: saved);
    check(replay.pending.length == 1);
    final request = replay.pending.single;
    await replay.flush(id, 1);
    await phone.client.flush(id, 1);
    check(phone.client.pending.isEmpty && request.clientId.isNotEmpty);
  } finally {
    session?.suspend();
    connection.close();
  }
}
