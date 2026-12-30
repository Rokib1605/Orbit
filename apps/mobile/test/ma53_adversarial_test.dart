// MA53 — adversarial review regressions for the MA50–MA52
// pending batch. Fake transports only; flags stay off by
// default; nothing here claims live backend, E2EE, media or
// delivery.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/call_screen.dart';
import 'package:orbit/chrome_l10n.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/core/mls.dart';
import 'package:orbit/core/network.dart';
import 'package:orbit/core/performance.dart';
import 'package:orbit/m04/account.dart';
import 'package:orbit/m04/attachments.dart';
import 'package:orbit/m04/calls.dart';
import 'package:orbit/m04/history_backend.dart';
import 'package:orbit/m04/media.dart';
import 'package:orbit/m04/meetup_backend.dart';
import 'package:orbit/m04/poll_backend.dart';
import 'package:orbit/network_ui.dart';
import 'package:orbit/store.dart' hide Json;
import 'package:orbit_network_contract/client.dart';

const _hexDigest =
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const _pollId = '123e4567-e89b-42d3-a456-426614174000';
const _roomId = '123e4567-e89b-42d3-a456-426614174001';

AddaRpcGateway _gateway(
  Future<dynamic> Function(String, Map<String, dynamic>) t,
) => AddaRpcGateway(t, sleep: (_) async {});

class _ThrowingWipeEngine extends FakeMlsEngine {
  @override
  Future<void> wipeGroup(String room) async =>
      throw const MlsUnavailable('synthetic wipe failure');
}

