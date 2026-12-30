import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/network.dart';
import 'package:orbit/m04/attachments.dart';
import 'package:orbit/m04/media.dart';

const hexDigest =
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

AttachmentManifest manifest({
  AttachmentKind kind = AttachmentKind.photo,
  String name = 'photo.jpg',
  String mime = 'image/jpeg',
  int size = 1024,
  String? checksum = hexDigest,
}) => AttachmentManifest(
  kind: kind,
  name: name,
  mimeType: mime,
  sizeBytes: size,
  width: kind == AttachmentKind.photo ? 100 : null,
  height: kind == AttachmentKind.photo ? 100 : null,
  duration: kind == AttachmentKind.voice ? const Duration(seconds: 5) : null,
  checksumSha256: checksum,
);

class ScriptedRpc {
  final List<(String, Map<String, dynamic>)> calls = [];
  final Map<String, Object? Function(Map<String, dynamic>)> handlers;
  ScriptedRpc(this.handlers);
  Future<dynamic> call(String op, Map<String, dynamic> data) async {
    calls.add((op, data));
    final h = handlers[op];
    if (h == null) throw StateError('no handler $op');
    return h(data);
  }
}

Map<String, dynamic> view(String status, {String kind = 'image'}) => {
  'id': 'att-1',
  'room': 'room-1',
  'sizeBytes': 1024,
  'kind': kind,
  'status': status,
  'expiresAt': '2027-01-01T00:00:00Z',
};

