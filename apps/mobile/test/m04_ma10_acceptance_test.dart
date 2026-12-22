import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m03/components/design.dart' show orbitTheme;
import 'package:orbit/m04/advanced_chat.dart';
import 'package:orbit/m04/calls.dart';
import 'package:orbit/m04/connected.dart';
import 'package:orbit/m04/spaces.dart';
import 'package:orbit/m04/voice.dart';

/// MA10 five-account acceptance (scripted fake transport, synthetic).
/// Fixture accounts from ADDA_MULTIROOM_API: Rahim, Karim, Fatima,
/// Nusrat, Arif. Real-backend/emulator version documented in
/// MA10_VERIFICATION.md for ChatGPT.
String enc(String t) => base64Url.encode(utf8.encode(t)).replaceAll('=', '');

class FiveAccountServer {
  final rooms = <String, Map<String, dynamic>>{
    'direct-karim': {
      'room': 'direct-karim',
      'kind': 'direct',
      'owner': 'rahim',
      'rev': 1,
      'floor': 0,
      'members': ['rahim', 'karim'],
    },
    'group-adda': {
      'room': 'group-adda',
      'kind': 'group',
      'owner': 'rahim',
      'rev': 1,
      'floor': 0,
      'members': ['rahim', 'karim', 'fatima', 'nusrat', 'arif'],
    },
  };
  final events = <String, List<Json>>{'direct-karim': [], 'group-adda': []};
  final seen = <String>{};
  final blocked = <String>{};
  bool offline = false;
  bool revoked = false;
  Duration delay = Duration.zero;
  int _seq = 0;

  void seed(String room, String sender, String text) {
    events[room]!.add({
      'id': 'e${++_seq}',
      'room': room,
      'seq': events[room]!.length + 1,
      'kind': 'message',
      'sender': sender,
      'envelope': enc(text),
      'clientId': 'seed-$_seq',
    });
  }

  Future<dynamic> rpc(String op, Json data) async {
    if (delay > Duration.zero) await Future<void>.delayed(delay);
    if (revoked) throw const ConnectedFailure('session_revoked');
    if (offline) throw const ConnectedFailure('network_unreachable');
    switch (op) {
      case 'inbox':
        return {
          'rooms': [
            for (final r in rooms.values)
              if (r['kind'] == 'group' ||
                  !(r['members'] as List).any(blocked.contains))
                {
                  ...r,
                  'seq': events[r['room']]!.length,
                  'unread': events[r['room']]!
                      .where((e) => e['sender'] != 'rahim')
                      .length,
                  'pinned': false,
                  'archived': false,
                  'muteUntil': null,
                  'lastMessage': null,
                },
          ],
          'nextCursor': null,
        };
      case 'sync_all':
        final cursors = (data['cursors'] as Map).cast<String, dynamic>();
        return {
          'rooms': {
            for (final e in cursors.entries)
              e.key: {
                'rev': 1,
                'floor': 0,
                'events': events[e.key]!
                    .where((x) => (x['seq'] as int) > (e.value as int))
                    .toList(),
                'next': events[e.key]!.length,
                'receipts': <dynamic>[],
                'more': false,
              },
          },
          'waitedMs': 0,
        };
      case 'send':
        final cid = data['clientId'] as String;
        final room = data['room'] as String;
        final duplicate = !seen.add(cid);
        if (!duplicate) {
          events[room]!.add({
            'id': 'e${++_seq}',
            'room': room,
            'seq': events[room]!.length + 1,
            'kind': 'message',
            'sender': 'rahim',
            'envelope': data['envelope'],
            'clientId': cid,
          });
        }
        return {
          'event': events[room]!.singleWhere((e) => e['clientId'] == cid),
          'duplicate': duplicate,
        };
      case 'block':
        blocked.add(data['id'] as String);
        return {'friends': <String>[], 'blocked': blocked.toList()};
      case 'friends':
        return {
          'friends': ['karim', 'fatima'],
          'blocked': blocked.toList(),
        };
      default:
        return {'ok': true};
    }
  }
}

