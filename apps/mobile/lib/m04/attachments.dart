import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../chrome_l10n.dart';
import '../core/l10n.dart';
import 'design_tokens.dart';
import 'media.dart';
import '../core/network.dart' show hasControlChars, parseStrictIso8601;
import 'storage.dart' show StorageBackend, formatBytes;

/// MA05 — A07 attachments and notifications (Android side).
///
/// HONESTY BOUNDARY: reviewed encryption (CP02) and production
/// media/push providers have not landed. Every transfer here is
/// a SYNTHETIC, on-device simulation of queue/state behaviour —
/// nothing is uploaded, downloaded or delivered, and the UI
/// says so ("Synthetic transfer — not uploaded"). Pickers,
/// notification permission and push tokens sit behind injectable
/// interfaces with labelled fakes; platform-channel providers
/// fail honestly until the native side exists (spec in
/// MA05_INTEGRATION.md). Notification content preview is OFF by
/// default (content-free notifications).

const syntheticTransferLabel = 'Synthetic transfer — not uploaded';
const syntheticDownloadLabel = 'Synthetic download — no file fetched';

// ---------------------------------------------------------------------------
// Attachment manifest
// ---------------------------------------------------------------------------

enum AttachmentKind { photo, video, file, voice }

enum AttachmentEncryptionState {
  /// Current state: no reviewed encryption; synthetic data only.
  syntheticUnencrypted,

  /// Reserved for Muse 1's reviewed library (CP02). Never set
  /// by current code paths.
  reviewedEncrypted,
}

extension AttachmentEncryptionLabel on AttachmentEncryptionState {
  String get label => switch (this) {
    AttachmentEncryptionState.syntheticUnencrypted =>
      'Not encrypted — synthetic data only',
    AttachmentEncryptionState.reviewedEncrypted => 'Encrypted (reviewed)',
  };

  /// MA79: display label in the chrome language. The
  /// reviewed state is reserved/unreachable; its English
  /// label above stays the single MA65-allowlisted copy.
  String labelFor({bool bangla = false}) => switch (this) {
    AttachmentEncryptionState.syntheticUnencrypted => mediaEncryptionLabel(
      bangla: bangla,
    ),
    AttachmentEncryptionState.reviewedEncrypted =>
      bangla ? 'এনক্রিপ্ট করা (পর্যালোচিত)' : label,
  };
}

/// Metadata-only attachment manifest, mirroring the network_dart
/// A07 ops (`attachment_reserve` room/blobRef/sizeBytes/kind,
/// `attachment_complete`, `attachment_list`): content never
/// travels in the manifest.
class AttachmentManifest {
  final AttachmentKind kind;
  final String name;
  final String mimeType;
  final int sizeBytes;
  final int? width;
  final int? height;
  final Duration? duration;
  final String? checksumSha256;
  final AttachmentEncryptionState encryptionState;

  const AttachmentManifest({
    required this.kind,
    required this.name,
    required this.mimeType,
    required this.sizeBytes,
    this.width,
    this.height,
    this.duration,
    this.checksumSha256,
    this.encryptionState = AttachmentEncryptionState.syntheticUnencrypted,
  });

  static const maxPhotoBytes = 25 * 1024 * 1024;
  static const maxVideoBytes = 200 * 1024 * 1024;
  static const maxFileBytes = 100 * 1024 * 1024;
  static const maxVoiceBytes = 25 * 1024 * 1024;

  static const _photoMimes = {'image/jpeg', 'image/png', 'image/webp'};
  static const _videoMimes = {'video/mp4', 'video/webm'};
  static const _fileMimes = {
    'application/pdf',
    'text/plain',
    'application/zip',
  };
  static const _voiceMimes = {'audio/ogg', 'audio/mp4', 'audio/mpeg'};

  int get maxBytes => switch (kind) {
    AttachmentKind.photo => maxPhotoBytes,
    AttachmentKind.video => maxVideoBytes,
    AttachmentKind.file => maxFileBytes,
    AttachmentKind.voice => maxVoiceBytes,
  };

  Set<String> get _allowedMimes => switch (kind) {
    AttachmentKind.photo => _photoMimes,
    AttachmentKind.video => _videoMimes,
    AttachmentKind.file => _fileMimes,
    AttachmentKind.voice => _voiceMimes,
  };

  /// Validation errors; empty means acceptable. Names must be a
  /// plain file name (no paths/traversal), size within the kind
  /// limit, mime allow-listed for the kind, checksum (when
  /// present) a lowercase sha256 hex digest.
  List<String> validate() {
    final errors = <String>[];
    if (name.trim().isEmpty ||
        name.contains('/') ||
        name.contains('\\') ||
        name.contains('..')) {
      errors.add('Invalid file name');
    }
    if (sizeBytes <= 0) errors.add('File is empty');
    if (sizeBytes > maxBytes) {
      errors.add(
        'Too large: ${formatBytes(sizeBytes)} '
        '(limit ${formatBytes(maxBytes)})',
      );
    }
    if (!_allowedMimes.contains(mimeType)) {
      errors.add('Unsupported type $mimeType for ${kind.name}');
    }
    if (kind == AttachmentKind.photo &&
        (width != null && width! <= 0 || height != null && height! <= 0)) {
      errors.add('Invalid photo dimensions');
    }
    if (kind == AttachmentKind.video &&
        duration != null &&
        duration! <= Duration.zero) {
      errors.add('Invalid video duration');
    }
    if (kind == AttachmentKind.voice &&
        (duration == null || duration! <= Duration.zero)) {
      errors.add('Voice note needs a duration');
    }
    final sum = checksumSha256;
    if (sum != null && !RegExp(r'^[0-9a-f]{64}$').hasMatch(sum)) {
      errors.add('Checksum must be sha256 hex');
    }
    return errors;
  }

  bool get isValid => validate().isEmpty;

  String get sizeLabel => formatBytes(sizeBytes);
  String get metaLabel => [
    sizeLabel,
    if (width != null && height != null) '$width×$height',
    if (duration != null)
      '${duration!.inMinutes}:${(duration!.inSeconds % 60).toString().padLeft(2, '0')}',
  ].join(' · ');

  Map<String, dynamic> toJson() => {
    'kind': kind.name,
    'name': name,
    'mime': mimeType,
    'size': sizeBytes,
    'width': width,
    'height': height,
    'durationMs': duration?.inMilliseconds,
    'checksum': checksumSha256,
    'encryption': encryptionState.name,
  };

  /// MA68: strict restore parse. Wrong-typed fields
  /// previously cast-crashed or coerced (double sizes
  /// truncated, negative/huge dimensions kept), and a
  /// manifest that enqueue() would reject (bad mime, empty
  /// or oversized file) was resurrected by restore.
  static AttachmentManifest? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final kind = AttachmentKind.values
        .where((k) => k.name == raw['kind'])
        .firstOrNull;
    final name = raw['name'];
    final mime = raw['mime'];
    final size = raw['size'];
    if (kind == null ||
        name is! String ||
        name.isEmpty ||
        name.length > 255 ||
        hasControlChars(name) ||
        mime is! String ||
        mime.length > 128 ||
        size is! int) {
      return null;
    }
    int? dim(Object? v) =>
        v == null ? null : (v is int && v > 0 && v <= 100000 ? v : -1);
    final width = dim(raw['width']);
    final height = dim(raw['height']);
    if (width == -1 || height == -1) return null;
    final durationRaw = raw['durationMs'];
    if (durationRaw != null &&
        (durationRaw is! int ||
            durationRaw < 0 ||
            durationRaw > 24 * 3600 * 1000)) {
      return null;
    }
    final checksum = raw['checksum'];
    if (checksum != null && checksum is! String) return null;
    final manifest = AttachmentManifest(
      kind: kind,
      name: name,
      mimeType: mime,
      sizeBytes: size,
      width: width,
      height: height,
      duration: durationRaw == null
          ? null
          : Duration(milliseconds: durationRaw as int),
      checksumSha256: checksum as String?,
      // MA65: stored JSON must never assert reviewed
      // encryption — no reviewed library is integrated, so
      // every manifest read back is synthetic/unencrypted
      // until CP02 lands and sets this from the engine.
      encryptionState: AttachmentEncryptionState.syntheticUnencrypted,
    );
    return manifest.isValid ? manifest : null;
  }
}

// ---------------------------------------------------------------------------
// Pickers
// ---------------------------------------------------------------------------

class AttachmentUnavailable implements Exception {
  final String message;
  const AttachmentUnavailable(this.message);
  @override
  String toString() => 'AttachmentUnavailable: $message';
}

sealed class PickResult {
  const PickResult();
}

class Picked extends PickResult {
  final AttachmentManifest manifest;

  /// Opaque local reference (content URI / temp path on device).
  /// Never a real path in synthetic mode.
  final String localRef;
  const Picked(this.manifest, this.localRef);
}

class PickCancelled extends PickResult {
  const PickCancelled();
}

class PickDenied extends PickResult {
  final bool permanently;
  const PickDenied({this.permanently = false});
}

