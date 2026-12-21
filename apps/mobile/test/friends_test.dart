import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/alpha/friends_screen.dart';
import 'package:orbit_delivery/delivery.dart';
import 'package:orbit_delivery/phone.dart';

void main() {
  testWidgets('friends actions use paired session and server state', (t) async {
    t.view.physicalSize = const Size(412, 915);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final id = newRoomId(), session = newRoomId();
    final requests = <Json>[];
    final token = List.filled(43, 'a').join();
    bool blocked = false;
    final inbox = PhoneInbox(
      {'session': session, 'uid': newRoomId(), 'alias': 'Rokib'},
      (request) async {
        requests.add(request);
        expect(request['session'], session);
        switch (request['op']) {
          case 'invite':
          case 'profile':
            break;
          case 'accept':
            expect(request['code'], token);
            break;
          case 'block':
          case 'unblock':
            expect(request['id'], id);
            blocked = request['op'] == 'block';
            break;
          default:
            fail('Unexpected request');
        }
        return {
          'friends': [
            if (!blocked) {'id': id, 'alias': 'Nila'},
          ],
          'blocked': [
            if (blocked) {'id': id, 'alias': 'Nila'},
          ],
          if (request['op'] == 'invite') 'token': token,
        };
      },
      (_) async {},
      () {},
    );
    // Keep this widget's data source isolated. The transport contract tests
    // exercise automatic room refresh and watch delivery.
    inbox.pause(true);
    addTearDown(inbox.suspend);
    await t.pumpWidget(MaterialApp(home: FriendsScreen(inbox: inbox)));
    await t.pumpAndSettle();
    expect(find.text('Nila'), findsOneWidget);
    Future<void> tap(String label) async {
      final finder = find.text(label).last;
      await t.ensureVisible(finder);
      await t.tap(finder);
      await t.pumpAndSettle();
    }

    await tap('Create friend invite');
    expect(find.text(token), findsOneWidget);
    await t.enterText(find.byType(TextField), token);
    await t.pumpAndSettle();
    await tap('Accept invite');
    expect(requests.where((r) => r['op'] == 'accept'), hasLength(1));
    expect(find.text('Friend added.'), findsOneWidget);
    await tap('Block');
    expect(find.text('Block Nila?'), findsOneWidget);
    await tap('Cancel');
    expect(requests.where((r) => r['op'] == 'block'), isEmpty);
    await tap('Block');
    await tap('Block');
    expect(find.text('Unblock'), findsOneWidget);
    await tap('Unblock');
    await tap('Unblock');
    expect(find.text('Block'), findsOneWidget);
    expect(t.takeException(), isNull);
  });
}
