import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m04/advanced_chat.dart';
import 'package:orbit/m04/attachments.dart';
import 'package:orbit/m04/connected.dart';
import 'package:orbit/m04/meetups.dart';
import 'package:orbit/m04/message_lifecycle.dart';
import 'package:orbit/m04/scheduled.dart';
import 'package:orbit/m04/spaces.dart';
import 'package:orbit/store.dart';
import 'package:orbit_delivery/phone.dart';

/// MA107 — chaos/bounds: server/persisted projections and
/// local collections are capped, deduped and shape-filtered
/// fail-closed (prior complete state stands; nothing is
/// silently truncated into a plausible-looking subset where
/// truncation could unblock, unmute or drop a mute).
void main() {
  group('MA107 store synchronize projection', () {
    Map<String, dynamic> room({
      int rev = 2,
      List<Object?> members = const ['me', 'nila'],
      List<Object?> people = const [
        {'uid': 'me', 'alias': 'Rokib'},
        {'uid': 'nila', 'alias': 'Nila'},
      ],
      List<Object?> hearts = const [],
    }) => {
      'room': 'r1',
      'kind': 'direct',
      'rev': rev,
      'unread': 0,
      'members': members,
      'people': people,
      'hearts': hearts,
    };

    PhoneInbox inbox() => PhoneInbox(
      {
        'session': '123e4567-e89b-42d3-a456-426614174000',
        'uid': 'me',
        'alias': 'Rokib',
      },
      (_) async => throw StateError('offline'),
      (_) async {},
      () {},
    );

    OrbitStore storeWith(PhoneInbox box) {
      final s = OrbitStore.linked(box);
      addTearDown(s.dispose);
      return s;
    }

    test('duplicate members/people and malformed hearts fail closed', () {
      final box = inbox()..rooms = [room()];
      final s = storeWith(box);
      expect(s.names['nila'], 'Nila');

      box.rooms = [
        room(rev: 3, members: ['me', 'nila', 'nila']),
      ];
      expect(s.synchronize, throwsA(isA<SynchronizeFailure>()));
      expect(s.names['nila'], 'Nila');
      expect(s.serverRooms.keys, ['r1']);

      box.rooms = [
        room(
          rev: 3,
          people: [
            {'uid': 'me', 'alias': 'Rokib'},
            {'uid': 'nila', 'alias': 'Nila'},
            {'uid': 'nila', 'alias': 'Impostor'},
          ],
        ),
      ];
      expect(s.synchronize, throwsA(isA<SynchronizeFailure>()));
      expect(s.names['nila'], 'Nila');

      box.rooms = [
        room(
          rev: 3,
          hearts: [
            {'message': 'm1', 'uid': 'bad\u0001id'},
          ],
        ),
      ];
      expect(s.synchronize, throwsA(isA<SynchronizeFailure>()));
    });

    test('oversized rooms/members lists fail closed', () {
      final box = inbox()..rooms = [room()];
      final s = storeWith(box);
      box.rooms = [
        for (var i = 0; i <= OrbitStore.maxSyncRooms; i++)
          {...room(rev: 3), 'room': 'r$i'},
      ];
      expect(s.synchronize, throwsA(isA<SynchronizeFailure>()));
      expect(s.serverRooms.keys, ['r1']);

      box.rooms = [
        room(
          rev: 3,
          members: [
            for (var i = 0; i <= OrbitStore.maxSyncMembersPerRoom; i++) 'u$i',
          ],
        ),
      ];
      expect(s.synchronize, throwsA(isA<SynchronizeFailure>()));
      expect(s.serverRooms.keys, ['r1']);
    });

    test('duplicate hearts are deduped, not inflated', () {
      final box = inbox()
        ..rooms = [
          room(
            hearts: [
              {'message': 'm1', 'uid': 'nila'},
              {'message': 'm1', 'uid': 'nila'},
              {'message': 'm1', 'uid': 'me'},
            ],
          ),
        ];
      final s = storeWith(box);
      expect(s.hearts('m1'), ['nila', 'me']);
    });
  });

  group('MA107 connected summaries/friends/prefs', () {
    test('duplicate members in a room summary are malformed', () {
      expect(
        () => ConnectedRoomSummary.fromJson({
          'room': 'g1',
          'kind': 'group',
          'members': ['me', 'nila', 'nila'],
        }),
        throwsFormatException,
      );
      expect(
        () => ConnectedRoomSummary.fromJson({
          'room': 'g1',
          'kind': 'group',
          'members': [for (var i = 0; i <= 4096; i++) 'u$i'],
        }),
        throwsFormatException,
      );
    });

    test('friends/blocked: dedupe, shape-filter, blocked wins, '
        'oversized keeps prior (never unblocks)', () async {
      var payload = <String, dynamic>{
        'friends': ['nila', 'nila', 'bad\u0001id', 'farhan'],
        'blocked': ['farhan'],
      };
      final c = MultiRoomController(
        rpc: (op, data) async => payload,
        accountId: 'me',
      );
      addTearDown(c.dispose);
      expect(await c.loadFriends(), isTrue);
      expect(c.friendIds, ['nila']);
      expect(c.blockedIds, ['farhan']);

      payload = {
        'blocked': [for (var i = 0; i <= 4096; i++) 'u$i'],
      };
      expect(await c.loadFriends(), isTrue);
      // Oversized blocked list must not replace (and so
      // unblock) the prior list.
      expect(c.blockedIds, ['farhan']);
    });

    test('chat prefs: oversized page applies nothing', () async {
      dynamic payload = <dynamic>[
        for (var i = 0; i <= 1000; i++) {'room': 'r$i', 'pinned': true},
      ];
      final c = MultiRoomController(
        rpc: (op, data) async => payload,
        accountId: 'me',
      );
      addTearDown(c.dispose);
      expect(await c.syncChatPrefs(), isFalse);
      payload = 'not-a-list';
      expect(await c.syncChatPrefs(), isFalse);
    });
  });

  group('MA107 attachments + notifications', () {
    AttachmentTransfer entry(String id) => AttachmentTransfer(
      clientId: id,
      room: 'r1',
      direction: TransferDirection.upload,
      manifest: AttachmentManifest(
        kind: AttachmentKind.file,
        name: 'f$id.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 10,
      ),
      createdAt: DateTime.utc(2026, 12, 26),
    );

    test('queue cap: duplicate returns existing, new beyond cap throws', () {
      final q = AttachmentQueue(accountId: 'preview');
      for (var i = 0; i < AttachmentQueue.maxEntries; i++) {
        q.enqueue(entry('c$i'));
      }
      expect(q.entries.length, AttachmentQueue.maxEntries);
      expect(q.enqueue(entry('c0')).clientId, 'c0');
      expect(() => q.enqueue(entry('overflow')), throwsArgumentError);
      expect(q.entries.length, AttachmentQueue.maxEntries);
    });

    test('notification text is bounded and shape-filtered', () {
      final prefs = NotificationPrefs()..contentPreview = true;
      final long = prefs.notificationText(sender: 'N' * 200, text: 'x' * 500);
      expect(long.runes.length, lessThan(300));
      expect(long, contains('…'));
      expect(
        prefs.notificationText(sender: 'bad\u0001name', text: 'hi'),
        startsWith('Someone'),
      );
      expect(
        prefs.notificationText(sender: 'Nila', text: 'bad\u0001text'),
        'Nila sent a message',
      );
      expect(
        prefs.notificationText(
          sender: 'bad\u0001name',
          text: 'hi',
          bangla: true,
        ),
        contains('কেউ'),
      );
    });

    test('badge count clamps and ignores negative unread', () {
      expect(
        notificationBadgeCount([
          (unread: -5, muted: false, archived: false),
          (unread: 3, muted: false, archived: false),
          (unread: 100, muted: true, archived: false),
        ]),
        3,
      );
      expect(
        notificationBadgeCount([
          (unread: 1 << 40, muted: false, archived: false),
        ]),
        maxNotificationBadge,
      );
    });

    test('group summaries dedupe, clamp, cap with honest remainder', () {
      final prefs = NotificationPrefs();
      final pending = [
        for (var i = 0; i < 30; i++) PendingNotification('r$i', 'Room $i', 1),
        const PendingNotification('r0', 'Room 0', 2),
        const PendingNotification('bad\u0001room', 'Nope', 5),
        const PendingNotification('r31', 'Zero', 0),
      ];
      final out = groupNotificationSummaries(pending, prefs);
      expect(out.length, maxNotificationSummaries + 1);
      expect(out.first, '3 new messages in Adda');
      expect(out.last, contains('more chats'));
      final bn = groupNotificationSummaries(pending, prefs, bangla: true);
      expect(bn.last, contains('আরও'));
    });

    test('muted rooms and fake push registry are capped', () async {
      final prefs = NotificationPrefs();
      for (var i = 0; i < NotificationPrefs.maxMutedRooms; i++) {
        expect(prefs.setRoomMuted('r$i', true), isTrue);
      }
      expect(prefs.setRoomMuted('one-more', true), isFalse);
      expect(prefs.setRoomMuted('r0', false), isTrue);
      expect(prefs.setRoomMuted('bad\u0001room', true), isFalse);

      final registry = FakePushTokenRegistry();
      expect(await registry.register('bad\u0001acct'), isNull);
      for (var i = 0; i < FakePushTokenRegistry.maxAccounts; i++) {
        expect(await registry.register('a$i'), isNotNull);
      }
      expect(await registry.register('one-more'), isNull);
      expect(await registry.register('a0'), isNotNull);
    });
  });

  group('MA107 advanced/saved/search', () {
    test('pin limit clamps; levels cap; mentions bounded', () {
      final prefs = AdvancedChatPrefs(pinLimit: -3);
      expect(prefs.togglePin('r1'), PinResult.limitReached);
      expect(prefs.togglePin('bad\u0001room'), PinResult.limitReached);
      for (var i = 0; i < AdvancedChatPrefs.maxLevelRooms; i++) {
        expect(prefs.setLevel('r$i', ChatNotificationLevel.none), isTrue);
      }
      expect(prefs.setLevel('one-more', ChatNotificationLevel.none), isFalse);
      expect(prefs.setLevel('r0', ChatNotificationLevel.all), isTrue);

      expect(
        AdvancedChatPrefs.mentionsMe('hello @', username: '', displayName: ''),
        isFalse,
      );
      expect(
        AdvancedChatPrefs.mentionsMe(
          '@rokib hi',
          username: 'rokib',
          displayName: 'Rokib',
        ),
        isTrue,
      );
    });

    test('receipt privacy fails closed beyond cap', () {
      final receipts = ReceiptPrivacy();
      for (var i = 0; i < ReceiptPrivacy.maxRooms; i++) {
        expect(receipts.markRead('r$i', 1), 1);
      }
      expect(receipts.markRead('one-more', 1), isNull);
      expect(receipts.markRead('r0', -1), isNull);
      expect(receipts.markRead('bad\u0001room', 1), isNull);
    });

    test('saved items validated, query capped newest-first', () async {
      final c = SavedMomentsController()..online = false;
      SavedItem item(int i) => SavedItem(
        id: 'm$i',
        room: 'r1',
        roomTitle: 'Room',
        sender: 'nila',
        senderName: 'Nila',
        text: 'hello $i',
        time: DateTime.utc(2026, 12, 26).add(Duration(minutes: i)),
      );
      expect(
        await c.save(
          SavedItem(
            id: 'bad\u0001id',
            room: 'r1',
            roomTitle: 'Room',
            sender: 'nila',
            senderName: 'Nila',
            text: 'x',
            time: DateTime.utc(2026),
          ),
        ),
        isFalse,
      );
      for (var i = 0; i < 250; i++) {
        expect(await c.save(item(i)), isTrue);
      }
      final results = c.query(search: 'hello', limit: 10000);
      expect(results.length, SavedMomentsController.maxQueryResults);
      expect(results.first.id, 'm249');
      // Offline queue coalesces per message+family.
      await c.unsave('m249');
      await c.save(item(249));
      final ops = c.pendingOps.where((e) => e.messageId == 'm249').toList();
      expect(ops.length, 1);
      expect(ops.single.op, SavedSyncOp.save);
    });

    test('chat-control reconcile oversized keeps dirty set', () {
      final sync = ChatControlSync(deviceId: 'phone-1')..online = false;
      sync.applyLocal('r1', pinned: true);
      expect(sync.dirtyRooms, {'r1'});
      final server = {
        for (var i = 0; i <= ChatControlSync.maxRooms; i++)
          's$i': const ChatControlState(rev: 9),
      };
      expect(sync.reconcile(server), isEmpty);
      expect(sync.dirtyRooms, {'r1'});
      expect(sync.applyRemote('r2', const ChatControlState(rev: -1)), isFalse);
    });

    test('thread search caps and dedupes by message id', () {
      Message msg(String id, String text) =>
          Message(id, 'r1', 'nila', text, DateTime.utc(2026, 12, 26));
      final messages = [
        for (var i = 0; i < 150; i++) msg('m$i', 'lake $i'),
        msg('m149', 'lake duplicate'),
      ];
      final results = searchMessages(messages, 'lake', limit: 10000);
      expect(results.length, maxThreadSearchResults);
      expect(results.map((m) => m.id).toSet().length, results.length);
      expect(results.first.text, 'lake duplicate');
    });
  });

  group('MA107 spaces/meetups/scheduled', () {
    final now = DateTime.utc(2026, 12, 26, 12);
    SpacesController spaces() => SpacesController(
      me: 'me',
      names: const {'me': 'Me', 'nila': 'Nila'},
      clock: () => now,
    );

    test('createSpace/createMeetup/createPoll validate and dedupe', () {
      final c = spaces();
      final space = c.createSpace('Adda', 'desc', ['nila', 'nila', 'me']);
      expect(space.memberIds, ['me', 'nila']);
      expect(() => c.createSpace('x' * 121, '', const []), throwsArgumentError);
      expect(
        () => c.createSpace('Ok', '', ['bad\u0001id']),
        throwsArgumentError,
      );

      final meetup = c.createMeetup(
        title: 'Lake',
        place: 'Chikli',
        startsAtUtc: now.add(const Duration(days: 1)),
        invitees: ['nila', 'nila'],
      );
      expect(meetup.inviteeIds, ['nila']);
      expect(
        () => c.createMeetup(
          title: 'Lake',
          place: 'Chikli',
          startsAtUtc: now.add(const Duration(days: 1)),
          capacity: 0,
        ),
        throwsArgumentError,
      );
      expect(
        c.validateMeetup(
          title: 'Lake',
          place: 'Chikli',
          startsAtUtc: now.add(const Duration(days: 366 * 6)),
        ),
        isNotNull,
      );

      expect(
        () => c.createPoll(question: 'Q?', options: ['Yes', 'yes']),
        throwsArgumentError,
      );
      final poll = c.createPoll(question: 'Q?', options: ['Yes', 'No']);
      expect(poll.options, ['Yes', 'No']);
    });

    test('agenda groups only the rendered cap', () {
      final c = spaces();
      for (var i = 0; i < 60; i++) {
        c.createMeetup(
          title: 'M$i',
          place: 'Place',
          startsAtUtc: now.add(Duration(days: 1, minutes: i)),
        );
      }
      final grouped = c.agendaByDay().values.expand((e) => e).length;
      expect(grouped, SpacesController.maxRenderedSection);
    });

    test('waitlist and community collections are bounded', () {
      final waitlist = Waitlist();
      waitlist.join('m1', 'nila');
      waitlist.join('m1', 'nila');
      waitlist.join('m1', 'bad\u0001id');
      expect(waitlist.queueFor('m1'), ['nila']);
      for (var i = 0; i < Waitlist.maxPerQueue + 5; i++) {
        waitlist.join('m2', 'u$i');
      }
      expect(waitlist.queueFor('m2').length, Waitlist.maxPerQueue);

      final community = MeetupCommunityController(me: 'me', clock: () => now);
      expect(() => community.block('bad\u0001id'), throwsArgumentError);
      community.block('nila');
      expect(community.blockedIds, {'nila'});
    });

    test('reminder snooze is bounded', () {
      final item = ReminderItem(
        id: 'rem1',
        kind: ReminderKind.custom,
        atUtc: now,
      );
      final snoozed = item.snooze(now, const Duration(days: 30));
      expect(snoozed.atUtc, now.add(ReminderItem.maxSnoozeBy));
      expect(snoozed.snoozeCount, 1);
      final exhausted = ReminderItem(
        id: 'rem1',
        kind: ReminderKind.custom,
        atUtc: now,
        snoozeCount: ReminderItem.maxSnoozes,
      );
      expect(
        identical(exhausted.snooze(now, const Duration(hours: 1)), exhausted),
        isTrue,
      );
      expect(identical(item.snooze(now, Duration.zero), item), isTrue);
    });
  });
}