/// Photo/video/file picking. Real implementation is native
/// (Photo Picker / SAF — no broad storage permission); see
/// MA05_INTEGRATION.md.
abstract interface class AttachmentPicker {
  String get label;
  Future<PickResult> pick(AttachmentKind kind);
}

/// Scripted fake for tests/preview. Returns fictional manifests;
/// labelled synthetic.
class FakeAttachmentPicker implements AttachmentPicker {
  final List<PickResult> script;
  FakeAttachmentPicker([List<PickResult>? script]) : script = [...?script];

  @override
  String get label => 'Synthetic picker — fictional files';

  static AttachmentManifest sample(AttachmentKind kind) => switch (kind) {
    AttachmentKind.photo => const AttachmentManifest(
      kind: AttachmentKind.photo,
      name: 'adda-sample-photo.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 1843200,
      width: 1600,
      height: 1200,
    ),
    AttachmentKind.video => const AttachmentManifest(
      kind: AttachmentKind.video,
      name: 'adda-sample-clip.mp4',
      mimeType: 'video/mp4',
      sizeBytes: 12582912,
      width: 1280,
      height: 720,
      duration: Duration(seconds: 42),
    ),
    AttachmentKind.file => const AttachmentManifest(
      kind: AttachmentKind.file,
      name: 'adda-sample-notes.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 262144,
    ),
    AttachmentKind.voice => const AttachmentManifest(
      kind: AttachmentKind.voice,
      name: 'adda-sample-voice.ogg',
      mimeType: 'audio/ogg',
      sizeBytes: 49152,
      duration: Duration(seconds: 12),
    ),
  };

  @override
  Future<PickResult> pick(AttachmentKind kind) async {
    if (script.isNotEmpty) return script.removeAt(0);
    return Picked(sample(kind), 'synthetic://${kind.name}/sample');
  }
}

/// Platform-channel picker (`adda/attachment_picker`). Fails
/// honestly until the native side exists; never fabricates a
/// picked file.
class PlatformChannelAttachmentPicker implements AttachmentPicker {
  static const _channel = MethodChannel('adda/attachment_picker');
  const PlatformChannelAttachmentPicker();
  @override
  String get label => 'System picker (native side pending)';
  @override
  Future<PickResult> pick(AttachmentKind kind) async {
    try {
      final raw = await _channel.invokeMapMethod<String, dynamic>('pick', {
        'kind': kind.name,
      });
      if (raw == null) return const PickCancelled();
      final manifest = AttachmentManifest.fromJson(raw['manifest']);
      if (manifest == null) {
        throw const AttachmentUnavailable('Picker returned no manifest');
      }
      return Picked(manifest, raw['localRef'] as String? ?? '');
    } on MissingPluginException {
      throw const AttachmentUnavailable(
        'Native picker is not implemented in this build',
      );
    } on PlatformException catch (e) {
      if (e.code == 'permission_denied') {
        return PickDenied(permanently: e.details == 'permanent');
      }
      throw AttachmentUnavailable(e.message ?? e.code);
    }
  }
}

// ---------------------------------------------------------------------------
// Transfer queue (upload + download, synthetic transport)
// ---------------------------------------------------------------------------

enum TransferDirection { upload, download }

enum TransferState { queued, active, paused, failed, cancelled, completed }

class AttachmentTransfer {
  final String clientId;
  final String room;
  final TransferDirection direction;
  final AttachmentManifest manifest;
  String caption;
  TransferState state;
  double progress; // 0..1
  int attempts;
  String? tempRef;
  final DateTime createdAt;

  AttachmentTransfer({
    required this.clientId,
    required this.room,
    required this.direction,
    required this.manifest,
    this.caption = '',
    this.state = TransferState.queued,
    this.progress = 0,
    this.attempts = 0,
    this.tempRef,
    required this.createdAt,
  });

  bool get isTerminal =>
      state == TransferState.cancelled || state == TransferState.completed;

  String get stateLabel => switch (state) {
    TransferState.queued => 'Queued',
    TransferState.active =>
      direction == TransferDirection.upload
          ? 'Sending (synthetic) ${(progress * 100).round()}%'
          : 'Downloading (synthetic) ${(progress * 100).round()}%',
    TransferState.paused => 'Paused',
    TransferState.failed => 'Failed — retry available',
    TransferState.cancelled => 'Cancelled',
    TransferState.completed =>
      direction == TransferDirection.upload
          ? 'Queued in synthetic outbox — not uploaded'
          : 'Synthetic copy ready — no file was fetched',
  };

  Map<String, dynamic> toJson() => {
    'clientId': clientId,
    'room': room,
    'direction': direction.name,
    'manifest': manifest.toJson(),
    'caption': caption,
    'state': state.name,
    'progress': progress,
    'attempts': attempts,
    'tempRef': tempRef,
    'createdAt': createdAt.toUtc().toIso8601String(),
  };

  /// MA68: strict restore parse (see manifest). Corrupt
  /// progress/attempts/direction/state/caption/tempRef and
  /// overflow created-at values drop the entry whole.
  static AttachmentTransfer? fromJson(Object? raw) {
    bool idOk(Object? v) =>
        v is String &&
        v.isNotEmpty &&
        v.length <= 128 &&
        v.trim() == v &&
        !hasControlChars(v);
    if (raw is! Map || !idOk(raw['clientId']) || !idOk(raw['room'])) {
      return null;
    }
    final manifest = AttachmentManifest.fromJson(raw['manifest']);
    if (manifest == null) return null;
    final direction = switch (raw['direction']) {
      'upload' => TransferDirection.upload,
      'download' => TransferDirection.download,
      _ => null,
    };
    if (direction == null) return null;
    var state = TransferState.values
        .where((s) => s.name == raw['state'])
        .firstOrNull;
    if (raw['state'] != null && state == null) return null;
    // A transfer active at shutdown restarts as queued, never
    // as completed: interruption must not fake success.
    if (state == TransferState.active) state = TransferState.queued;
    final caption = raw['caption'] ?? '';
    if (caption is! String || caption.runes.length > 4000) return null;
    final progressRaw = raw['progress'] ?? 0;
    if (progressRaw is! num ||
        !progressRaw.isFinite ||
        progressRaw < 0 ||
        progressRaw > 1) {
      return null;
    }
    final attempts = raw['attempts'] ?? 0;
    if (attempts is! int || attempts < 0 || attempts > 100) return null;
    final tempRef = raw['tempRef'];
    if (tempRef != null &&
        (tempRef is! String ||
            tempRef.length > 1024 ||
            hasControlChars(tempRef))) {
      return null;
    }
    final createdRaw = raw['createdAt'];
    final createdAt = createdRaw == null
        ? DateTime.fromMillisecondsSinceEpoch(0)
        : createdRaw is String
        ? parseStrictIso8601(createdRaw)?.toLocal()
        : null;
    if (createdAt == null) return null;
    return AttachmentTransfer(
      clientId: raw['clientId'] as String,
      room: raw['room'] as String,
      direction: direction,
      manifest: manifest,
      caption: caption,
      state: state ?? TransferState.queued,
      progress: progressRaw.toDouble(),
      attempts: attempts,
      tempRef: tempRef as String?,
      createdAt: createdAt,
    );
  }
}

/// Deterministic synthetic transport: each step advances
/// progress; can be scripted to fail. It moves no bytes.
class SyntheticTransferTransport {
  bool failNext = false;
  final double stepSize;
  SyntheticTransferTransport({this.stepSize = 0.34});
  String get label => syntheticTransferLabel;

  /// Returns false on (scripted) failure.
  bool step(AttachmentTransfer t) {
    if (failNext) {
      failNext = false;
      return false;
    }
    t.progress = (t.progress + stepSize).clamp(0, 1);
    return true;
  }
}

/// Secure temp-file custody for downloads. Real files live in
/// app-private cache with no external sharing until the user
/// explicitly opens/shares; cleanup on cancel/logout/revocation.
abstract interface class TempFileStore {
  String get label;
  Future<String> create(String clientId, String name);
  Future<void> delete(String ref);
  Future<void> deleteAll();
}

class InMemoryTempFileStore implements TempFileStore {
  final Set<String> refs = {};
  @override
  String get label => 'Synthetic temp store — no real files';
  @override
  Future<String> create(String clientId, String name) async {
    final ref = 'synthetic-temp://$clientId/$name';
    refs.add(ref);
    return ref;
  }

  @override
  Future<void> delete(String ref) async => refs.remove(ref);
  @override
  Future<void> deleteAll() async => refs.clear();
}

class PlatformChannelTempFileStore implements TempFileStore {
  static const _channel = MethodChannel('adda/temp_files');
  const PlatformChannelTempFileStore();
  @override
  String get label => 'App-private temp files (native side pending)';
  Future<T?> _call<T>(String method, [Map<String, dynamic>? args]) async {
    try {
      return await _channel.invokeMethod<T>(method, args);
    } on MissingPluginException {
      throw const AttachmentUnavailable(
        'Native temp-file store is not implemented in this build',
      );
    }
  }

