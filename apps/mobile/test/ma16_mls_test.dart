import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/mls.dart';
import 'package:orbit/m04/storage.dart' show InMemoryStorageBackend;

const thumbprint = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ'; // 43 chars

class FakeMlsServer {
  int stock = 0;
  int epoch = 0;
  bool suspended = false;
  final List<Map<String, dynamic>> commits = [];
  final List<Map<String, dynamic>> welcomes = [];
  final List<String> ops = [];

  Future<dynamic> call(String op, Map<String, dynamic> data) async {
    ops.add(op);
    switch (op) {
      case 'mls_key_package_status':
        return {'stock': stock, 'replenish': stock < 5};
      case 'mls_key_package_register':
        expect(data['ciphersuite'], mlsCiphersuiteMti);
        expect(data['credentialThumbprint'], thumbprint);
        stock++;
        return {'id': 'kp$stock', 'stock': stock, 'replenish': stock < 5};
      case 'mls_key_package_claim':
        return {
          'id': 'kp-claim',
          'package': 'c3ludGhldGljLWtw',
          'lastResort': false,
        };
      case 'mls_group_create':
        epoch = 0;
        return {
          'room': data['room'],
          'epoch': 0,
          'rosterHash': 'h0',
          'suspended': false,
        };
      case 'mls_state':
        return {
          'room': data['room'],
          'epoch': epoch,
          'rosterHash': 'h$epoch',
          'suspended': suspended,
          'members': [
            {'accountId': 'a1', 'deviceId': 'd1'},
          ],
          'pendingRekeys': suspended ? 1 : 0,
        };
      case 'mls_commit':
        epoch = (data['epoch'] as int) + 1;
        return {
          'room': data['room'],
          'epoch': epoch,
          'rosterHash': 'h$epoch',
          'suspended': suspended,
        };
      case 'mls_welcome_queue':
        welcomes.add(data);
        return {'queued': true};
      case 'mls_welcome_claim':
        final out = List.of(welcomes);
        welcomes.clear();
        return [
          for (final (i, w) in out.indexed)
            {
              'id': 'welcome-$i-${w['room']}',
              'room': w['room'],
              'epoch': w['epoch'],
              'welcome': w['welcome'],
            },
        ];
      case 'mls_commit_fetch':
        final after = data['afterEpoch'] as int;
        return {
          'commits': [
            for (final c in commits)
              if ((c['epochFrom'] as int) > after) c,
          ],
          'next': after,
        };
      default:
        throw StateError('unexpected op $op');
    }
  }
}

MlsCoordinator coordinator(
  FakeMlsServer server, {
  MlsFeatureGate gate = MlsFeatureGate.lab,
  MlsEngine? engine,
  void Function(String)? onSyncNeeded,
}) => MlsCoordinator(
  engine: engine ?? FakeMlsEngine(),
  stateStore: FakeMlsStateStore(),
  rpc: server.call,
  accountId: 'a1',
  deviceId: 'd1',
  credentialThumbprint: thumbprint,
  gate: gate,
  onSyncNeeded: onSyncNeeded,
);

