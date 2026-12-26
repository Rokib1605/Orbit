// MA44 parser bounds + MA45 purge-by-default.
// Synthetic/fictional data only; flags stay off; no live,
// encryption or delivery claim is made by any test here.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/auth_session.dart';
import 'package:orbit/core/diagnostics.dart';
import 'package:orbit/core/mls.dart';
import 'package:orbit/core/network.dart';
import 'package:orbit/m04/account.dart';
import 'package:orbit/m04/call_signalling.dart';
import 'package:orbit/m04/connected.dart';
import 'package:orbit/m04/media.dart';
import 'package:orbit/m04/storage.dart' hide Json;
import 'package:orbit/m04/attachments.dart' show AttachmentUnavailable;
import 'package:orbit/store.dart' hide Json;

String enc(String t) => base64Url.encode(utf8.encode(t)).replaceAll('=', '');

Json roomJson(String id, {int seq = 1}) => {
  'room': id,
  'kind': 'group',
  'owner': 'me',
  'rev': 1,
  'seq': seq,
  'floor': 0,
  'members': ['me', 'nila'],
  'unread': 0,
  'pinned': false,
  'archived': false,
  'muteUntil': null,
  'lastMessage': null,
};

Json eventJson(String room, int seq, {String kind = 'message'}) => {
  'id': 'e$seq-$room',
  'room': room,
  'seq': seq,
  'kind': kind,
  'sender': 'nila',
  'envelope': enc('synthetic $seq'),
};

