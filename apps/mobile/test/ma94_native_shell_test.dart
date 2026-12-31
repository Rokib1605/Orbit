import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/secure_storage.dart';
import 'package:orbit/m04/account.dart';
import 'package:orbit/m04/storage.dart';

void mockChannel(
  String name,
  Future<dynamic> Function(MethodCall call) handler,
) {
  final channel = MethodChannel(name);
  TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
      .setMockMethodCallHandler(channel, handler);
  addTearDown(
    () => TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(channel, null),
  );
}

String validSpki() {
  const prefix = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, //
    0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, //
    0x07, 0x03, 0x42, 0x00, 0x04,
  ];
  return base64Url
      .encode([...prefix, ...List.filled(91 - prefix.length, 7)])
      .replaceAll('=', '');
}

String validSignature() {
  final r = List.filled(32, 0x11);
  final s = List.filled(32, 0x22);
  final der = [0x30, 68, 0x02, 32, ...r, 0x02, 32, ...s];
  return base64Url.encode(der).replaceAll('=', '');
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('MA94 vault honesty', () {
    test('not Keystore-backed until native wrap succeeds', () async {
      final blobs = InMemoryStorageBackend();
      final vault = KeystoreWrappedSecretVault(blobs);
      expect(vault.isKeystoreBacked, isFalse);
      expect(vault.label, contains('pending'));

      final aliases = <String>[];
      mockChannel('adda/secure_vault', (call) async {
        aliases.add((call.arguments as Map)['alias'] as String);
        return switch (call.method) {
          'wrap' => 'wrapped-blob',
          'deleteKey' => null,
          _ => null,
        };
      });
      await vault.storeRefreshToken('rahim@example.test', 'refresh-1');
      expect(vault.isKeystoreBacked, isTrue);
      expect(vault.label, isNot(contains('pending')));
      // Alias encodes the account id; raw id never appears.
      expect(aliases.single, isNot(contains('rahim')));
      expect(aliases.single, isNot(contains('@')));
      expect(
        KeystoreWrappedSecretVault.keyAlias('rahim@example.test'),
        aliases.single,
      );
    });

    test('clearAll deletes blobs and native keys per blob', () async {
      final blobs = InMemoryStorageBackend();
      await blobs.write(KeystoreWrappedSecretVault.blobKey('a1'), 'w1');
      await blobs.write(KeystoreWrappedSecretVault.blobKey('a2'), 'w2');
      await blobs.write('unrelated', 'keep');
      final deletedAliases = <String>[];
      mockChannel('adda/secure_vault', (call) async {
        if (call.method == 'deleteKey') {
          deletedAliases.add((call.arguments as Map)['alias'] as String);
        }
        return null;
      });
      await KeystoreWrappedSecretVault(blobs).clearAll();
      expect(await blobs.keys(), {'unrelated'});
      expect(deletedAliases.toSet(), {
        KeystoreWrappedSecretVault.keyAlias('a1'),
        KeystoreWrappedSecretVault.keyAlias('a2'),
      });
    });

    test('platform exception message/code never leak', () async {
      final blobs = InMemoryStorageBackend();
      await blobs.write(KeystoreWrappedSecretVault.blobKey('a1'), 'wrapped');
      mockChannel('adda/secure_vault', (call) async {
        throw PlatformException(
          code: 'bad code refresh-secret-value',
          message: 'refresh-secret-value',
        );
      });
      final vault = KeystoreWrappedSecretVault(blobs);
      await expectLater(
        vault.readRefreshToken('a1'),
        throwsA(
          isA<SecretVaultUnavailable>().having(
            (e) => e.toString(),
            'text',
            isNot(contains('refresh-secret-value')),
          ),
        ),
      );
      expect(vault.isKeystoreBacked, isFalse);
    });

    test('malformed native wrap result stores nothing', () async {
      final blobs = InMemoryStorageBackend();
      mockChannel('adda/secure_vault', (call) async => 'has space');
      final vault = KeystoreWrappedSecretVault(blobs);
      await expectLater(
        vault.storeRefreshToken('a1', 'refresh-1'),
        throwsA(isA<SecretVaultUnavailable>()),
      );
      expect(await blobs.keys(), isEmpty);
      expect(vault.isKeystoreBacked, isFalse);
    });
  });

  group('MA94 secret guard', () {
    test('JWT / bearer / PEM / id_token values refused', () async {
      final backend = SecretGuardBackend(InMemoryStorageBackend());
      final jwt = 'eyJ${'a' * 12}.${'b' * 12}.${'c' * 12}';
      for (final value in [
        '{"note":"$jwt"}',
        'Authorization: Bearer ${'x' * 24}',
        '${'-' * 5}BEGIN EC PRIVATE KEY${'-' * 5}',
        '{"id_token":"x"}',
        '{"client_secret":"x"}',
      ]) {
        await expectLater(
          backend.write('adda.state', value),
          throwsStateError,
          reason: value,
        );
      }
      await backend.write('adda.state', '{"rooms":[]}');
      expect(await backend.read('adda.state'), '{"rooms":[]}');
    });
  });

  group('MA94 device proof honesty', () {
    test('label pending and not hardware-backed before native', () {
      final p = PlatformChannelDeviceProofProvider();
      expect(p.label, contains('pending'));
      expect(p.isHardwareBacked, isFalse);
    });

    test('malformed SPKI/signature rejected, claims stay false', () async {
      mockChannel('adda/device_proof', (call) async {
        return switch (call.method) {
          'generateKey' => {'spki': 'AAAA', 'hardwareBacked': true},
          'sign' => {'signature': 'AAAA'},
          _ => null,
        };
      });
      final p = PlatformChannelDeviceProofProvider();
      await expectLater(
        p.publicKeySpki(),
        throwsA(isA<DeviceProofUnavailable>()),
      );
      expect(p.isHardwareBacked, isFalse);
      expect(p.label, contains('pending'));
      await expectLater(
        p.signChallenge('challenge'),
        throwsA(isA<DeviceProofUnavailable>()),
      );
    });

    test('valid P-256 SPKI + DER signature accepted', () async {
      mockChannel('adda/device_proof', (call) async {
        return switch (call.method) {
          'generateKey' => {'spki': validSpki(), 'hardwareBacked': true},
          'sign' => {'signature': validSignature()},
          _ => null,
        };
      });
      final p = PlatformChannelDeviceProofProvider();
      expect(await p.publicKeySpki(), validSpki());
      expect(p.isHardwareBacked, isTrue);
      expect(p.label, isNot(contains('pending')));
      expect(await p.signChallenge('challenge'), validSignature());
    });

    test('platform message never leaks; bad challenge rejected', () async {
      mockChannel('adda/device_proof', (call) async {
        throw PlatformException(code: 'x', message: 'secret-detail');
      });
      final p = PlatformChannelDeviceProofProvider();
      await expectLater(
        p.publicKeySpki(),
        throwsA(
          isA<DeviceProofUnavailable>().having(
            (e) => e.toString(),
            'text',
            isNot(contains('secret-detail')),
          ),
        ),
      );
      await expectLater(
        p.signChallenge(''),
        throwsA(isA<DeviceProofUnavailable>()),
      );
      await expectLater(
        p.signChallenge('bad\u0000challenge'),
        throwsA(isA<DeviceProofUnavailable>()),
      );
    });

    test('SPKI/signature shape validators are strict', () {
      expect(
        PlatformChannelDeviceProofProvider.isValidP256Spki(validSpki()),
        isTrue,
      );
      expect(
        PlatformChannelDeviceProofProvider.isValidP256Spki(
          base64Url.encode(List.filled(91, 1)).replaceAll('=', ''),
        ),
        isFalse,
      );
      expect(
        PlatformChannelDeviceProofProvider.isValidEcdsaDerSignature(
          validSignature(),
        ),
        isTrue,
      );
      // Raw r||s (non-DER) is not the contracted signature.
      expect(
        PlatformChannelDeviceProofProvider.isValidEcdsaDerSignature(
          base64Url.encode(List.filled(64, 3)).replaceAll('=', ''),
        ),
        isFalse,
      );
    });
  });

  group('MA94 secure key alias validation', () {
    test('fake and platform stores reject bad aliases', () async {
      final fake = FakeSecureKeyStore();
      for (final bad in ['', 'has space', 'a/b', 'a\u0000b', '..x', 'a..b']) {
        await expectLater(
          fake.createKey(bad),
          throwsA(isA<SecureKeyUnavailable>()),
          reason: bad,
        );
        await expectLater(
          const PlatformChannelSecureKeyStore().hasKey(bad),
          throwsA(isA<SecureKeyUnavailable>()),
          reason: bad,
        );
      }
      await fake.createKey('adda-account-abc');
      expect(await fake.hasKey('adda-account-abc'), isTrue);
    });

    test('account key alias is encoded and valid', () {
      final alias = AccountLocalStore.keyAlias('rahim@example.test');
      expect(alias, isNot(contains('rahim')));
      expect(alias, isNot(contains('@')));
      expect(isValidSecureKeyAlias(alias), isTrue);
    });

    test('platform keystore error message never leaks', () async {
      mockChannel('adda/secure_keys', (call) async {
        throw PlatformException(code: 'x', message: 'secret-detail');
      });
      await expectLater(
        const PlatformChannelSecureKeyStore().createKey('adda-account-abc'),
        throwsA(
          isA<SecureKeyUnavailable>().having(
            (e) => e.toString(),
            'text',
            isNot(contains('secret-detail')),
          ),
        ),
      );
    });
  });
}