  @override
  Future<String> create(String clientId, String name) async =>
      await _call<String>('create', {'clientId': clientId, 'name': name}) ??
      (throw const AttachmentUnavailable('No temp file created'));
  @override
  Future<void> delete(String ref) => _call<void>('delete', {'ref': ref});
  @override
  Future<void> deleteAll() => _call<void>('deleteAll');
}

/// Per-account transfer queue. Reuses MA04 outbox patterns:
/// stable clientId dedupe, per-room ordering (a later transfer
/// in a room never overtakes an earlier unfinished one),
/// restart persistence of the synthetic manifest, retry/cancel.
class AttachmentQueue extends ChangeNotifier {
  /// MA48: retained terminal (completed/cancelled) entries are
  /// capped; non-terminal entries are never pruned. Without a
  /// bound the queue and every _persist() encode grew forever.
  static const maxRetainedTerminal = 200;

  /// MA107: total queue bound, mirroring the restore cap.
  /// Non-terminal entries were previously unbounded, so the
  /// queue (and every persisted encode) grew forever.
  static const maxEntries = 1000;

  void _pruneTerminal() {
    var terminal = _entries.where((e) => e.isTerminal).length;
    if (terminal <= maxRetainedTerminal) return;
    _entries.removeWhere((e) {
      if (e.isTerminal && terminal > maxRetainedTerminal) {
        terminal--;
        return true;
      }
      return false;
    });
  }

  final String accountId;
  final StorageBackend? backend;
  final SyntheticTransferTransport transport;
  final TempFileStore tempFiles;
  final List<AttachmentTransfer> _entries = [];

  AttachmentQueue({
    required this.accountId,
    this.backend,
    SyntheticTransferTransport? transport,
    TempFileStore? tempFiles,
  }) : transport = transport ?? SyntheticTransferTransport(),
       tempFiles = tempFiles ?? InMemoryTempFileStore();

  List<AttachmentTransfer> get entries => List.unmodifiable(_entries);
  List<AttachmentTransfer> forRoom(String room) => [
    for (final e in _entries)
      if (e.room == room) e,
  ];

  String get _key =>
      'adda.ma05.${base64Url.encode(utf8.encode(accountId)).replaceAll('=', '')}.transfers';

  /// Enqueue; same clientId dedupes (returns existing entry).
  /// Invalid manifests are rejected with [ArgumentError].
  AttachmentTransfer enqueue(AttachmentTransfer entry) {
    final errors = entry.manifest.validate();
    if (errors.isNotEmpty) throw ArgumentError(errors.join('; '));
    // MA71: restore drops transfers whose caption exceeds
    // 4000 runes, so accepting one here silently lost the
    // whole queued transfer on restart. Reject up front.
    if (entry.caption.runes.length > 4000) {
      throw ArgumentError('caption exceeds 4000 characters');
    }
    final existing = _entries
        .where((e) => e.clientId == entry.clientId)
        .firstOrNull;
    if (existing != null) return existing;
    _pruneTerminal();
    if (_entries.length >= maxEntries) {
      throw ArgumentError('transfer queue full (1000 max)');
    }
    _entries.add(entry);
    _persist();
    notifyListeners();
    return entry;
  }

  AttachmentTransfer? _head(String room) =>
      _entries.where((e) => e.room == room && !e.isTerminal).firstOrNull;

  /// Advance the head transfer for [room] by one synthetic step.
  /// Returns the entry advanced, or null when the room queue is
  /// empty/paused/failed (ordering: nothing overtakes the head).
  Future<AttachmentTransfer?> processNext(String room) async {
    final head = _head(room);
    if (head == null ||
        head.state == TransferState.paused ||
        head.state == TransferState.failed) {
      return null;
    }
    head.state = TransferState.active;
    if (!transport.step(head)) {
      head.attempts++;
      head.state = TransferState.failed;
      _persist();
      notifyListeners();
      return head;
    }
    if (head.progress >= 1) {
      head.state = TransferState.completed;
      if (head.direction == TransferDirection.download) {
        head.tempRef = await tempFiles.create(
          head.clientId,
          head.manifest.name,
        );
      }
    }
    _persist();
    notifyListeners();
    return head;
  }

  /// Drive a room queue to completion/failure (synthetic steps).
  Future<void> drain(String room) async {
    while (true) {
      final head = _head(room);
      if (head == null ||
          head.state == TransferState.paused ||
          head.state == TransferState.failed) {
        return;
      }
      await processNext(room);
    }
  }

  void pause(String clientId) => _mutate(clientId, (e) {
    if (!e.isTerminal) e.state = TransferState.paused;
  });

  void resume(String clientId) => _mutate(clientId, (e) {
    if (e.state == TransferState.paused) e.state = TransferState.queued;
  });

  /// Manual retry reuses the same clientId (dedupe-safe).
  void retry(String clientId) => _mutate(clientId, (e) {
    if (e.state == TransferState.failed) {
      e.state = TransferState.queued;
      e.progress = 0;
    }
  });

  Future<void> cancel(String clientId) async {
    final e = _entries.where((x) => x.clientId == clientId).firstOrNull;
    if (e == null || e.isTerminal) return;
    e.state = TransferState.cancelled;
    if (e.tempRef != null) {
      await tempFiles.delete(e.tempRef!);
      e.tempRef = null;
    }
    _persist();
    notifyListeners();
  }

  void _mutate(String clientId, void Function(AttachmentTransfer) f) {
    final e = _entries.where((x) => x.clientId == clientId).firstOrNull;
    if (e == null) return;
    f(e);
    _persist();
    notifyListeners();
  }

  Future<void> _persist() async {
    final b = backend;
    if (b == null) return;
    await b.write(_key, jsonEncode([for (final e in _entries) e.toJson()]));
  }

  /// Restore persisted queue after restart. Corrupt data
  /// starts clean (labelled by caller via return value
  /// false).
  ///
  /// MA68: the payload is validated into a local list first
  /// (bounded, duplicate-free) and only then swapped in.
  /// Previously a corrupt payload returned false while
  /// leaving prior entries in place and the corrupt key on
  /// disk to resurrect next launch; a partially corrupt list
  /// kept its corrupt entries. Now corrupt entries are
  /// dropped and the cleaned queue rewritten, and a wholly
  /// corrupt payload clears entries and deletes the key.
  Future<bool> restore() async {
    final b = backend;
    if (b == null) return true;
    final String? raw;
    try {
      raw = await b.read(_key);
    } catch (_) {
      return false; // transient: keep in-memory queue
    }
    if (raw == null || raw.isEmpty) return true;
    try {
      if (raw.length > 1024 * 1024) {
        throw const FormatException('oversized transfer queue');
      }
      final decoded = jsonDecode(raw);
      if (decoded is! List) return await _clearCorrupt(b);
      final parsed = <AttachmentTransfer>[];
      final seen = <String>{};
      var dropped = false;
      for (final e in decoded) {
        final entry = AttachmentTransfer.fromJson(e);
        if (entry == null ||
            parsed.length >= maxEntries ||
            !seen.add(entry.clientId)) {
          dropped = true;
          continue;
        }
        parsed.add(entry);
      }
      _entries
        ..clear()
        ..addAll(parsed);
      final beforePrune = _entries.length;
      _pruneTerminal();
      if (dropped || _entries.length != beforePrune) {
        await _persist();
      }
      notifyListeners();
      return true;
    } catch (_) {
      return _clearCorrupt(b);
    }
  }

  Future<bool> _clearCorrupt(StorageBackend b) async {
    _entries.clear();
    try {
      await b.delete(_key);
    } catch (_) {}
    notifyListeners();
    return false;
  }

  /// Logout/revocation: wipe queue + temp files for this account.
  Future<void> wipe() async {
    _entries.clear();
    await tempFiles.deleteAll();
    await backend?.delete(_key);
    notifyListeners();
  }
}

/// Shared preview queue (fictional data) for thread/composer UI.
final previewAttachmentQueue = AttachmentQueue(accountId: 'preview');

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

enum NotificationPermissionState { unknown, granted, denied, permanentlyDenied }

/// MA84: permission-state copy in the chrome language,
/// picked at display time. English is byte-identical to the
/// previous settings-screen labels; `granted` stays labelled
/// synthetic because no real system grant is wired.
String notificationPermissionLabel(
  NotificationPermissionState state, {
  bool bangla = false,
}) => switch (state) {
  NotificationPermissionState.unknown => chromeFor(
    bangla,
    'Not requested yet',
    'এখনো চাওয়া হয়নি',
  ),
  NotificationPermissionState.granted => chromeFor(
    bangla,
    'Allowed (synthetic)',
    'অনুমতি দেওয়া (কৃত্রিম)',
  ),
  NotificationPermissionState.denied => chromeFor(
    bangla,
    'Denied — you can ask again',
    'প্রত্যাখ্যাত — আবার চাইতে পারবেন',
  ),
  NotificationPermissionState.permanentlyDenied => chromeFor(
    bangla,
    'Permanently denied — enable in system Settings',
    'স্থায়ীভাবে প্রত্যাখ্যাত — সিস্টেম সেটিংসে চালু করুন',
  ),
};

