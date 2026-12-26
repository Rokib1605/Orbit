// MA56 — remaining feasible MA53 Mediums: totalUnread
// clock-backwards, scheduled/pref refresh generation guards,
// synchronize() partial state, ServerAttachment extra fields,
// call seq gap handling. Fake transports only; flags stay off
// by default; no live backend/device/media claim.
import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/network.dart';
import 'package:orbit/m04/attachments.dart';
import 'package:orbit/m04/call_signalling.dart';
import 'package:orbit/m04/media.dart';
import 'package:orbit/network_ui.dart';
import 'package:orbit/store.dart' hide Json;
import 'package:orbit_delivery/phone.dart';
import 'package:orbit_network_contract/client.dart';

/// Transport whose replies the test completes by hand, in any
/// order, to model out-of-order / post-switch refresh results.
class _GatedTransport {
  final pending = <(String, Completer<Json>)>[];

  Future<Json> call(String access, Json request) {
    final completer = Completer<Json>();
    pending.add((request['op'] as String, completer));
    return completer.future;
  }

  void completeAt(int index, Object? result) =>
      pending[index].$2.complete({'version': 1, 'result': result});

  void failAt(int index, String code) => pending[index].$2.complete({
    'version': 1,
    'error': {'code': code},
  });
}

NetworkUiController _ui(_GatedTransport fake) => NetworkUiController(
  client: NetworkClient('synthetic', fake.call),
  room: 'r1',
  me: 'me',
);

Map<String, dynamic> _job(String id) => {
  'id': id,
  'room': 'r1',
  'sendAt': '2027-01-01T00:00:00Z',
  'status': 'pending',
};

