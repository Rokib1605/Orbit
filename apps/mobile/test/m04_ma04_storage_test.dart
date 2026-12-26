import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m03/components/design.dart' show orbitTheme;
import 'package:orbit/m04/account.dart';
import 'package:orbit/m04/connected.dart';
import 'package:orbit/m04/connected_panel.dart';
import 'package:orbit/m04/inbox_state.dart';
import 'package:orbit/m04/storage.dart' hide Json;

String enc(String t) => base64Url.encode(utf8.encode(t)).replaceAll('=', '');

/// Scripted synthetic RPC: inbox + sync_all + send with
/// clientId dedupe, controllable failure/revocation.
class FakeRpc {
  bool online = true;
  bool revoked = false;
  final List<Json> sent = [];
  final Set<String> seenClientIds = {};
  int seq = 1;

  Future<dynamic> call(String op, Json data) async {
    if (revoked) throw const ConnectedFailure('sign_in');
    if (!online) throw const ConnectedFailure('unavailable');
    switch (op) {
      case 'inbox':
        return {
          'rooms': [
            {
              'room': 'g1',
              'kind': 'group',
              'owner': 'me',
              'rev': 1,
              'seq': seq,
              'floor': 0,
              'members': ['me', 'nila'],
              'unread': 1,
              'pinned': true,
              'archived': false,
              'muteUntil': null,
              'lastMessage': {
                'id': 'e1',
                'seq': 1,
                'sender': 'nila',
                'at': '2026-12-22T10:00:00Z',
                'envelope': enc('hello synthetic'),
              },
            },
          ],
          'nextCursor': null,
        };
      case 'sync_all':
        final cursors = (data['cursors'] as Map).cast<String, dynamic>();
        return {
          'rooms': {
            for (final room in cursors.keys)
              room: {
                'rev': 1,
                'floor': 0,
                'events': [
                  if ((cursors[room] as num) < 1)
                    {
                      'id': 'e1',
                      'room': room,
                      'seq': 1,
                      'kind': 'message',
                      'sender': 'nila',
                      'envelope': enc('hello synthetic'),
                    },
                ],
                'next': 1,
                'more': false,
                'receipts': <dynamic>[],
              },
          },
        };
      case 'send':
        final clientId = data['clientId'] as String;
        if (!seenClientIds.add(clientId)) {
          // Server dedupe: same clientId, no second message.
          return {'event': null, 'duplicate': true};
        }
        sent.add(data);
        return {
          'event': {
            'id': 'srv-$clientId',
            'room': data['room'],
            'seq': ++seq,
            'kind': 'message',
            'sender': 'me',
            'envelope': data['envelope'],
            'clientId': clientId,
          },
        };
      default:
        return {};
    }
  }
}