void main() {
  setUp(() {
    DraftVault.clearAll();
    diagnosticsLog.clear();
  });

  group('MA44 inbox bound', () {
    test(
      'oversized page is a violation; prior rooms/draft/cursor kept',
      () async {
        var oversized = false;
        final c = MultiRoomController(
          accountId: 'me',
          rpc: (op, data) async {
            if (op != 'inbox') return {};
            if (oversized) {
              // Requested limit is 2; server returns 3 rooms.
              return {
                'rooms': [roomJson('x1'), roomJson('x2'), roomJson('x3')],
                'nextCursor': 'cursor-2',
              };
            }
            return {
              'rooms': [roomJson('keep')],
              'nextCursor': 'cursor-1',
            };
          },
        );
        addTearDown(c.dispose);
        await c.loadInbox(limit: 2, refresh: true);
        c.setDraft('keep', 'prior draft');
        expect(c.inboxHasMore, isTrue);
        oversized = true;
        await expectLater(
          c.loadInbox(limit: 2, refresh: true),
          throwsA(
            isA<ConnectedFailure>().having(
              (e) => e.code,
              'code',
              'bad_response',
            ),
          ),
        );
        // Nothing mutated: rooms, draft and cursor are prior state.
        expect(c.rooms.map((r) => r.room), ['keep']);
        expect(c.draftFor('keep'), 'prior draft');
        expect(c.inboxHasMore, isTrue);
      },
    );

    test('limit clamps to published 1..50', () async {
      final limits = <int>[];
      final c = MultiRoomController(
        accountId: 'me',
        rpc: (op, data) async {
          limits.add(data['limit'] as int);
          return {'rooms': <dynamic>[], 'nextCursor': null};
        },
      );
      addTearDown(c.dispose);
      await c.loadInbox(limit: 500, refresh: true);
      await c.loadInbox(limit: 0, refresh: true);
      expect(limits, [50, 1]);
    });
  });

  group('MA44 history + sync kind parity', () {
    test('parsePage rejects limit outside 1..100', () {
      final page = {
        'rev': 1,
        'floor': 0,
        'events': <dynamic>[],
        'nextBefore': null,
        'more': false,
      };
      for (final limit in [0, -1, 101, 1000]) {
        expect(
          () => BackendHistoryRepository.parsePage(
            page,
            room: 'g1',
            limit: limit,
          ),
          throwsA(isA<HistoryBackendUnavailable>()),
          reason: 'limit $limit',
        );
      }
      expect(
        BackendHistoryRepository.parsePage(page, room: 'g1', limit: 100).events,
        isEmpty,
      );
    });

    test('sync_all unknown kind fails closed, prior cursor kept', () async {
      var badKind = false;
      final c = MultiRoomController(
        accountId: 'me',
        rpc: (op, data) async {
          if (op == 'inbox') {
            return {
              'rooms': [roomJson('g1', seq: 0)],
              'nextCursor': null,
            };
          }
          if (op == 'sync_all') {
            return {
              'rooms': {
                'g1': {
                  'rev': 1,
                  'floor': 0,
                  'events': [
                    eventJson('g1', 1),
                    eventJson('g1', 2, kind: badKind ? 'teleport' : 'message'),
                  ],
                  'next': 2,
                  'more': false,
                  'receipts': <dynamic>[],
                },
              },
            };
          }
          return {};
        },
      );
      addTearDown(c.dispose);
      await c.loadInbox(refresh: true);
      badKind = true;
      await c.syncAll();
      // Whole page rejected before mutation: even the valid
      // first event was not applied and the cursor did not move.
      expect(c.roomError('g1'), 'bad_response');
      expect(c.cursorFor('g1'), 0);
      expect(c.eventsFor('g1'), isEmpty);
      badKind = false;
      await c.syncAll();
      expect(c.cursorFor('g1'), 2);
      expect(c.eventsFor('g1').length, 2);
    });

    test('sync_all oversized events page rejected before mutation', () async {
      final c = MultiRoomController(
        accountId: 'me',
        rpc: (op, data) async {
          if (op == 'inbox') {
            return {
              'rooms': [roomJson('g1', seq: 0), roomJson('g2', seq: 0)],
              'nextCursor': null,
            };
          }
          if (op == 'sync_all') {
            // Batch of 2 rooms -> per-room limit 100; return 101.
            return {
              'rooms': {
                'g1': {
                  'rev': 1,
                  'floor': 0,
                  'events': [for (var i = 1; i <= 101; i++) eventJson('g1', i)],
                  'next': 101,
                  'more': false,
                  'receipts': <dynamic>[],
                },
                'g2': {
                  'rev': 1,
                  'floor': 0,
                  'events': <dynamic>[],
                  'next': 0,
                  'more': false,
                  'receipts': <dynamic>[],
                },
              },
            };
          }
          return {};
        },
      );
      addTearDown(c.dispose);
      await c.loadInbox(refresh: true);
      await c.syncAll();
      expect(c.roomError('g1'), 'bad_response');
      expect(c.cursorFor('g1'), 0);
      expect(c.eventsFor('g1'), isEmpty);
    });

    test('hidden kind still ingests as redacted placeholder', () async {
      final c = MultiRoomController(
        accountId: 'me',
        rpc: (op, data) async {
          if (op == 'inbox') {
            return {
              'rooms': [roomJson('g1', seq: 0)],
              'nextCursor': null,
            };
          }
          if (op == 'sync_all') {
            return {
              'rooms': {
                'g1': {
                  'rev': 1,
                  'floor': 0,
                  'events': [
                    {'room': 'g1', 'seq': 1, 'rev': 1, 'kind': 'hidden'},
                    eventJson('g1', 2),
                  ],
                  'next': 2,
                  'more': false,
                  'receipts': <dynamic>[],
                },
              },
            };
          }
          return {};
        },
      );
      addTearDown(c.dispose);
      await c.loadInbox(refresh: true);
      await c.syncAll();
      expect(c.cursorFor('g1'), 2);
      expect(c.messagesFor('g1').first.redacted, isTrue);
    });
  });

  group('MA44 call poll / attachment / MLS bounds', () {
    test('call poll raw list >50 rejected before parsing payloads', () async {
      final repo = BackendCallSignallingRepository(
        AddaRpcGateway(
          (op, data) async => {
            'signals': [
              for (var i = 1; i <= 51; i++)
                // Payloads deliberately malformed: rejection must
                // happen on length, before payload parsing.
                {'seq': i, 'kind': 'ice', 'payload': '!!!'},
            ],
          },
        ),
      );
      await expectLater(
        repo.pollSignals('c1'),
        throwsA(isA<CallSignallingUnavailable>()),
      );
    });

    Map<String, dynamic> attView() => {
      'id': 'att-1',
      'room': 'room-1',
      'sizeBytes': 1024,
      'kind': 'image',
      'status': 'ready',
      'expiresAt': '2027-01-01T00:00:00Z',
    };

    test('attachment list bound 100 rejected whole', () async {
      final repo = BackendAttachmentRepository(
        AddaRpcGateway(
          (op, data) async => [for (var i = 0; i < 101; i++) attView()],
        ),
      );
      await expectLater(
        repo.list('room-1'),
        throwsA(isA<AttachmentUnavailable>()),
      );
    });

    test('ServerAttachment.parse strict fields, no cast crash', () {
      expect(ServerAttachment.parse(attView()).isReady, isTrue);
      final bad = <Map<String, dynamic>>[
        {...attView(), 'id': ''},
        {...attView(), 'id': 'x' * 129},
        {...attView(), 'id': 'ab'},
        {...attView(), 'room': ''},
        {...attView(), 'sizeBytes': -1},
        {...attView(), 'sizeBytes': 25 * 1024 * 1024 + 1},
        {...attView(), 'sizeBytes': 1.5},
        {...attView(), 'sizeBytes': '1024'},
        {...attView(), 'kind': 'executable'},
        {...attView(), 'status': 'archived'},
        {...attView(), 'sha256': 'not-a-digest'},
        {...attView(), 'sha256': 42},
        {...attView(), 'expiresAt': 42},
        {...attView(), 'expiresAt': 'not-a-date'},
        {...attView(), 'duplicate': 'yes'},
      ];
      for (final raw in bad) {
        expect(
          () => ServerAttachment.parse(raw),
          throwsA(isA<AttachmentUnavailable>()),
          reason: '$raw',
        );
      }
      // Valid digest + boundary size accepted.
      final ok = ServerAttachment.parse({
        ...attView(),
        'sizeBytes': 25 * 1024 * 1024,
        'sha256': 'a' * 43,
      });
      expect(ok.sizeBytes, 25 * 1024 * 1024);
    });

    test(
      'MLS commit fetch >50 / malformed fails closed, no cast crash',
      () async {
        Future<MlsCoordinator> coordinator(
          Future<dynamic> Function(String, Map<String, dynamic>) rpc,
        ) async {
          final c = MlsCoordinator(
            engine: FakeMlsEngine(),
            stateStore: FakeMlsStateStore(),
            rpc: rpc,
            accountId: 'a1',
            deviceId: 'd1',
            credentialThumbprint: 'a' * 43,
            gate: MlsFeatureGate.lab,
          );
          return c;
        }

        // Group state via refreshState path: mls_state op.
        Map<String, dynamic> state() => {
          'room': 'r1',
          'epoch': 0,
          'rosterHash': 'h0',
          'suspended': false,
          'members': <dynamic>[],
        };
        final oversized = await coordinator((op, data) async {
          if (op == 'mls_state') return state();
          return {
            'commits': [
              for (var i = 0; i < 51; i++)
                {'epochFrom': i, 'commit': 'Y29tbWl0'},
            ],
          };
        });
        await expectLater(
          oversized.catchUpCommits('r1'),
          throwsA(isA<MlsUnavailable>()),
        );
        final malformed = await coordinator((op, data) async {
          if (op == 'mls_state') return state();
          return {
            'commits': [
              {'epochFrom': 'zero', 'commit': 42},
            ],
          };
        });
        await expectLater(
          malformed.catchUpCommits('r1'),
          throwsA(isA<MlsUnavailable>()),
        );
        final notList = await coordinator((op, data) async {
          if (op == 'mls_state') return state();
          return {'commits': 'nope'};
        });
        await expectLater(
          notList.catchUpCommits('r1'),
          throwsA(isA<MlsUnavailable>()),
        );
      },
    );
  });

  group('MA44 draft cap 4000 runes', () {
    test('DraftStore oversize keeps prior, returns false, no truncation', () {
      final store = DraftStore();
      expect(store.set('a', 'r', 'prior'), isTrue);
      expect(store.set('a', 'r', 'x' * 4001), isFalse);
      expect(store.get('a', 'r'), 'prior');
      expect(store.set('a', 'r2', 'y' * 4000), isTrue);
      expect(store.get('a', 'r2').runes.length, 4000);
      // Multi-byte runes count as runes, not bytes/code units.
      expect(store.set('a', 'r3', 'চ' * 4001), isFalse);
      expect(store.get('a', 'r3'), '');
    });

    test('connected setDraft mirrors cap + surfaces notice', () async {
      final c = MultiRoomController(
        accountId: 'me',
        rpc: (op, data) async => {
          'rooms': [roomJson('g1')],
          'nextCursor': null,
        },
      );
      addTearDown(c.dispose);
      await c.loadInbox(refresh: true);
      expect(c.setDraft('g1', 'prior draft'), isTrue);
      expect(c.setDraft('g1', 'x' * 4001), isFalse);
      expect(c.draftFor('g1'), 'prior draft');
      expect(c.draftNotice, MultiRoomController.draftTooLongLabel);
      expect(c.setDraft('g1', 'short again'), isTrue);
      expect(c.draftNotice, isNull);
    });

    test('storage restore drops oversized drafts', () async {
      final backend = InMemoryStorageBackend();
      final store = AccountLocalStore(backend);
      await backend.write(
        AccountLocalStore.stateKey('me'),
        jsonEncode({
          'version': 2,
          'rooms': <dynamic>[],
          'cursors': <String, int>{},
          'drafts': {'g1': 'x' * 4001, 'g2': 'kept draft'},
          'outbox': <dynamic>[],
          'events': <String, dynamic>{},
        }),
      );
      final load = await store.load('me');
      expect(load.state.drafts, {'g2': 'kept draft'});
    });

    test('preview store rejects oversize draft keeping prior (MA71)', () {
      // MA71 supersedes the former deliberate exception: an
      // oversized preview draft was persisted, then dropped
      // whole on restore, losing the prior draft too. Now
      // type() rejects oversize like DraftStore/connected;
      // the composer field still holds the text so the
      // too-long send error flow (m04_thread_test) works.
      final seed = File('assets/pilot.json').readAsStringSync();
      final s = OrbitStore(seed);
      addTearDown(s.dispose);
      final id = s.direct('nila')!;
      expect(s.type(id, 'prior draft'), isTrue);
      final pending = s.pendingClientId(id);
      expect(s.type(id, 'x' * 4001), isFalse);
      expect(s.draft(id), 'prior draft');
      expect(s.pendingClientId(id), pending);
      expect(s.send(id, 'x' * 4001), isFalse);
    });
  });

  group('MA45 purge sentinel', () {
    /// Seed backend with A+B durable namespaces across layers,
    /// globals and allowlisted appearance prefs.
    Future<(InMemoryStorageBackend, AccountLocalStore)> seededBackend() async {
      final backend = InMemoryStorageBackend();
      final store = AccountLocalStore(backend);
      for (final account in ['acct-a', 'acct-b']) {
        await store.save(
          account,
          PersistedAccountState(
            rooms: [roomJson('g-$account')],
            drafts: {'g-$account': 'draft $account'},
            cursors: {'g-$account': 3},
          ),
        );
        final encId = base64Url
            .encode(utf8.encode(account))
            .replaceAll('=', '');
        await backend.write('adda.ma05.$encId.transfers', 'sentinel');
        await backend.write('adda.ma15.vault.$encId', 'sentinel');
        await backend.write('adda.ma15.cache.$encId.blob', 'sentinel');
        await backend.write('adda.ma16.mls.$encId.room1', 'sentinel');
      }
      await backend.write('adda.ma06.reminders', 'sentinel');
      await backend.write('adda.ma06.quietHours', 'sentinel');
      await backend.write('orbit.local.v1', 'sentinel');
      await backend.write('orbit.local.v1.meta', 'sentinel');
      await backend.write('orbit.usb.queue.sess1', 'sentinel');
      // Allowlist: appearance/onboarding prefs are not account data.
      await backend.write('orbit.m03.theme', 'dark');
      await backend.write('adda.ma02.accent', 'mintOrbit');
      return (backend, store);
    }

    Future<void> expectNoResidue(InMemoryStorageBackend backend) async {
      final keys = await backend.keys();
      expect(
        keys.where(AccountLocalStore.isPurgeKey),
        isEmpty,
        reason: 'purge keys remain: $keys',
      );
      expect(await backend.read('orbit.m03.theme'), 'dark');
      expect(await backend.read('adda.ma02.accent'), 'mintOrbit');
    }

    MultiRoomController controllerFor(AccountLocalStore store) =>
        MultiRoomController(
          accountId: 'acct-a',
          localStore: store,
          rpc: (op, data) async {
            if (op == 'inbox') {
              return {
                'rooms': [roomJson('g-acct-a')],
                'nextCursor': null,
              };
            }
            return {};
          },
        );

    test(
      'switch purges previous account memory + durable, switch-back empty',
      () async {
        final (backend, store) = await seededBackend();
        final c = controllerFor(store);
        addTearDown(c.dispose);
        await c.restoreLocal();
        expect(c.rooms, isNotEmpty);
        c.setDraft('g-acct-a', 'draft acct-a');
        diagnosticsLog.record(DiagnosticCategory.sync, 'probe_event');
        await c.switchAccount('acct-b');
        // A gone everywhere; B restored from its own namespace.
        expect(await store.usageBytes('acct-a'), 0);
        final keysAfterSwitch = await backend.keys();
        final encA = base64Url
            .encode(utf8.encode('acct-a'))
            .replaceAll('=', '');
        expect(keysAfterSwitch.where((k) => k.contains(encA)), isEmpty);
        expect(DraftVault.get('acct-a', 'g-acct-a'), '');
        expect(diagnosticsLog.events, isEmpty);
        expect(c.rooms.map((r) => r.room), ['g-acct-b']);
        // Switch back: A starts empty, nothing retained.
        await c.switchAccount('acct-a');
        expect(c.rooms, isEmpty);
        expect(c.draftFor('g-acct-a'), '');
        expect(c.outboxEntries, isEmpty);
        expect(c.cursorFor('g-acct-a'), 0);
      },
    );

    test('logout purges ALL accounts + globals, allowlist untouched', () async {
      final (backend, store) = await seededBackend();
      final c = controllerFor(store);
      addTearDown(c.dispose);
      await c.restoreLocal();
      c.setDraft('g-acct-a', 'draft acct-a');
      DraftVault.set('acct-b', 'g-acct-b', 'draft acct-b');
      diagnosticsLog.record(DiagnosticCategory.sync, 'probe_event');
      await c.logoutLocal();
      expect(c.rooms, isEmpty);
      expect(c.draftFor('g-acct-a'), '');
      expect(DraftVault.get('acct-b', 'g-acct-b'), '');
      expect(diagnosticsLog.events, isEmpty);
      expect(c.purgeFailures, isEmpty);
      await expectNoResidue(backend);
      // Stray persist/restore cannot resurrect purged state.
      await c.persistLocal();
      await c.restoreLocal();
      await expectNoResidue(backend);
      expect(c.rooms, isEmpty);
    });

    test(
      'clearLocalData and handleRevoked purge all, revoke awaitable',
      () async {
        final (backend, store) = await seededBackend();
        final c = controllerFor(store);
        addTearDown(c.dispose);
        await c.restoreLocal();
        await c.clearLocalData();
        await expectNoResidue(backend);

        final (backend2, store2) = await seededBackend();
        final c2 = controllerFor(store2);
        addTearDown(c2.dispose);
        await c2.restoreLocal();
        c2.setDraft('g-acct-a', 'draft');
        await c2.handleRevoked(); // awaitable wipe
        expect(c2.isRevoked, isTrue);
        expect(c2.rooms, isEmpty);
        expect(DraftVault.get('acct-a', 'g-acct-a'), '');
        await expectNoResidue(backend2);
      },
    );

    test('purge failures are returned, not swallowed', () async {
      final backend = _FailingDeleteBackend();
      await backend.write(AccountLocalStore.stateKey('acct-a'), 'sentinel');
      await backend.write('orbit.local.v1', 'sentinel');
      final store = AccountLocalStore(backend);
      final failures = await store.purgeAllNamespaces();
      expect(failures, contains(AccountLocalStore.stateKey('acct-a')));
      expect(failures, contains('orbit.local.v1'));
    });

    test('SessionController switch/logout purge all device lists', () {
      final cleared = <String>[];
      final wiped = <String>[];
      final s = SessionController(
        accountId: 'acct-a',
        seed: {
          'acct-a': [
            DeviceSession(
              id: 's-a',
              deviceName: 'A phone',
              platform: 'Android',
              createdAt: DateTime.utc(2026),
              lastActiveAt: DateTime.utc(2026),
              current: true,
            ),
          ],
          'acct-b': [
            DeviceSession(
              id: 's-b',
              deviceName: 'B phone',
              platform: 'Android',
              createdAt: DateTime.utc(2026),
              lastActiveAt: DateTime.utc(2026),
              current: true,
            ),
          ],
        },
        onSensitiveStateCleared: cleared.add,
        onWipeLocalData: (id) async => wiped.add(id),
      );
      DraftVault.set('acct-a', 'r', 'draft a');
      // clearPrevious:false is ignored — purge always happens.
      s.switchAccount('acct-b', clearPrevious: false);
      expect(s.sessions.single.id, 's-b');
      expect(DraftVault.get('acct-a', 'r'), '');
      s.switchAccount('acct-a');
      expect(s.sessions, isEmpty, reason: 'switch-back empty');
      s.logout();
      expect(s.sessions, isEmpty);
      s.switchAccount('acct-b');
      expect(s.sessions, isEmpty, reason: 'logout purged B too');
      expect(cleared, containsAll(['acct-a', 'acct-b']));
      expect(wiped, containsAll(['acct-a', 'acct-b']));
    });

    test('OrbitStore.purge clears fields + deletes prefs keys', () async {
      final seed = File('assets/pilot.json').readAsStringSync();
      final deleted = <String>[];
      final s = OrbitStore(
        seed,
        save: (k, v) async {},
        onDelete: (k) async => deleted.add(k),
      );
      addTearDown(s.dispose);
      final id = s.direct('nila')!;
      s.type(id, 'draft');
      expect(s.inbox, isNotEmpty);
      final failures = await s.purge();
      expect(failures, isEmpty);
      expect(deleted, [OrbitStore.historyKey, OrbitStore.metaKey]);
      expect(s.inbox, isEmpty);
      expect(s.names, isEmpty);
      expect(s.draft(id), '');
      expect(s.purged, isTrue);
      // Preview sample reset is explicit and labelled, not retention.
      s.reset();
      expect(s.inbox, isNotEmpty);
      expect(s.draft(id), '');
    });
  });

  group('MA45 auth session purge paths', () {
    AuthSessionController auth({
      required Future<dynamic> Function(String, Map<String, dynamic>) rpc,
      void Function()? onCleared,
      Future<void> Function()? onBeforeSignOut,
      Future<void> Function()? onBeforeLogoutAll,
    }) => AuthSessionController(
      repository: BackendAuthRepository(
        AddaRpcGateway(rpc, sleep: (_) async {}),
      ),
      credentials: InMemoryCredentialProvider('tok'),
      now: () => DateTime.utc(2026, 12, 22, 10, 5),
      onSensitiveStateCleared: onCleared,
      onBeforeSignOut: onBeforeSignOut,
      onBeforeLogoutAll: onBeforeLogoutAll,
    );

    Map<String, dynamic> sessionJson() => {
      'id': 'sess-1',
      'deviceId': 'dev-1',
      'createdAt': '2026-12-22T10:00:00Z',
      'accessUntil': '2026-12-22T12:00:00Z',
      'expiresAt': '2026-12-23T10:00:00Z',
      'current': true,
    };

    test('push hook fires before plain logout and handleRevoked', () async {
      final order = <String>[];
      final c = auth(
        rpc: (op, data) async {
          order.add(op);
          if (op == 'sessions_list') return [sessionJson()];
          return {};
        },
        onCleared: () => order.add('cleared'),
        onBeforeSignOut: () async => order.add('push-unregister'),
      );
      await c.restore();
      expect(c.isVerified, isTrue);
      await c.logout();
      expect(order, ['sessions_list', 'push-unregister', 'logout', 'cleared']);
      expect(c.phase, AuthSessionPhase.signedOut);
      expect(await c.credentials.accessToken(), isNull);

      order.clear();
      final c2 = auth(
        rpc: (op, data) async {
          order.add(op);
          if (op == 'sessions_list') return [sessionJson()];
          return {};
        },
        onCleared: () => order.add('cleared'),
        onBeforeSignOut: () async => order.add('push-unregister'),
      );
      await c2.restore();
      order.clear();
      await c2.handleRevoked();
      expect(order, ['push-unregister', 'cleared']);
      expect(c2.phase, AuthSessionPhase.revoked);
    });

    test('logout_all failure (any type): local purge completes', () async {
      for (final failure in [
        ApiException.fromCode('unavailable'),
        StateError('transport exploded'),
      ]) {
        var cleared = false;
        var pushHook = false;
        var legacyHook = false;
        final c = auth(
          rpc: (op, data) async {
            if (op == 'sessions_list') return [sessionJson()];
            if (op == 'logout_all') throw failure;
            return {};
          },
          onCleared: () => cleared = true,
          onBeforeSignOut: () async => pushHook = true,
          onBeforeLogoutAll: () async => legacyHook = true,
        );
        await c.restore();
        expect(c.isVerified, isTrue);
        await expectLater(c.logoutAll(), throwsA(anything));
        // Signed out on this device regardless of failure type.
        expect(c.phase, AuthSessionPhase.signedOut);
        expect(c.sessions, isEmpty);
        expect(c.devices, isEmpty);
        expect(cleared, isTrue);
        expect(pushHook, isTrue);
        expect(legacyHook, isTrue);
        expect(await c.credentials.accessToken(), isNull);
      }
    });

    test('revokeDevice(current) signs out locally as revoked', () async {
      var cleared = false;
      final c = auth(
        rpc: (op, data) async {
          switch (op) {
            case 'sessions_list':
              return [sessionJson()];
            case 'devices':
              return [
                {
                  'id': 'dev-1',
                  'label': 'This phone',
                  'current': true,
                  'trusted': true,
                },
                {'id': 'dev-2', 'label': 'Tablet', 'current': false},
              ];
            case 'device_revoke':
              return {'id': data['id'], 'revokedAt': '2026-12-22T10:06:00Z'};
            default:
              return {};
          }
        },
        onCleared: () => cleared = true,
      );
      await c.restore();
      await c.refreshDevices();
      expect(c.devices.length, 2);
      await c.revokeDevice('dev-1');
      expect(c.phase, AuthSessionPhase.revoked);
      expect(c.sessions, isEmpty);
      expect(c.devices, isEmpty);
      expect(cleared, isTrue);
      expect(await c.credentials.accessToken(), isNull);
    });
  });
}

class _FailingDeleteBackend extends InMemoryStorageBackend {
  @override
  Future<void> delete(String key) async =>
      throw StateError('delete failed (synthetic)');
}