void main() {
  group('MA56 totalUnread clock-backwards', () {
    test('mute revived by a backwards clock is not masked', () {
      var now = DateTime(2026, 12, 26, 12);
      final s = OrbitStore(
        '',
        saved: jsonEncode({
          'people': [
            {'id': 'rokib', 'name': 'Rokib'},
            {'id': 'nila', 'name': 'Nila'},
          ],
          'rooms': [
            {
              'id': 'r1',
              'name': '',
              'members': ['rokib', 'nila'],
            },
          ],
          'messages': [
            for (var i = 0; i < 3; i++)
              {
                'id': 'a$i',
                'room': 'r1',
                'from': 'nila',
                'text': 'Synthetic $i',
                'time': now.millisecondsSinceEpoch - i,
              },
          ],
        }),
        savedMeta: jsonEncode({'me': 'rokib', 'read': <String, int>{}}),
        now: () => now,
      );
      addTearDown(s.dispose);
      expect(s.totalUnread, 3);
      s.muteFor('r1', const Duration(hours: 1));
      expect(s.totalUnread, 0);
      // Clock passes the expiry: badge returns (MA52 behaviour).
      now = now.add(const Duration(hours: 2));
      expect(s.totalUnread, 3);
      expect(s.totalUnread, 3); // cached read
      // Clock moves backwards into the mute window with no
      // mutation: the cached 3 must not be served.
      now = DateTime(2026, 12, 26, 12, 30);
      expect(s.muted('r1'), isTrue);
      expect(s.totalUnread, 0);
      // Exactly at expiry the mute is over; just before, it is not.
      now = DateTime(2026, 12, 26, 13);
      expect(s.totalUnread, 3);
      now = DateTime(2026, 12, 26, 12, 59);
      expect(s.totalUnread, 0);
      now = DateTime(2026, 12, 26, 14);
      expect(s.totalUnread, 3);
    });
  });

  group('MA56 scheduled/pref refresh generation guards', () {
    test('out-of-order scheduled refresh cannot overwrite newer', () async {
      final fake = _GatedTransport();
      final ui = _ui(fake);
      addTearDown(ui.dispose);
      final older = ui.refreshScheduled();
      final newer = ui.refreshScheduled();
      fake.completeAt(1, [_job('job-new')]);
      await newer;
      expect(ui.scheduledJobs.map((j) => j.id), ['job-new']);
      fake.completeAt(0, [_job('job-old')]);
      await older;
      expect(ui.scheduledJobs.map((j) => j.id), ['job-new']);
    });

    test('scheduled refresh after clearSessionState is discarded', () async {
      final fake = _GatedTransport();
      final ui = _ui(fake);
      addTearDown(ui.dispose);
      final refresh = ui.refreshScheduled();
      ui.clearSessionState();
      fake.completeAt(0, [_job('job-old-account')]);
      await refresh;
      expect(ui.scheduledJobs, isEmpty);
      expect(ui.error, isNull);
    });

    test('scheduled refresh after account switch is discarded', () async {
      final fake = _GatedTransport();
      final ui = _ui(fake);
      addTearDown(ui.dispose);
      final refresh = ui.refreshScheduled();
      ui.me = 'someone-else';
      fake.completeAt(0, [_job('job-old-account')]);
      await refresh;
      expect(ui.scheduledJobs, isEmpty);
    });

    test('out-of-order pref refresh + stale error discarded', () async {
      final fake = _GatedTransport();
      final ui = _ui(fake);
      addTearDown(ui.dispose);
      final older = ui.refreshChatPrefs();
      final newer = ui.refreshChatPrefs();
      fake.completeAt(1, [
        {'room': 'r1', 'pinned': true, 'version': 2},
      ]);
      await newer;
      expect(ui.chatPrefsByRoom['r1']!.version, 2);
      fake.failAt(0, 'unavailable');
      await older;
      expect(ui.chatPrefsByRoom['r1']!.version, 2);
      expect(ui.error, isNull);
    });

    test('pref refresh after clearSessionState is discarded', () async {
      final fake = _GatedTransport();
      final ui = _ui(fake);
      addTearDown(ui.dispose);
      final refresh = ui.refreshChatPrefs();
      ui.clearSessionState();
      fake.completeAt(0, [
        {'room': 'r1', 'pinned': true, 'version': 7},
      ]);
      await refresh;
      expect(ui.chatPrefsByRoom, isEmpty);
    });
  });

  group('MA56 synchronize() partial state', () {
    Map<String, dynamic> room(String alias) => {
      'room': 'r1',
      'kind': 'direct',
      'rev': 1,
      'unread': 2,
      'members': ['me', 'nila'],
      'people': [
        {'uid': 'me', 'alias': 'Rokib'},
        {'uid': 'nila', 'alias': alias},
      ],
    };

    test('malformed room leaves last complete state intact', () {
      final inbox = PhoneInbox(
        {
          'session': '123e4567-e89b-42d3-a456-426614174000',
          'uid': 'me',
          'alias': 'Rokib',
        },
        (_) async => throw StateError('offline'),
        (_) async {},
        () {},
      );
      inbox.rooms = [room('Nila')];
      final s = OrbitStore.linked(inbox);
      addTearDown(s.dispose);
      expect(s.visibleRooms.map((r) => r.id), ['r1']);
      expect(s.names['nila'], 'Nila');
      expect(s.totalUnread, 2);
      var notifies = 0;
      s.addListener(() => notifies++);

      // First room would rename Nila, second is malformed
      // (no members/people): nothing may be half-applied.
      inbox.rooms = [
        room('Changed'),
        {'room': 'r2', 'kind': 'direct', 'rev': 1},
      ];
      expect(s.synchronize, throwsA(anything));
      expect(s.visibleRooms.map((r) => r.id), ['r1']);
      expect(s.serverRooms.keys, ['r1']);
      expect(s.names['nila'], 'Nila');
      expect(s.totalUnread, 2);
      expect(notifies, 0);

      // A later well-formed projection still applies whole.
      inbox.rooms = [room('Changed')];
      s.synchronize();
      expect(s.names['nila'], 'Changed');
      expect(notifies, 1);
    });
  });

  group('MA56 ServerAttachment extra fields', () {
    Map<String, dynamic> view() => {
      'id': 'att-1',
      'room': 'r1',
      'sizeBytes': 1024,
      'kind': 'image',
      'status': 'ready',
    };

    test('exact contract keys accepted, extras rejected', () {
      expect(ServerAttachment.parse(view()).id, 'att-1');
      expect(
        ServerAttachment.parse({
          ...view(),
          'expiresAt': '2027-01-01T00:00:00Z',
          'duplicate': true,
          'sha256': 'a' * 43,
        }).duplicate,
        isTrue,
      );
      for (final bad in [
        {...view(), 'owner': 'someone-else'},
        {...view(), 'blobRef': 'smuggled'},
        {...view(), 'status2': 'deleted'},
        {1: 'x', ...view()},
      ]) {
        expect(
          () => ServerAttachment.parse(bad),
          throwsA(isA<AttachmentUnavailable>()),
        );
      }
    });
  });

  group('MA56 call seq gap handling', () {
    Map<String, dynamic> signal(int seq, [int? byte]) => {
      'seq': seq,
      'kind': 'ice',
      'payload': encodeCallSignalPayload([byte ?? seq]),
    };

    BackendCallSignallingRepository repo(
      List<Object?> pages,
      List<Map<String, dynamic>> sent,
    ) {
      var page = 0;
      return BackendCallSignallingRepository(
        AddaRpcGateway((op, data) async {
          sent.add(data);
          return pages[page++];
        }, sleep: (_) async {}),
      );
    }

    test('transient gap is filled by one confirmation re-poll', () async {
      final sent = <Map<String, dynamic>>[];
      final signals = await repo([
        {
          'signals': [signal(3)],
          'next': 3,
        },
        {
          'signals': [signal(2), signal(3)],
          'next': 3,
        },
      ], sent).pollSignals('c1', after: 1);
      expect(signals.map((s) => s.seq), [2, 3]);
      expect(sent, [
        {'id': 'c1', 'after': 1},
        {'id': 'c1', 'after': 1},
      ]);
    });

    test('persistent gap accepted after re-poll (MA36 semantics)', () async {
      final sent = <Map<String, dynamic>>[];
      final page = {
        'signals': [signal(1), signal(3)],
        'next': 3,
      };
      final signals = await repo([page, page], sent).pollSignals('c1');
      expect(signals.map((s) => s.seq), [1, 3]);
      expect(sent.length, 2);
    });

    test('contiguous page does not re-poll', () async {
      final sent = <Map<String, dynamic>>[];
      final signals = await repo([
        {
          'signals': [signal(1), signal(2)],
          'next': 2,
        },
      ], sent).pollSignals('c1');
      expect(signals.map((s) => s.seq), [1, 2]);
      expect(sent.length, 1);
    });

    test('conflicting seq across gap pages fails closed', () async {
      final sent = <Map<String, dynamic>>[];
      await expectLater(
        repo([
          {
            'signals': [signal(3)],
            'next': 3,
          },
          {
            'signals': [signal(2), signal(3, 9)],
            'next': 3,
          },
        ], sent).pollSignals('c1', after: 1),
        throwsA(isA<CallSignallingUnavailable>()),
      );
    });
  });
}
