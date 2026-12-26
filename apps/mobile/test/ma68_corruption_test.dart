// MA68 — corruption resilience of persisted-state restore paths.
//
// Sentinel corrupt payloads are pushed through every restore
// surface (preview store, account store/drafts/outbox, connected
// restore, auth session, appearance prefs, diagnostics, MLS state
// custody, scheduled jobs/chat prefs, spaces reminders/quiet
// hours, attachment queue, secure cache/vault, nav restore, USB
// queue snapshot). Invariants: fail-safe defaults, no crash, no
// partial application of a corrupt document/entry, and corrupt
// residue is quarantined or cleared/rewritten so it cannot
// resurrect on the next launch. Valid neighbouring data survives.
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/alpha/phone_screen.dart' show usbQueueSnapshotUsable;
import 'package:orbit/core/auth_session.dart';
import 'package:orbit/core/diagnostics.dart';
import 'package:orbit/core/lifecycle.dart';
import 'package:orbit/core/mls.dart';
import 'package:orbit/core/network.dart';
import 'package:orbit/core/secure_storage.dart';
import 'package:orbit/m03/onboarding/onboarding.dart';
import 'package:orbit/m04/attachments.dart';
import 'package:orbit/m04/connected.dart' hide Json;
import 'package:orbit/m04/spaces.dart';
import 'package:orbit/m04/storage.dart' hide Json;
import 'package:orbit/network_ui.dart';
import 'package:orbit/store.dart';
import 'package:shared_preferences/shared_preferences.dart';
// ignore: depend_on_referenced_packages
import 'package:shared_preferences_platform_interface/in_memory_shared_preferences_async.dart';
// ignore: depend_on_referenced_packages
import 'package:shared_preferences_platform_interface/shared_preferences_async_platform_interface.dart';

const sentinel = 'MA68SENTINEL9f3c';
final seed = File('assets/pilot.json').readAsStringSync();
DateTime fixedNow() => DateTime.utc(2026, 12, 26, 12);
String enc(String t) => base64Url.encode(utf8.encode(t)).replaceAll('=', '');

class ThrowingBackend extends InMemoryStorageBackend {
  bool failReads = false;
  bool failWrites = false;
  @override
  Future<String?> read(String key) async {
    if (failReads) throw StateError('read failed');
    return super.read(key);
  }

  @override
  Future<void> write(String key, String value) async {
    if (failWrites) throw StateError('write failed');
    return super.write(key, value);
  }
}