/// MA84: display form of a permission gateway's [label].
/// Known synthetic/platform labels translate; an unknown
/// label renders generic honest copy in both languages —
/// raw label text is never echoed (a future real adapter
/// adds its label here rather than passing free text).
String notificationGatewayLabel(String label, {bool bangla = false}) =>
    switch (label) {
      'Synthetic permission — no system prompt' => chromeFor(
        bangla,
        label,
        'কৃত্রিম অনুমতি — সিস্টেম প্রম্পট নেই',
      ),
      'Android notifications (native side pending)' => chromeFor(
        bangla,
        label,
        'Android নোটিফিকেশন (নেটিভ অংশ এখনো আসেনি)',
      ),
      _ => chromeFor(
        bangla,
        'Notification permission (preview)',
        'নোটিফিকেশন অনুমতি (প্রিভিউ)',
      ),
    };

/// MA84: display form of a push-token registry's [label];
/// same known/unknown rule as [notificationGatewayLabel].
/// No label here claims delivery.
String pushTokenRegistryLabel(String label, {bool bangla = false}) =>
    switch (label) {
      'Synthetic push token — no delivery' => chromeFor(
        bangla,
        label,
        'কৃত্রিম পুশ টোকেন — ডেলিভারি হয় না',
      ),
      'Provider push token (native side pending)' => chromeFor(
        bangla,
        label,
        'প্রদানকারীর পুশ টোকেন (নেটিভ অংশ এখনো আসেনি)',
      ),
      _ => chromeFor(
        bangla,
        'Push token (preview) — delivery not active',
        'পুশ টোকেন (প্রিভিউ) — ডেলিভারি চালু নয়',
      ),
    };

abstract interface class NotificationPermissionGateway {
  String get label;
  Future<NotificationPermissionState> status();
  Future<NotificationPermissionState> request();
  Future<void> openSettings();
}

/// Scripted fake; labelled, grants nothing real.
class FakeNotificationPermissionGateway
    implements NotificationPermissionGateway {
  NotificationPermissionState state;
  NotificationPermissionState onRequest;
  bool settingsOpened = false;
  FakeNotificationPermissionGateway({
    this.state = NotificationPermissionState.unknown,
    this.onRequest = NotificationPermissionState.granted,
  });
  @override
  String get label => 'Synthetic permission — no system prompt';
  @override
  Future<NotificationPermissionState> status() async => state;
  @override
  Future<NotificationPermissionState> request() async => state = onRequest;
  @override
  Future<void> openSettings() async => settingsOpened = true;
}

class PlatformChannelNotificationGateway
    implements NotificationPermissionGateway {
  static const _channel = MethodChannel('adda/notifications');
  const PlatformChannelNotificationGateway();
  @override
  String get label => 'Android notifications (native side pending)';
  Future<NotificationPermissionState> _state(String method) async {
    try {
      final raw = await _channel.invokeMethod<String>(method);
      return NotificationPermissionState.values
              .where((s) => s.name == raw)
              .firstOrNull ??
          NotificationPermissionState.unknown;
    } on MissingPluginException {
      throw const AttachmentUnavailable(
        'Native notification channel is not implemented in this build',
      );
    }
  }

  @override
  Future<NotificationPermissionState> status() => _state('permissionStatus');
  @override
  Future<NotificationPermissionState> request() => _state('requestPermission');
  @override
  Future<void> openSettings() async {
    try {
      await _channel.invokeMethod<void>('openSettings');
    } on MissingPluginException {
      throw const AttachmentUnavailable(
        'Native notification channel is not implemented in this build',
      );
    }
  }
}

/// Notification preferences. Content preview defaults OFF:
/// notifications are content-free ("New message in Adda") until
/// the user explicitly opts in. Quiet hours is a labelled
/// placeholder completed in MA06.
class NotificationPrefs extends ChangeNotifier {
  bool enabled = true;
  bool contentPreview = false;
  bool quietHoursEnabled = false; // MA06 completes scheduling
  final Set<String> mutedRooms = {};

  /// MA107: bounded mute set. Returns false when the room
  /// id is malformed or the cap is reached (existing mutes
  /// are never evicted silently to make room).
  static const maxMutedRooms = 1000;

  bool setRoomMuted(String room, bool muted) {
    if (room.isEmpty ||
        room.length > 128 ||
        room.trim() != room ||
        hasControlChars(room)) {
      return false;
    }
    if (!muted) {
      mutedRooms.remove(room);
      notifyListeners();
      return true;
    }
    if (!mutedRooms.contains(room) && mutedRooms.length >= maxMutedRooms) {
      return false;
    }
    mutedRooms.add(room);
    notifyListeners();
    return true;
  }

  bool shouldNotify(String room, {bool archived = false}) =>
      enabled && !archived && !mutedRooms.contains(room);

  /// Content-free by default; sender/text only with opt-in.
  /// MA84: chrome copy follows [bangla]; sender/text are
  /// user content and pass through only with opt-in.
  String notificationText({String? sender, String? text, bool bangla = false}) {
    if (!contentPreview) {
      return chromeFor(bangla, 'New message in Adda', 'Adda-তে নতুন বার্তা');
    }
    // MA107: lock-screen text is bounded and shape-filtered
    // even with preview opt-in; a control-char/huge sender
    // falls back to the content-free form.
    String bounded(String value, int maxRunes) {
      final runes = value.runes;
      return runes.length <= maxRunes
          ? value
          : '${String.fromCharCodes(runes.take(maxRunes))}…';
    }

    final cleanSender =
        sender != null && sender.trim().isNotEmpty && !hasControlChars(sender)
        ? bounded(sender.trim(), 64)
        : null;
    final who = cleanSender ?? chromeFor(bangla, 'Someone', 'কেউ');
    if (text == null || text.isEmpty || hasControlChars(text)) {
      return chromeFor(
        bangla,
        '$who sent a message',
        '$who একটি বার্তা পাঠিয়েছেন',
      );
    }
    return '$who: ${bounded(text, 200)}';
  }

  void update(void Function() f) {
    f();
    notifyListeners();
  }
}

/// Badge count: unread excluding muted/archived rooms.
///
/// MA107: bounded scan and clamped counts — a negative
/// unread must not subtract from the badge, a huge one must
/// not overflow it, and an unbounded iterable is not walked
/// forever.
const maxNotificationBadge = 9999;

int notificationBadgeCount(
  Iterable<({int unread, bool muted, bool archived})> rooms,
) {
  var sum = 0;
  for (final r in rooms.take(10000)) {
    if (r.muted || r.archived || r.unread <= 0) continue;
    sum += r.unread > maxNotificationBadge ? maxNotificationBadge : r.unread;
    if (sum >= maxNotificationBadge) return maxNotificationBadge;
  }
  return sum;
}

class PendingNotification {
  final String room;
  final String roomTitle;
  final int count;
  const PendingNotification(this.room, this.roomTitle, this.count);
}

/// Group pending notifications per room with a content-free
/// summary unless preview is opted in.
///
/// MA107: input is capped/deduped/shape-filtered and counts
/// are clamped; at most [maxNotificationSummaries] room
/// summaries render, with an honest "+N more chats" line
/// instead of silently dropping the rest.
const maxNotificationSummaries = 20;

List<String> groupNotificationSummaries(
  List<PendingNotification> pending,
  NotificationPrefs prefs, {
  bool bangla = false,
}) {
  final byRoom = <String, PendingNotification>{};
  for (final p in pending.take(1000)) {
    if (p.room.isEmpty ||
        p.room.length > 128 ||
        p.room.trim() != p.room ||
        hasControlChars(p.room) ||
        p.count <= 0) {
      continue;
    }
    final count = p.count > maxNotificationBadge
        ? maxNotificationBadge
        : p.count;
    final prev = byRoom[p.room];
    final total = (prev?.count ?? 0) + count;
    byRoom[p.room] = PendingNotification(
      p.room,
      // A malformed/huge title never reaches the lock screen,
      // even with preview opt-in.
      p.roomTitle.trim().isNotEmpty &&
              p.roomTitle.length <= 256 &&
              !hasControlChars(p.roomTitle)
          ? p.roomTitle
          : (prev?.roomTitle ?? ''),
      total > maxNotificationBadge ? maxNotificationBadge : total,
    );
  }
  final rooms = byRoom.values.toList()
    ..sort((a, b) {
      final byCount = b.count.compareTo(a.count);
      return byCount != 0 ? byCount : a.room.compareTo(b.room);
    });
  final shown = rooms.take(maxNotificationSummaries);
  final more = rooms.length - shown.length;
  return [
    for (final p in shown)
      if (bangla)
        // MA84: Bengali digits; room title is user content
        // and appears only with preview opt-in.
        prefs.contentPreview && p.roomTitle.isNotEmpty
            ? '${bnDigits('${p.count}')}টি নতুন বার্তা ${p.roomTitle}-এ'
            : 'Adda-তে ${bnDigits('${p.count}')}টি নতুন বার্তা'
      else if (!prefs.contentPreview || p.roomTitle.isEmpty)
        '${p.count} new message${p.count == 1 ? '' : 's'} in Adda'
      else
        '${p.count} new message${p.count == 1 ? '' : 's'} in ${p.roomTitle}',
    if (more > 0)
      bangla
          ? 'আরও ${bnDigits('$more')}টি চ্যাটে নতুন বার্তা'
          : 'New messages in $more more chat${more == 1 ? '' : 's'}',
  ];
}

