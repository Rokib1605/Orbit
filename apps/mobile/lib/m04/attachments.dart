import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'design_tokens.dart';
import 'media.dart';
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

  static AttachmentManifest? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final kind = AttachmentKind.values
        .where((k) => k.name == raw['kind'])
        .firstOrNull;
    if (kind == null || raw['name'] is! String || raw['mime'] is! String) {
      return null;
    }
    return AttachmentManifest(
      kind: kind,
      name: raw['name'] as String,
      mimeType: raw['mime'] as String,
      sizeBytes: (raw['size'] as num?)?.toInt() ?? 0,
      width: (raw['width'] as num?)?.toInt(),
      height: (raw['height'] as num?)?.toInt(),
      duration: raw['durationMs'] is num
          ? Duration(milliseconds: (raw['durationMs'] as num).toInt())
          : null,
      checksumSha256: raw['checksum'] as String?,
      encryptionState: raw['encryption'] == 'reviewedEncrypted'
          ? AttachmentEncryptionState.reviewedEncrypted
          : AttachmentEncryptionState.syntheticUnencrypted,
    );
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
    'createdAt': createdAt.toIso8601String(),
  };

  static AttachmentTransfer? fromJson(Object? raw) {
    if (raw is! Map || raw['clientId'] is! String || raw['room'] is! String) {
      return null;
    }
    final manifest = AttachmentManifest.fromJson(raw['manifest']);
    if (manifest == null) return null;
    var state = TransferState.values
        .where((s) => s.name == raw['state'])
        .firstOrNull;
    // A transfer active at shutdown restarts as queued, never
    // as completed: interruption must not fake success.
    if (state == TransferState.active) state = TransferState.queued;
    return AttachmentTransfer(
      clientId: raw['clientId'] as String,
      room: raw['room'] as String,
      direction: raw['direction'] == 'download'
          ? TransferDirection.download
          : TransferDirection.upload,
      manifest: manifest,
      caption: raw['caption'] as String? ?? '',
      state: state ?? TransferState.queued,
      progress: (raw['progress'] as num?)?.toDouble() ?? 0,
      attempts: (raw['attempts'] as num?)?.toInt() ?? 0,
      tempRef: raw['tempRef'] as String?,
      createdAt:
          DateTime.tryParse(raw['createdAt'] as String? ?? '') ??
          DateTime.fromMillisecondsSinceEpoch(0),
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
    final existing = _entries
        .where((e) => e.clientId == entry.clientId)
        .firstOrNull;
    if (existing != null) return existing;
    _pruneTerminal();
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

  /// Restore persisted queue after restart. Corrupt data starts
  /// clean (labelled by caller via return value false).
  Future<bool> restore() async {
    final b = backend;
    if (b == null) return true;
    final raw = await b.read(_key);
    if (raw == null || raw.isEmpty) return true;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! List) return false;
      _entries
        ..clear()
        ..addAll([
          for (final e in decoded)
            if (AttachmentTransfer.fromJson(e) != null)
              AttachmentTransfer.fromJson(e)!,
        ]);
      _pruneTerminal();
      notifyListeners();
      return true;
    } catch (_) {
      return false;
    }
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

  bool shouldNotify(String room, {bool archived = false}) =>
      enabled && !archived && !mutedRooms.contains(room);

  /// Content-free by default; sender/text only with opt-in.
  String notificationText({String? sender, String? text}) {
    if (!contentPreview) return 'New message in Adda';
    final who = sender ?? 'Someone';
    return text == null || text.isEmpty ? '$who sent a message' : '$who: $text';
  }

  void update(void Function() f) {
    f();
    notifyListeners();
  }
}

/// Badge count: unread excluding muted/archived rooms.
int notificationBadgeCount(
  Iterable<({int unread, bool muted, bool archived})> rooms,
) => rooms
    .where((r) => !r.muted && !r.archived)
    .fold(0, (sum, r) => sum + r.unread);

