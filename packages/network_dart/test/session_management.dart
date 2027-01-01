import 'dart:async';
import 'dart:convert';
import 'dart:io';

import '../lib/client.dart';
import '../lib/http_transport.dart';
import '../lib/session_management.dart';

void check(bool ok) {
  if (!ok) throw StateError('Session contract failed');
}

Future<void> fails(String code, Future<dynamic> Function() run) async {
  try {
    await run();
  } on NetworkFailure catch (e) {
    check(e.code == code);
    return;
  }
  throw StateError('Expected rejection');
}

Future<void> main() async {
  final input = jsonDecode(await stdin.transform(utf8.decoder).join()) as Json;
  final transport = httpTransport(Uri.parse(input['endpoint'] as String));
  final client = NetworkClient(input['access'] as String, transport);
  final sessions = await client.listSessions();
  final devices = await client.listDevices();
  check(sessions.length == 3 && devices.length == 3);
  final here = devices.singleWhere((d) => d.current);
  check(sessions.singleWhere((s) => s.current).deviceId == here.id);
  await fails('invalid_request', () => client.revokeOtherDevice(here));
  final target = devices.singleWhere((d) => d.id == input['remove']);
  final when = await client.revokeOtherDevice(target);
  final updated = await client.listDevices();
  final old = updated.singleWhere((d) => d.id == target.id);
  check(old.revokedAt == when);
  await fails('invalid_request', () => client.revokeOtherDevice(old));
  check((await client.listSessions()).length == 2);
  // Revocation blocks access but retains the session row. Logout ends
  // rows on all three devices, including the one already revoked.
  check(await client.logoutAll() == 3);
  await fails('sign_in', client.listSessions);
  print('PASS real HTTP session list, device removal and logout-all');

  final row = {
    'id': sessions.first.id,
    'deviceId': here.id,
    'createdAt': '2026-01-01T00:00:00.000Z',
    'accessUntil': '2026-01-01T00:01:00.000Z',
    'expiresAt': '2026-01-02T00:00:00.000Z',
    'current': true,
  };
  for (final bad in [
    [],
    [row, row],
    [
      {...row, 'current': false},
    ],
    [
      {...row, 'current': 1},
    ],
    [
      {...row, 'id': 'bad'},
    ],
    [
      {...row, 'createdAt': '2026-02-30T00:00:00.000Z'},
    ],
    [
      {...row, 'expiresAt': row['createdAt']},
    ],
    [row, null],
  ]) {
    final broken = NetworkClient('test', (access, request) async {
      return {'version': 1, 'result': bad};
    });
    await fails('bad_response', broken.listSessions);
  }
  print('PASS malformed snapshots rejected before exposure');

  for (final lost in [true, false]) {
    var sent = 0;
    final delayed = Completer<Json>();
    final release = Completer<void>();
    final fake = NetworkClient('test', (access, request) async {
      sent++;
      if (request['op'] == 'sessions_list') return delayed.future;
      await release.future;
      if (lost) throw const NetworkFailure('network_unavailable');
      return {
        'version': 1,
        'result': {'ended': -1},
      };
    });
    final lateReply = fake.listSessions();
    final logout = fake.logoutAll();
    await fails('sign_in', fake.listDevices);
    await fails('sign_in', fake.logoutAll);
    delayed.complete({
      'version': 1,
      'result': [row],
    });
    await fails('session_changed', () => lateReply);
    release.complete();
    await fails(lost ? 'network_unavailable' : 'bad_response', () => logout);
    await fails('sign_in', fake.listDevices);
    check(sent == 2);
  }
  print('PASS ambiguous logout closes client and discards stale replies');
}
