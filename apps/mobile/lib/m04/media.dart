import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';

import '../core/network.dart';
import 'attachments.dart';
import 'design_tokens.dart';
import 'storage.dart' show formatBytes;

/// MA20 — media, files and voice messages (brief §13).
///
/// Backend contract (muse/adda-backend-next @ 3cd1b583, MB16):
/// `attachment_reserve` {room, blobRef, sizeBytes ≤25MiB, kind
/// image|voice|file|video|audio|document, sha256 base64url}
/// (REV-03 C3: digest REQUIRED and immutable),
/// `attachment_complete` {id, sha256} — digest required, must
/// match the reserved digest; metadata alone never marks ready.
/// `attachment_list` {room} ready only, `attachment_remove` {id},
/// `attachment_grant` {id} → one-time 5-minute grant bound to
/// attachment+account+device, `attachment_grant_redeem` {grant}
/// → {id, room, sizeBytes, kind, blobRef} (MA36/REV-02: NO
/// `status` field — redeem has its own result type and never
/// requires `ready`). There is NO object-store/byte endpoint yet:
/// byte transfer sits behind [MediaByteTransport] with a labelled
/// synthetic implementation and an honest unavailable one.
/// An upload is "ready" ONLY after the server confirms complete
/// with status ready — never from local progress. Encrypted
/// attachments follow the reviewed MLS architecture (MA16, gated
/// off); nothing here claims encryption.

/// Server-side per-attachment cap (MB16 reserve validation).
const serverMaxAttachmentBytes = 25 * 1024 * 1024;

/// Server per-account quota (pending+ready).
const serverAttachmentQuotaBytes = 200 * 1024 * 1024;

/// Server pending-reservation cap per account.
const serverMaxPendingReservations = 50;

String backendKind(AttachmentKind kind, String mimeType) => switch (kind) {
  AttachmentKind.photo => 'image',
  AttachmentKind.video => 'video',
  AttachmentKind.voice => 'voice',
  AttachmentKind.file => mimeType == 'application/pdf' ? 'document' : 'file',
};

/// Errors against the server contract (distinct from local
/// manifest validation): the server rejects >25MiB even though
/// local kind limits are higher for video/file.
List<String> serverContractErrors(AttachmentManifest m) {
  final errors = <String>[];
  if (m.sizeBytes > serverMaxAttachmentBytes) {
    errors.add(
      'Too large for the server: ${formatBytes(m.sizeBytes)} '
      '(server limit ${formatBytes(serverMaxAttachmentBytes)})',
    );
  }
  return errors;
}

final _blobRefPattern = RegExp(r'^[A-Za-z0-9_-]{8,128}$');
final _digestPattern = RegExp(r'^[A-Za-z0-9_-]{43}$');
final _hexDigestPattern = RegExp(r'^[0-9a-f]{64}$');

/// Manifest checksum (hex) → contract digest (base64url, no pad).
String? digestBase64Url(String? hex) {
  if (hex == null || !_hexDigestPattern.hasMatch(hex)) return null;
  final bytes = Uint8List(32);
  for (var i = 0; i < 32; i++) {
    bytes[i] = int.parse(hex.substring(i * 2, i * 2 + 2), radix: 16);
  }
  return base64Url.encode(bytes).replaceAll('=', '');
}

/// Contract digest (base64url) → hex, for comparison with the
/// manifest checksum. Null when malformed.
String? digestHex(String? base64) {
  if (base64 == null || !_digestPattern.hasMatch(base64)) return null;
  try {
    final bytes = base64Url.decode('$base64=');
    if (bytes.length != 32) return null;
    return bytes.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
  } on FormatException {
    return null;
  }
}

class ServerAttachment {
  final String id;
  final String room;
  final int sizeBytes;
  final String kind;
  final String status; // pending | ready | deleted
  final DateTime? expiresAt;
  final bool duplicate;
  final String? sha256; // base64url, redeem only
  const ServerAttachment({
    required this.id,
    required this.room,
    required this.sizeBytes,
    required this.kind,
    required this.status,
    this.expiresAt,
    this.duplicate = false,
    this.sha256,
  });
  bool get isReady => status == 'ready';

  /// MA44 strict parse: bounded control-free ids, exact int
  /// size within the server cap, kind/status allowlists from
  /// the MB16 contract, digest format when present, and a
  /// type-checked expiresAt (a non-string must fail closed,
  /// never crash on a cast).
  static const kinds = {'image', 'voice', 'file', 'video', 'audio', 'document'};
  static const statuses = {'pending', 'ready', 'deleted'};

