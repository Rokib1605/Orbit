import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/network_lab.dart' show NetworkRoom;
import 'package:orbit_network_contract/client.dart';
import 'package:orbit_network_contract/lab_chat.dart';

void main() {
  testWidgets('missing lab credentials keep the room closed', (tester) async {
    await tester.pumpWidget(const MaterialApp(home: NetworkRoom(chat: null)));
    expect(find.text('Test session required'), findsOneWidget);
    expect(find.text('Send sample'), findsNothing);
  });

  testWidgets('revocation clears chat', (tester) async {
    var revoked = false;
    final client = NetworkClient('synthetic', (_, request) async {
      if (revoked) {
        return {
          'version': 1,
          'error': {'code': 'sign_in'},
        };
      }
      final result = switch (request['op']) {
        'scope' => {'accountId': 'a'},
        'rooms' => [
          {'room': 'r', 'kind': 'direct', 'rev': 1},
        ],
        'inbox' => {
          'rooms': [
            {
              'room': 'r',
              'kind': 'direct',
              'rev': 1,
              'seq': 1,
              'floor': 0,
              'members': ['a', 'b'],
              'unread': 1,
            },
          ],
          'nextCursor': null,
        },
        'sync' => {
          'rev': 1,
          'floor': 0,
          'next': 1,
          'more': false,
          'receipts': [],
          'events': [
            {
              'room': 'r',
              'seq': 1,
              'sender': 'b',
              'id': 'm',
              'kind': 'message',
              'envelope': 'SGVsbG8',
            },
          ],
        },
        _ => throw StateError('Unexpected operation'),
      };
      return {'version': 1, 'result': result};
    });
    // Match the compact Android CI emulator's approximate logical size.
    tester.view.physicalSize = const Size(720, 1500);
    tester.view.devicePixelRatio = 1.75;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final room = NetworkRoom(chat: LabChat(client));
    await tester.pumpWidget(MaterialApp(home: room));
    await tester.pumpAndSettle();
    expect(find.text('Hello').hitTestable(), findsOneWidget);
    expect(find.byTooltip('Edit sample'), findsNothing);
    expect(find.textContaining('connected multi-room'), findsOneWidget);
    revoked = true;
    await tester.tap(find.byTooltip('Refresh'));
    await tester.pumpAndSettle();
    expect(find.text('Session ended'), findsOneWidget);
    expect(find.text('Hello'), findsNothing);
    expect(find.textContaining('connected multi-room'), findsNothing);
    expect(find.text('Send sample'), findsNothing);
  });
}
