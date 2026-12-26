import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/mls.dart';
import 'package:orbit/core/network.dart' show AddaEnvironment;
import 'package:orbit/m04/storage.dart' show InMemoryStorageBackend;

const thumbprint = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQ'; // 43 chars

class _ReviewedEngine extends FakeMlsEngine {
  @override
  bool get isReviewed => true;
}

class _BackedStore extends FakeMlsStateStore {
  @override
  bool get isKeystoreBacked => true;
}

void mockVault(Future<dynamic> Function(MethodCall call) handler) {
  const channel = MethodChannel('adda/secure_vault');
  TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
      .setMockMethodCallHandler(channel, handler);
  addTearDown(
    () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, null),
  );
}

MlsCoordinator coordinator({
  required MlsEngine engine,
  required MlsStateStore store,
  MlsFeatureGate gate = MlsFeatureGate.lab,
}) => MlsCoordinator(
  engine: engine,
  stateStore: store,
  rpc: (op, data) async => switch (op) {
    'mls_group_create' => {
      'room': data['room'],
      'epoch': 0,
      'rosterHash': 'h0',
      'suspended': false,
    },
    _ => throw StateError('unexpected $op'),
  },
  accountId: 'a1',
  deviceId: 'd1',
  credentialThumbprint: thumbprint,
  gate: gate,
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('MA96 blob canonicality', () {
    test('canonical base64url only', () {
      expect(isValidMlsBlob('c3ludGhldGljLWtw'), isTrue);
      expect(isValidMlsBlob('c3ludGhldGljLWtw=='), isFalse); // padding
      expect(isValidMlsBlob('A'), isFalse); // length % 4 == 1
      expect(isValidMlsBlob('AB'), isFalse); // non-canonical trailing bits
      expect(isValidMlsBlob(''), isFalse);
      expect(isValidMlsBlob('has space'), isFalse);
    });
  });

  group('MA96 fake engine bounds', () {
    test('plaintext/envelope/room bounds fail closed', () async {
      final engine = FakeMlsEngine();
      await expectLater(
        engine.encrypt('r1', 'x' * 65537),
        throwsA(isA<MlsUnavailable>()),
      );
      await expectLater(
        engine.encrypt('bad room', 'hi'),
        throwsA(isA<MlsUnavailable>()),
      );
      await expectLater(
        engine.decrypt('r1', 'A' * 131073),
        throwsA(isA<MlsDecryptFailure>()),
      );
      await expectLater(
        engine.decrypt('r1', 'AB'),
        throwsA(isA<MlsDecryptFailure>()),
      );
      final envelope = await engine.encrypt('r1', 'hi');
      expect(await engine.decrypt('r1', envelope), 'hi');
    });

    test('member counts, duplicates and id shapes bounded', () async {
      final engine = FakeMlsEngine();
      await expectLater(
        engine.addMembers('r1', const []),
        throwsA(isA<MlsUnavailable>()),
      );
      await expectLater(
        engine.addMembers('r1', [
          for (var i = 0; i < 1001; i++)
            (accountId: 'a$i', deviceId: 'd$i', keyPackage: 'AAAA'),
        ]),
        throwsA(isA<MlsUnavailable>()),
      );
      await expectLater(
        engine.addMembers('r1', [
          (accountId: 'a1', deviceId: 'd1', keyPackage: 'AAAA'),
          (accountId: 'a2', deviceId: 'd1', keyPackage: 'AAAA'),
        ]),
        throwsA(isA<MlsUnavailable>()),
      );
      await expectLater(
        engine.removeMembers('r1', ['d1', 'd1']),
        throwsA(isA<MlsUnavailable>()),
      );
      await expectLater(
        engine.processWelcome('r1', 'AAAA', -1),
        throwsA(isA<MlsUnavailable>()),
      );
    });

    test('credential thumbprint must be canonical base64url', () async {
      final engine = FakeMlsEngine();
      await engine.ensureCredential(
        accountId: 'a1',
        deviceId: 'd1',
        credentialThumbprint: thumbprint,
      );
      expect(engine.credentialReady, isTrue);
      await expectLater(
        engine.ensureCredential(
          accountId: 'a1',
          deviceId: 'd1',
          credentialThumbprint: 'a' * 43, // non-canonical trailing bits
        ),
        throwsA(isA<MlsUnavailable>()),
      );
    });

    test('fake state store rejects separator/control ids', () async {
      final store = FakeMlsStateStore();
      await expectLater(
        store.save('a\u0000evil', 'r1', 'state'),
        throwsA(isA<MlsUnavailable>()),
      );
      await store.save('a1', 'r1', 'state');
      expect(await store.load('a1', 'r1'), 'state');
      await store.wipeAccount('a1');
      expect(await store.load('a1', 'r1'), isNull);
    });
  });

  group('MA96 keystore state store honesty', () {
    test('not backed until native wrap succeeds; alias encoded', () async {
      final blobs = InMemoryStorageBackend();
      final store = KeystoreMlsStateStore(blobs);
      expect(store.isKeystoreBacked, isFalse);
      expect(store.label, contains('pending'));
      final aliases = <String>[];
      mockVault((call) async {
        aliases.add((call.arguments as Map)['alias'] as String);
        return 'wrapped-state';
      });
      await store.save('rahim@example.test', 'r1', 'epoch-state');
      expect(store.isKeystoreBacked, isTrue);
      expect(aliases.single, isNot(contains('rahim')));
      expect(aliases.single, isNot(contains('@')));
    });

    test('wipeAccount deletes blobs and native key', () async {
      final blobs = InMemoryStorageBackend();
      await blobs.write(KeystoreMlsStateStore.blobKey('a1', 'r1'), 'w1');
      await blobs.write(KeystoreMlsStateStore.blobKey('a1', 'r2'), 'w2');
      await blobs.write(KeystoreMlsStateStore.blobKey('a2', 'r1'), 'keep');
      final deleted = <String>[];
      mockVault((call) async {
        if (call.method == 'deleteKey') {
          deleted.add((call.arguments as Map)['alias'] as String);
        }
        return null;
      });
      await KeystoreMlsStateStore(blobs).wipeAccount('a1');
      expect(await blobs.keys(), {KeystoreMlsStateStore.blobKey('a2', 'r1')});
      expect(deleted, [KeystoreMlsStateStore.keyAlias('a1')]);
    });

    test('platform message never leaks', () async {
      final blobs = InMemoryStorageBackend();
      mockVault((call) async {
        throw PlatformException(code: 'x', message: 'epoch-secret');
      });
      await expectLater(
        KeystoreMlsStateStore(blobs).save('a1', 'r1', 'epoch-state'),
        throwsA(
          isA<MlsUnavailable>().having(
            (e) => e.toString(),
            'text',
            isNot(contains('epoch-secret')),
          ),
        ),
      );
    });
  });

  group('MA96 readiness checklist', () {
    test('fake/unavailable/production can never be ready', () {
      final fake = MlsPrepReadiness.assess(
        engine: FakeMlsEngine(),
        stateStore: FakeMlsStateStore(),
        gate: MlsFeatureGate.lab,
        rosterAuthenticated: true,
      );
      expect(fake.isReady, isFalse);
      expect(
        fake.blockers,
        containsAll([
          MlsReadinessBlocker.reviewedEngineMissing,
          MlsReadinessBlocker.keystoreStateNotProven,
        ]),
      );

      // Even a fake subclass claiming reviewed is blocked.
      final lyingFake = MlsPrepReadiness.assess(
        engine: _ReviewedEngine(),
        stateStore: _BackedStore(),
        gate: MlsFeatureGate.lab,
        rosterAuthenticated: true,
      );
      expect(lyingFake.isReady, isFalse);
      expect(
        lyingFake.blockers,
        contains(MlsReadinessBlocker.reviewedEngineMissing),
      );

      final production = MlsPrepReadiness.assess(
        engine: const UnavailableMlsEngine(),
        stateStore: KeystoreMlsStateStore(InMemoryStorageBackend()),
        gate: const MlsFeatureGate(
          enabled: true,
          labSynthetic: true,
          environment: AddaEnvironment.production,
        ),
        rosterAuthenticated: false,
      );
      expect(production.isReady, isFalse);
      expect(
        production.blockers,
        containsAll([
          MlsReadinessBlocker.reviewedEngineMissing,
          MlsReadinessBlocker.keystoreStateNotProven,
          MlsReadinessBlocker.rosterNotAuthenticated,
          MlsReadinessBlocker.productionEnvironment,
          MlsReadinessBlocker.flagA05OffOrNotLab,
        ]),
      );
      for (final blocker in production.blockers) {
        expect(blocker.labelBn, isNot(blocker.labelEn));
      }
    });

    test('coordinator readiness reflects wiring, gate off blocks', () {
      final c = coordinator(
        engine: FakeMlsEngine(),
        store: FakeMlsStateStore(),
        gate: MlsFeatureGate.off,
      );
      final readiness = c.readiness(rosterAuthenticated: true);
      expect(readiness.isReady, isFalse);
      expect(
        readiness.blockers,
        contains(MlsReadinessBlocker.flagA05OffOrNotLab),
      );
    });
  });

  group('MA96 indicator/send require proven custody', () {
    test('reviewed engine + unbacked store is not established', () async {
      final c = coordinator(
        engine: _ReviewedEngine(),
        store: FakeMlsStateStore(),
      );
      await c.createGroup('r1');
      expect(c.indicatorFor('r1'), EncryptionIndicator.notEstablished);
    });

    test('reviewed engine + backed store can be established', () async {
      final c = coordinator(engine: _ReviewedEngine(), store: _BackedStore());
      await c.createGroup('r1');
      expect(c.indicatorFor('r1'), EncryptionIndicator.established);
    });

    test('fake engine indicator stays synthetic only', () async {
      final c = coordinator(engine: FakeMlsEngine(), store: _BackedStore());
      await c.createGroup('r1');
      expect(c.indicatorFor('r1'), EncryptionIndicator.syntheticOnly);
    });
  });
}