// ---------------------------------------------------------------------------
// Push token lifecycle
// ---------------------------------------------------------------------------

/// Display label for a push token (MA46). Raw tokens are
/// neither persisted nor retained after registration, and no
/// fragment of one is ever shown in UI or logs — so this
/// reports that plainly instead of masking fragments.
String maskPushToken(String? token, {bool bangla = false}) {
  if (token == null || token.isEmpty) {
    return chromeFor(bangla, 'Not registered', 'নিবন্ধিত নয়');
  }
  return chromeFor(
    bangla,
    'Registered (token not stored)',
    'নিবন্ধিত (টোকেন সংরক্ষণ করা হয় না)',
  );
}

/// Token source for the preview/local path. Implementations
/// must not persist a raw provider token in the Dart layer:
/// a real token is passed transiently to backend
/// registration (hash-only server-side) and then discarded
/// by the caller (see PushRegistrationController, MA46).
/// [unregister] deletes the client-side registration for the
/// account; sign-out/revocation/switch hooks call it
/// best-effort where wired.
abstract interface class PushTokenRegistry {
  String get label;
  bool get isSynthetic;
  Future<String?> register(String accountId);
  Future<String?> rotate(String accountId);
  Future<void> unregister(String accountId);
}

/// Synthetic token registry: issues clearly-marked fake
/// tokens, delivers nothing. The in-memory map holds
/// synthetic values only — never a raw provider token — and
/// [unregister] removes the account's entry.
class FakePushTokenRegistry implements PushTokenRegistry {
  final Map<String, String> _tokens = {};
  int _generation = 0;

  /// MA107: synthetic registry is bounded per account set.
  static const maxAccounts = 100;
  @override
  String get label => 'Synthetic push token — no delivery';
  @override
  bool get isSynthetic => true;
  bool _accountOk(String accountId) =>
      accountId.isNotEmpty &&
      accountId.length <= 128 &&
      accountId.trim() == accountId &&
      !hasControlChars(accountId);

  @override
  Future<String?> register(String accountId) async {
    if (!_accountOk(accountId)) return null;
    if (!_tokens.containsKey(accountId) && _tokens.length >= maxAccounts) {
      return null;
    }
    return _tokens[accountId] ??= 'synthetic-token-$accountId-${++_generation}';
  }

  @override
  Future<String?> rotate(String accountId) async {
    if (!_accountOk(accountId)) return null;
    if (!_tokens.containsKey(accountId) && _tokens.length >= maxAccounts) {
      return null;
    }
    return _tokens[accountId] = 'synthetic-token-$accountId-${++_generation}';
  }

  @override
  Future<void> unregister(String accountId) async => _tokens.remove(accountId);
  String? tokenFor(String accountId) => _tokens[accountId];
}

/// Native provider token source (native side pending). The
/// Dart layer retains and persists nothing; callers discard
/// any returned raw token after backend registration.
class PlatformChannelPushTokenRegistry implements PushTokenRegistry {
  static const _channel = MethodChannel('adda/push_token');
  const PlatformChannelPushTokenRegistry();
  @override
  String get label => 'Provider push token (native side pending)';
  @override
  bool get isSynthetic => false;
  Future<String?> _call(String method, String accountId) async {
    try {
      return await _channel.invokeMethod<String>(method, {
        'accountId': accountId,
      });
    } on MissingPluginException {
      throw const AttachmentUnavailable(
        'Push provider is not configured in this build',
      );
    }
  }

  @override
  Future<String?> register(String accountId) => _call('register', accountId);
  @override
  Future<String?> rotate(String accountId) => _call('rotate', accountId);
  @override
  Future<void> unregister(String accountId) async {
    await _call('unregister', accountId);
  }
}

// ---------------------------------------------------------------------------
// Notification tap routing
// ---------------------------------------------------------------------------

class NotificationRoute {
  final String room;
  const NotificationRoute(this.room);
}

/// Parse a notification tap payload. Only type=message,
/// room=id routes; malformed payloads and any payload
/// carrying sensitive keys are rejected (null + reason).
({NotificationRoute? route, String? error}) parseNotificationRoute(
  Object? payload,
) {
  if (payload is! Map) return (route: null, error: 'Malformed payload');
  const sensitive = {'token', 'access', 'password', 'envelope', 'text'};
  if (payload.keys.any((k) => sensitive.contains(k))) {
    return (route: null, error: 'Payload carries sensitive data');
  }
  if (payload['type'] != 'message') {
    return (route: null, error: 'Unknown notification type');
  }
  final room = payload['room'];
  if (room is! String || !RegExp(r'^[A-Za-z0-9_-]{1,64}$').hasMatch(room)) {
    return (route: null, error: 'Invalid room');
  }
  return (route: NotificationRoute(room), error: null);
}

/// MA84: display copy for a [parseNotificationRoute] error.
/// Known reasons translate; anything else renders generic
/// copy in both languages — raw payload/error text is
/// never echoed.
String notificationRouteErrorLabel(String? error, {bool bangla = false}) =>
    switch (error) {
      'Malformed payload' => chromeFor(
        bangla,
        'Malformed payload',
        'ত্রুটিপূর্ণ পেলোড',
      ),
      'Payload carries sensitive data' => chromeFor(
        bangla,
        'Payload carries sensitive data',
        'পেলোডে সংবেদনশীল ডেটা আছে',
      ),
      'Unknown notification type' => chromeFor(
        bangla,
        'Unknown notification type',
        'অজানা নোটিফিকেশনের ধরন',
      ),
      'Invalid room' => chromeFor(bangla, 'Invalid room', 'অবৈধ রুম'),
      _ => chromeFor(
        bangla,
        'That notification could not be opened.',
        'ওই নোটিফিকেশনটি খোলা যায়নি।',
      ),
    };

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------

IconData attachmentIcon(AttachmentKind kind) => switch (kind) {
  AttachmentKind.photo => Icons.image_outlined,
  AttachmentKind.video => Icons.videocam_outlined,
  AttachmentKind.file => Icons.insert_drive_file_outlined,
  AttachmentKind.voice => Icons.mic_none_outlined,
};

/// Attachment card with transfer state and actions. Open/share
/// stay gated while transfers are synthetic.
class AttachmentCard extends StatelessWidget {
  final AttachmentTransfer transfer;
  final AttachmentQueue? queue;
  const AttachmentCard({super.key, required this.transfer, this.queue});

  @override
  Widget build(BuildContext context) {
    final q = queue;
    if (q != null) {
      return AnimatedBuilder(
        animation: q,
        builder: (context, _) => _buildCard(context),
      );
    }
    return _buildCard(context);
  }