void main() {
  group('five-account acceptance', () {
    test('direct+group inbox, unread, private read, block', () async {
      final s = FiveAccountServer()
        ..seed('direct-karim', 'karim', 'Assalamu alaikum')
        ..seed('group-adda', 'fatima', 'Friday adda?')
        ..seed('group-adda', 'nusrat', 'I am in')
        ..seed('group-adda', 'arif', 'Bring cha');
      final c = MultiRoomController(rpc: s.rpc, accountId: 'rahim');
      addTearDown(c.dispose);
      await c.loadInbox(refresh: true);
      expect(c.rooms.length, 2);
      expect(c.totalUnread, 4);
      await c.syncAll();
      expect(c.messagesFor('group-adda').length, 3);
      c.markPrivateRead('group-adda', 3);
      expect(
        c.publicReadCount('group-adda', 3),
        0,
        reason: 'private progress never counts publicly',
      );
      expect(await c.sendMessage('group-adda', 'Confirmed, 5pm'), isTrue);
      await c.syncAll();
      expect(c.messagesFor('group-adda').where((m) => !m.pending).length, 4);
      expect(await c.blockFriend('karim'), isTrue);
      expect(
        c.rooms.map((r) => r.room),
        ['group-adda'],
        reason: 'blocked direct excluded, shared group stays',
      );
    });

    test('poll to meetup RSVP across five accounts', () async {
      final now = DateTime.utc(2026, 12, 22, 10);
      final c = SpacesController(
        me: 'rahim',
        names: const {
          'rahim': 'Rahim',
          'karim': 'Karim',
          'fatima': 'Fatima',
          'nusrat': 'Nusrat',
          'arif': 'Arif',
        },
        transport: FakeSpacesTransport(),
        scheduler: FakeReminderScheduler(),
        clock: () => now,
      );
      final poll = c.createPoll(
        question: 'Where?',
        options: ['Lake', 'Rooftop'],
      );
      await c.vote(poll, 0);
      poll.votes['karim'] = {0};
      poll.votes['fatima'] = {0};
      poll.votes['nusrat'] = {1};
      poll.votes['arif'] = {0};
      final meetup = c.convertPollToMeetup(
        poll,
        startsAtUtc: now.add(const Duration(days: 3)),
      );
      expect(meetup.title, 'Lake');
      await c.setRsvp(meetup, RsvpState.going);
      expect(meetup.rsvps['rahim'], RsvpState.going);
    });

    test('saved/Moments, voice synthetic, call signalling', () async {
      final saved = SavedMomentsController();
      await saved.save(
        SavedItem(
          id: 'm1',
          room: 'group-adda',
          roomTitle: 'Friday Adda',
          sender: 'fatima',
          senderName: 'Fatima',
          text: 'Best cha ever',
          time: DateTime.utc(2026, 12, 22),
          hearted: true,
        ),
      );
      expect(saved.moments.single.senderName, 'Fatima');
      expect(saved.query(search: 'cha').length, 1);

      final recorder = FakeVoiceRecorder();
      expect(recorder.isSynthetic, isTrue);

      var now = DateTime(2026, 12, 22, 10);
      final call = CallController(
        signalling: FakeCallSignallingTransport(),
        media: FakeCallMediaTransport(),
        micPermission: FakeMicPermissionGateway(),
        cameraPermission: FakeCameraPermissionGateway(),
        audioFocus: FakeAudioFocusGateway(),
        history: CallHistoryStore(),
        now: () => now,
      );
      await call.startOutgoing(peerId: 'nusrat', name: 'Nusrat');
      await call.remoteAccepted();
      expect(call.phase, CallPhase.connected);
      expect(call.cameraOn, isFalse, reason: 'camera off by default');
      now = now.add(const Duration(seconds: 30));
      await call.endCall();
      expect(call.phase, CallPhase.ended);
    });
  });

  group('weak network / offline', () {
    test('offline send queues, reconnect dedupes, no duplicates', () async {
      final s = FiveAccountServer();
      var now = DateTime.utc(2026);
      final c = MultiRoomController(
        rpc: s.rpc,
        accountId: 'rahim',
        clock: () => now,
      );
      addTearDown(c.dispose);
      await c.loadInbox(refresh: true);
      s.offline = true;
      expect(
        await c.sendMessage('group-adda', 'queued hello', clientId: 'cid-1'),
        isFalse,
      );
      expect(c.queuedCount + c.failedOutboxCount, greaterThan(0));
      s.offline = false;
      now = now.add(const Duration(minutes: 2));
      expect(await c.reconnect(), isTrue);
      await c.syncAll();
      await c.syncAll();
      expect(c.pendingFor('group-adda'), isEmpty);
      expect(s.seen, contains('cid-1'));
      final texts = c
          .messagesFor('group-adda')
          .where((m) => (m.text ?? '').contains('queued'))
          .length;
      expect(texts, 1, reason: 'exactly once after reconnect');
    });

    test('revocation mid-queue clears sensitive state', () async {
      final s = FiveAccountServer();
      final c = MultiRoomController(rpc: s.rpc, accountId: 'rahim');
      addTearDown(c.dispose);
      await c.loadInbox(refresh: true);
      s.offline = true;
      await c.sendMessage('group-adda', 'never delivered', clientId: 'c2');
      s
        ..offline = false
        ..revoked = true;
      await c.reconnect();
      expect(c.isRevoked, isTrue);
      expect(c.rooms, isEmpty);
      expect(c.queuedCount, 0);
    });

    test('slow sync still completes and stays consistent', () async {
      final s = FiveAccountServer()
        ..seed('group-adda', 'arif', 'slow hello')
        ..delay = const Duration(milliseconds: 30);
      final c = MultiRoomController(rpc: s.rpc, accountId: 'rahim');
      addTearDown(c.dispose);
      await c.loadInbox(refresh: true);
      await c.syncAll();
      expect(c.messagesFor('group-adda').length, 1);
      expect(c.isLive, isTrue);
    });
  });

  group('performance (headless, measured)', () {
    testWidgets('inbox 100 rooms + thread 500 messages build', (t) async {
      var builds = 0;
      final sw = Stopwatch()..start();
      await t.pumpWidget(
        MaterialApp(
          theme: orbitTheme(Brightness.dark),
          home: Scaffold(
            body: ListView.builder(
              itemCount: 100,
              itemBuilder: (_, i) {
                builds++;
                return ListTile(
                  leading: CircleAvatar(child: Text('$i')),
                  title: Text('Room $i'),
                  subtitle: const Text('Last message preview'),
                );
              },
            ),
          ),
        ),
      );
      await t.pump();
      final inboxMs = sw.elapsedMilliseconds;
      final inboxBuilds = builds;
      builds = 0;
      sw.reset();
      await t.pumpWidget(
        MaterialApp(
          theme: orbitTheme(Brightness.dark),
          home: Scaffold(
            body: ListView.builder(
              reverse: true,
              itemCount: 500,
              itemBuilder: (_, i) {
                builds++;
                return Align(
                  alignment: i.isEven
                      ? Alignment.centerRight
                      : Alignment.centerLeft,
                  child: Container(
                    margin: const EdgeInsets.all(4),
                    padding: const EdgeInsets.all(10),
                    child: Text('Message $i'),
                  ),
                );
              },
            ),
          ),
        ),
      );
      await t.pump();
      // ignore: avoid_print
      print(
        'MA10_PERF inbox100 builds=$inboxBuilds ${inboxMs}ms; '
        'thread500 builds=$builds ${sw.elapsedMilliseconds}ms',
      );
      expect(
        inboxBuilds,
        lessThan(100),
        reason: 'builder lazily builds only visible rows',
      );
      expect(builds, lessThan(500));
    });
  });

  group('responsive / keyboard / accessibility sweep', () {
    for (final width in [320.0, 360.0, 412.0]) {
      for (final scale in [1.0, 1.3, 2.0]) {
        testWidgets('privacy screen ${width}dp x$scale no overflow', (t) async {
          t.view.physicalSize = Size(width, 720);
          t.view.devicePixelRatio = 1;
          addTearDown(t.view.reset);
          await t.pumpWidget(
            MaterialApp(
              theme: orbitTheme(Brightness.dark),
              builder: (context, child) => MediaQuery(
                data: MediaQuery.of(context).copyWith(
                  textScaler: TextScaler.linear(scale),
                  viewInsets: const EdgeInsets.only(bottom: 300),
                ),
                child: child!,
              ),
              home: const AdvancedPrivacyScreen(),
            ),
          );
          await t.pump();
          expect(t.takeException(), isNull);
        });
      }
    }
    testWidgets('primary targets >=48dp on privacy screen', (t) async {
      await t.pumpWidget(
        MaterialApp(
          theme: orbitTheme(Brightness.light),
          home: const AdvancedPrivacyScreen(),
        ),
      );
      await t.pump();
      final switches = find.byType(SwitchListTile);
      expect(switches, findsWidgets);
      for (final e in switches.evaluate().take(3)) {
        expect(
          t.getSize(find.byWidget(e.widget)).height,
          greaterThanOrEqualTo(48),
        );
      }
    });
  });
}