  static bool _validId(Object? v) =>
      v is String && v.isNotEmpty && v.length <= 128 && !hasControlChars(v);

  static ServerAttachment parse(Object? raw) {
    Never bad() =>
        throw const AttachmentUnavailable('Malformed attachment response');
    if (raw is! Map) bad();
    final size = raw['sizeBytes'];
    if (!_validId(raw['id']) ||
        !_validId(raw['room']) ||
        size is! int ||
        size < 0 ||
        size > serverMaxAttachmentBytes ||
        !kinds.contains(raw['kind']) ||
        !statuses.contains(raw['status'])) {
      bad();
    }
    final sha = raw['sha256'];
    if (sha != null && (sha is! String || !_digestPattern.hasMatch(sha))) {
      bad();
    }
    final expiresRaw = raw['expiresAt'];
    DateTime? expiresAt;
    if (expiresRaw != null) {
      expiresAt = expiresRaw is String ? parseStrictIso8601(expiresRaw) : null;
      if (expiresAt == null) bad();
    }
    final duplicate = raw['duplicate'];
    if (duplicate != null && duplicate is! bool) bad();
    return ServerAttachment(
      id: raw['id'] as String,
      room: raw['room'] as String,
      sizeBytes: size,
      kind: raw['kind'] as String,
      status: raw['status'] as String,
      expiresAt: expiresAt,
      duplicate: duplicate == true,
      sha256: sha as String?,
    );
  }
}

/// `attachment_grant_redeem` result (MA36/REV-02 contract):
/// exactly the metadata needed to fetch bytes — {id, room,
/// sizeBytes, kind, blobRef}. There is no `status`; readiness
/// was established by complete/list, not by redeem.
class RedeemedAttachment {
  final String id;
  final String room;
  final int sizeBytes;
  final String kind;
  final String blobRef;
  final String? sha256; // base64url, when the server sends it
  const RedeemedAttachment({
    required this.id,
    required this.room,
    required this.sizeBytes,
    required this.kind,
    required this.blobRef,
    this.sha256,
  });

  static RedeemedAttachment parse(Object? raw) {
    if (raw is! Map ||
        raw['id'] is! String ||
        (raw['id'] as String).isEmpty ||
        raw['room'] is! String ||
        raw['sizeBytes'] is! num ||
        (raw['sizeBytes'] as num) < 0 ||
        raw['kind'] is! String ||
        raw['blobRef'] is! String ||
        !_blobRefPattern.hasMatch(raw['blobRef'] as String) ||
        raw['sha256'] is! String) {
      // REV-03: redeem sha256 is always present (C3).
      throw const AttachmentUnavailable('Malformed redeem response');
    }
    return RedeemedAttachment(
      id: raw['id'] as String,
      room: raw['room'] as String,
      sizeBytes: (raw['sizeBytes'] as num).toInt(),
      kind: raw['kind'] as String,
      blobRef: raw['blobRef'] as String,
      sha256: raw['sha256'] as String?,
    );
  }
}

class DownloadGrant {
  final String grant;
  final DateTime? expiresAt;
  const DownloadGrant(this.grant, this.expiresAt);
}

/// Attachment ops over the MA13 gateway. Exact contract payloads;
/// acting account/device come from the token only.
class BackendAttachmentRepository {
  final AddaRpcGateway gateway;
  const BackendAttachmentRepository(this.gateway);

  Future<ServerAttachment> reserve({
    required String room,
    required String blobRef,
    required AttachmentManifest manifest,
  }) async {
    if (!_blobRefPattern.hasMatch(blobRef)) {
      throw const AttachmentUnavailable('Invalid blob reference');
    }
    final errors = [...manifest.validate(), ...serverContractErrors(manifest)];
    if (errors.isNotEmpty) throw AttachmentUnavailable(errors.join('; '));
    final digest = digestBase64Url(manifest.checksumSha256);
    if (digest == null) {
      // REV-03 C3: reserve requires sha256; fail locally
      // instead of sending a payload the server rejects.
      throw const AttachmentUnavailable(
        'A SHA-256 digest is required to reserve an upload',
      );
    }
    final result = await gateway.call('attachment_reserve', {
      'room': room,
      'blobRef': blobRef,
      'sizeBytes': manifest.sizeBytes,
      'kind': backendKind(manifest.kind, manifest.mimeType),
      'sha256': digest,
    });
    return ServerAttachment.parse(result);
  }

