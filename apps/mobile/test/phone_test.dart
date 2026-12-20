import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/alpha/phone_screen.dart';
import 'package:orbit_delivery/delivery.dart';
import 'package:orbit_delivery/phone.dart';

void main() {
  testWidgets('wrong code preserves input and does not enter the inbox', (
    t,
  ) async {
    await t.pumpWidget(
      MaterialApp(
        home: PhoneScreen(
          connect: (_, _) async => throw const DeliveryFailure('invalid_code'),
        ),
      ),
    );
    await t.enterText(find.byType(TextField), 'badcode');
    await t.tap(find.text('Link phone'));
    await t.pumpAndSettle();
    expect(find.text('badcode'), findsOneWidget);
    expect(find.textContaining('expired code'), findsOneWidget);
    expect(find.text('Chats'), findsNothing);
  });
  testWidgets(
    '360px live phone uses server rooms, saves before sending and purges a removed room',
    (t) async {
      t.view.physicalSize = const Size(360, 720);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      final stamp = Completer<Json>();
      final room = newRoomId(), me = newRoomId(), other = newRoomId();
      final log = <Json>[
        {
          'id': newRoomId(),
          'room': room,
          'seq': 1,
          'sender': other,
          'at': 100,
          'payload': encodeMessage('Friday?'),
        },
      ];
      bool removed = false, reacted = false;
      String? saved;
      late PhoneInbox inbox;
      Future<Json> rpc(Json req) async {
        switch (req['op']) {
          case 'watch':
            return stamp.future;
          case 'heart':
            expect(req['message'], log.first['id']);
            reacted = req['active'];
            return {'active': reacted};
          case 'list':
            return {
              'stamp': 'ok',
              'rooms': removed
                  ? <Json>[]
                  : <Json>[
                      {
                        'room': room,
                        'rev': 1,
                        'seq': log.length,
                        'kind': 'direct',
                        'unread': 0,
                        'hearts': [
                          if (reacted) {'message': log.first['id'], 'uid': me},
                        ],
                        'members': [me, other],
                        'people': [
                          {'uid': me, 'alias': 'Rokib', 'through': 0},
                          {'uid': other, 'alias': 'Nila', 'through': 0},
                        ],
                      },
                    ],
            };
          case 'sync':
            return {
              'rev': 1,
              'events': log.skip(req['after']).toList(),
              'next': log.length,
              'more': false,
            };
          case 'send':
            expect(saved, contains(req['clientId']));
            final e = {
              ...req,
              'at': 200,
              'id': newRoomId(),
              'seq': 2,
              'sender': me,
            };
            log.add(e);
            return {'event': e};
          default:
            throw StateError('Unexpected command');
        }
      }

      await t.pumpWidget(
        MaterialApp(
          home: PhoneScreen(
            connect: (code, changed) async {
              inbox = PhoneInbox(
                {'session': newRoomId(), 'alias': 'Rokib', 'uid': me},
                rpc,
                (s) async {
                  saved = s;
                },
                changed,
              );
              return inbox;
            },
          ),
        ),
      );
      await t.tap(find.text('Link phone'));
      await t.pumpAndSettle();
      await t.tap(find.text('Nila'));
      await t.pumpAndSettle();
      expect(find.text('Switch sample profile'), findsNothing);
      expect(find.text('Friday Adda'), findsNothing);
      await t.longPress(find.text('Friday?'));
      await t.pumpAndSettle();
      await t.tap(find.text('Heart'));
      await t.pumpAndSettle();
      expect(find.text('♥ 1'), findsOneWidget);
      await t.drag(find.text('Friday?'), const Offset(150, 0));
      await t.pumpAndSettle();
      t.view.viewInsets = const FakeViewPadding(bottom: 280);
      await t.enterText(find.byType(TextField), 'শুক্রবার');
      await t.tap(find.byTooltip('Send'));
      await t.pumpAndSettle();
      expect(log.last['reply'], log.first['id']);
      expect(find.text('শুক্রবার'), findsOneWidget);
      expect(inbox.client.pending, isEmpty);
      removed = true;
      await inbox.refresh();
      t.view.resetViewInsets();
      await t.pumpAndSettle();
      expect(inbox.events, isEmpty);
      expect(find.text('শুক্রবার'), findsNothing);
      expect(find.text('Chats'), findsWidgets);
      expect(t.takeException(), isNull);
    },
  );
}