void main() {
  group('contract mapping', () {
    test('kind mapping and server cap', () {
      expect(backendKind(AttachmentKind.photo, 'image/jpeg'), 'image');
      expect(backendKind(AttachmentKind.file, 'application/pdf'), 'document');
      expect(backendKind(AttachmentKind.file, 'text/plain'), 'file');
      expect(backendKind(AttachmentKind.voice, 'audio/ogg'), 'voice');
      final big = manifest(
        kind: AttachmentKind.video,
        name: 'clip.mp4',
        mime: 'video/mp4',
        size: 100 * 1024 * 1024,
      );
      expect(big.validate(), isEmpty); // local limit is higher
      expect(serverContractErrors(big).single, contains('server limit'));
    });

    test('digest hex/base64url round trip', () {
      final b64 = digestBase64Url(hexDigest)!;
      expect(b64.length, 43);
      expect(digestHex(b64), hexDigest);
      expect(digestBase64Url('nope'), isNull);
      expect(digestHex('nope'), isNull);
    });
  });

  group('repository', () {
    test('reserve sends exact contract payload with digest', () async {
      final rpc = ScriptedRpc({
        'attachment_reserve': (_) => {...view('pending'), 'duplicate': false},
      });
      final repo = BackendAttachmentRepository(AddaRpcGateway(rpc.call));
      final att = await repo.reserve(
        room: 'room-1',
        blobRef: 'blob-ref-123',
        manifest: manifest(),
      );
      expect(att.status, 'pending');
      expect(rpc.calls.single.$1, 'attachment_reserve');
      expect(rpc.calls.single.$2, {
        'room': 'room-1',
        'blobRef': 'blob-ref-123',
        'sizeBytes': 1024,
        'kind': 'image',
        'sha256': digestBase64Url(hexDigest),
      });
    });

    test('reserve rejects oversize and bad blobRef before calling', () async {
      final rpc = ScriptedRpc({});
      final repo = BackendAttachmentRepository(AddaRpcGateway(rpc.call));
      await expectLater(
        repo.reserve(room: 'r', blobRef: 'x', manifest: manifest()),
        throwsA(isA<AttachmentUnavailable>()),
      );
      await expectLater(
        repo.reserve(
          room: 'r',
          blobRef: 'blob-ref-123',
          manifest: manifest(size: 26 * 1024 * 1024),
        ),
        throwsA(isA<AttachmentUnavailable>()),
      );
      expect(rpc.calls, isEmpty);
    });

    test('complete requires digest and ready confirmation', () async {
      final rpc = ScriptedRpc({'attachment_complete': (_) => view('pending')});
      final repo = BackendAttachmentRepository(AddaRpcGateway(rpc.call));
      await expectLater(
        repo.complete('att-1', 'not-a-digest'),
        throwsA(isA<AttachmentUnavailable>()),
      );
      expect(rpc.calls, isEmpty);
      // Server not confirming ready is never success.
      await expectLater(
        repo.complete('att-1', hexDigest),
        throwsA(isA<AttachmentUnavailable>()),
      );
    });

    test('grant/redeem payloads and malformed grant rejection', () async {
      final grant = 'a' * 43;
      final rpc = ScriptedRpc({
        'attachment_grant': (_) => {
          'grant': grant,
          'expiresAt': '2026-12-22T10:05:00Z',
        },
        // MA36/REV-02 redeem shape: no status, carries blobRef.
        'attachment_grant_redeem': (_) => {
          'id': 'att-1',
          'room': 'room-1',
          'sizeBytes': 1024,
          'kind': 'image',
          'blobRef': 'blob-ref-123',
          'sha256': digestBase64Url(hexDigest),
        },
      });
      final repo = BackendAttachmentRepository(AddaRpcGateway(rpc.call));
      final g = await repo.grant('att-1');
      final att = await repo.redeem(g.grant);
      expect(att.blobRef, 'blob-ref-123');
      expect(att.sizeBytes, 1024);
      expect(rpc.calls.map((c) => c.$1), [
        'attachment_grant',
        'attachment_grant_redeem',
      ]);
      await expectLater(
        repo.redeem('short'),
        throwsA(isA<AttachmentUnavailable>()),
      );
    });
  });

  group('upload session', () {
    test('ready only after server complete confirms', () async {
      final rpc = ScriptedRpc({
        'attachment_reserve': (_) => view('pending'),
        'attachment_complete': (_) => view('ready'),
      });
      final session = MediaUploadSession(
        repository: BackendAttachmentRepository(AddaRpcGateway(rpc.call)),
        transport: SyntheticByteTransport(),
        room: 'room-1',
        blobRef: 'blob-ref-123',
        manifest: manifest(),
      );
      expect(session.isReady, isFalse);
      await session.run();
      expect(session.state, MediaUploadState.ready);
      expect(session.stateLabel, contains('Confirmed by server as ready'));
      expect(session.stateLabel, contains('no bytes moved'));
      expect(rpc.calls.map((c) => c.$1), [
        'attachment_reserve',
        'attachment_complete',
      ]);
    });

    test('byte failure is failed, retry reuses reservation', () async {
      final rpc = ScriptedRpc({
        'attachment_reserve': (_) => view('pending'),
        'attachment_complete': (_) => view('ready'),
      });
      final transport = SyntheticByteTransport()..failNext = true;
      final session = MediaUploadSession(
        repository: BackendAttachmentRepository(AddaRpcGateway(rpc.call)),
        transport: transport,
        room: 'room-1',
        blobRef: 'blob-ref-123',
        manifest: manifest(),
      );
      await session.run();
      expect(session.state, MediaUploadState.failed);
      expect(session.isReady, isFalse);
      await session.run();
      expect(session.state, MediaUploadState.ready);
      // One reserve only: retry reused the reservation.
      expect(rpc.calls.where((c) => c.$1 == 'attachment_reserve').length, 1);
    });

    test('missing digest never reserves (no orphan, MA36)', () async {
      final rpc = ScriptedRpc({'attachment_reserve': (_) => view('pending')});
      final session = MediaUploadSession(
        repository: BackendAttachmentRepository(AddaRpcGateway(rpc.call)),
        transport: SyntheticByteTransport(),
        room: 'room-1',
        blobRef: 'blob-ref-123',
        manifest: manifest(checksum: null),
      );
      await session.run();
      expect(session.state, MediaUploadState.failed);
      // Digest is required before reserve: zero RPCs, no orphan.
      expect(rpc.calls, isEmpty);
      expect(session.error, contains('nothing was reserved'));
    });

    test('quota error surfaced honestly (MA36/REV-02)', () async {
      final rpc = ScriptedRpc({
        'attachment_reserve': (_) =>
            throw ApiException.fromCode('quota_exceeded'),
      });
      final session = MediaUploadSession(
        repository: BackendAttachmentRepository(AddaRpcGateway(rpc.call)),
        transport: SyntheticByteTransport(),
        room: 'room-1',
        blobRef: 'blob-ref-123',
        manifest: manifest(),
      );
      await session.run();
      expect(session.state, MediaUploadState.failed);
      expect(session.error, contains('Storage quota exceeded'));
      expect(session.isReady, isFalse);
    });

    test('cancel removes reservation', () async {
      final rpc = ScriptedRpc({
        'attachment_reserve': (_) => view('pending'),
        'attachment_remove': (_) => view('deleted'),
      });
      final session = MediaUploadSession(
        repository: BackendAttachmentRepository(AddaRpcGateway(rpc.call)),
        transport: SyntheticByteTransport()..failNext = true,
        room: 'room-1',
        blobRef: 'blob-ref-123',
        manifest: manifest(),
      );
      await session.run();
      expect(session.state, MediaUploadState.failed);
      await session.cancel();
      expect(session.state, MediaUploadState.cancelled);
      expect(rpc.calls.last.$1, 'attachment_remove');
    });

    test('unavailable transport fails honestly', () async {
      final rpc = ScriptedRpc({'attachment_reserve': (_) => view('pending')});
      final session = MediaUploadSession(
        repository: BackendAttachmentRepository(AddaRpcGateway(rpc.call)),
        transport: const UnavailableByteTransport(),
        room: 'room-1',
        blobRef: 'blob-ref-123',
        manifest: manifest(),
      );
      await session.run();
      expect(session.state, MediaUploadState.failed);
      expect(session.error, contains('No media storage endpoint'));
    });
  });

  group('download session', () {
    test('grant, redeem, verify metadata, download', () async {
      final rpc = ScriptedRpc({
        'attachment_grant': (_) => {'grant': 'a' * 43},
        'attachment_grant_redeem': (_) => {
          'id': 'att-1',
          'room': 'room-1',
          'sizeBytes': 1024,
          'kind': 'image',
          'blobRef': 'blob-ref-123',
          'sha256': digestBase64Url(hexDigest),
        },
      });
      final session = MediaDownloadSession(
        repository: BackendAttachmentRepository(AddaRpcGateway(rpc.call)),
        transport: SyntheticByteTransport(),
        attachmentId: 'att-1',
        expected: manifest(),
      );
      await session.run();
      expect(session.state, MediaDownloadState.ready);
    });

    test('digest mismatch is not trusted', () async {
      final rpc = ScriptedRpc({
        'attachment_grant': (_) => {'grant': 'a' * 43},
        'attachment_grant_redeem': (_) => {
          'id': 'att-1',
          'room': 'room-1',
          'sizeBytes': 1024,
          'kind': 'image',
          'blobRef': 'blob-ref-123',
          'sha256': digestBase64Url('0' * 64),
        },
      });
      final session = MediaDownloadSession(
        repository: BackendAttachmentRepository(AddaRpcGateway(rpc.call)),
        transport: SyntheticByteTransport(),
        attachmentId: 'att-1',
        expected: manifest(),
      );
      await session.run();
      expect(session.state, MediaDownloadState.failed);
      expect(session.error, contains('digest does not match'));
    });
  });

  group('safety', () {
    test('dangerous, double-extension, spoofed, bidi blocked', () {
      expect(
        assessMediaSafety(
          manifest(name: 'evil.apk', mime: 'application/pdf'),
        ).level,
        MediaSafetyLevel.blocked,
      );
      expect(
        assessMediaSafety(manifest(name: 'photo.exe.jpg')).level,
        MediaSafetyLevel.blocked,
      );
      expect(
        assessMediaSafety(
          manifest(name: 'notes.pdf', mime: 'image/jpeg'),
        ).level,
        MediaSafetyLevel.blocked,
      );
      expect(
        assessMediaSafety(manifest(name: 'photo\u202egpj.jpg')).level,
        MediaSafetyLevel.blocked,
      );
    });

    test('zip warns, normal photo ok', () {
      expect(
        assessMediaSafety(
          manifest(
            kind: AttachmentKind.file,
            name: 'archive.zip',
            mime: 'application/zip',
          ),
        ).level,
        MediaSafetyLevel.warning,
      );
      expect(assessMediaSafety(manifest()).level, MediaSafetyLevel.ok);
    });
  });

  group('metadata stripping', () {
    test('JPEG APP1/COM removed, scan data preserved', () {
      Uint8List segment(int marker, List<int> payload) => Uint8List.fromList([
        0xff,
        marker,
        (payload.length + 2) >> 8,
        (payload.length + 2) & 0xff,
        ...payload,
      ]);
      final jpeg = Uint8List.fromList([
        0xff,
        0xd8,
        ...segment(0xe1, 'Exif\x00\x00GPSDATA'.codeUnits),
        ...segment(0xe0, 'JFIF\x00'.codeUnits),
        ...segment(0xfe, 'a comment'.codeUnits),
        0xff,
        0xda,
        0x00,
        0x08,
        1,
        2,
        3,
        0xff,
        0xd9,
      ]);
      final result = stripImageMetadata(jpeg);
      expect(result.malformed, isFalse);
      expect(result.removed, ['APP1 (EXIF/XMP)', 'COM (comment)']);
      expect(String.fromCharCodes(result.bytes), isNot(contains('GPSDATA')));
      expect(String.fromCharCodes(result.bytes), contains('JFIF'));
      expect(result.bytes.length, lessThan(jpeg.length));
    });

    test('PNG text/exif chunks removed', () {
      Uint8List chunk(String type, List<int> data) => Uint8List.fromList([
        (data.length >> 24) & 0xff,
        (data.length >> 16) & 0xff,
        (data.length >> 8) & 0xff,
        data.length & 0xff,
        ...type.codeUnits,
        ...data,
        0, 0, 0, 0, // crc placeholder
      ]);
      final png = Uint8List.fromList([
        0x89,
        0x50,
        0x4e,
        0x47,
        0x0d,
        0x0a,
        0x1a,
        0x0a,
        ...chunk('IHDR', List.filled(13, 0)),
        ...chunk('tEXt', 'GPS=secret'.codeUnits),
        ...chunk('eXIf', [1, 2, 3]),
        ...chunk('IDAT', [9, 9]),
        ...chunk('IEND', []),
      ]);
      final result = stripImageMetadata(png);
      expect(result.malformed, isFalse);
      expect(result.removed, ['tEXt', 'eXIf']);
      expect(String.fromCharCodes(result.bytes), isNot(contains('secret')));
    });

    test('malformed input unchanged and flagged', () {
      final bad = Uint8List.fromList([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 1]);
      final result = stripImageMetadata(bad);
      expect(result.malformed, isTrue);
      expect(result.bytes, bad);
      final other = Uint8List.fromList([1, 2, 3]);
      expect(stripImageMetadata(other).bytes, other);
    });
  });

  test('cache summary counts completed downloads by kind', () async {
    final queue = AttachmentQueue(accountId: 'a1');
    queue.enqueue(
      AttachmentTransfer(
        clientId: 'd1',
        room: 'r',
        direction: TransferDirection.download,
        manifest: manifest(),
        state: TransferState.completed,
        createdAt: DateTime(2026),
      ),
    );
    queue.enqueue(
      AttachmentTransfer(
        clientId: 'u1',
        room: 'r',
        direction: TransferDirection.upload,
        manifest: manifest(),
        state: TransferState.completed,
        createdAt: DateTime(2026),
      ),
    );
    final summary = summarizeMediaCache(queue);
    expect(summary.downloadCount, 1);
    expect(summary.downloadBytes, 1024);
    expect(summary.bytesByKind[AttachmentKind.photo], 1024);
  });

  testWidgets('viewer and storage panel render honestly', (tester) async {
    final queue = AttachmentQueue(accountId: 'a1');
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: Column(
            children: [
              MediaStoragePanel(queue: queue),
              Expanded(child: MediaViewerScreen(manifest: manifest())),
            ],
          ),
        ),
      ),
    );
    expect(find.textContaining('no image fetched'), findsOneWidget);
    expect(find.textContaining('Not encrypted'), findsOneWidget);
    expect(find.textContaining('No downloaded media cached'), findsOneWidget);
  });

  testWidgets('preview sheet blocks dangerous file', (tester) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: AttachmentPreviewSheet(
            picked: Picked(
              manifest(name: 'evil.apk', mime: 'application/pdf'),
              'synthetic://x',
            ),
            onRemove: () {},
            onReplace: () {},
            onSendSynthetic: (_) {},
          ),
        ),
      ),
    );
    expect(find.textContaining('cannot be sent'), findsWidgets);
    final button = tester.widget<FilledButton>(
      find.widgetWithText(FilledButton, 'Queue synthetic send'),
    );
    expect(button.onPressed, isNull);
  });
}