  /// Completion requires the digest; the attachment is ready
  /// only when the server says so.
  Future<ServerAttachment> complete(String id, String checksumHex) async {
    final digest = digestBase64Url(checksumHex);
    if (digest == null) {
      throw const AttachmentUnavailable(
        'A SHA-256 digest is required to complete an upload',
      );
    }
    final result = await gateway.call('attachment_complete', {
      'id': id,
      'sha256': digest,
    });
    final att = ServerAttachment.parse(result);
    if (!att.isReady) {
      throw const AttachmentUnavailable(
        'Server did not confirm the attachment as ready',
      );
    }
    return att;
  }

  /// MA44: list page bound. An oversized raw list is rejected
  /// whole before parsing entries (fail closed, no partial
  /// trust in an unbounded response).
  static const maxListEntries = 100;

  Future<List<ServerAttachment>> list(String room) async {
    final result = await gateway.call('attachment_list', {'room': room});
    if (result is! List || result.length > maxListEntries) {
      throw const AttachmentUnavailable('Malformed attachment list');
    }
    return [for (final e in result) ServerAttachment.parse(e)];
  }

  Future<ServerAttachment> remove(String id) async {
    final result = await gateway.call('attachment_remove', {'id': id});
    return ServerAttachment.parse(result);
  }

  Future<DownloadGrant> grant(String id) async {
    final result = await gateway.call('attachment_grant', {'id': id});
    if (result is! Map || result['grant'] is! String) {
      throw const AttachmentUnavailable('Malformed download grant');
    }
    final expiresRaw = result['expiresAt'];
    return DownloadGrant(
      result['grant'] as String,
      expiresRaw is String ? parseStrictIso8601(expiresRaw) : null,
    );
  }

  /// Redeems a one-time grant; returns metadata only. Knowing an
  /// attachment id alone never grants access.
  Future<RedeemedAttachment> redeem(String grant) async {
    if (!_digestPattern.hasMatch(grant)) {
      throw const AttachmentUnavailable('Invalid download grant');
    }
    final result = await gateway.call('attachment_grant_redeem', {
      'grant': grant,
    });
    return RedeemedAttachment.parse(result);
  }
}

// ---------------------------------------------------------------------------
// Byte transport (no object store yet)
// ---------------------------------------------------------------------------

abstract interface class MediaByteTransport {
  String get label;

  /// Upload bytes for a reserved attachment. [onProgress] 0..1.
  /// Throws [AttachmentUnavailable] when bytes cannot move.
  Future<void> upload(
    ServerAttachment reserved,
    void Function(double) onProgress,
  );
  Future<void> download(
    RedeemedAttachment att,
    void Function(double) onProgress,
  );
}

/// Labelled synthetic transport: moves no bytes.
class SyntheticByteTransport implements MediaByteTransport {
  bool failNext = false;
  @override
  String get label => 'Synthetic byte transfer — no bytes moved';
  Future<void> _run(void Function(double) onProgress) async {
    if (failNext) {
      failNext = false;
      throw const AttachmentUnavailable('Synthetic transfer failed');
    }
    for (final p in [0.25, 0.5, 0.75, 1.0]) {
      onProgress(p);
    }
  }

  @override
  Future<void> upload(ServerAttachment r, void Function(double) p) => _run(p);
  @override
  Future<void> download(RedeemedAttachment a, void Function(double) p) =>
      _run(p);
}

/// Honest default until an object-store endpoint exists.
class UnavailableByteTransport implements MediaByteTransport {
  const UnavailableByteTransport();
  @override
  String get label => 'Media storage not available yet';
  @override
  Future<void> upload(ServerAttachment r, void Function(double) p) =>
      throw const AttachmentUnavailable(
        'No media storage endpoint is available in this build',
      );
  @override
  Future<void> download(RedeemedAttachment a, void Function(double) p) =>
      throw const AttachmentUnavailable(
        'No media storage endpoint is available in this build',
      );
}

/// Honest error text for media sessions (MA36/REV-02): quota
/// rejections are named as quota (exact server code is a
/// contract question for Muse 1 — matched defensively on any
/// code containing `quota`), other API codes surface raw.
String mediaErrorText(Object e) {
  if (e is AttachmentUnavailable) return e.message;
  if (e is ApiException) {
    if (e.code.contains('quota')) {
      return 'Storage quota exceeded (${e.code}) — '
          'nothing was uploaded or downloaded';
    }
    return 'Request failed (${e.code}) — nothing was changed';
  }
  return '$e';
}

