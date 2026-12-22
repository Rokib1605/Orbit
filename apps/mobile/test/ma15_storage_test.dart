import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/secure_storage.dart';
import 'package:orbit/m04/storage.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('MA15 secret vault', () {
    test('fake vault is labelled not secure and account-isolated', () async {
      final vault = FakeSecretVault();
      expect(vault.isKeystoreBacked, isFalse);
      expect(vault.label, contains('not secure'));
      await vault.storeRefreshToken('rahim', 'refresh-1');
      await vault.storeRefreshToken('karim', 'refresh-2');
      expect(await vault.readRefreshToken('rahim'), 'refresh-1');
      await vault.clearAccount('rahim');
      expect(await vault.readRefreshToken('rahim'), isNull);
      expect(await vault.readRefreshToken('karim'), 'refresh-2');
    });

    test('keystore vault without native side throws, stores nothing', () async {
      final blobs = InMemoryStorageBackend();
      final vault = KeystoreWrappedSecretVault(blobs);
      await expectLater(
        vault.storeRefreshToken('rahim', 'refresh-secret'),
        throwsA(isA<SecretVaultUnavailable>()),
      );
      expect(await blobs.keys(), isEmpty);
    });

    test(
      'keystore vault stores only wrapped blob, unwraps via native',
      () async {
        final blobs = InMemoryStorageBackend();
        const channel = MethodChannel('adda/secure_vault');
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(channel, (call) async {
              return switch (call.method) {
                'wrap' => 'wrapped:${(call.arguments as Map)['alias']}',
                'unwrap' => 'refresh-secret',
                'deleteKey' => null,
                _ => null,
              };
            });
        addTearDown(
          () => TestDefaultBinaryMessengerBinding
              .instance
              .defaultBinaryMessenger
              .setMockMethodCallHandler(channel, null),
        );
        final vault = KeystoreWrappedSecretVault(blobs);
        await vault.storeRefreshToken('rahim', 'refresh-secret');
        final stored = await blobs.read(
          KeystoreWrappedSecretVault.blobKey('rahim'),
        );
        expect(stored, isNotNull);
        expect(stored, isNot(contains('refresh-secret')));
        expect(await vault.readRefreshToken('rahim'), 'refresh-secret');
        await vault.clearAccount('rahim');
        expect(
          await blobs.read(KeystoreWrappedSecretVault.blobKey('rahim')),
          isNull,
        );
      },
    );

    test('key invalidation surfaces, never plaintext fallback', () async {
      final blobs = InMemoryStorageBackend();
      await blobs.write(KeystoreWrappedSecretVault.blobKey('rahim'), 'wrapped');
      const channel = MethodChannel('adda/secure_vault');
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
          .setMockMethodCallHandler(channel, (call) async {
            throw PlatformException(code: 'key_invalidated');
          });
      addTearDown(
        () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
            .setMockMethodCallHandler(channel, null),
      );
      final vault = KeystoreWrappedSecretVault(blobs);
      await expectLater(
        vault.readRefreshToken('rahim'),
        throwsA(isA<SecureKeyInvalidated>()),
      );
    });

    test(
      'vault credential provider: access memory-only, clear wipes',
      () async {
        final vault = FakeSecretVault();
        final provider = VaultCredentialProvider(vault, accountId: 'rahim');
        provider.setAccessToken('access-1');
        await provider.storeRefreshToken('refresh-1');
        expect(await provider.accessToken(), 'access-1');
        await provider.clear();
        expect(await provider.accessToken(), isNull);
        expect(await vault.readRefreshToken('rahim'), isNull);
      },
    );
  });

  group('MA15 ordinary-storage guard', () {
    test('secret-shaped writes refused, synthetic state allowed', () async {
      final backend = SecretGuardBackend(InMemoryStorageBackend());
      await expectLater(
        backend.write('adda.refreshToken', 'x'),
        throwsStateError,
      );
      await expectLater(
        backend.write('state', '{"refreshToken":"x"}'),
        throwsStateError,
      );
      await expectLater(
        backend.write('state', '{"password":"x"}'),
        throwsStateError,
      );
      await backend.write('adda.ma04.state', '{"rooms":[]}');
      expect(await backend.read('adda.ma04.state'), '{"rooms":[]}');
    });
  });

  group('MA15 cache expiry + cleanup', () {
    test('cache expires, prunes, account isolation', () async {
      var now = DateTime(2026, 12, 22, 12);
      final cache = ExpiringCache(InMemoryStorageBackend(), now: () => now);
      await cache.put('rahim', 'thumb', 'a', const Duration(hours: 1));
      await cache.put('karim', 'thumb', 'b', const Duration(hours: 1));
      expect(await cache.get('rahim', 'thumb'), 'a');
      now = now.add(const Duration(hours: 2));
      expect(await cache.get('rahim', 'thumb'), isNull);
      expect(await cache.prune('karim'), 1);
    });

    test('logout wipe clears one account only; device wipe all', () async {
      final backend = InMemoryStorageBackend();
      final store = AccountLocalStore(backend);
      final vault = FakeSecretVault();
      final cache = ExpiringCache(backend);
      final draftsCleared = <String>[];
      final cleanup = SecureCleanup(
        vault: vault,
        localStore: store,
        cache: cache,
        clearDrafts: (id) async => draftsCleared.add(id),
      );
      for (final id in ['rahim', 'karim']) {
        await vault.storeRefreshToken(id, 'refresh-$id');
        await store.save(id, const PersistedAccountState());
        await cache.put(id, 'thumb', 'x', const Duration(days: 1));
      }
      await cleanup.wipeAccount('rahim');
      expect(await vault.readRefreshToken('rahim'), isNull);
      expect(await backend.read(AccountLocalStore.stateKey('rahim')), isNull);
      expect(await cache.get('rahim', 'thumb'), isNull);
      expect(await vault.readRefreshToken('karim'), 'refresh-karim');
      expect(
        await backend.read(AccountLocalStore.stateKey('karim')),
        isNotNull,
      );
      await cleanup.wipeDevice(['karim']);
      expect(await vault.readRefreshToken('karim'), isNull);
      expect(draftsCleared, ['rahim', 'karim']);
    });
  });

  group('MA15 app lock', () {
    test('off by default; background timeout locks; unlock via gate', () async {
      var now = DateTime(2026, 12, 22, 12);
      final gate = FakeBiometricGate();
      final lock = AppLockController(gate: gate, now: () => now);
      lock.onBackground();
      now = now.add(const Duration(hours: 1));
      expect(lock.onForeground(), isFalse); // disabled

      lock.enabled = true;
      lock.timeout = const Duration(minutes: 1);
      lock.onBackground();
      now = now.add(const Duration(seconds: 30));
      expect(lock.onForeground(), isFalse); // within timeout
      lock.onBackground();
      now = now.add(const Duration(minutes: 2));
      expect(lock.onForeground(), isTrue);
      expect(lock.locked, isTrue);
      gate.nextResult = false;
      expect(await lock.unlock(), isFalse);
      expect(lock.locked, isTrue);
      expect(lock.failedAttempts, 1);
      gate.nextResult = true;
      expect(await lock.unlock(), isTrue);
      expect(lock.locked, isFalse);
    });

    test('platform biometric gate never fakes unlock', () async {
      const gate = PlatformChannelBiometricGate();
      expect(await gate.availability(), BiometricAvailability.unavailable);
      expect(await gate.authenticate('Unlock Adda'), isFalse);
    });

    testWidgets('lock screen shows no content, honest copy', (tester) async {
      final lock = AppLockController(gate: FakeBiometricGate(), enabled: true)
        ..lockNow();
      await tester.pumpWidget(
        MaterialApp(home: AppLockScreen(controller: lock)),
      );
      expect(find.text('Adda is locked'), findsOneWidget);
      expect(find.textContaining('does not encrypt'), findsOneWidget);
      await tester.tap(find.text('Unlock'));
      await tester.pump();
      expect(lock.locked, isFalse);
    });
  });

  test('security summary states boundaries without perfect promise', () {
    final text = storageSecuritySummary.join(' ');
    expect(text, contains('Keystore-wrapped'));
    expect(text, contains('not encrypted at rest'));
    expect(text, contains('compromised'));
    expect(text.toLowerCase(), isNot(contains('fully secure')));
  });
}