class PendingNotification {
  final String room;
  final String roomTitle;
  final int count;
  const PendingNotification(this.room, this.roomTitle, this.count);
}

/// Group pending notifications per room with a content-free
/// summary unless preview is opted in.
List<String> groupNotificationSummaries(
  List<PendingNotification> pending,
  NotificationPrefs prefs,
) {
  final byRoom = <String, PendingNotification>{};
  for (final p in pending) {
    final prev = byRoom[p.room];
    byRoom[p.room] = PendingNotification(
      p.room,
      p.roomTitle,
      (prev?.count ?? 0) + p.count,
    );
  }
  return [
    for (final p in byRoom.values)
      if (!prefs.contentPreview)
        '${p.count} new message${p.count == 1 ? '' : 's'} in Adda'
      else
        '${p.count} new message${p.count == 1 ? '' : 's'} in ${p.roomTitle}',
  ];
}

// ---------------------------------------------------------------------------
// Push token lifecycle
// ---------------------------------------------------------------------------

/// Display label for a push token (MA46). Raw tokens are
/// neither persisted nor retained after registration, and no
/// fragment of one is ever shown in UI or logs — so this
/// reports that plainly instead of masking fragments.
String maskPushToken(String? token) {
  if (token == null || token.isEmpty) return 'Not registered';
  return 'Registered (token not stored)';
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
  @override
  String get label => 'Synthetic push token — no delivery';
  @override
  bool get isSynthetic => true;
  @override
  Future<String?> register(String accountId) async =>
      _tokens[accountId] ??= 'synthetic-token-$accountId-${++_generation}';
  @override
  Future<String?> rotate(String accountId) async =>
      _tokens[accountId] = 'synthetic-token-$accountId-${++_generation}';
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
    return Semantics(
      label:
          '${t.manifest.kind.name} attachment ${t.manifest.name}, '
          '${t.stateLabel}',
      child: GestureDetector(
        onTap: t.state == TransferState.completed
            ? () => Navigator.push(
                context,
                MaterialPageRoute<void>(
                  builder: (_) => MediaViewerScreen(
                    manifest: t.manifest,
                    stateLabel: t.stateLabel,
                  ),
                ),
              )
            : null,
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
                          style: const TextStyle(fontWeight: FontWeight.w600),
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
              Text(t.stateLabel, style: const TextStyle(fontSize: 12.5)),
              Text(
                t.direction == TransferDirection.upload
                    ? syntheticTransferLabel
                    : syntheticDownloadLabel,
                style: TextStyle(fontSize: 11.5, color: tokens.bubbleMeta),
              ),
              Text(
                t.manifest.encryptionState.label,
                style: TextStyle(fontSize: 11.5, color: tokens.bubbleMeta),
              ),
              if (queue != null && !t.isTerminal)
                Wrap(
                  spacing: 4,
                  children: [
                    if (t.state == TransferState.failed)
                      TextButton(
                        onPressed: () => queue!.retry(t.clientId),
                        child: const Text('Retry'),
                      ),
                    if (t.state == TransferState.paused)
                      TextButton(
                        onPressed: () => queue!.resume(t.clientId),
                        child: const Text('Resume'),
                      )
                    else if (t.state != TransferState.failed)
                      TextButton(
                        onPressed: () => queue!.pause(t.clientId),
                        child: const Text('Pause'),
                      ),
                    TextButton(
                      onPressed: () => queue!.cancel(t.clientId),
                      child: const Text('Cancel'),
                    ),
                  ],
                ),
              if (t.state == TransferState.completed)
                const Padding(
                  padding: EdgeInsets.only(top: 4),
                  child: Text(
                    'Open / share unavailable until real media '
                    'transfer lands.',
                    style: TextStyle(fontSize: 11.5),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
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
  @override
  void dispose() {
    _caption.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final m = widget.picked.manifest;
    final safety = assessMediaSafety(m);
    final errors = [
      ...m.validate(),
      ...serverContractErrors(m),
      if (safety.level == MediaSafetyLevel.blocked) ...safety.reasons,
    ];
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(attachmentIcon(m.kind), size: 36),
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
              for (final reason in safety.reasons) Text('⚠ $reason'),
            Text(m.encryptionState.label),
            const Text(syntheticTransferLabel),
            if (errors.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text(
                  errors.join('\n'),
                  style: TextStyle(color: Theme.of(context).colorScheme.error),
                ),
              ),
            const SizedBox(height: 12),
            TextField(
              controller: _caption,
              decoration: const InputDecoration(
                labelText: 'Caption (optional)',
                border: OutlineInputBorder(),
              ),
            ),
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              children: [
                OutlinedButton(
                  onPressed: widget.onRemove,
                  child: const Text('Remove'),
                ),
                OutlinedButton(
                  onPressed: widget.onReplace,
                  child: const Text('Replace'),
                ),
                FilledButton(
                  onPressed: errors.isEmpty
                      ? () => widget.onSendSynthetic(_caption.text.trim())
                      : null,
                  child: const Text('Queue synthetic send'),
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
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          const ListTile(
            title: Text('Attach (synthetic)'),
            subtitle: Text(
              'Fictional files only. Nothing is uploaded in '
              'this build.',
            ),
          ),
          for (final k in AttachmentKind.values)
            ListTile(
              leading: Icon(attachmentIcon(k)),
              title: Text(switch (k) {
                AttachmentKind.photo => 'Photo',
                AttachmentKind.video => 'Video',
                AttachmentKind.file => 'File',
                AttachmentKind.voice => 'Voice note (synthetic)',
              }),
              onTap: () => Navigator.pop(sheet, k),
            ),
        ],
      ),
    ),
  );
  if (kind == null || !context.mounted) return;
  PickResult result;
  try {
    result = await picker.pick(kind);
  } on AttachmentUnavailable catch (e) {
    if (context.mounted) {
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(e.message)));
    }
    return;
  }
  if (!context.mounted) return;
  switch (result) {
    case PickCancelled():
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('No file selected.')));
    case PickDenied(:final permanently):
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            permanently
                ? 'Permission permanently denied. Enable it in '
                      'system Settings to attach files.'
                : 'Permission denied. Adda needs photo/file '
                      'access only for the file you choose.',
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
            Navigator.pop(sheet);
            ScaffoldMessenger.of(context).showSnackBar(
              const SnackBar(content: Text('Queued. $syntheticTransferLabel.')),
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
  String? _notice;

  @override
  void initState() {
    super.initState();
    widget.gateway.status().then((s) {
      if (mounted) setState(() => _permission = s);
    });
  }

  String get _permissionLabel => switch (_permission) {
    NotificationPermissionState.unknown => 'Not requested yet',
    NotificationPermissionState.granted => 'Allowed (synthetic)',
    NotificationPermissionState.denied => 'Denied — you can ask again',
    NotificationPermissionState.permanentlyDenied =>
      'Permanently denied — enable in system Settings',
  };

  @override
  Widget build(BuildContext context) {
    final prefs = widget.prefs;
    return AnimatedBuilder(
      animation: prefs,
      builder: (context, _) => ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Text('Notifications', style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: 8),
          const Text(
            'Notifications are content-free by default: they say '
            '“New message in Adda”, never who wrote or what they '
            'said, unless you turn on preview below. Background '
            'delivery is not active in this build.',
          ),
          const SizedBox(height: 16),
          ListTile(
            leading: const Icon(Icons.notifications_outlined),
            title: const Text('Permission'),
            subtitle: Text('$_permissionLabel\n${widget.gateway.label}'),
            isThreeLine: true,
          ),
          Wrap(
            spacing: 8,
            children: [
              FilledButton(
                onPressed: () async {
                  final s = await widget.gateway.request();
                  if (mounted) setState(() => _permission = s);
                },
                child: const Text('Request permission'),
              ),
              if (_permission == NotificationPermissionState.permanentlyDenied)
                OutlinedButton(
                  onPressed: widget.gateway.openSettings,
                  child: const Text('Open system Settings'),
                ),
            ],
          ),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: const Text('Enable notifications'),
            value: prefs.enabled,
            onChanged: (v) => prefs.update(() => prefs.enabled = v),
          ),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: const Text('Show sender and message preview'),
            subtitle: const Text(
              'Off by default. Turning this on can expose '
              'message content on the lock screen.',
            ),
            value: prefs.contentPreview,
            onChanged: (v) => prefs.update(() => prefs.contentPreview = v),
          ),
          const ListTile(
            leading: Icon(Icons.volume_off_outlined),
            title: Text('Per-chat mute'),
            subtitle: Text(
              'Muted and archived chats never notify or count '
              'toward the badge. Manage mute from the inbox.',
            ),
          ),
          ListTile(
            leading: const Icon(Icons.bedtime_outlined),
            title: const Text('Quiet hours'),
            subtitle: const Text(
              'Schedule, days and meetup exceptions (MA06). '
              'Reminders are best-effort.',
            ),
            trailing: const Icon(Icons.chevron_right),
            onTap: widget.onQuietHours,
          ),
          const Divider(height: 32),
          ListTile(
            leading: const Icon(Icons.cloud_outlined),
            title: const Text('Push registration'),
            subtitle: Text(
              _registered
                  ? '${widget.tokens.label}\n'
                        'Registered (token not stored)'
                  : widget.tokens.label,
            ),
            isThreeLine: _registered,
          ),
          if (_notice != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Text(_notice!),
            ),
          Wrap(
            spacing: 8,
            children: [
              OutlinedButton(
                onPressed: () async {
                  try {
                    final t = await widget.tokens.register(widget.accountId);
                    if (!mounted) return;
                    setState(() {
                      // Token value discarded, not retained.
                      _registered = t != null && t.isNotEmpty;
                      _notice = !_registered
                          ? 'Push registration is unavailable in '
                                'this build. Nothing was registered.'
                          : widget.tokens.isSynthetic
                          ? 'Registered (synthetic). No push '
                                'will be delivered.'
                          : 'Registered on this device. Push '
                                'delivery is not active in this '
                                'build.';
                    });
                  } catch (_) {
                    if (mounted) {
                      setState(() {
                        _notice =
                            'Push registration failed. Nothing '
                            'was registered.';
                      });
                    }
                  }
                },
                child: const Text('Register'),
              ),
              OutlinedButton(
                onPressed: () async {
                  try {
                    final t = await widget.tokens.rotate(widget.accountId);
                    if (!mounted) return;
                    setState(() {
                      _registered = t != null && t.isNotEmpty;
                      _notice = _registered
                          ? (widget.tokens.isSynthetic
                                ? 'Token rotated (synthetic). No '
                                      'push will be delivered.'
                                : 'Token rotated (token not stored).')
                          : 'Token rotation is unavailable in '
                                'this build.';
                    });
                  } catch (_) {
                    if (mounted) {
                      setState(() {
                        _notice =
                            'Token rotation failed. Previous '
                            'registration kept.';
                      });
                    }
                  }
                },
                child: const Text('Rotate token'),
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
                      _notice = widget.tokens.isSynthetic
                          ? 'Unregistered (preview synthetic). '
                                'Sign-out unregisters push '
                                'best-effort where wired; this '
                                'preview token delivered nothing.'
                          : 'Unregistered on this device. '
                                'Sign-out unregisters push '
                                'best-effort where wired.';
                    });
                  } catch (_) {
                    if (mounted) {
                      setState(() {
                        _registered = false;
                        _notice =
                            'Unregister could not be confirmed — '
                            'the previous registration may still '
                            'exist.';
                      });
                    }
                  }
                },
                child: const Text('Unregister'),
              ),
            ],
          ),
        ],
      ),
    );
  }
}