enum MediaUploadState {
  idle,
  reserving,
  reserved,
  uploading,
  completing,
  ready,
  failed,
  cancelled,
}

/// Upload session: reserve → bytes → complete(digest) → ready
/// only on server confirmation. Cancel removes the reservation
/// best-effort. Retry after byte failure reuses the reservation;
/// retry after reserve failure re-reserves with the same blobRef
/// (server dedupes identical reservations).
class MediaUploadSession extends ChangeNotifier {
  final BackendAttachmentRepository repository;
  final MediaByteTransport transport;
  final String room;
  final String blobRef;
  final AttachmentManifest manifest;
  MediaUploadState state = MediaUploadState.idle;
  double progress = 0;
  ServerAttachment? reserved;
  ServerAttachment? ready;
  String? error;
  bool _cancelRequested = false;

  MediaUploadSession({
    required this.repository,
    required this.transport,
    required this.room,
    required this.blobRef,
    required this.manifest,
  });

  bool get isReady => state == MediaUploadState.ready && ready != null;
  String get stateLabel => switch (state) {
    MediaUploadState.idle => 'Not started',
    MediaUploadState.reserving => 'Reserving…',
    MediaUploadState.reserved => 'Reserved — not uploaded yet',
    MediaUploadState.uploading =>
      'Uploading ${(progress * 100).round()}% — not confirmed yet',
    MediaUploadState.completing => 'Waiting for server confirmation…',
    MediaUploadState.ready => 'Uploaded — confirmed by server',
    MediaUploadState.failed => 'Upload failed — retry available',
    MediaUploadState.cancelled => 'Upload cancelled',
  };

  Future<void> run() async {
    if (state == MediaUploadState.ready ||
        state == MediaUploadState.uploading ||
        state == MediaUploadState.completing) {
      return;
    }
    _cancelRequested = false;
    error = null;
    try {
      // MA36: require the digest BEFORE reserving, so a missing
      // digest never leaves an orphan server reservation that
      // can never complete.
      if (digestBase64Url(manifest.checksumSha256) == null) {
        throw const AttachmentUnavailable(
          'Digest missing — cannot prove uploaded bytes; '
          'nothing was reserved',
        );
      }
      if (reserved == null) {
        state = MediaUploadState.reserving;
        notifyListeners();
        reserved = await repository.reserve(
          room: room,
          blobRef: blobRef,
          manifest: manifest,
        );
        if (_cancelRequested) return _finishCancel();
        state = MediaUploadState.reserved;
        notifyListeners();
      }
      state = MediaUploadState.uploading;
      progress = 0;
      notifyListeners();
      await transport.upload(reserved!, (p) {
        progress = p.clamp(0, 1);
        notifyListeners();
      });
      if (_cancelRequested) return _finishCancel();
      final checksum = manifest.checksumSha256;
      if (checksum == null) {
        throw const AttachmentUnavailable(
          'Digest missing — cannot prove uploaded bytes',
        );
      }
      state = MediaUploadState.completing;
      notifyListeners();
      ready = await repository.complete(reserved!.id, checksum);
      state = MediaUploadState.ready;
    } catch (e) {
      error = mediaErrorText(e);
      state = MediaUploadState.failed;
    }
    notifyListeners();
  }

  Future<void> cancel() async {
    _cancelRequested = true;
    if (state == MediaUploadState.idle ||
        state == MediaUploadState.failed ||
        state == MediaUploadState.reserved) {
      await _finishCancel();
    }
    // In-flight steps observe the flag between phases.
  }

  Future<void> _finishCancel() async {
    final r = reserved;
    reserved = null;
    state = MediaUploadState.cancelled;
    notifyListeners();
    if (r != null && !r.isReady) {
      try {
        await repository.remove(r.id);
      } catch (_) {
        // Best effort: reservation expires server-side.
      }
    }
  }
}

enum MediaDownloadState {
  idle,
  requestingGrant,
  redeeming,
  downloading,
  ready,
  failed,
  cancelled,
}