  Widget _buildCard(BuildContext context) {
    final t = transfer;
    final tokens = AddaTokens.of(context);
    // MA79: state/synthetic/encryption labels render in the
    // chrome language (they were English-only), and a
    // completed card announces as a button that opens the
    // synthetic viewer instead of an unlabelled tap target.
    final bangla = context.appLanguage.usesBanglaChrome;
    final download = t.direction == TransferDirection.download;
    final state = transferStateLabel(
      t.state.name,
      bangla: bangla,
      download: download,
      percent: (t.progress * 100).round(),
    );
    final synthetic = mediaSyntheticLabel(bangla: bangla, download: download);
    final encryption = t.manifest.encryptionState.labelFor(bangla: bangla);
    final completed = t.state == TransferState.completed;
    void openViewer() => Navigator.push(
      context,
      MaterialPageRoute<void>(
        builder: (_) =>
            MediaViewerScreen(manifest: t.manifest, stateLabel: state),
      ),
    );
    return Semantics(
      container: true,
      button: completed,
      onTap: completed ? openViewer : null,
      label: chrome(
        context,
        '${attachmentKindLabel(t.manifest.kind.name)} attachment '
            '${t.manifest.name}, $state. $synthetic. $encryption',
        '${attachmentKindLabel(t.manifest.kind.name, bangla: true)} সংযুক্তি '
            '${t.manifest.name}, $state। $synthetic। $encryption',
      ),
      child: GestureDetector(
        onTap: completed ? openViewer : null,
        child: Container(
          margin: const EdgeInsets.symmetric(vertical: 4),
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: tokens.quoteSurface,
            borderRadius: BorderRadius.circular(AddaRadius.md),
            border: Border.all(
              color: Theme.of(
                context,
              ).colorScheme.outlineVariant.withValues(alpha: .4),
            ),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              // Visual copy is in the card announcement above;
              // action buttons below stay separate stops.
              ExcludeSemantics(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Icon(attachmentIcon(t.manifest.kind), size: 28),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                t.manifest.name,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                              Text(
                                t.manifest.metaLabel,
                                style: TextStyle(
                                  fontSize: 12,
                                  color: tokens.bubbleMeta,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ],
                    ),
                    if (t.caption.isNotEmpty)
                      Padding(
                        padding: const EdgeInsets.only(top: 6),
                        child: Text(t.caption),
                      ),
                    const SizedBox(height: 8),
                    if (t.state == TransferState.active ||
                        t.state == TransferState.queued)
                      LinearProgressIndicator(
                        value: t.progress == 0 ? null : t.progress,
                      ),
                    const SizedBox(height: 6),
                    Text(state, style: const TextStyle(fontSize: 12.5)),
                    Text(
                      synthetic,
                      style: TextStyle(
                        fontSize: 11.5,
                        color: tokens.bubbleMeta,
                      ),
                    ),
                    Text(
                      encryption,
                      style: TextStyle(
                        fontSize: 11.5,
                        color: tokens.bubbleMeta,
                      ),
                    ),
                    if (completed)
                      Padding(
                        padding: const EdgeInsets.only(top: 4),
                        child: Text(
                          chrome(
                            context,
                            'Open / share unavailable until real media '
                                'transfer lands.',
                            'আসল মিডিয়া স্থানান্তর না আসা পর্যন্ত খোলা / '
                                'শেয়ার করা যাবে না।',
                          ),
                          style: const TextStyle(fontSize: 11.5),
                        ),
                      ),
                  ],
                ),
              ),
              if (queue != null && !t.isTerminal)
                Wrap(
                  spacing: 4,
                  children: [
                    if (t.state == TransferState.failed)
                      TextButton(
                        style: TextButton.styleFrom(
                          minimumSize: const Size(48, 48),
                        ),
                        onPressed: () => queue!.retry(t.clientId),
                        child: Text(
                          chrome(context, 'Retry', 'আবার চেষ্টা করুন'),
                        ),
                      ),
                    if (t.state == TransferState.paused)
                      TextButton(
                        style: TextButton.styleFrom(
                          minimumSize: const Size(48, 48),
                        ),
                        onPressed: () => queue!.resume(t.clientId),
                        child: Text(
                          chrome(context, 'Resume', 'আবার শুরু করুন'),
                        ),
                      )
                    else if (t.state != TransferState.failed)
                      TextButton(
                        style: TextButton.styleFrom(
                          minimumSize: const Size(48, 48),
                        ),
                        onPressed: () => queue!.pause(t.clientId),
                        child: Text(chrome(context, 'Pause', 'থামান')),
                      ),
                    TextButton(
                      style: TextButton.styleFrom(
                        minimumSize: const Size(48, 48),
                      ),
                      onPressed: () => queue!.cancel(t.clientId),
                      child: Text(chrome(context, 'Cancel', 'বাতিল করুন')),
                    ),
                  ],
                ),
            ],
          ),
        ),
      ),
    );
  }
}

/// MA79: Bangla form of a manifest/contract validation error
/// for the preview sheet. English (and any unknown error) is
/// returned unchanged; sizes/mime types are carried over, so
/// a blocked file still says exactly why in both languages.
String localizedManifestError(String error, {bool bangla = false}) {
  if (!bangla) return error;
  final tooLarge = RegExp(
    r'^Too large: (.+) \(limit (.+)\)$',
  ).firstMatch(error);
  if (tooLarge != null) {
    return 'অনেক বড়: ${tooLarge.group(1)} (সীমা ${tooLarge.group(2)})';
  }
  final server = RegExp(
    r'^Too large for the server: (.+) \(server limit (.+)\)$',
  ).firstMatch(error);
  if (server != null) {
    return 'সার্ভারের জন্য অনেক বড়: ${server.group(1)} '
        '(সার্ভারের সীমা ${server.group(2)})';
  }
  final unsupported = RegExp(
    r'^Unsupported type (\S+) for (\w+)$',
  ).firstMatch(error);
  if (unsupported != null) {
    return '${attachmentKindLabel(unsupported.group(2)!, bangla: true)}-এর '
        'জন্য ${unsupported.group(1)} ধরন সমর্থিত নয়';
  }
  return switch (error) {
    'Invalid file name' => 'ফাইলের নাম ঠিক নয়',
    'File is empty' => 'ফাইলটি খালি',
    'Invalid photo dimensions' => 'ছবির মাপ ঠিক নয়',
    'Invalid video duration' => 'ভিডিওর দৈর্ঘ্য ঠিক নয়',
    'Voice note needs a duration' => 'ভয়েস নোটের দৈর্ঘ্য দরকার',
    'Checksum must be sha256 hex' => 'চেকসাম sha256 হেক্স হতে হবে',
    _ => error,
  };
}

/// Preview sheet after picking: manifest, caption, remove /
/// replace, and the synthetic-send action.
class AttachmentPreviewSheet extends StatefulWidget {
  final Picked picked;
  final VoidCallback onRemove;
  final VoidCallback onReplace;
  final ValueChanged<String> onSendSynthetic;
  const AttachmentPreviewSheet({
    super.key,
    required this.picked,
    required this.onRemove,
    required this.onReplace,
    required this.onSendSynthetic,
  });

  @override
  State<AttachmentPreviewSheet> createState() => _AttachmentPreviewSheetState();
}