void main() {
  final now = DateTime.utc(2026, 12, 26, 12);
  final start = DateTime.utc(2026, 12, 28, 10);

  group('MA53 MLS roster/reset/bounds', () {
    MlsCoordinator coordinator(
      Future<dynamic> Function(String, Map<String, dynamic>) rpc, {
      MlsEngine? engine,
    }) => MlsCoordinator(
      engine: engine ?? FakeMlsEngine(),
      stateStore: FakeMlsStateStore(),
      rpc: rpc,
      accountId: 'a1',
      deviceId: 'd1',
      credentialThumbprint: 'a' * 43,
      gate: MlsFeatureGate.lab,
    );

    Map<String, dynamic> state({
      int epoch = 1,
      List<dynamic> members = const [
        {'accountId': 'a1', 'deviceId': 'd1'},
      ],
      bool reset = false,
    }) => {
      'room': 'r1',
      'epoch': epoch,
      'rosterHash': 'h$epoch',
      'suspended': false,
      'members': members,
      'pendingRekeys': 0,
      if (reset) 'reset': true,
    };

    test('own device bound to another account is not membership', () async {
      final c = coordinator(
        (op, d) async => state(
          members: [
            {'accountId': 'a2', 'deviceId': 'd1'},
          ],
        ),
      );
      await expectLater(c.refreshState('r1'), throwsA(isA<MlsUnavailable>()));
    });

    test('epoch rollback outside reset fails closed, state kept', () async {
      var epoch = 3;
      final c = coordinator((op, d) async => state(epoch: epoch));
      await c.refreshState('r1');
      epoch = 2;
      await expectLater(c.refreshState('r1'), throwsA(isA<MlsUnavailable>()));
      expect(c.groupState('r1')!.epoch, 3);
    });

    test('reset retains no roster and is not visible', () async {
      final c = coordinator((op, d) async => state(epoch: 0, reset: true));
      final s = await c.refreshState('r1');
      expect(s.reset, isTrue);
      expect(s.memberDeviceIds, isEmpty);
      expect(s.rosterVisible, isFalse);
      expect(s.pendingRekeys, 0);
    });

    test('wipe failure on reset/revoke still fails closed', () async {
      var reset = false;
      final c = coordinator(
        (op, d) async => state(epoch: reset ? 0 : 1, reset: reset),
        engine: _ThrowingWipeEngine(),
      );
      await c.refreshState('r1');
      expect(c.groupState('r1'), isNotNull);
      reset = true;
      await expectLater(c.refreshState('r1'), throwsA(isA<MlsUnavailable>()));
      expect(c.groupState('r1'), isNull);
      expect(c.isTombstoned('r1'), isTrue);
      expect(
        () => c.assertSendAllowed('r1', 0),
        throwsA(isA<MlsUnavailable>()),
      );
    });

    test('replenish stops when stock never increases', () async {
      var registers = 0;
      final c = coordinator((op, d) async {
        if (op == 'mls_key_package_status') {
          return {'stock': 0, 'replenish': true};
        }
        registers++;
        return {'stock': 0};
      });
      await expectLater(
        c.replenishKeyPackages(),
        throwsA(isA<MlsUnavailable>()),
      );
      expect(registers, lessThanOrEqualTo(10));
    });

    test('claim rejects malformed package instead of casting', () async {
      final c = coordinator((op, d) async => {'package': 42});
      await expectLater(
        c.claimKeyPackage('d2'),
        throwsA(isA<MlsUnavailable>()),
      );
    });
  });

  group('MA53 poll/history exactness', () {
    Map<String, dynamic> pollJson({
      Object? question = 'Lake or hills?',
      Object? options = const ['Lake', 'Hills'],
      Object? counts = const [0, 0],
      Object? myVote,
      Object? closed = false,
      Object? closesAt,
      Object? rev = 1,
    }) => {
      'id': _pollId,
      'room': _roomId,
      'rev': rev,
      'question': question,
      'options': options,
      'counts': counts,
      'myVote': myVote,
      'closed': closed,
      'closesAt': closesAt,
    };

    BackendPollRepository repo(
      Future<dynamic> Function(String, Map<String, dynamic>) t,
    ) => BackendPollRepository(
      _gateway(t),
      flags: const PollBackendFlags(backendPolls: true),
      clock: () => now,
    );

    test('Bangla ZWNJ text accepted; tag characters rejected', () {
      // র‌্য needs ZWNJ; it must not be treated as spoofing.
      final p = BackendPoll.parse(
        pollJson(
          question: 'র\u200c্যাপিড নাকি ধীরে?',
          options: ['র\u200c্যাপিড', 'ধীরে'],
        ),
      );
      expect(p.question, contains('\u200c'));
      expect(
        () => BackendPoll.parse(pollJson(question: 'Lake\u{e0041}?')),
        throwsA(isA<PollBackendUnavailable>()),
      );
    });

    test('absurd rev/count bounds fail closed', () {
      expect(
        () => BackendPoll.parse(pollJson(rev: 2147483648)),
        throwsA(isA<PollBackendUnavailable>()),
      );
      expect(
        () => BackendPoll.parse(pollJson(counts: [2147483648, 0])),
        throwsA(isA<PollBackendUnavailable>()),
      );
    });

    test('create echo checks rev and closesAt', () async {
      final closes = now.add(const Duration(days: 1));
      for (final bad in [
        pollJson(rev: 2, closesAt: closes.toIso8601String()),
        pollJson(closesAt: now.add(const Duration(days: 2)).toIso8601String()),
      ]) {
        await expectLater(
          repo((op, d) async => bad).create(
            pollId: _pollId,
            room: _roomId,
            rev: 1,
            question: 'Lake or hills?',
            options: ['Lake', 'Hills'],
            closesAtUtc: closes,
          ),
          throwsA(isA<PollBackendUnavailable>()),
        );
      }
    });

    test('vote result minimized stub is not a vote result', () async {
      await expectLater(
        repo(
          (op, d) async => pollJson(
            question: null,
            options: const [],
            counts: const [],
            myVote: 1,
            closed: true,
          ),
        ).vote(_pollId, 1),
        throwsA(isA<PollBackendUnavailable>()),
      );
    });

    test('hidden stub helper validates seq/rev/room bounds', () {
      expect(
        isHistoryHiddenStub({
          'room': 'r1',
          'seq': 0,
          'rev': 0,
          'kind': 'hidden',
        }),
        isFalse,
      );
      expect(
        isHistoryHiddenStub({
          'room': ' r1',
          'seq': 1,
          'rev': 0,
          'kind': 'hidden',
        }),
        isFalse,
      );
      expect(
        isHistoryHiddenStub({
          'room': 'r1',
          'seq': 1,
          'rev': -1,
          'kind': 'hidden',
        }),
        isFalse,
      );
    });

    test('history event rev beyond page rev rejected', () {
      expect(
        () => BackendHistoryRepository.parsePage({
          'rev': 1,
          'floor': 0,
          'events': [
            {'room': 'r1', 'seq': 5, 'rev': 9, 'kind': 'hidden'},
          ],
          'nextBefore': null,
          'more': false,
        }, room: 'r1'),
        throwsA(isA<HistoryBackendUnavailable>()),
      );
    });
  });

  group('MA53 meetup clientId + stale room', () {
    Map<String, dynamic> meetupJson(String room) => {
      'id': 'm-$room',
      'room': room,
      'title': 'Adda picnic',
      'location': 'Secret place',
      'startsAt': start.toIso8601String(),
      'createdBy': 'host',
      'cancelledAt': null,
      'going': 0,
      'myRsvp': null,
    };

    test('refresh to another room clears previous room list', () async {
      final c = MeetupBackendController(
        me: 'me',
        flags: const MeetupBackendFlags(backendMeetups: true),
        repository: BackendMeetupRepository(
          _gateway((op, d) async {
            if (d['room'] == 'room-2') throw StateError('synthetic');
            return [meetupJson('room-1')];
          }),
          clock: () => now,
          flags: const MeetupBackendFlags(backendMeetups: true),
        ),
        clock: () => now,
      );
      addTearDown(c.dispose);
      expect(await c.refresh('room-1'), isTrue);
      expect(c.meetups.single.location, 'Secret place');
      expect(await c.refresh('room-2'), isFalse);
      expect(c.meetups, isEmpty, reason: 'room-1 locations must not linger');
      expect(c.error, isNot(contains('synthetic')));
    });

    test('throwing clientId factory does not poison next draft', () async {
      final sent = <Object?>[];
      var mint = 0;
      final c = MeetupBackendController(
        me: 'me',
        flags: const MeetupBackendFlags(backendMeetups: true),
        repository: BackendMeetupRepository(
          _gateway((op, d) async {
            sent.add(d['clientId']);
            return {
              ...meetupJson('room-1'),
              'title': d['title'],
              'location': null,
            };
          }),
          clock: () => now,
          flags: const MeetupBackendFlags(backendMeetups: true),
        ),
        clientIdFactory: () {
          mint++;
          if (mint == 2) throw StateError('mint failed');
          return 'draft-$mint';
        },
        clock: () => now,
      )..room = 'room-1';
      addTearDown(c.dispose);
      await c.create(roomId: 'room-1', startsAtUtc: start, title: 'One');
      // Draft slot cleared on success; force a retained draft by
      // failing the next create at the factory, then retrying.
      await expectLater(
        c.create(roomId: 'room-1', startsAtUtc: start, title: 'Two'),
        throwsA(isA<StateError>()),
      );
      final created = await c.create(
        roomId: 'room-1',
        startsAtUtc: start,
        title: 'Two',
      );
      expect(created, isNotNull);
      expect(sent, ['draft-1', 'draft-3']);
    });

    test('default clientIds are not clock-derived duplicates', () async {
      final sent = <Object?>[];
      final c = MeetupBackendController(
        me: 'me',
        flags: const MeetupBackendFlags(backendMeetups: true),
        repository: BackendMeetupRepository(
          _gateway((op, d) async {
            sent.add(d['clientId']);
            return meetupJson('room-1');
          }),
          clock: () => now,
          flags: const MeetupBackendFlags(backendMeetups: true),
        ),
        clock: () => now,
      )..room = 'room-1';
      addTearDown(c.dispose);
      await c.create(roomId: 'room-1', startsAtUtc: start, title: 'One');
      await c.create(roomId: 'room-1', startsAtUtc: start, title: 'Two');
      expect(sent.toSet(), hasLength(2));
      expect(sent.first, isNot(contains('${now.microsecondsSinceEpoch}')));
    });
  });

  group('MA53 media echo/bounds/races', () {
    AttachmentManifest manifest({String? checksum = _hexDigest}) =>
        AttachmentManifest(
          kind: AttachmentKind.photo,
          name: 'photo.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 1024,
          width: 100,
          height: 100,
          checksumSha256: checksum,
        );

    Map<String, dynamic> view(String status, {String id = 'att-1'}) => {
      'id': id,
      'room': 'room-1',
      'sizeBytes': 1024,
      'kind': 'image',
      'status': status,
    };

    test('reserve/complete/remove echo mismatches fail closed', () async {
      final reserveRepo = BackendAttachmentRepository(
        _gateway((op, d) async => {...view('pending'), 'room': 'room-2'}),
      );
      await expectLater(
        reserveRepo.reserve(
          room: 'room-1',
          blobRef: 'blobref1',
          manifest: manifest(),
        ),
        throwsA(isA<AttachmentUnavailable>()),
      );
      final completeRepo = BackendAttachmentRepository(
        _gateway((op, d) async => view('ready', id: 'att-2')),
      );
      await expectLater(
        completeRepo.complete('att-1', _hexDigest),
        throwsA(isA<AttachmentUnavailable>()),
      );
      final removeRepo = BackendAttachmentRepository(
        _gateway((op, d) async => view('ready')),
      );
      await expectLater(
        removeRepo.remove('att-1'),
        throwsA(isA<AttachmentUnavailable>()),
      );
    });

    test('list page containing the afterId cursor is rejected', () async {
      final repo = BackendAttachmentRepository(
        _gateway((op, d) async => [view('ready')]),
      );
      await expectLater(
        repo.list('room-1', afterId: 'att-1'),
        throwsA(isA<AttachmentUnavailable>()),
      );
    });

    test('grant shape and redeem strictness', () async {
      final badGrant = BackendAttachmentRepository(
        _gateway((op, d) async => {'grant': 'short'}),
      );
      await expectLater(
        badGrant.grant('att-1'),
        throwsA(isA<AttachmentUnavailable>()),
      );
      expect(
        () => RedeemedAttachment.parse({
          'id': 'att-1',
          'room': 'room-1',
          'sizeBytes': 1024.9,
          'kind': 'image',
          'blobRef': 'blobref1',
          'sha256': 'a' * 43,
        }),
        throwsA(isA<AttachmentUnavailable>()),
      );
      expect(
        () => RedeemedAttachment.parse({
          'id': 'att-1',
          'room': 'room-1',
          'sizeBytes': 1024,
          'kind': 'executable',
          'blobRef': 'blobref1',
          'sha256': 'not-a-digest',
        }),
        throwsA(isA<AttachmentUnavailable>()),
      );
    });

    test('download without expected digest is not trusted', () async {
      final repo = BackendAttachmentRepository(
        _gateway((op, d) async {
          if (op == 'attachment_grant') return {'grant': 'a' * 43};
          return {
            'id': 'att-1',
            'room': 'room-1',
            'sizeBytes': 1024,
            'kind': 'image',
            'blobRef': 'blobref1',
            'sha256': 'a' * 43,
          };
        }),
      );
      final session = MediaDownloadSession(
        repository: repo,
        transport: SyntheticByteTransport(),
        attachmentId: 'att-1',
        expected: manifest(checksum: null),
      );
      addTearDown(session.dispose);
      await session.run();
      expect(session.state, MediaDownloadState.failed);
    });

    test('mediaErrorText never interpolates arbitrary exceptions', () {
      expect(
        mediaErrorText(StateError('secret-token-value')),
        isNot(contains('secret-token-value')),
      );
    });
  });

  group('MA53 call signalling + controller generation', () {
    test('payload bounds before decode; encode validates bytes', () {
      expect(decodeCallSignalPayload('A' * 30000), isNull);
      expect(
        () => encodeCallSignalPayload([256]),
        throwsA(isA<CallSignallingUnavailable>()),
      );
    });

    test('concurrent session polls append signals once', () async {
      var polls = 0;
      final gate = Completer<void>();
      final repo = BackendCallSignallingRepository(
        _gateway((op, d) async {
          polls++;
          await gate.future;
          return {
            'signals': [
              {
                'seq': 1,
                'kind': 'ice',
                'payload': encodeCallSignalPayload([1]),
              },
            ],
            'next': 1,
          };
        }),
      );
      final session = CallSignalSession(
        repository: repo,
        callId: 'c1',
        boundDeviceId: 'd1',
      );
      final a = session.poll(deviceId: 'd1');
      final b = session.poll(deviceId: 'd1');
      gate.complete();
      expect(await a, hasLength(1));
      expect(await b, hasLength(1));
      expect(polls, 1);
      expect(session.signals, hasLength(1));
    });

    test('reconnect completing after end does not resurrect call', () async {
      final gate = Completer<void>();
      final repo = BackendCallSignallingRepository(
        _gateway((op, d) async {
          await gate.future;
          return {'ok': true};
        }),
      );
      final c = CallController(signalRepository: repo);
      addTearDown(c.dispose);
      await c.receiveIncoming(id: 'c1', callerName: 'Nila');
      await c.answer();
      expect(c.phase, CallPhase.connected);
      c.networkLost();
      expect(c.phase, CallPhase.reconnecting);
      final restored = c.networkRestored();
      await c.endCall();
      gate.complete();
      await restored;
      expect(c.phase, CallPhase.ended);
    });

    test('endCall finishes locally when signalling throws', () async {
      final c = CallController(signalling: _ThrowingSignalling());
      addTearDown(c.dispose);
      await c.receiveIncoming(id: 'c1', callerName: 'Nila');
      await c.endCall();
      expect(c.phase, CallPhase.ended);
    });
  });

  group('MA53 account deep link/fingerprint/enrollment', () {
    test('deep link huge expiry rejected, not thrown', () {
      final link = AddaDeepLink.parse(
        'https://adda.app/invite/abc123?exp=9999999999999999999',
      );
      expect(link.isValid, isFalse);
      final negative = AddaDeepLink.parse(
        'https://adda.app/invite/abc123?exp=-5',
      );
      expect(negative.isValid, isFalse);
    });

    test('fingerprint does not truncate-collide different keys', () {
      // Same first 32 hex chars, different tails: previously
      // both formatted to the shared prefix.
      final a = '${'ab' * 16}zzzz';
      final b = '${'ab' * 16}yyyy';
      expect(formatFingerprint(a), isNot(formatFingerprint(b)));
      expect(fingerprintsMatch(a, b), isFalse);
      const server = '0123456789abcdef0123456789abcdef';
      expect(
        formatFingerprint(server),
        '0123 4567 89AB CDEF 0123 4567 89AB CDEF',
      );
    });

    test('concurrent claims succeed exactly once', () async {
      final transport = FakeEnrollmentTransport(
        accessAccounts: const {'access': 'acct-synthetic'},
        accessSpkis: const {'access': 'trusted-spki'},
        verify: (spki, challenge, signature) async {
          await Future<void>.delayed(const Duration(milliseconds: 5));
          return true;
        },
      );
      final begin = await transport.begin('candidate-spki');
      final req = await transport.requestApproval(
        begin.handle,
        Uri.parse(begin.url).queryParameters['callback']!,
        'sig',
      );
      final review = await transport.review('access', req.id, 'candidate-spki');
      await transport.decide('access', req.id, review.handle, true, 'sig');
      final results = await Future.wait([
        transport
            .claim(req.id, 'sig')
            .then((_) => 'ok')
            .catchError((_) => 'err'),
        transport
            .claim(req.id, 'sig')
            .then((_) => 'ok')
            .catchError((_) => 'err'),
      ]);
      expect(results.where((r) => r == 'ok'), hasLength(1));
    });

    test('clear during claim does not repopulate session', () async {
      final gate = Completer<Map<String, String>>();
      final controller = EnrollmentController(
        transport: _GatedEnrollmentTransport(gate),
        newDeviceProof: FakeDeviceProofProvider('new'),
        trustedProof: FakeDeviceProofProvider('trusted'),
        trustedAccess: 'access',
      );
      addTearDown(controller.dispose);
      controller.request = EnrollmentRequest(
        'enr-1',
        'challenge',
        now.add(const Duration(minutes: 5)),
      );
      final claiming = controller.claim();
      await Future<void>.delayed(Duration.zero);
      controller.clear();
      gate.complete({'access': 'synthetic'});
      await claiming;
      expect(controller.claimedSession, isNull);
      expect(controller.status, 'idle');
    });
  });

  group('MA53 store cache/read-index/purge', () {
    OrbitStore store() => OrbitStore(
      File('assets/pilot.json').readAsStringSync(),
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
              'time': now.millisecondsSinceEpoch + i,
            },
        ],
      }),
    );

    test('mark with hidden message does not resurrect unread', () {
      final s = store();
      addTearDown(s.dispose);
      expect(s.unread('r1'), 3);
      s.deleteForMe('a0');
      s.mark('r1');
      expect(s.unread('r1'), 0);
      expect(s.totalUnread, 0);
    });

    test('purge clears scheduled text and chat prefs', () async {
      final s = store();
      addTearDown(s.dispose);
      s.networkUi.scheduledJobs = [
        ScheduledJob(
          id: 'j1',
          room: 'r1',
          sendAt: start,
          status: 'pending',
          text: 'private scheduled text',
        ),
      ];
      s.networkUi.chatPrefsByRoom = {'r1': const ChatPref(room: 'r1')};
      await s.purge();
      expect(s.networkUi.scheduledJobs, isEmpty);
      expect(s.networkUi.scheduledIntents, isEmpty);
      expect(s.networkUi.chatPrefsByRoom, isEmpty);
      expect(s.networkUi.client, isNull);
    });

    test('bounded LRU rejects non-positive bound at runtime', () {
      expect(
        () => BoundedLruCache<String, int>(maxEntries: 0),
        throwsArgumentError,
      );
    });
  });

  group('MA53 network ui generation/Bangla', () {
    NetworkUiController uiWith(Future<Json> Function(String, Json) transport) =>
        NetworkUiController(
          client: NetworkClient('synthetic', transport),
          room: 'r1',
          me: 'me',
          names: const {'nila': 'Nila'},
        )..peerId = 'nila';

    test('room switch mid-poll discards old room state', () async {
      final gate = Completer<void>();
      final ui = uiWith((access, request) async {
        await gate.future;
        return {
          'version': 1,
          'result': {
            'typing': ['nila'],
            'online': ['nila'],
          },
        };
      });
      addTearDown(ui.dispose);
      final refreshing = ui.refreshRoomState();
      ui.configure(room: 'r2');
      gate.complete();
      await refreshing;
      expect(ui.typingIds, isEmpty);
      expect(ui.online, isEmpty);
    });

    test('successful poll clears poll error; typing dedupes', () async {
      var fail = true;
      final ui = uiWith((access, request) async {
        if (request['op'] == 'call_incoming') {
          return {
            'version': 1,
            'result': {'call': null},
          };
        }
        if (fail) {
          return {
            'version': 1,
            'error': {'code': 'unavailable'},
          };
        }
        return {
          'version': 1,
          'result': {
            'typing': ['nila', 'nila'],
            'online': ['nila'],
          },
        };
      });
      addTearDown(ui.dispose);
      await ui.refreshRoomState();
      expect(ui.error, isNotNull);
      fail = false;
      await ui.refreshRoomState();
      expect(ui.error, isNull);
      expect(ui.typingLabel, 'Nila is typing…');
    });

    test('call echo mismatch fails closed', () async {
      final ui = uiWith(
        (access, request) async => {
          'version': 1,
          'result': {
            'id': 'other-call',
            'caller': 'nila',
            'callee': 'me',
            'video': false,
            'state': 'ringing',
          },
        },
      );
      addTearDown(ui.dispose);
      expect(await ui.fetchCallState('c1'), isNull);
      expect(ui.error, isNotNull);
    });

    test('bnClockLabel only replaces standalone AM/PM', () {
      expect(bnClockLabel('4:05 PM'), '৪:০৫ অপরাহ্ণ');
      expect(bnClockLabel('CAM 4:05'), 'CAM ৪:০৫');
      expect(
        NetworkUiController.messageForCode('x' * 100),
        isNot(contains('x' * 100)),
      );
    });

    testWidgets('bn call screen unknown state generic + no overflow', (
      t,
    ) async {
      t.view.physicalSize = const Size(320, 640);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      final ui = NetworkUiController();
      addTearDown(ui.dispose);
      await t.pumpWidget(
        MaterialApp(
          home: AddaStringsScope(
            language: AppLanguage.bangla,
            child: MediaQuery(
              data: const MediaQueryData(
                size: Size(320, 640),
                textScaler: TextScaler.linear(2),
              ),
              child: IncomingCallScreen(
                controller: ui,
                callerName: 'নীলা',
                video: true,
                synthetic: true,
              ),
            ),
          ),
        ),
      );
      await t.pump();
      expect(t.takeException(), isNull);
      expect(find.text('প্রত্যাখ্যান করুন'), findsOneWidget);
    });
  });
}

class _ThrowingSignalling extends FakeCallSignallingTransport {
  @override
  Future<void> end(String callId, {required bool forAll}) async =>
      throw StateError('synthetic signalling failure');
}

class _GatedEnrollmentTransport implements EnrollmentTransport {
  final Completer<Map<String, String>> gate;
  _GatedEnrollmentTransport(this.gate);
  @override
  Future<Map<String, String>> claim(String id, String signature) => gate.future;
  @override
  Future<EnrollmentBegin> begin(String spki, {String? sample}) =>
      throw UnimplementedError();
  @override
  Future<EnrollmentRequest> requestApproval(
    String handle,
    String callback,
    String signature,
  ) => throw UnimplementedError();
  @override
  Future<EnrollmentReview> review(String access, String id, String spki) =>
      throw UnimplementedError();
  @override
  Future<void> decide(
    String access,
    String id,
    String handle,
    bool approve,
    String signature,
  ) => throw UnimplementedError();
}