/// Download session: grant → redeem (metadata verified against
/// the expected manifest: size, kind, digest) → bytes → ready.
/// A grant is one-time; retry requests a fresh grant.
class MediaDownloadSession extends ChangeNotifier {
  final BackendAttachmentRepository repository;
  final MediaByteTransport transport;
  final String attachmentId;
  final AttachmentManifest expected;
  MediaDownloadState state = MediaDownloadState.idle;
  double progress = 0;
  RedeemedAttachment? metadata;
  String? error;

  MediaDownloadSession({
    required this.repository,
    required this.transport,
    required this.attachmentId,
    required this.expected,
  });

  String get stateLabel => switch (state) {
    MediaDownloadState.idle => 'Not downloaded',
    MediaDownloadState.requestingGrant => 'Requesting download grant…',
    MediaDownloadState.redeeming => 'Verifying download grant…',
    MediaDownloadState.downloading =>
      'Downloading ${(progress * 100).round()}%',
    MediaDownloadState.ready => 'Downloaded (synthetic bytes)',
    MediaDownloadState.failed => 'Download failed — retry available',
    MediaDownloadState.cancelled => 'Download cancelled',
  };

  Future<void> run() async {
    if (state == MediaDownloadState.ready ||
        state == MediaDownloadState.downloading) {
      return;
    }
    error = null;
    try {
      state = MediaDownloadState.requestingGrant;
      notifyListeners();
      final grant = await repository.grant(attachmentId);
      state = MediaDownloadState.redeeming;
      notifyListeners();
      final att = await repository.redeem(grant.grant);
      // Redeem carries no status (MA36): verify identity/size/
      // kind/digest only, never a `ready` flag.
      if (att.id != attachmentId ||
          att.sizeBytes != expected.sizeBytes ||
          att.kind != backendKind(expected.kind, expected.mimeType)) {
        throw const AttachmentUnavailable(
          'Download metadata does not match this attachment',
        );
      }
      final expectedDigest = digestBase64Url(expected.checksumSha256);
      if (expectedDigest != null &&
          att.sha256 != null &&
          att.sha256 != expectedDigest) {
        throw const AttachmentUnavailable(
          'Download digest does not match — file not trusted',
        );
      }
      metadata = att;
      state = MediaDownloadState.downloading;
      progress = 0;
      notifyListeners();
      await transport.download(att, (p) {
        progress = p.clamp(0, 1);
        notifyListeners();
      });
      state = MediaDownloadState.ready;
    } catch (e) {
      error = mediaErrorText(e);
      state = MediaDownloadState.failed;
    }
    notifyListeners();
  }

  void cancel() {
    if (state != MediaDownloadState.ready) {
      state = MediaDownloadState.cancelled;
      notifyListeners();
    }
  }
}

// ---------------------------------------------------------------------------
// Unsafe-file assessment
// ---------------------------------------------------------------------------

enum MediaSafetyLevel { ok, warning, blocked }

class MediaSafety {
  final MediaSafetyLevel level;
  final List<String> reasons;
  const MediaSafety(this.level, this.reasons);
}

const _dangerousExtensions = {
  'apk',
  'exe',
  'scr',
  'bat',
  'cmd',
  'sh',
  'jar',
  'msi',
  'dmg',
  'com',
  'pif',
  'vbs',
  'js',
  'jse',
  'wsf',
  'ps1',
  'deb',
  'rpm',
  'app',
  'ipa',
  'html',
  'htm',
  'svg',
};
const _extensionMimes = {
  'jpg': 'image/jpeg',
  'jpeg': 'image/jpeg',
  'png': 'image/png',
  'webp': 'image/webp',
  'mp4': 'video/mp4',
  'webm': 'video/webm',
  'pdf': 'application/pdf',
  'txt': 'text/plain',
  'zip': 'application/zip',
  'ogg': 'audio/ogg',
  'm4a': 'audio/mp4',
  'mp3': 'audio/mpeg',
};