class _AttachmentPreviewSheetState extends State<AttachmentPreviewSheet> {
  final _caption = TextEditingController();
  // MA71: one queue action per preview — a double tap used
  // to enqueue duplicate synthetic transfers (fresh clientId
  // per tap in the flow below).
  bool _queued = false;
  @override
  void dispose() {
    _caption.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final m = widget.picked.manifest;
    final safety = assessMediaSafety(m);
    final bangla = context.appLanguage.usesBanglaChrome;
    // MA79: blocked reasons + validation errors render in
    // Bangla; the queue action stays disabled either way.
    final errors = [
      for (final e in m.validate()) localizedManifestError(e, bangla: bangla),
      for (final e in serverContractErrors(m))
        localizedManifestError(e, bangla: bangla),
      if (safety.level == MediaSafetyLevel.blocked)
        for (var i = 0; i < safety.reasons.length; i++)
          mediaSafetyReasonLabel(
            i < safety.reasonCodes.length ? safety.reasonCodes[i] : '',
            safety.reasons[i],
            bangla: bangla,
          ),
    ];
    return SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                ExcludeSemantics(child: Icon(attachmentIcon(m.kind), size: 36)),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        m.name,
                        style: const TextStyle(fontWeight: FontWeight.w700),
                      ),
                      Text('${m.metaLabel} · ${m.mimeType}'),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            if (safety.level == MediaSafetyLevel.warning)
              for (var i = 0; i < safety.reasons.length; i++)
                Text(
                  '⚠ ${mediaSafetyReasonLabel(i < safety.reasonCodes.length ? safety.reasonCodes[i] : '', safety.reasons[i], bangla: bangla)}',
                ),
            Text(m.encryptionState.labelFor(bangla: bangla)),
            Text(mediaSyntheticLabel(bangla: bangla)),
            if (errors.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                // MA108: errors are announced, not just coloured.
                child: Semantics(
                  container: true,
                  liveRegion: true,
                  child: Text(
                    errors.join('\n'),
                    style: TextStyle(
                      color: Theme.of(context).colorScheme.error,
                    ),
                  ),
                ),
              ),
            const SizedBox(height: 12),
            TextField(
              controller: _caption,
              onChanged: (_) => setState(() {}),
              decoration: InputDecoration(
                labelText: chrome(
                  context,
                  'Caption (optional)',
                  'ক্যাপশন (ঐচ্ছিক)',
                ),
                border: const OutlineInputBorder(),
              ),
            ),
            if (_caption.text.trim().runes.length > 4000)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Semantics(
                  container: true,
                  liveRegion: true,
                  child: Text(
                    chrome(
                      context,
                      'Caption is too long (4000 characters max).',
                      'ক্যাপশন বেশি লম্বা (সর্বোচ্চ ৪,০০০ অক্ষর)।',
                    ),
                    style: TextStyle(
                      color: Theme.of(context).colorScheme.error,
                    ),
                  ),
                ),
              ),
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              children: [
                OutlinedButton(
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(48, 48),
                  ),
                  onPressed: widget.onRemove,
                  child: Text(chrome(context, 'Remove', 'সরান')),
                ),
                OutlinedButton(
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(48, 48),
                  ),
                  onPressed: widget.onReplace,
                  child: Text(chrome(context, 'Replace', 'বদলান')),
                ),
                FilledButton(
                  style: FilledButton.styleFrom(
                    minimumSize: const Size(48, 48),
                  ),
                  onPressed:
                      errors.isEmpty &&
                          !_queued &&
                          _caption.text.trim().runes.length <= 4000
                      ? () {
                          // Guard inside the callback too: a
                          // second tap can land before rebuild
                          // disables the button.
                          if (_queued) return;
                          setState(() => _queued = true);
                          widget.onSendSynthetic(_caption.text.trim());
                        }
                      : null,
                  child: Text(
                    chrome(
                      context,
                      'Queue synthetic send',
                      'কৃত্রিম পাঠানো সারিতে রাখুন',
                    ),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

/// Full attach flow: kind chooser → picker → preview → queue.
/// Denied/cancelled/unavailable states are shown honestly.
Future<void> showAttachmentFlow(
  BuildContext context, {
  required String room,
  AttachmentPicker picker = const _PreviewPicker(),
  AttachmentQueue? queue,
}) async {
  final q = queue ?? previewAttachmentQueue;
  final kind = await showModalBottomSheet<AttachmentKind>(
    context: context,
    builder: (sheet) => SafeArea(
      // MA108: scroll at large text instead of overflowing
      // the sheet (header + every kind at 2.5x).
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              minTileHeight: 48,
              title: Text(
                chrome(sheet, 'Attach (synthetic)', 'সংযুক্ত করুন (কৃত্রিম)'),
              ),
              subtitle: Text(
                chrome(
                  sheet,
                  'Fictional files only. Nothing is uploaded in '
                      'this build.',
                  'শুধু কাল্পনিক ফাইল। এই বিল্ডে কিছুই আপলোড হয় না।',
                ),
              ),
            ),
            for (final k in AttachmentKind.values)
              ListTile(
                minTileHeight: 48,
                leading: ExcludeSemantics(child: Icon(attachmentIcon(k))),
                // MA79: kind names were English-only in Bangla.
                title: Text(
                  attachmentKindLabel(
                    k.name,
                    bangla: sheet.appLanguage.usesBanglaChrome,
                  ),
                ),
                onTap: () => Navigator.pop(sheet, k),
              ),
          ],
        ),
      ),
    ),
  );
  if (kind == null || !context.mounted) return;
  PickResult result;
  try {
    result = await picker.pick(kind);
  } on AttachmentUnavailable catch (e) {
    if (context.mounted) {
      // MA79: Bangla gets honest generic copy, not the raw
      // English gateway message; English keeps the detail.
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            chrome(
              context,
              e.message,
              'সংযুক্তি পাওয়া যাচ্ছে না — এই বিল্ডে কিছু '
              'আপলোড হয়নি।',
            ),
          ),
        ),
      );
    }
    return;
  }
  if (!context.mounted) return;
  switch (result) {
    case PickCancelled():
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            chrome(context, 'No file selected.', 'কোনো ফাইল বাছাই করা হয়নি।'),
          ),
        ),
      );
    case PickDenied(:final permanently):
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            permanently
                ? chrome(
                    context,
                    'Permission permanently denied. Enable it in '
                        'system Settings to attach files.',
                    'অনুমতি স্থায়ীভাবে বন্ধ। ফাইল সংযুক্ত করতে '
                        'সিস্টেম সেটিংসে চালু করুন।',
                  )
                : chrome(
                    context,
                    'Permission denied. Adda needs photo/file '
                        'access only for the file you choose.',
                    'অনুমতি দেওয়া হয়নি। আপনি যে ফাইল বাছাই করবেন '
                        'শুধু সেটির জন্যই ছবি/ফাইলের অনুমতি লাগবে।',
                  ),
          ),
        ),
      );
    case Picked():
      final picked = result;
      await showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        builder: (sheet) => AttachmentPreviewSheet(
          picked: picked,
          onRemove: () => Navigator.pop(sheet),
          onReplace: () {
            Navigator.pop(sheet);
            showAttachmentFlow(context, room: room, picker: picker, queue: q);
          },
          onSendSynthetic: (caption) {
            try {
              q.enqueue(
                AttachmentTransfer(
                  clientId: 'att-${DateTime.now().microsecondsSinceEpoch}',
                  room: room,
                  direction: TransferDirection.upload,
                  manifest: picked.manifest,
                  caption: caption,
                  createdAt: DateTime.now(),
                ),
              );
            } on ArgumentError {
              // MA107: queue full / invalid — say so, keep the
              // preview open, never fake a queued transfer.
              ScaffoldMessenger.of(sheet).showSnackBar(
                SnackBar(
                  content: Text(
                    chrome(
                      sheet,
                      'Not queued — the transfer queue is full or '
                          'the caption is too long.',
                      'সারিতে রাখা হয়নি — স্থানান্তরের সারি পূর্ণ বা '
                          'ক্যাপশন বেশি লম্বা।',
                    ),
                  ),
                ),
              );
              return;
            }
            Navigator.pop(sheet);
            ScaffoldMessenger.of(context).showSnackBar(
              SnackBar(
                content: Text(
                  chrome(
                    context,
                    'Queued. $syntheticTransferLabel.',
                    'সারিতে আছে। কৃত্রিম স্থানান্তর — আপলোড হয়নি।',
                  ),
                ),
              ),
            );
          },
        ),
      );
  }
}

class _PreviewPicker implements AttachmentPicker {
  const _PreviewPicker();
  @override
  String get label => 'Synthetic picker — fictional files';
  @override
  Future<PickResult> pick(AttachmentKind kind) =>
      FakeAttachmentPicker().pick(kind);
}

/// Notification settings: permission flow, content-free default,
/// per-chat mute note, quiet-hours placeholder (MA06), push
/// token lifecycle. Quiet hours completed in MA06. No delivery is claimed.
class NotificationSettingsScreen extends StatefulWidget {
  final NotificationPermissionGateway gateway;
  final NotificationPrefs prefs;
  final PushTokenRegistry tokens;
  final String accountId;

  /// MA06: opens quiet-hours & reminder scheduling.
  final VoidCallback? onQuietHours;
  const NotificationSettingsScreen({
    super.key,
    this.gateway = const _PreviewGateway(),
    required this.prefs,
    this.tokens = const _PreviewTokens(),
    this.accountId = 'preview',
    this.onQuietHours,
  });

  @override
  State<NotificationSettingsScreen> createState() =>
      _NotificationSettingsScreenState();
}

class _PreviewGateway implements NotificationPermissionGateway {
  const _PreviewGateway();
  @override
  String get label => 'Synthetic permission — no system prompt';
  @override
  Future<NotificationPermissionState> status() async =>
      NotificationPermissionState.unknown;
  @override
  Future<NotificationPermissionState> request() async =>
      NotificationPermissionState.granted;
  @override
  Future<void> openSettings() async {}
}

class _PreviewTokens implements PushTokenRegistry {
  const _PreviewTokens();
  @override
  String get label => 'Synthetic push token — no delivery';
  @override
  bool get isSynthetic => true;
  @override
  Future<String?> register(String accountId) async =>
      'synthetic-token-$accountId';
  @override
  Future<String?> rotate(String accountId) async =>
      'synthetic-token-$accountId-rotated';
  @override
  Future<void> unregister(String accountId) async {}
}