void main() {
  group('MA68 OrbitStore restore', () {
    OrbitStore base() {
      final s = OrbitStore(seed, now: fixedNow);
      addTearDown(s.dispose);
      return s;
    }

    test('wrong version / truncated / wrong-type meta fall back whole, '
        'cleaned state rewritten, sentinel gone', () async {
      for (final corrupt in <({String? saved, String? meta})>[
        (
          saved: jsonEncode({
            'version': 999,
            'people': [
              {'id': 'rokib', 'name': sentinel},
            ],
          }),
          meta: null,
        ),
        (saved: '{"version":2,"people":[', meta: null),
        (saved: null, meta: '["$sentinel"]'),
        (saved: null, meta: '{"version":"2","me":"$sentinel"}'),
        (saved: 'x' * (OrbitStore.maxHistoryChars + 1), meta: null),
      ]) {
        final savedMap = <String, String>{};
        final s = OrbitStore(
          seed,
          saved: corrupt.saved,
          savedMeta: corrupt.meta,
          save: (k, v) async => savedMap[k] = v,
          now: fixedNow,
        );
        addTearDown(s.dispose);
        expect(s.failed, isTrue);
        expect(s.inbox, isNotEmpty); // fixture, no crash loop
        expect(s.encode(), isNot(contains(sentinel)));
        await Future<void>.delayed(Duration.zero);
        // Corrupt residue overwritten with the cleaned state.
        expect(savedMap[OrbitStore.historyKey], isNotNull);
        expect(savedMap[OrbitStore.metaKey], isNotNull);
        expect(savedMap.values.join(), isNot(contains(sentinel)));
      }
    });

    test('corrupt meta entries dropped, valid history preserved, '
        'disk cleaned', () async {
      final b = base();
      b.send('friday', 'kept history');
      final meta = jsonDecode(b.encodeMeta()) as Map<String, dynamic>;
      meta['drafts'] = {
        'rokib:friday': '$sentinel${'x' * 5000}', // oversized draft
        'ghost:friday': sentinel, // unknown profile
      };
      meta['flags'] = ['pin:rokib:friday', 'evil:$sentinel', 42];
      meta['muteUntil'] = {'rokib:friday': 9223372036854775807};
      meta['pending'] = {'rokib:friday': sentinel * 20};
      meta['navTab'] = sentinel;
      meta['next'] = 9223372036854775807;
      final savedMap = <String, String>{};
      final s = OrbitStore(
        seed,
        saved: b.encodeHistory(),
        savedMeta: jsonEncode(meta),
        save: (k, v) async => savedMap[k] = v,
        now: fixedNow,
      );
      addTearDown(s.dispose);
      expect(s.recovered, isTrue);
      expect(s.messages('friday').any((m) => m.text == 'kept history'), isTrue);
      expect(s.draft('friday'), isEmpty);
      expect(s.pinned('friday'), isTrue); // valid flag kept
      expect(s.muted('friday'), isFalse); // extreme mute dropped
      expect(s.navTab, 0);
      expect(s.encode(), isNot(contains(sentinel)));
      await Future<void>.delayed(Duration.zero);
      expect(savedMap.values.join(), isNot(contains(sentinel)));
      // Sending still works (next id not poisoned).
      expect(s.send('friday', 'after recovery'), isTrue);
    });

    test('extreme message time / oversized text dropped, rest kept', () {
      final b = base();
      final data = jsonDecode(b.encode()) as Map<String, dynamic>;
      (data['messages'] as List).addAll([
        {
          'id': 'bad1',
          'room': 'friday',
          'from': 'nila',
          'text': sentinel,
          'time': 9223372036854775807,
        },
        {
          'id': 'bad2',
          'room': 'friday',
          'from': 'nila',
          'text': '$sentinel${'y' * 5000}',
          'time': fixedNow().millisecondsSinceEpoch,
        },
        {
          'id': 'bad3',
          'room': 'friday',
          'from': 'nila',
          'text': sentinel,
          'minutes': 9223372036854775807,
        },
      ]);
      final s = OrbitStore(seed, saved: jsonEncode(data), now: fixedNow);
      addTearDown(s.dispose);
      expect(s.recovered, isTrue);
      expect(s.encode(), isNot(contains(sentinel)));
      expect(s.messages('friday'), isNotEmpty);
    });
  });

  group('MA68 account store / drafts / outbox', () {
    test('truncated and wrong-version payloads quarantined, '
        'state key cleared, clean default', () async {
      for (final raw in [
        '{"version":2,"rooms":[',
        jsonEncode({
          'version': '2',
          'drafts': {'g1': sentinel},
        }),
        jsonEncode({
          'version': 2.9,
          'drafts': {'g1': sentinel},
        }),
        jsonEncode({
          'version': 999,
          'drafts': {'g1': sentinel},
        }),
        '["$sentinel"]',
        '',
      ]) {
        final backend = InMemoryStorageBackend();
        final store = AccountLocalStore(backend);
        await backend.write(AccountLocalStore.stateKey('me'), raw);
        final load = await store.load('me');
        expect(load.recoveredFromCorruption, isTrue, reason: raw);
        expect(load.state.rooms, isEmpty);
        expect(load.state.drafts, isEmpty);
        expect(load.state.outbox, isEmpty);
        expect(await backend.read(AccountLocalStore.stateKey('me')), isNull);
      }
    });

    test('oversized payload cleared without quarantine copy', () async {
      final backend = InMemoryStorageBackend();
      final store = AccountLocalStore(backend);
      await backend.write(
        AccountLocalStore.stateKey('me'),
        '$sentinel${'x' * AccountLocalStore.maxPersistedChars}',
      );
      final load = await store.load('me');
      expect(load.recoveredFromCorruption, isTrue);
      expect(await backend.keys(), isEmpty);
    });

    test('partially corrupt v2: valid kept, corrupt dropped, '
        'cleaned state rewritten without sentinel', () async {
      final backend = InMemoryStorageBackend();
      final store = AccountLocalStore(backend);
      await backend.write(
        AccountLocalStore.stateKey('me'),
        jsonEncode({
          'version': 2,
          'rooms': [
            {
              'room': 'g1',
              'kind': 'group',
              'members': ['me', 'nila'],
              'rev': 1,
              'seq': 2,
              'extra': sentinel,
            },
            {'room': sentinel * 20, 'kind': 'group', 'members': []},
          ],
          'cursors': {'g1': 2, 'bad': -5, sentinel * 20: 1},
          'drafts': {'g1': 'kept draft', 'g2': '$sentinel${'x' * 5000}'},
          'outbox': [
            {
              'clientId': 'ok-1',
              'room': 'g1',
              'envelope': enc('hi'),
              'attempts': 1,
              'state': 'queued',
              'createdAt': '2026-12-26T11:00:00Z',
              'extra': sentinel,
            },
            {
              'clientId': 'bad-1',
              'room': 'g1',
              'envelope': enc(sentinel),
              'attempts': sentinel, // wrong type: used to cast-crash
            },
            {'clientId': 'bad-2', 'room': 'g1', 'envelope': '$sentinel!'},
            {
              'clientId': 'ok-1', // duplicate
              'room': 'g1',
              'envelope': enc('dup'),
            },
          ],
          'events': {
            'g1': [
              {
                'id': 'e1',
                'room': 'g1',
                'seq': 1,
                'kind': 'message',
                'sender': 'nila',
                'envelope': enc('hello'),
                'extra': sentinel,
              },
              {
                'id': 'e2',
                'room': 'g1',
                'seq': 2,
                'kind': 'message',
                'sender': 42, // wrong type: used to crash projection
                'envelope': enc(sentinel),
              },
              {'room': 'g1', 'seq': 3, 'rev': 1, 'kind': 'hidden'},
            ],
          },
          'lastSyncedAt': '2026-13-40T25:61:61Z', // overflow date
          'unknownTop': sentinel,
        }),
      );
      final load = await store.load('me');
      expect(load.recoveredFromCorruption, isTrue);
      expect(load.state.rooms.single['room'], 'g1');
      expect(load.state.cursors, {'g1': 2});
      expect(load.state.drafts, {'g1': 'kept draft'});
      expect(load.state.outbox.single.clientId, 'ok-1');
      expect(load.state.events['g1']!.length, 2); // message + hidden
      expect(load.state.lastSyncedAt, isNull);
      final rewritten = await backend.read(AccountLocalStore.stateKey('me'));
      expect(rewritten, isNotNull);
      expect(rewritten, isNot(contains(sentinel)));
      // Second load is clean: residue cannot resurrect.
      final again = await store.load('me');
      expect(again.recoveredFromCorruption, isFalse);
      expect(again.state.drafts, {'g1': 'kept draft'});
    });

    test('outbox entry wrong types drop alone, never throw', () {
      for (final raw in [
        {'clientId': 'a', 'room': 'g', 'envelope': enc('x'), 'attempts': '1'},
        {'clientId': 'a', 'room': 'g', 'envelope': enc('x'), 'revision': '1'},
        {'clientId': 'a', 'room': 'g', 'envelope': enc('x'), 'reply': 42},
        {'clientId': 'a', 'room': 'g', 'envelope': enc('x'), 'createdAt': 42},
        {
          'clientId': 'a',
          'room': 'g',
          'envelope': enc('x'),
          'createdAt': '2026-13-40T25:61:61Z',
        },
        {'clientId': 'a', 'room': 'g', 'envelope': 'x' * 65537},
        {'clientId': '', 'room': 'g', 'envelope': enc('x')},
        {'clientId': 'a', 'room': 'g', 'envelope': enc('x'), 'state': sentinel},
        {
          'clientId': 'a',
          'room': 'g',
          'envelope': enc('x'),
          'lastErrorCode': sentinel,
        },
      ]) {
        expect(OutboxEntry.fromJson(raw), isNull, reason: '$raw');
      }
    });

    test('backend read failure and v1 migration write failure '
        'fail safe without destroying data', () async {
      final backend = ThrowingBackend();
      final store = AccountLocalStore(backend);
      await backend.write(
        AccountLocalStore.stateKey('me'),
        jsonEncode({
          'version': 1,
          'rooms': [
            {'room': 'g1', 'kind': 'group', 'members': <String>[]},
          ],
          'cursors': {'g1': 7},
          'drafts': {'g1': 'old draft'},
        }),
      );
      backend.failWrites = true;
      final migrated = await store.load('me');
      expect(migrated.migrated, isTrue);
      expect(migrated.state.drafts['g1'], 'old draft');
      // Valid v1 document was not quarantined/destroyed.
      expect(
        await backend.read(AccountLocalStore.stateKey('me')),
        contains('old draft'),
      );
      backend.failWrites = false;
      backend.failReads = true;
      final failed = await store.load('me');
      expect(failed.recoveredFromCorruption, isTrue);
      expect(failed.state.drafts, isEmpty);
    });

    test('connected restore: hidden stub survives, corrupt event '
        'cannot crash projection', () async {
      final backend = InMemoryStorageBackend();
      final local = AccountLocalStore(backend);
      await backend.write(
        AccountLocalStore.stateKey('me'),
        jsonEncode({
          'version': 2,
          'rooms': [
            {
              'room': 'g1',
              'kind': 'group',
              'members': ['me', 'nila'],
              'rev': 1,
              'seq': 3,
            },
          ],
          'drafts': {'g1': 'kept draft'},
          'events': {
            'g1': [
              {
                'id': 'e1',
                'room': 'g1',
                'seq': 1,
                'kind': 'message',
                'sender': 'nila',
                'envelope': enc('hello'),
              },
              {'room': 'g1', 'seq': 2, 'rev': 1, 'kind': 'hidden'},
              {
                'id': 'e3',
                'room': 'g1',
                'seq': 3,
                'kind': 'message',
                'sender': 42,
                'envelope': enc(sentinel),
              },
            ],
          },
        }),
      );
      final c = MultiRoomController(
        rpc: (op, data) async => throw const ConnectedFailure('offline'),
        accountId: 'me',
        localStore: local,
        clock: fixedNow,
      );
      addTearDown(c.dispose);
      await c.restoreLocal();
      expect(c.storageRecoveredFromCorruption, isTrue);
      expect(c.draftFor('g1'), 'kept draft');
      final messages = c.messagesFor('g1');
      expect(messages.map((m) => m.text), contains('hello'));
      expect(messages.any((m) => m.redacted), isTrue);
      expect(
        messages.map((m) => m.text ?? '').join(),
        isNot(contains(sentinel)),
      );
    });
  });

  group('MA68 auth session restore', () {
    Map<String, dynamic> session({
      bool current = true,
      String expires = '2026-12-23T10:00:00Z',
      String id = 'sess-1',
    }) => {
      'id': id,
      'deviceId': 'dev-1',
      'createdAt': '2026-12-22T10:00:00Z',
      'accessUntil': '2026-12-22T10:10:00Z',
      'expiresAt': expires,
      'current': current,
    };

    test('corrupt stored token cleared, backend never called', () async {
      var calls = 0;
      var cleared = false;
      final c = AuthSessionController(
        repository: BackendAuthRepository(
          AddaRpcGateway((op, data) async {
            calls++;
            return [session()];
          }, sleep: (_) async {}),
        ),
        credentials: InMemoryCredentialProvider('$sentinel ${'x' * 9000}'),
        now: () => DateTime.utc(2026, 12, 22, 10, 5),
        onSensitiveStateCleared: () => cleared = true,
      );
      addTearDown(c.dispose);
      await c.restore();
      expect(c.phase, AuthSessionPhase.authRequired);
      expect(c.isVerified, isFalse);
      expect(calls, 0);
      expect(cleared, isTrue);
      expect(await c.credentials.accessToken(), isNull);
    });

    test('duplicate current / far-future expiry never verify', () async {
      for (final payload in [
        [session(), session(id: 'sess-2')],
        [session(expires: '9999-12-31T23:59:59Z')],
        [session()..['current'] = sentinel],
      ]) {
        final c = AuthSessionController(
          repository: BackendAuthRepository(
            AddaRpcGateway((op, data) async => payload, sleep: (_) async {}),
          ),
          credentials: InMemoryCredentialProvider('tok'),
          now: () => DateTime.utc(2026, 12, 22, 10, 5),
        );
        addTearDown(c.dispose);
        await c.restore();
        expect(c.isVerified, isFalse, reason: '$payload');
        expect(c.sessions, isEmpty);
      }
    });
  });

  group('MA68 appearance prefs', () {
    test('wrong types / sentinel values default and are cleared', () async {
      SharedPreferencesAsyncPlatform.instance =
          InMemorySharedPreferencesAsync.withData({
            OrbitPrefs.onboardedKey: sentinel,
            OrbitPrefs.themeKey: 42,
            OrbitPrefs.textScaleKey: double.infinity,
            OrbitPrefs.reducedMotionKey: sentinel,
            OrbitPrefs.languageKey: '$sentinel${'x' * 500}',
            OrbitPrefs.notificationsKey: sentinel,
            OrbitPrefs.accentKey: sentinel,
          });
      final prefs = AppearancePrefs()
        ..themeMode = ThemeMode.light
        ..textScale = 1.2
        ..language = 'বাংলা';
      addTearDown(prefs.dispose);
      await prefs.load(); // must not throw or partially apply
      expect(prefs.themeMode, ThemeMode.dark);
      expect(prefs.textScale, 1);
      expect(prefs.reducedMotion, isNull);
      expect(prefs.language, 'English');
      expect(prefs.notifications, isTrue);
      expect(await OrbitPrefs.onboarded(), isFalse);
      final keys = await SharedPreferencesAsync().getKeys();
      expect(keys, isEmpty); // corrupt residue cleared
    });
  });

  group('MA68 diagnostics bounds', () {
    test('negative capacity, corrupt counts, oversized snapshot', () {
      final log = DiagnosticsLog(capacity: -5, now: fixedNow);
      log.record(DiagnosticCategory.error, 'rate_limited', count: -1);
      log.record(DiagnosticCategory.error, 'rate_limited', count: 1 << 62);
      expect(log.events.length, lessThanOrEqualTo(1000));
      final snapshot = DiagnosticsSnapshot(
        appVersion: '0.1.0+1',
        generatedAt: fixedNow(),
        connectionState: 'offline',
        environment: 'lab',
        counts: {'$sentinel secret': 1 << 62, 'rooms': -3},
        events: [
          for (var i = 0; i < 500; i++)
            DiagnosticEvent(
              at: fixedNow(),
              category: DiagnosticCategory.error,
              code: 'rate_limited',
              count: -1,
            ),
        ],
        lastSyncAgeSeconds: -1,
      );
      final json = snapshot.toJson();
      expect((json['events'] as List).length, 200);
      expect(json.containsKey('lastSyncAgeSeconds'), isFalse);
      expect(snapshot.exportText(), isNot(contains(sentinel)));
      expect(redactText('${'a' * 300000}$sentinel'), isNot(contains(sentinel)));
    });
  });

  group('MA68 MLS state custody', () {
    test('corrupt wrapped blob cleared, reads as no state', () async {
      final backend = InMemoryStorageBackend();
      final store = KeystoreMlsStateStore(backend);
      final key = KeystoreMlsStateStore.blobKey('me', 'g1');
      for (final corrupt in ['', '$sentinel\u0001', 'x' * 262145]) {
        await backend.write(key, corrupt);
        expect(await store.load('me', 'g1'), isNull);
        expect(await backend.read(key), isNull);
      }
      final fake = FakeMlsStateStore();
      await expectLater(
        fake.save('me', 'g1', 'x' * 262145),
        throwsA(isA<MlsUnavailable>()),
      );
      expect(await fake.load('me', 'g1'), isNull);
    });

    test('welcome with non-blob sentinel fails closed', () async {
      final coordinator = MlsCoordinator(
        engine: FakeMlsEngine(),
        stateStore: FakeMlsStateStore(),
        rpc: (op, data) async => [
          {
            'id': 'w1',
            'room': 'g1',
            'epoch': 1,
            'welcome': '$sentinel not-a-blob!',
          },
        ],
        accountId: 'me',
        deviceId: 'dev-1',
        credentialThumbprint: 'a' * 43,
        gate: MlsFeatureGate.lab,
      );
      await expectLater(
        coordinator.claimWelcomes(),
        throwsA(isA<MlsUnavailable>()),
      );
      expect(coordinator.groupState('g1'), isNull);
    });
  });

  group('MA68 scheduled jobs / chat prefs', () {
    test('malformed entries throw instead of coercing', () {
      for (final raw in [
        {
          'id': {'x': sentinel},
          'room': 'r1',
          'sendAt': '2027-01-01T00:00:00Z',
        },
        {'id': 'j1', 'room': 'r1', 'sendAt': '2026-13-40T25:61:61Z'},
        {
          'id': 'j1',
          'room': 'r1',
          'sendAt': '2027-01-01T00:00:00Z',
          'status': sentinel * 20,
        },
        {'id': 'j1', 'room': 'r1', 'sendAt': 42},
      ]) {
        expect(
          () => ScheduledJob.fromJson(raw),
          throwsFormatException,
          reason: '$raw',
        );
      }
      for (final raw in [
        {'room': 'r1', 'muteUntil': '2026-13-40T25:61:61Z'},
        {'room': 'r1', 'version': sentinel},
        {'room': 'r1', 'pinned': sentinel},
        {'room': sentinel * 20},
      ]) {
        expect(
          () => ChatPref.fromJson(raw),
          throwsFormatException,
          reason: '$raw',
        );
      }
    });
  });

  group('MA68 spaces reminders / quiet hours', () {
    SpacesController controller(
      InMemoryStorageBackend backend,
      FakeReminderScheduler scheduler,
    ) {
      final c = SpacesController(
        me: 'me',
        names: const {'me': 'Me', 'nila': 'Nila'},
        backend: backend,
        scheduler: scheduler,
        clock: fixedNow,
      );
      addTearDown(c.dispose);
      return c;
    }

    test('corrupt tail/past/duplicate dropped, valid kept, '
        'disk cleaned, quiet defaults', () async {
      final backend = InMemoryStorageBackend();
      await backend.write('adda.ma06.quietHours', '["$sentinel"]');
      await backend.write(
        'adda.ma06.reminders',
        jsonEncode([
          {
            'id': 'reminder-m1',
            'meetupId': 'm1',
            'fireAt': '2026-12-27T12:00:00Z',
            'offset': 60,
          },
          {
            'id': 'reminder-$sentinel',
            'meetupId': 'm2',
            'fireAt': '2026-13-40T25:61:61Z',
            'offset': 60,
          },
          {
            'id': 'reminder-past',
            'meetupId': 'm3',
            'fireAt': '2026-12-25T12:00:00Z',
            'offset': 60,
          },
          {
            'id': 'reminder-m1',
            'meetupId': 'm1',
            'fireAt': '2026-12-28T12:00:00Z',
            'offset': 60,
          },
          'not-a-map-$sentinel',
        ]),
      );
      final scheduler = FakeReminderScheduler();
      final c = controller(backend, scheduler);
      c.quietHours = QuietHours(enabled: true, startMinute: 60);
      expect(await c.restoreReminders(), 1);
      expect(scheduler.scheduled.keys, ['reminder-m1']);
      expect(c.reminderRegistry.keys, ['reminder-m1']);
      expect(c.quietHours.enabled, isFalse); // defaults, not prior
      expect(c.quietHours.startMinute, 22 * 60);
      final persisted = (await backend.keys())
          .map((k) async => await backend.read(k))
          .toList();
      final values = await Future.wait(persisted);
      expect(values.join(), isNot(contains(sentinel)));
    });

    test('wholly corrupt registry cancels prior, clears residue', () async {
      final backend = InMemoryStorageBackend();
      final scheduler = FakeReminderScheduler();
      final c = controller(backend, scheduler);
      final existing = ScheduledReminder(
        id: 'reminder-old',
        meetupId: 'm0',
        fireAtUtc: fixedNow().add(const Duration(days: 1)),
        offsetMinutes: 60,
      );
      c.reminderRegistry[existing.id] = existing;
      await scheduler.schedule(existing);
      await backend.write('adda.ma06.reminders', '{"truncated":"$sentinel"');
      await backend.write(
        'adda.ma06.quietHours',
        jsonEncode({
          'enabled': true,
          'start': sentinel,
          'days': [9],
        }),
      );
      expect(await c.restoreReminders(), 0);
      expect(c.reminderRegistry, isEmpty);
      expect(scheduler.scheduled, isEmpty);
      expect(c.quietHours.enabled, isFalse);
      expect(await backend.read('adda.ma06.reminders'), '[]');
      expect(
        await backend.read('adda.ma06.quietHours'),
        isNot(contains(sentinel)),
      );
    });
  });

  group('MA68 attachment queue restore', () {
    AttachmentTransfer valid(String id) => AttachmentTransfer(
      clientId: id,
      room: 'g1',
      direction: TransferDirection.upload,
      manifest: const AttachmentManifest(
        kind: AttachmentKind.photo,
        name: 'sample.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 1000,
        width: 800,
        height: 600,
      ),
      createdAt: DateTime.utc(2026, 12, 26),
    );

    test('corrupt/duplicate entries dropped, cleaned rewrite', () async {
      final backend = InMemoryStorageBackend();
      final q = AttachmentQueue(accountId: 'me', backend: backend);
      addTearDown(q.dispose);
      q.enqueue(valid('a1'));
      await Future<void>.delayed(Duration.zero);
      final key = (await backend.keys()).single;
      final raw = jsonDecode((await backend.read(key))!) as List;
      raw.addAll([
        {
          'clientId': 'bad',
          'room': 'g1',
          'direction': sentinel,
          'manifest': {
            'kind': 'photo',
            'name': '$sentinel.jpg',
            'mime': 'image/gif',
            'size': 10.5,
          },
          'progress': 999,
          'attempts': -1,
          'createdAt': '2026-13-40T25:61:61Z',
        },
        (raw.first as Map).cast<String, dynamic>(), // duplicate a1
      ]);
      await backend.write(key, jsonEncode(raw));
      final q2 = AttachmentQueue(accountId: 'me', backend: backend);
      addTearDown(q2.dispose);
      expect(await q2.restore(), isTrue);
      expect(q2.entries.map((e) => e.clientId), ['a1']);
      expect(await backend.read(key), isNot(contains(sentinel)));
    });

    test('wholly corrupt payload clears entries and key', () async {
      final backend = InMemoryStorageBackend();
      final q = AttachmentQueue(accountId: 'me', backend: backend);
      addTearDown(q.dispose);
      q.enqueue(valid('a1'));
      await Future<void>.delayed(Duration.zero);
      final key = (await backend.keys()).single;
      await backend.write(key, '{"truncated":"$sentinel"');
      expect(await q.restore(), isFalse);
      expect(q.entries, isEmpty);
      expect(await backend.read(key), isNull);
    });
  });

  group('MA68 secure cache / vault / cleanup', () {
    test('overflow-expiry and extra-field cache entries cleared', () async {
      final backend = InMemoryStorageBackend();
      final cache = ExpiringCache(backend, now: fixedNow);
      await cache.put('me', 'thumb', 'ok', const Duration(hours: 1));
      expect(await cache.get('me', 'thumb'), 'ok');
      final key = (await backend.keys()).single;
      for (final corrupt in [
        jsonEncode({'expiresAt': '2026-13-40T25:61:61Z', 'value': sentinel}),
        jsonEncode({'expiresAt': '9999-12-31T23:59:59Z', 'value': sentinel}),
        jsonEncode({
          'expiresAt': '2027-01-01T00:00:00Z',
          'value': sentinel,
          'extra': sentinel,
        }),
        '{"truncated":"$sentinel"',
      ]) {
        await backend.write(key, corrupt);
        expect(await cache.get('me', 'thumb'), isNull);
        expect(await backend.read(key), isNull);
      }
    });

    test('corrupt vault blob cleared; cleanup attempts every step', () async {
      final backend = InMemoryStorageBackend();
      final vault = KeystoreWrappedSecretVault(backend);
      final key = KeystoreWrappedSecretVault.blobKey('me');
      await backend.write(key, '$sentinel\u0001');
      expect(await vault.readRefreshToken('me'), isNull);
      expect(await backend.read(key), isNull);

      final local = AccountLocalStore(backend);
      await local.save('me', const PersistedAccountState());
      var draftsCleared = false;
      final cleanup = SecureCleanup(
        vault: _ThrowingVault(),
        localStore: local,
        clearDrafts: (_) async => draftsCleared = true,
      );
      await expectLater(cleanup.wipeAccount('me'), throwsStateError);
      expect(draftsCleared, isTrue);
      expect(await backend.read(AccountLocalStore.stateKey('me')), isNull);
    });
  });

  group('MA68 nav restore / USB snapshot', () {
    test('extreme epoch fails safe, valid snapshot restores', () {
      for (final at in [9223372036854775807, -9223372036854775808]) {
        expect(
          NavRestore.decode(
            {'account': 'me', 'tab': 1, 'room': 'g1', 'at': at},
            accountId: 'me',
            now: fixedNow(),
            roomExists: (_) => true,
          ),
          isNull,
        );
      }
      final ok = NavRestore.decode(
        {
          'account': 'me',
          'tab': 1,
          'room': 'g1',
          'at': fixedNow().millisecondsSinceEpoch,
        },
        accountId: 'me',
        now: fixedNow(),
        roomExists: (_) => true,
      );
      expect(ok?.roomId, 'g1');
    });

    test('usb queue snapshot validation', () {
      expect(usbQueueSnapshotUsable(null, 'sess'), isTrue);
      expect(
        usbQueueSnapshotUsable(
          jsonEncode({'version': 1, 'session': 'sess', 'queue': []}),
          'sess',
        ),
        isTrue,
      );
      for (final corrupt in [
        '{"version":1,"session":"sess","queue":[',
        jsonEncode({'version': 2, 'session': 'sess', 'queue': []}),
        jsonEncode({'version': 1, 'session': sentinel, 'queue': []}),
        jsonEncode({'version': 1, 'session': 'sess', 'queue': sentinel}),
        'x' * (1024 * 1024 + 1),
      ]) {
        expect(usbQueueSnapshotUsable(corrupt, 'sess'), isFalse);
      }
    });
  });
}

class _ThrowingVault implements SecretVault {
  @override
  bool get isKeystoreBacked => false;
  @override
  String get label => 'throwing fake';
  @override
  Future<void> storeRefreshToken(String accountId, String token) async {}
  @override
  Future<String?> readRefreshToken(String accountId) async => null;
  @override
  Future<void> clearAccount(String accountId) async =>
      throw StateError('vault unavailable');
  @override
  Future<void> clearAll() async => throw StateError('vault unavailable');
}