void main() {
  test('gate off by default: everything fails closed', () async {
    final c = coordinator(FakeMlsServer(), gate: MlsFeatureGate.off);
    expect(c.indicatorFor('r1'), EncryptionIndicator.notEstablished);
    await expectLater(c.replenishKeyPackages(), throwsA(isA<MlsUnavailable>()));
    await expectLater(c.createGroup('r1'), throwsA(isA<MlsUnavailable>()));
  });

  test('unavailable engine never fabricates crypto', () async {
    const engine = UnavailableMlsEngine();
    expect(engine.isReviewed, isFalse);
    await expectLater(
      engine.createKeyPackage(),
      throwsA(isA<MlsUnavailable>()),
    );
    await expectLater(engine.encrypt('r', 'x'), throwsA(isA<MlsUnavailable>()));
  });

  test('fake engine is labelled synthetic, not reviewed', () {
    final engine = FakeMlsEngine();
    expect(engine.isReviewed, isFalse);
    expect(engine.label, contains('not encryption'));
    expect(engine.ciphersuite, 0x0001);
  });

  test('key-package lifecycle keeps >=5 stocked with thumbprint', () async {
    final server = FakeMlsServer();
    final c = coordinator(server);
    await c.ensureCredential();
    expect(await c.replenishKeyPackages(), 5);
    expect(server.ops.where((o) => o == 'mls_key_package_register').length, 5);
    // Already stocked: no more registrations.
    expect(await c.replenishKeyPackages(), 5);
    expect(server.ops.where((o) => o == 'mls_key_package_register').length, 5);
  });

  test(
    'group create, add member commit + welcome queue, epoch advances',
    () async {
      final server = FakeMlsServer();
      final c = coordinator(server);
      final created = await c.createGroup('r1');
      expect(created.epoch, 0);
      final next = await c.addMembers('r1', [
        (accountId: 'a2', deviceId: 'd2'),
      ]);
      expect(next.epoch, 1);
      expect(next.memberDeviceIds, contains('d2'));
      expect(server.welcomes.single['deviceId'], 'd2');
      expect(server.welcomes.single['epoch'], 1);
    },
  );

  test('remove member commit advances epoch and roster', () async {
    final server = FakeMlsServer();
    final c = coordinator(server);
    await c.createGroup('r1');
    await c.addMembers('r1', [(accountId: 'a2', deviceId: 'd2')]);
    final next = await c.removeMembers('r1', ['d2']);
    expect(next.epoch, 2);
    expect(next.memberDeviceIds, isNot(contains('d2')));
  });

  test('send fails closed while suspended or epoch mismatch', () async {
    final server = FakeMlsServer();
    final c = coordinator(server);
    await c.createGroup('r1');
    expect(() => c.assertSendAllowed('r1', 1), throwsA(isA<MlsUnavailable>()));
    server.suspended = true;
    await c.refreshState('r1');
    expect(() => c.assertSendAllowed('r1', 0), throwsA(isA<MlsUnavailable>()));
    await expectLater(
      c.encryptMessage('r1', 'hello'),
      throwsA(isA<MlsUnavailable>()),
    );
  });

  test(
    'synthetic lab encrypt/decrypt round-trip, indicator synthetic',
    () async {
      final server = FakeMlsServer();
      final c = coordinator(server);
      await c.createGroup('r1');
      expect(c.indicatorFor('r1'), EncryptionIndicator.syntheticOnly);
      final envelope = await c.encryptMessage('r1', 'আসসালামু আলাইকুম');
      expect(envelope, isNot(contains('আসসালামু')));
      expect(
        await c.decryptMessage('r1', 'm1', envelope, epoch: 0),
        'আসসালামু আলাইকুম',
      );
    },
  );

  test('duplicate/replay message rejected', () async {
    final server = FakeMlsServer();
    final c = coordinator(server);
    await c.createGroup('r1');
    final envelope = await c.encryptMessage('r1', 'hi');
    await c.decryptMessage('r1', 'm1', envelope, epoch: 0);
    await expectLater(
      c.decryptMessage('r1', 'm1', envelope, epoch: 0),
      throwsA(
        isA<MlsDecryptFailure>().having(
          (e) => e.diagnosticCode,
          'code',
          'duplicate_or_replay',
        ),
      ),
    );
  });

  test('decrypt failure: limited error, sync triggered, no fallback', () async {
    var syncRoom = '';
    final server = FakeMlsServer();
    final c = coordinator(server, onSyncNeeded: (r) => syncRoom = r);
    await c.createGroup('r1');
    await expectLater(
      c.decryptMessage('r1', 'm9', '!!!not-base64!!!', epoch: 0),
      throwsA(isA<MlsDecryptFailure>()),
    );
    expect(syncRoom, 'r1');
    // Corrupted envelope is never returned as plaintext.
    await expectLater(
      c.decryptMessage('r1', 'm10', 'aGVsbG8', epoch: 0),
      throwsA(isA<MlsDecryptFailure>()),
    );
  });

  test('commit catch-up in order; gap fails closed', () async {
    final server = FakeMlsServer();
    final c = coordinator(server);
    await c.createGroup('r1');
    server.commits.addAll([
      {'id': 'c0', 'epochFrom': 0, 'senderDevice': 'd2', 'commit': 'Y29tbWl0'},
      {'id': 'c1', 'epochFrom': 1, 'senderDevice': 'd2', 'commit': 'Y29tbWl0'},
    ]);
    server.epoch = 2;
    expect(await c.catchUpCommits('r1'), 2);

    final server2 = FakeMlsServer();
    final c2 = coordinator(server2);
    await c2.createGroup('r1');
    server2.commits.add({
      'id': 'c5',
      'epochFrom': 5,
      'senderDevice': 'd2',
      'commit': 'Y29tbWl0',
    });
    await expectLater(c2.catchUpCommits('r1'), throwsA(isA<MlsUnavailable>()));
  });

  test(
    'welcome claim processes once; recovery cannot read prior epoch',
    () async {
      final server = FakeMlsServer();
      final c = coordinator(server);
      await c.createGroup('r1');
      await c.addMembers('r1', [(accountId: 'a2', deviceId: 'd2')]);
      expect(await c.claimWelcomes(), 1);
      expect(await c.claimWelcomes(), 0);
      c.noteJoinedAtEpoch('r1', 1);
      final envelope = await c.encryptMessage('r1', 'new');
      await expectLater(
        c.decryptMessage('r1', 'old1', envelope, epoch: 0),
        throwsA(
          isA<MlsDecryptFailure>().having(
            (e) => e.diagnosticCode,
            'code',
            'prior_epoch_not_available',
          ),
        ),
      );
    },
  );

  test('revocation wipes group, tombstone remains, decrypt refused', () async {
    final server = FakeMlsServer();
    final c = coordinator(server);
    await c.createGroup('r1');
    final envelope = await c.encryptMessage('r1', 'hi');
    await c.handleRevoked('r1');
    expect(c.isTombstoned('r1'), isTrue);
    expect(c.groupState('r1'), isNull);
    await expectLater(
      c.decryptMessage('r1', 'm1', envelope, epoch: 0),
      throwsA(isA<MlsDecryptFailure>()),
    );
  });

  test(
    'keystore state store never stores plaintext without native side',
    () async {
      final blobs = InMemoryStorageBackend();
      final store = KeystoreMlsStateStore(blobs);
      // MA96: was isTrue — dishonest while native side is
      // pending; backed is claimed only after a native
      // wrap/unwrap actually succeeds.
      expect(store.isKeystoreBacked, isFalse);
      await expectLater(
        store.save('a1', 'r1', 'epoch-secret'),
        throwsA(isA<MlsUnavailable>()),
      );
      expect(await blobs.keys(), isEmpty);
    },
  );

  test('trust fingerprint grouping and match', () {
    final fp = MlsCoordinator.trustFingerprint(thumbprint);
    expect(fp.split(' ').first.length, 4);
    expect(MlsCoordinator.fingerprintsMatch(fp, thumbprint), isTrue);
    expect(MlsCoordinator.fingerprintsMatch(fp, 'xxxx'), isFalse);
  });

  testWidgets('badge shows E2EE only when established', (tester) async {
    for (final (indicator, text) in [
      (EncryptionIndicator.established, 'End-to-end encrypted'),
      (EncryptionIndicator.syntheticOnly, 'Synthetic — not encrypted'),
      (EncryptionIndicator.notEstablished, 'Encryption not established'),
    ]) {
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(body: MlsEncryptionBadge(indicator: indicator)),
        ),
      );
      expect(find.text(text), findsOneWidget);
      if (indicator != EncryptionIndicator.established) {
        expect(find.text('End-to-end encrypted'), findsNothing);
        expect(find.byIcon(Icons.lock), findsNothing);
      }
    }
  });
}