/// Name/type safety checks beyond the mime allow-list: dangerous
/// or double extensions, extension↔mime mismatch (spoofing),
/// bidi/control characters that disguise the real name, archives.
MediaSafety assessMediaSafety(AttachmentManifest m) {
  final reasons = <String>[];
  var level = MediaSafetyLevel.ok;
  void raise(MediaSafetyLevel l, String reason) {
    reasons.add(reason);
    if (l.index > level.index) level = l;
  }

  final name = m.name;
  if (name.runes.any(
    (r) =>
        r < 0x20 ||
        (r >= 0x202a && r <= 0x202e) ||
        (r >= 0x2066 && r <= 0x2069),
  )) {
    raise(
      MediaSafetyLevel.blocked,
      'File name contains hidden characters that can disguise its type',
    );
  }
  final parts = name.toLowerCase().split('.');
  final ext = parts.length > 1 ? parts.last : '';
  if (_dangerousExtensions.contains(ext)) {
    raise(
      MediaSafetyLevel.blocked,
      'Executable or active-content files (.$ext) cannot be sent',
    );
  }
  if (parts.length > 2 &&
      _dangerousExtensions.contains(parts[parts.length - 2])) {
    raise(
      MediaSafetyLevel.blocked,
      'Double extension can disguise an executable file',
    );
  }
  final expectedMime = _extensionMimes[ext];
  if (expectedMime != null && expectedMime != m.mimeType) {
    raise(
      MediaSafetyLevel.blocked,
      'File extension (.$ext) does not match its type (${m.mimeType})',
    );
  }
  if (ext == 'zip' || m.mimeType == 'application/zip') {
    raise(
      MediaSafetyLevel.warning,
      'Archive file — contents cannot be checked; only open it '
      'if you trust the sender',
    );
  }
  return MediaSafety(level, reasons);
}

// ---------------------------------------------------------------------------
// Metadata stripping (JPEG / PNG, pure Dart)
// ---------------------------------------------------------------------------

class MetadataStripResult {
  final Uint8List bytes;
  final List<String> removed;
  final bool malformed;
  const MetadataStripResult(this.bytes, this.removed, this.malformed);
}

/// Strips EXIF/XMP/comment metadata from JPEG (APP1 + COM
/// segments) and PNG (eXIf/tEXt/iTXt/zTXt chunks) before sending,
/// so location/camera metadata does not travel with the photo.
/// Malformed input is returned unchanged with [malformed] true —
/// never silently corrupted. The digest must be computed AFTER
/// stripping. Other formats need native handling (pending).
MetadataStripResult stripImageMetadata(Uint8List input) {
  if (input.length >= 2 && input[0] == 0xff && input[1] == 0xd8) {
    return _stripJpeg(input);
  }
  if (input.length >= 8 &&
      input[0] == 0x89 &&
      input[1] == 0x50 &&
      input[2] == 0x4e &&
      input[3] == 0x47) {
    return _stripPng(input);
  }
  return MetadataStripResult(input, const [], false);
}

MetadataStripResult _stripJpeg(Uint8List input) {
  final out = BytesBuilder()..add([0xff, 0xd8]);
  final removed = <String>[];
  var i = 2;
  while (i + 4 <= input.length) {
    if (input[i] != 0xff) {
      return MetadataStripResult(input, const [], true);
    }
    final marker = input[i + 1];
    if (marker == 0xda) {
      // Start of scan: copy the rest verbatim.
      out.add(input.sublist(i));
      return MetadataStripResult(out.toBytes(), removed, false);
    }
    final length = (input[i + 2] << 8) | input[i + 3];
    if (length < 2 || i + 2 + length > input.length) {
      return MetadataStripResult(input, const [], true);
    }
    final segment = input.sublist(i, i + 2 + length);
    if (marker == 0xe1) {
      removed.add('APP1 (EXIF/XMP)');
    } else if (marker == 0xfe) {
      removed.add('COM (comment)');
    } else {
      out.add(segment);
    }
    i += 2 + length;
  }
  return MetadataStripResult(input, const [], true);
}

MetadataStripResult _stripPng(Uint8List input) {
  const strip = {'eXIf', 'tEXt', 'iTXt', 'zTXt'};
  final out = BytesBuilder()..add(input.sublist(0, 8));
  final removed = <String>[];
  var i = 8;
  while (i + 12 <= input.length) {
    final length =
        (input[i] << 24) |
        (input[i + 1] << 16) |
        (input[i + 2] << 8) |
        input[i + 3];
    final type = String.fromCharCodes(input.sublist(i + 4, i + 8));
    final total = 12 + length;
    if (length < 0 || i + total > input.length) {
      return MetadataStripResult(input, const [], true);
    }
    if (strip.contains(type)) {
      removed.add(type);
    } else {
      out.add(input.sublist(i, i + total));
    }
    i += total;
    if (type == 'IEND') {
      return MetadataStripResult(out.toBytes(), removed, false);
    }
  }
  return MetadataStripResult(input, const [], true);
}

// ---------------------------------------------------------------------------
// Media cache management
// ---------------------------------------------------------------------------