class _NotificationSettingsScreenState
    extends State<NotificationSettingsScreen> {
  NotificationPermissionState _permission = NotificationPermissionState.unknown;
  // MA46: registration state only — the token value itself
  // is discarded, never retained or displayed.
  bool _registered = false;

  // MA84: outcome key only; copy renders at display time so
  // a language switch retranslates a shown notice and raw
  // gateway/registry error text is never stored or echoed.
  String? _noticeKey;

  @override
  void initState() {
    super.initState();
    widget.gateway
        .status()
        .then((s) {
          if (mounted) setState(() => _permission = s);
        })
        .catchError((Object _) {
          // MA84: native side pending throws; stay at
          // `unknown` with generic copy, never the raw error.
          if (mounted) setState(() => _noticeKey = 'permission_failed');
        });
  }

  String _noticeText(bool bangla) {
    String t(String en, String bn) => chromeFor(bangla, en, bn);
    return switch (_noticeKey) {
      'permission_failed' => t(
        'Notification permission is unavailable in this '
            'build. Nothing was changed.',
        'এই বিল্ডে নোটিফিকেশন অনুমতি পাওয়া যাচ্ছে না। '
            'কিছু বদলানো হয়নি।',
      ),
      'settings_failed' => t(
        'System Settings could not be opened from this build.',
        'এই বিল্ড থেকে সিস্টেম সেটিংস খোলা যায়নি।',
      ),
      'register_unavailable' => t(
        'Push registration is unavailable in this build. '
            'Nothing was registered.',
        'এই বিল্ডে পুশ নিবন্ধন পাওয়া যাচ্ছে না। '
            'কিছু নিবন্ধিত হয়নি।',
      ),
      'register_synthetic' => t(
        'Registered (synthetic). No push will be delivered.',
        'নিবন্ধিত (কৃত্রিম)। কোনো পুশ ডেলিভারি হবে না।',
      ),
      'register_device' => t(
        'Registered on this device. Push delivery is not '
            'active in this build.',
        'এই ডিভাইসে নিবন্ধিত। এই বিল্ডে পুশ ডেলিভারি '
            'চালু নয়।',
      ),
      'register_failed' => t(
        'Push registration failed. Nothing was registered.',
        'পুশ নিবন্ধন ব্যর্থ হয়েছে। কিছু নিবন্ধিত হয়নি।',
      ),
      'rotate_synthetic' => t(
        'Token rotated (synthetic). No push will be delivered.',
        'টোকেন বদলানো হয়েছে (কৃত্রিম)। কোনো পুশ ডেলিভারি হবে না।',
      ),
      'rotate_device' => t(
        'Token rotated (token not stored).',
        'টোকেন বদলানো হয়েছে (টোকেন সংরক্ষণ করা হয় না)।',
      ),
      'rotate_unavailable' => t(
        'Token rotation is unavailable in this build.',
        'এই বিল্ডে টোকেন বদলানো পাওয়া যাচ্ছে না।',
      ),
      'rotate_failed' => t(
        'Token rotation failed. Previous registration kept.',
        'টোকেন বদলানো ব্যর্থ হয়েছে। আগের নিবন্ধন রাখা আছে।',
      ),
      'unregister_synthetic' => t(
        'Unregistered (preview synthetic). Sign-out '
            'unregisters push best-effort where wired; this '
            'preview token delivered nothing.',
        'নিবন্ধন বাতিল (প্রিভিউ কৃত্রিম)। যেখানে যুক্ত আছে '
            'সেখানে সাইন আউটে পুশ নিবন্ধন সাধ্যমতো বাতিল হয়; '
            'এই প্রিভিউ টোকেন কিছু ডেলিভারি করেনি।',
      ),
      'unregister_device' => t(
        'Unregistered on this device. Sign-out unregisters '
            'push best-effort where wired.',
        'এই ডিভাইসে নিবন্ধন বাতিল। যেখানে যুক্ত আছে সেখানে '
            'সাইন আউটে পুশ নিবন্ধন সাধ্যমতো বাতিল হয়।',
      ),
      'unregister_unconfirmed' => t(
        'Unregister could not be confirmed — the previous '
            'registration may still exist.',
        'নিবন্ধন বাতিল নিশ্চিত করা যায়নি — আগের নিবন্ধন '
            'এখনো থাকতে পারে।',
      ),
      _ => t(
        'Something went wrong. Nothing was changed.',
        'কিছু একটা ভুল হয়েছে। কিছু বদলানো হয়নি।',
      ),
    };
  }

  @override
  Widget build(BuildContext context) {
    final prefs = widget.prefs;
    // MA84: all copy below is picked at display time.
    final bangla = context.appLanguage.usesBanglaChrome;
    String t(String en, String bn) => chromeFor(bangla, en, bn);
    return AnimatedBuilder(
      animation: prefs,
      builder: (context, _) => ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Text(
            t('Notifications', 'নোটিফিকেশন'),
            style: Theme.of(context).textTheme.titleLarge,
          ),
          const SizedBox(height: 8),
          Text(
            t(
              'Notifications are content-free by default: they say '
                  '“New message in Adda”, never who wrote or what they '
                  'said, unless you turn on preview below. Background '
                  'delivery is not active in this build.',
              'নোটিফিকেশন ডিফল্টে কন্টেন্ট-মুক্ত: এগুলো বলে '
                  '“Adda-তে নতুন বার্তা”, কে লিখেছেন বা কী বলেছেন তা '
                  'কখনো নয়, যদি না নিচে প্রিভিউ চালু করেন। এই বিল্ডে '
                  'ব্যাকগ্রাউন্ড ডেলিভারি চালু নয়।',
            ),
          ),
          const SizedBox(height: 16),
          ListTile(
            leading: const Icon(Icons.notifications_outlined),
            title: Text(t('Permission', 'অনুমতি')),
            subtitle: Text(
              '${notificationPermissionLabel(_permission, bangla: bangla)}\n'
              '${notificationGatewayLabel(widget.gateway.label, bangla: bangla)}',
            ),
            isThreeLine: true,
          ),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              FilledButton(
                onPressed: () async {
                  try {
                    final s = await widget.gateway.request();
                    if (mounted) setState(() => _permission = s);
                  } catch (_) {
                    if (mounted) {
                      setState(() => _noticeKey = 'permission_failed');
                    }
                  }
                },
                child: Text(t('Request permission', 'অনুমতি চান')),
              ),
              if (_permission == NotificationPermissionState.permanentlyDenied)
                OutlinedButton(
                  onPressed: () async {
                    try {
                      await widget.gateway.openSettings();
                    } catch (_) {
                      if (mounted) {
                        setState(() => _noticeKey = 'settings_failed');
                      }
                    }
                  },
                  child: Text(
                    t('Open system Settings', 'সিস্টেম সেটিংস খুলুন'),
                  ),
                ),
            ],
          ),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(t('Enable notifications', 'নোটিফিকেশন চালু করুন')),
            value: prefs.enabled,
            onChanged: (v) => prefs.update(() => prefs.enabled = v),
          ),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(
              t(
                'Show sender and message preview',
                'প্রেরক ও বার্তার প্রিভিউ দেখান',
              ),
            ),
            subtitle: Text(
              t(
                'Off by default. Turning this on can expose '
                    'message content on the lock screen.',
                'ডিফল্টে বন্ধ। চালু করলে লক স্ক্রিনে বার্তার '
                    'কন্টেন্ট দেখা যেতে পারে।',
              ),
            ),
            value: prefs.contentPreview,
            onChanged: (v) => prefs.update(() => prefs.contentPreview = v),
          ),
          ListTile(
            leading: const Icon(Icons.volume_off_outlined),
            title: Text(t('Per-chat mute', 'চ্যাট অনুযায়ী মিউট')),
            subtitle: Text(
              t(
                'Muted and archived chats never notify or count '
                    'toward the badge. Manage mute from the inbox.',
                'মিউট ও আর্কাইভ করা চ্যাট কখনো নোটিফাই করে না বা '
                    'ব্যাজে গণনা হয় না। ইনবক্স থেকে মিউট পরিচালনা করুন।',
              ),
            ),
          ),
          ListTile(
            key: const Key('quiet-hours-settings-tile'),
            leading: const Icon(Icons.bedtime_outlined),
            title: Text(chrome(context, 'Quiet hours', 'নীরব সময়')),
            subtitle: Text(
              chrome(
                context,
                'Local schedule, days and meetup exceptions. '
                    'Push not active yet; reminders best-effort.',
                'এই ফোনের সময়সূচি, দিন ও মিটআপ ব্যতিক্রম। '
                    'পুশ ডেলিভারি এখনো চালু হয়নি; রিমাইন্ডার '
                    'সাধ্যমতো।',
              ),
            ),
            trailing: const Icon(Icons.chevron_right),
            onTap: widget.onQuietHours,
          ),
          const Divider(height: 32),
          ListTile(
            leading: const Icon(Icons.cloud_outlined),
            title: Text(t('Push registration', 'পুশ নিবন্ধন')),
            subtitle: Text(
              _registered
                  ? '${pushTokenRegistryLabel(widget.tokens.label, bangla: bangla)}\n'
                        '${maskPushToken('registered', bangla: bangla)}'
                  : pushTokenRegistryLabel(widget.tokens.label, bangla: bangla),
            ),
            isThreeLine: _registered,
          ),
          if (_noticeKey != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Text(_noticeText(bangla)),
            ),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              OutlinedButton(
                onPressed: () async {
                  try {
                    final tok = await widget.tokens.register(widget.accountId);
                    if (!mounted) return;
                    setState(() {
                      // Token value discarded, not retained.
                      _registered = tok != null && tok.isNotEmpty;
                      _noticeKey = !_registered
                          ? 'register_unavailable'
                          : widget.tokens.isSynthetic
                          ? 'register_synthetic'
                          : 'register_device';
                    });
                  } catch (_) {
                    if (mounted) {
                      setState(() => _noticeKey = 'register_failed');
                    }
                  }
                },
                child: Text(t('Register', 'নিবন্ধন করুন')),
              ),
              OutlinedButton(
                onPressed: () async {
                  try {
                    final tok = await widget.tokens.rotate(widget.accountId);
                    if (!mounted) return;
                    setState(() {
                      _registered = tok != null && tok.isNotEmpty;
                      _noticeKey = _registered
                          ? (widget.tokens.isSynthetic
                                ? 'rotate_synthetic'
                                : 'rotate_device')
                          : 'rotate_unavailable';
                    });
                  } catch (_) {
                    if (mounted) {
                      setState(() => _noticeKey = 'rotate_failed');
                    }
                  }
                },
                child: Text(t('Rotate token', 'টোকেন বদলান')),
              ),
              OutlinedButton(
                onPressed: () async {
                  try {
                    await widget.tokens.unregister(widget.accountId);
                    if (!mounted) return;
                    setState(() {
                      _registered = false;
                      // Honest current wiring (MA46): this
                      // preview registration is synthetic, and
                      // sign-out unregisters push only
                      // best-effort where that hook is wired —
                      // do not claim logout always does it.
                      _noticeKey = widget.tokens.isSynthetic
                          ? 'unregister_synthetic'
                          : 'unregister_device';
                    });
                  } catch (_) {
                    if (mounted) {
                      setState(() {
                        _registered = false;
                        _noticeKey = 'unregister_unconfirmed';
                      });
                    }
                  }
                },
                child: Text(t('Unregister', 'নিবন্ধন বাতিল করুন')),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
