// MA106 — SecretGuard / SPKI shape hardening (pure Dart,
// shape/bounds only; no signature verification, no
// point-on-curve or key-validity claim).
//
// SecretGuard now also refuses structurally-valid JWT/JWE
// shapes the MA94 eyJ-header regex missed (non-eyJ header
// JSON, padded segments, empty/short signature, 5-segment
// JWE), while dotted non-tokens stay writable. SPKI
// coordinates must lie in [1, p-1], DER r/s in [1, n-1],
// base64url padding must be canonical, and a thumbprint's
// non-canonical tail is unavailable.
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/secure_storage.dart';
import 'package:orbit/m04/account.dart';
import 'package:orbit/m04/storage.dart';

String _seg(Object json) =>
    base64Url.encode(utf8.encode(jsonEncode(json))).replaceAll('=', '');
String _rawSeg(List<int> bytes) => base64Url.encode(bytes).replaceAll('=', '');

const _spkiPrefix = [
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, //
  0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, //
  0x07, 0x03, 0x42, 0x00, 0x04,
];

String _spki(List<int> x, List<int> y) => _rawSeg([..._spkiPrefix, ...x, ...y]);

List<int> _bigIntBytes(BigInt v) {
  final hex = v.toRadixString(16).padLeft(64, '0');
  return [
    for (var i = 0; i < 64; i += 2)
      int.parse(hex.substring(i, i + 2), radix: 16),
  ];
}

String _der(List<int> r, List<int> s) {
  List<int> integer(List<int> v) {
    var bytes = [...v];
    while (bytes.length > 1 && bytes.first == 0) {
      bytes = bytes.sublist(1);
    }
    if (bytes.first & 0x80 != 0) bytes = [0, ...bytes];
    return [0x02, bytes.length, ...bytes];
  }

  final body = [...integer(r), ...integer(s)];
  return _rawSeg([0x30, body.length, ...body]);
}

void main() {
  group('MA106 SecretGuard JWT structure', () {
    final header = _seg({'alg': 'HS256', 'typ': 'JWT'});
    final payload = _seg({'sub': 'synthetic', 'exp': 1893456000});
    final signature = _rawSeg(List.filled(32, 9));

    test('classic and non-eyJ-header JWTs refused', () async {
      final backend = SecretGuardBackend(InMemoryStorageBackend());
      // Header JSON with leading space / alg not first: the
      // segment does not start with eyJ.
      final oddHeader = base64Url
          .encode(utf8.encode(' {"typ":"JWT","alg":"RS256"}'))
          .replaceAll('=', '');
      expect(oddHeader.startsWith('eyJ'), isFalse);
      for (final value in [
        '$header.$payload.$signature',
        '$oddHeader.$payload.$signature',
        '{"note":"$oddHeader.$payload.$signature"}',
        // Padded segments.
        '${base64Url.encode(utf8.encode(jsonEncode({'alg': 'HS256'})))}.'
            '${base64Url.encode(utf8.encode(jsonEncode({'sub': 'x'})))}.'
            '${base64Url.encode(List.filled(32, 9))}',
        // Empty signature (alg none shape).
        '${_seg({'alg': 'none'})}.$payload.',
        // Short signature.
        '$header.$payload.${_rawSeg([1, 2, 3])}',
        // eyJ header shape is refused even when the payload
        // is not JSON / header has no alg (MA94 regex).
        '$header.${_rawSeg(utf8.encode('not json'))}.$signature',
        '${_seg({'typ': 'JWT'})}.$payload.$signature',
        // 5-segment JWE.
        '${_seg({'alg': 'dir', 'enc': 'A256GCM'})}..'
            '${_rawSeg(List.filled(12, 1))}.'
            '${_rawSeg(List.filled(16, 2))}.'
            '${_rawSeg(List.filled(16, 3))}',
      ]) {
        await expectLater(
          backend.write('adda.state', value),
          throwsStateError,
          reason: value,
        );
        expect(SecretGuardBackend.looksSecret('k', value), isTrue);
      }
    });

    test('dotted non-tokens stay writable', () async {
      final backend = SecretGuardBackend(InMemoryStorageBackend());
      for (final value in [
        'version 1.2.3',
        'file.name.txt',
        'room-1.message-2.2026',
        // Non-canonical segment (impossible length % 4 == 1).
        '$header.$payload.abcde',
        '{"rooms":[]}',
      ]) {
        await backend.write('adda.state', value);
        expect(await backend.read('adda.state'), value, reason: value);
      }
    });
  });

  group('MA106 SPKI / DER bounds', () {
    final p = BigInt.parse(
      'ffffffff00000001000000000000000000000000ffffffffffffffffffffffff',
      radix: 16,
    );
    final n = BigInt.parse(
      'ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551',
      radix: 16,
    );
    final seven = List.filled(32, 7);

    test('coordinate bounds [1, p-1]', () {
      expect(
        PlatformChannelDeviceProofProvider.isValidP256Spki(_spki(seven, seven)),
        isTrue,
      );
      expect(
        PlatformChannelDeviceProofProvider.isValidP256Spki(
          _spki(_bigIntBytes(p - BigInt.one), _bigIntBytes(BigInt.one)),
        ),
        isTrue,
      );
      for (final bad in [
        _spki(List.filled(32, 0), seven), // x = 0
        _spki(seven, List.filled(32, 0)), // y = 0
        _spki(_bigIntBytes(p), seven), // x = p
        _spki(seven, _bigIntBytes(p + BigInt.one)), // y > p
        _spki(List.filled(32, 0xff), seven),
      ]) {
        expect(
          PlatformChannelDeviceProofProvider.isValidP256Spki(bad),
          isFalse,
        );
      }
    });

    test('canonical padding only', () {
      final good = _spki(seven, seven);
      // 91 bytes -> 122 base64url chars; correct padding is
      // two '=' completing 124. Excess/misplaced rejected.
      expect(
        PlatformChannelDeviceProofProvider.isValidP256Spki('$good=='),
        isTrue,
      );
      for (final bad in ['$good=', '$good===', '$good====', '=$good']) {
        expect(
          PlatformChannelDeviceProofProvider.isValidP256Spki(bad),
          isFalse,
          reason: bad,
        );
      }
    });

    test('DER r/s bounds [1, n-1]', () {
      final r = List.filled(32, 0x11);
      final s = List.filled(32, 0x22);
      expect(
        PlatformChannelDeviceProofProvider.isValidEcdsaDerSignature(_der(r, s)),
        isTrue,
      );
      expect(
        PlatformChannelDeviceProofProvider.isValidEcdsaDerSignature(
          _der(_bigIntBytes(n - BigInt.one), _bigIntBytes(BigInt.one)),
        ),
        isTrue,
      );
      for (final bad in [
        _der([0], s), // r = 0
        _der(r, [0]), // s = 0
        _der(_bigIntBytes(n), s), // r = n
        _der(r, _bigIntBytes(n + BigInt.one)), // s > n
      ]) {
        expect(
          PlatformChannelDeviceProofProvider.isValidEcdsaDerSignature(bad),
          isFalse,
        );
      }
    });

    test('thumbprint canonical tail', () {
      final good = _rawSeg(List.filled(32, 1));
      expect(good.length, 43);
      expect(formatKeyThumbprint(good), isNotNull);
      // Flip the last char to a non-canonical tail (index
      // not a multiple of 4): same bytes, second encoding.
      const alphabet =
          'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
      final idx = alphabet.indexOf(good[42]);
      final bad = '${good.substring(0, 42)}${alphabet[idx + 1]}';
      expect(formatKeyThumbprint(bad), isNull);
    });
  });
}
