import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m04/connected.dart';

Json inbox(int rev) => {
  'rooms': [
    {
      'room': 'r',
      'kind': 'group',
      'rev': rev,
      'seq': 1,
      'floor': 0,
      'members': ['me', 'peer', if (rev > 1) 'new'],
      'unread': 1,
    },
  ],
};

void main() {
  test(
    'replay does not double-count inbox unread and hidden events advance cursor',
    () async {
      final controller = MultiRoomController(
        accountId: 'me',
        rpc: (op, data) async {
          if (op == 'inbox') return inbox(1);
          expect(op, 'sync_all');
          return {
            'rooms': {
              'r': {
                'rev': 1,
                'floor': 0,
                'events': [
                  {
                    'room': 'r',
                    'seq': 1,
                    'id': 'e1',
                    'kind': 'message',
                    'sender': 'peer',
                    'envelope': 'eA',
                  },
                  {'room': 'r', 'seq': 2, 'kind': 'hidden'},
                ],
                'next': 2,
                'receipts': [],
                'more': false,
              },
            },
          };
        },
      );
      addTearDown(controller.dispose);
      await controller.loadInbox();
      await controller.syncAll();
      expect(controller.rooms.single.unread, 1);
      expect(controller.cursorFor('r'), 2);
    },
  );
  test('failed sends cannot be replayed into a changed roster', () async {
    var rev = 1;
    var attempts = 0;
    final controller = MultiRoomController(
      accountId: 'me',
      rpc: (op, data) async {
        if (op == 'inbox') return inbox(rev);
        expect(op, 'send');
        attempts++;
        throw const ConnectedFailure('network_unavailable');
      },
    );
    addTearDown(controller.dispose);
    await controller.loadInbox();
    expect(
      await controller.sendMessage('r', 'hello', clientId: 'test-id'),
      isFalse,
    );
    rev++;
    await controller.loadInbox(refresh: true);
    expect(await controller.flushOutbox(force: true), 0);
    expect(await controller.retryPending('r', 'test-id'), isFalse);
    expect(attempts, 1);
  });
  test('late inbox responses cannot populate the next account', () async {
    final response = Completer<Json>();
    final controller = MultiRoomController(
      accountId: 'me',
      rpc: (op, data) => response.future,
    );
    addTearDown(controller.dispose);
    final pending = controller.loadInbox();
    await controller.switchAccount('next');
    response.complete(inbox(1));
    await expectLater(pending, throwsA(isA<ConnectedFailure>()));
    expect(controller.rooms, isEmpty);
  });
}