/// Cache accounting over the transfer queue: bytes by kind for
/// completed downloads, clear-downloads (temp files deleted,
/// queue entries for downloads removed via cancel semantics is
/// not enough — entries are dropped by [AttachmentQueue.wipe]
/// only per account; here we delete temp refs and report).
class MediaCacheSummary {
  final int downloadBytes;
  final int downloadCount;
  final Map<AttachmentKind, int> bytesByKind;
  const MediaCacheSummary(
    this.downloadBytes,
    this.downloadCount,
    this.bytesByKind,
  );
}

MediaCacheSummary summarizeMediaCache(AttachmentQueue queue) {
  var bytes = 0;
  var count = 0;
  final byKind = <AttachmentKind, int>{};
  for (final e in queue.entries) {
    if (e.direction == TransferDirection.download &&
        e.state == TransferState.completed) {
      bytes += e.manifest.sizeBytes;
      count++;
      byKind[e.manifest.kind] =
          (byKind[e.manifest.kind] ?? 0) + e.manifest.sizeBytes;
    }
  }
  return MediaCacheSummary(bytes, count, byKind);
}

class MediaStoragePanel extends StatelessWidget {
  final AttachmentQueue queue;
  const MediaStoragePanel({super.key, required this.queue});

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: queue,
      builder: (context, _) {
        final summary = summarizeMediaCache(queue);
        return Padding(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.perm_media_outlined),
                title: const Text('Downloaded media cache'),
                subtitle: Text(
                  summary.downloadCount == 0
                      ? 'No downloaded media cached (synthetic transfers '
                            'store no real files)'
                      : '${summary.downloadCount} items · '
                            '${formatBytes(summary.downloadBytes)} '
                            '(synthetic — no real files stored)',
                ),
              ),
              for (final entry in summary.bytesByKind.entries)
                Text(
                  '${entry.key.name}: ${formatBytes(entry.value)}',
                  style: const TextStyle(fontSize: 12.5),
                ),
              if (summary.downloadCount > 0)
                TextButton.icon(
                  onPressed: () async {
                    for (final e in queue.entries) {
                      if (e.direction == TransferDirection.download &&
                          e.tempRef != null) {
                        await queue.tempFiles.delete(e.tempRef!);
                        e.tempRef = null;
                      }
                    }
                  },
                  icon: const Icon(Icons.delete_outline),
                  label: const Text('Clear downloaded media cache'),
                ),
            ],
          ),
        );
      },
    );
  }
}

// ---------------------------------------------------------------------------
// Media viewer
// ---------------------------------------------------------------------------

/// Full-screen viewer. Real bytes do not exist yet, so photo/
/// video show an honest placeholder (zoomable), files show
/// metadata + safety, voice shows duration. Nothing pretends to
/// be the real media.
class MediaViewerScreen extends StatelessWidget {
  final AttachmentManifest manifest;
  final String? stateLabel;
  const MediaViewerScreen({super.key, required this.manifest, this.stateLabel});

  @override
  Widget build(BuildContext context) {
    final tokens = AddaTokens.of(context);
    final safety = assessMediaSafety(manifest);
    return Scaffold(
      appBar: AppBar(title: Text(manifest.name)),
      body: Column(
        children: [
          Expanded(
            child: InteractiveViewer(
              child: Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(attachmentIcon(manifest.kind), size: 96),
                    const SizedBox(height: 12),
                    Text(switch (manifest.kind) {
                      AttachmentKind.photo =>
                        'Photo preview unavailable — synthetic '
                            'transfer, no image fetched',
                      AttachmentKind.video =>
                        'Video playback unavailable — synthetic '
                            'transfer, no video fetched',
                      AttachmentKind.voice =>
                        'Voice note ${manifest.metaLabel}',
                      AttachmentKind.file => 'File preview unavailable',
                    }, textAlign: TextAlign.center),
                  ],
                ),
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('${manifest.metaLabel} · ${manifest.mimeType}'),
                Text(
                  manifest.encryptionState.label,
                  style: TextStyle(color: tokens.bubbleMeta),
                ),
                if (stateLabel != null) Text(stateLabel!),
                for (final reason in safety.reasons)
                  Text(
                    '⚠ $reason',
                    style: TextStyle(
                      color: safety.level == MediaSafetyLevel.blocked
                          ? Theme.of(context).colorScheme.error
                          : tokens.bubbleMeta,
                    ),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