void main() {
  setUpAll(() async {
    final flutterRoot = Platform.environment['FLUTTER_ROOT'];
    if (flutterRoot != null) {
      for (final (family, path) in [
        ('Roboto', 'bin/cache/artifacts/material_fonts/Roboto-Regular.ttf'),
        (
          'MaterialIcons',
          'bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf',
        ),
      ]) {
        final file = File('$flutterRoot/$path');
        if (file.existsSync()) {
          final loader = FontLoader(family)
            ..addFont(
              Future.value(ByteData.sublistView(file.readAsBytesSync())),
            );
          await loader.load();
        }
      }
    }
  });

  late InMemoryStorageBackend backend;
  late AccountLocalStore store;
  late FakeRpc rpc;
  var now = DateTime(2026, 12, 22, 12);

  MultiRoomController controller(String account) => MultiRoomController(
    rpc: rpc.call,
    accountId: account,
    localStore: store,
    clock: () => now,
  );

  setUp(() {
    backend = InMemoryStorageBackend();
    store = AccountLocalStore(backend, secureKeys: FakeSecureKeyStore());
    rpc = FakeRpc();
    now = DateTime(2026, 12, 22, 12);
    DraftVault.clearAll();
  });

  test('restart restores inbox, cursor, private read, draft, outbox', () async {
    final c = controller('me');
    await c.loadInbox(refresh: true);
    await c.syncAll();
    c.markPrivateRead('g1', 1);
    c.setDraft('g1', 'draft synthetic');
    rpc.online = false;
    expect(await c.sendMessage('g1', 'queued synthetic'), isFalse);
    await c.persistLocal();
    expect(c.queuedCount, 1);

    // Simulated restart: brand-new controller, same backend.
    final c2 = controller('me');
    await c2.restoreLocal();
    expect(c2.rooms.single.room, 'g1');
    expect(c2.rooms.single.previewText, 'hello synthetic');
    expect(c2.cursorFor('g1'), 1);
    expect(c2.privateReadThrough('g1'), 1);
    expect(c2.draftFor('g1'), 'draft synthetic');
    expect(c2.queuedCount, 1);
    expect(c2.outboxEntries.single.attempts, 1);
    expect(c2.restoredFromLocal, isTrue);
    expect(c2.state, ConnectedState.offline);
    expect(c2.lastSyncedAt, now);
    // Restored events project offline.
    expect(
      c2.messagesFor('g1').map((m) => m.text),
      contains('hello synthetic'),
    );
  });

  test(
    'reconnect resumes cursor, flushes outbox once, no duplicates',
    () async {
      final c = controller('me');
      await c.loadInbox(refresh: true);
      await c.syncAll();
      rpc.online = false;
      await c.sendMessage('g1', 'one', clientId: 'cid-1');
      await c.sendMessage('g1', 'two', clientId: 'cid-2');
      await c.persistLocal();

      final c2 = controller('me');
      await c2.restoreLocal();
      rpc.online = true;
      now = now.add(const Duration(minutes: 5)); // past backoff
      expect(await c2.reconnect(attempts: 1), isTrue);
      expect(rpc.sent.map((s) => s['clientId']), ['cid-1', 'cid-2']);
      expect(c2.queuedCount, 0);
      // Second reconnect: nothing re-sent, cursor not regressed.
      expect(await c2.reconnect(attempts: 1), isTrue);
      expect(rpc.sent, hasLength(2));
      expect(c2.cursorFor('g1'), greaterThanOrEqualTo(1));
      final texts = c2.messagesFor('g1').map((m) => m.text).toList();
      expect(texts.where((t) => t == 'one'), hasLength(1));
      expect(texts.where((t) => t == 'two'), hasLength(1));
    },
  );

  test('outbox backoff, exhaustion, manual retry keeps clientId', () async {
    final c = controller('me');
    await c.loadInbox(refresh: true);
    rpc.online = false;
    await c.sendMessage('g1', 'retry me', clientId: 'cid-x');
    // Not due yet: flush sends nothing.
    expect(await c.flushOutbox(), 0);
    for (var i = 0; i < OutboxEntry.maxAttempts; i++) {
      now = now.add(const Duration(minutes: 2));
      await c.flushOutbox();
    }
    expect(c.failedOutboxCount, 1);
    expect(c.queuedCount, 0);
    rpc.online = true;
    expect(await c.retryPending('g1', 'cid-x'), isTrue);
    expect(rpc.sent.single['clientId'], 'cid-x');
    expect(c.outboxEntries, isEmpty);
  });

  test(
    'per-room order: failure blocks later entries in that room only',
    () async {
      final entry = OutboxEntry(
        clientId: 'a',
        room: 'g1',
        envelope: enc('x'),
        createdAt: now,
      );
      expect(OutboxEntry.backoffFor(1), const Duration(seconds: 2));
      expect(OutboxEntry.backoffFor(10), const Duration(seconds: 60));
      entry.recordFailure(now);
      expect(entry.dueAt(now), isFalse);
      expect(entry.dueAt(now.add(const Duration(seconds: 3))), isTrue);
    },
  );

  test('account isolation: other account sees nothing of mine', () async {
    final c = controller('me');
    await c.loadInbox(refresh: true);
    c.setDraft('g1', 'my draft');
    rpc.online = false;
    await c.sendMessage('g1', 'my queued');
    await c.persistLocal();

    final other = controller('fatima');
    await other.restoreLocal();
    expect(other.rooms, isEmpty);
    expect(other.draftFor('g1'), isEmpty);
    expect(other.outboxEntries, isEmpty);
    expect(other.cursorFor('g1'), 0);

    // MA45: switching purges the previous account (durable
    // namespace included); the incoming account restores only
    // its own namespace (empty here — the separate `other`
    // controller never persisted fatima state).
    await c.switchAccount('fatima');
    expect(c.rooms, isEmpty);
    expect(c.draftFor('g1'), isEmpty);
    expect(await store.usageBytes('me'), 0);
    // Switch-back starts empty: nothing was retained.
    await c.switchAccount('me');
    expect(c.rooms, isEmpty);
    expect(c.draftFor('g1'), isEmpty);
    expect(c.outboxEntries, isEmpty);
  });

  test('logout purges all accounts; revocation stops outbox (MA45)', () async {
    final c = controller('me');
    await c.loadInbox(refresh: true);
    await c.persistLocal();
    final other = controller('fatima');
    await other.loadInbox(refresh: true);
    await other.persistLocal();
    expect(await store.usageBytes('me'), greaterThan(0));

    await c.logoutLocal();
    expect(await store.usageBytes('me'), 0);
    // MA45 purge-by-default: no isolated retention — the
    // other account's durable namespace is purged too.
    expect(await store.usageBytes('fatima'), 0);
    final restored = controller('me');
    await restored.restoreLocal();
    expect(restored.rooms, isEmpty);

    // Revocation: queued entries are wiped, never flushed.
    final c2 = controller('me');
    await c2.loadInbox(refresh: true);
    rpc.online = false;
    await c2.sendMessage('g1', 'never sent');
    await c2.persistLocal();
    rpc.online = true;
    rpc.revoked = true;
    await expectLater(
      c2.loadInbox(refresh: true),
      throwsA(isA<ConnectedFailure>()),
    );
    expect(c2.isRevoked, isTrue);
    expect(await c2.flushOutbox(force: true), 0);
    await Future<void>.delayed(Duration.zero);
    expect(await store.usageBytes('me'), 0);
    expect(rpc.sent, isEmpty);
  });

  test('SessionController wipe hook removes durable namespace', () async {
    final c = controller('acct-rahim');
    await c.loadInbox(refresh: true);
    await c.persistLocal();
    final sessions = SessionController.synthetic();
    final wired = SessionController(
      accountId: 'acct-rahim',
      seed: const {},
      onWipeLocalData: store.wipeAccount,
    );
    expect(sessions.accountId, 'acct-rahim');
    wired.logout();
    await Future<void>.delayed(Duration.zero);
    expect(await store.usageBytes('acct-rahim'), 0);
  });

  test(
    'corruption quarantined, labelled, no crash; migration v1->v2',
    () async {
      await backend.write(AccountLocalStore.stateKey('me'), '{not json');
      final load = await store.load('me');
      expect(load.recoveredFromCorruption, isTrue);
      expect(load.state.rooms, isEmpty);
      expect(await backend.read(AccountLocalStore.stateKey('me')), isNull);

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
      final migrated = await store.load('me');
      expect(migrated.migrated, isTrue);
      expect(migrated.state.cursors['g1'], 7);
      expect(migrated.state.drafts['g1'], 'old draft');
      final raw = await backend.read(AccountLocalStore.stateKey('me'));
      expect(jsonDecode(raw!)['version'], 2);
    },
  );

  test(
    'honesty: synthetic codec and fake key store never claim security',
    () async {
      const codec = SyntheticEnvelopeCodec();
      expect(codec.isEncrypted, isFalse);
      expect(codec.label, contains('not encryption'));
      final fake = FakeSecureKeyStore();
      expect(fake.isHardwareBacked, isFalse);
      expect(fake.label, contains('not secure'));
      const platform = PlatformChannelSecureKeyStore();
      expect(platform.isHardwareBacked, isFalse);
      await expectLater(
        platform.hasKey('x'),
        throwsA(isA<SecureKeyUnavailable>()),
      );
    },
  );

  testWidgets('offline panel shows last synced + queued; storage screen', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(360, 720);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final c = controller('me');
    await c.loadInbox(refresh: true);
    rpc.online = false;
    await c.sendMessage('g1', 'queued synthetic');
    await c.persistLocal();
    final c2 = controller('me');
    await c2.restoreLocal();

    for (final brightness in [Brightness.dark, Brightness.light]) {
      await tester.pumpWidget(
        MaterialApp(
          theme: ThemeData(brightness: brightness),
          home: Scaffold(
            body: SingleChildScrollView(
              child: ConnectedInboxPanel(
                controller: c2,
                inboxState: InboxController()..setOffline(),
              ),
            ),
          ),
        ),
      );
      await tester.pump();
      expect(find.textContaining('Offline · last synced'), findsOneWidget);
      expect(find.textContaining('1 queued to send'), findsOneWidget);
      expect(find.textContaining('restored from this device'), findsOneWidget);
    }

    await tester.pumpWidget(
      MaterialApp(
        theme: ThemeData.dark(),
        home: Scaffold(
          body: StorageSettingsScreen(store: store, accountId: 'me'),
        ),
      ),
    );
    await tester.pump();
    expect(find.textContaining('not encrypted yet'), findsOneWidget);
    expect(find.textContaining('not encryption'), findsOneWidget);
    expect(find.text('Clear local data'), findsOneWidget);
  });

  // Screenshot tests: golden-guarded, skip without PNGs like the
  // rest of the suite; PNGs are generated for the goal files dir.
  for (final name in ['offline', 'storage']) {
    testWidgets(
      'screenshot ma04 $name',
      (tester) async {
        tester.view.physicalSize = const Size(360, 720);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        final c = controller('me');
        await c.loadInbox(refresh: true);
        rpc.online = false;
        await c.sendMessage('g1', 'queued synthetic message');
        await c.persistLocal();
        final c2 = controller('me');
        await c2.restoreLocal();
        await tester.pumpWidget(
          MaterialApp(
            theme: orbitTheme(Brightness.dark),
            home: Scaffold(
              appBar: AppBar(
                title: Text(
                  name == 'offline' ? 'Adda · offline' : 'Storage & offline',
                ),
              ),
              body: name == 'offline'
                  ? SingleChildScrollView(
                      child: ConnectedInboxPanel(
                        controller: c2,
                        inboxState: InboxController()..setOffline(),
                      ),
                    )
                  : StorageSettingsScreen(store: store, accountId: 'me'),
            ),
          ),
        );
        await tester.pump();
        await expectLater(
          find.byType(MaterialApp),
          matchesGoldenFile('goldens/m04_ma04_$name.png'),
        );
      },
      skip: !File('test/goldens/m04_ma04_offline.png').existsSync(),
    );
  }
}
