import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../chrome_l10n.dart';
import '../core/draft_vault.dart' show DraftStore;
import '../core/network.dart' show hasControlChars, parseStrictIso8601;

/// MA04 — offline / local storage (A04/A05, Android side).
///
/// SECURITY BOUNDARY: reviewed end-to-end encryption (CP02/A05)
/// has not landed, so everything persisted here is SYNTHETIC
/// preview/lab data only. Ordinary app-private storage is NOT
/// encryption and is never labelled as such; the envelope codec
/// below is a synthetic base64 codec, not cryptography. Real
/// protected messages must not be written through this layer
/// until Muse 1's reviewed MLS/encryption library is integrated
/// behind [EnvelopeCodec] and keys live in the platform Keystore
/// behind [SecureKeyStore] (see MA04_INTEGRATION.md).

typedef Json = Map<String, dynamic>;

// ---------------------------------------------------------------------------
// Storage backend
// ---------------------------------------------------------------------------

/// Minimal key/value backend. Keys are already namespaced by
/// [AccountLocalStore]; backends must not interpret them.
abstract interface class StorageBackend {
  Future<String?> read(String key);
  Future<void> write(String key, String value);
  Future<void> delete(String key);
  Future<Set<String>> keys();
}

/// In-memory backend for tests and preview. Not durable.
class InMemoryStorageBackend implements StorageBackend {
  final Map<String, String> _map = {};
  @override
  Future<String?> read(String key) async => _map[key];
  @override
  Future<void> write(String key, String value) async => _map[key] = value;
  @override
  Future<void> delete(String key) async => _map.remove(key);
  @override
  Future<Set<String>> keys() async => _map.keys.toSet();
}

/// Durable backend over the existing `shared_preferences`
/// dependency. On Android this is app-private storage
/// (`/data/data/<package>/shared_prefs/`), removed on uninstall.
/// It is ordinary storage — NOT encrypted — so only synthetic
/// data may be stored until CP02 lands. A file/SQLite store in
/// the app-private files dir can replace this backend behind the
/// same interface without schema changes.
class SharedPreferencesStorageBackend implements StorageBackend {
  SharedPreferencesAsync? _prefs;
  SharedPreferencesStorageBackend([SharedPreferencesAsync? prefs])
    : _prefs = prefs;

  /// Lazily created: constructing SharedPreferencesAsync throws
  /// where the platform plugin is not registered (widget tests).
  /// Unavailable storage behaves as empty rather than crashing;
  /// on Android the plugin is registered and this is durable.
  SharedPreferencesAsync? get _maybe {
    try {
      return _prefs ??= SharedPreferencesAsync();
    } catch (_) {
      return null;
    }
  }

  @override
  Future<String?> read(String key) async {
    try {
      return await _maybe?.getString(key);
    } on TypeError {
      // MA68: a value stored under the wrong type (corrupt or
      // from an incompatible build) can never be read back as a
      // string. Clear it so the corrupt residue does not
      // resurrect on every launch; report empty.
      try {
        await _maybe?.remove(key);
      } catch (_) {}
      return null;
    } catch (_) {
      return null;
    }
  }

  @override
  Future<void> write(String key, String value) async {
    try {
      await _maybe?.setString(key, value);
    } catch (_) {}
  }

  @override
  Future<void> delete(String key) async {
    try {
      await _maybe?.remove(key);
    } catch (_) {}
  }

  @override
  Future<Set<String>> keys() async {
    try {
      return (await _maybe?.getKeys())?.toSet() ?? {};
    } catch (_) {
      return {};
    }
  }
}

// ---------------------------------------------------------------------------
// Envelope codec boundary (Muse 1 reviewed encryption library)
// ---------------------------------------------------------------------------

/// Boundary for the reviewed encryption library (CP02/A05).
/// Muse 1 owns selecting/integrating it; Android only calls
/// these hooks. [isEncrypted] must be true only for a reviewed
/// implementation — UI copy keys off it and never claims E2EE
/// while it is false.
abstract interface class EnvelopeCodec {
  bool get isEncrypted;
  String get label;
  Future<String> encode(String roomId, String plaintext);
  Future<String?> decode(String roomId, String envelope);
}

/// Current synthetic codec: base64url of UTF-8. This is an
/// encoding, NOT encryption — anyone can decode it. Synthetic /
/// loopback data only.
class SyntheticEnvelopeCodec implements EnvelopeCodec {
  const SyntheticEnvelopeCodec();
  @override
  bool get isEncrypted => false;
  @override
  String get label => 'Synthetic encoding — not encryption';
  @override
  Future<String> encode(String roomId, String plaintext) async =>
      base64Url.encode(utf8.encode(plaintext)).replaceAll('=', '');
  @override
  Future<String?> decode(String roomId, String envelope) async {
    // MA68: bound before decoding, like every other envelope
    // path — an oversized corrupt envelope must not become an
    // unbounded allocation.
    if (envelope.isEmpty || envelope.length > 65536) return null;
    try {
      return utf8.decode(base64Url.decode(base64Url.normalize(envelope)));
    } catch (_) {
      return null;
    }
  }
}

// ---------------------------------------------------------------------------
// Secure key storage boundary (Android Keystore)
// ---------------------------------------------------------------------------

class SecureKeyUnavailable implements Exception {
  final String message;
  const SecureKeyUnavailable(this.message);
  @override
  String toString() => 'SecureKeyUnavailable: $message';
}

/// The platform key was invalidated (e.g. lock-screen change).
/// Callers must treat wrapped data as unrecoverable, wipe it and
/// re-enroll — never fall back to plaintext.
class SecureKeyInvalidated extends SecureKeyUnavailable {
  const SecureKeyInvalidated(super.message);
}

/// Key material custody. Implementations must keep raw keys in
/// the platform Keystore (hardware-backed where available);
/// ordinary storage only ever holds wrapped/opaque blobs.
abstract interface class SecureKeyStore {
  bool get isHardwareBacked;
  String get label;
  Future<void> createKey(String alias);
  Future<bool> hasKey(String alias);
  Future<void> deleteKey(String alias);
}

/// MA94: one alias shape for every [SecureKeyStore]: bounded
/// token characters only — no whitespace, control characters,
/// path separators or raw free-form ids. Callers encode
/// account ids (see [AccountLocalStore.keyAlias]) instead of
/// embedding them raw.
bool isValidSecureKeyAlias(String alias) =>
    alias.isNotEmpty &&
    alias.length <= 768 &&
    RegExp(r'^[A-Za-z0-9][A-Za-z0-9._-]*$').hasMatch(alias) &&
    !alias.contains('..');

void _requireSecureKeyAlias(String alias) {
  if (!isValidSecureKeyAlias(alias)) {
    throw const SecureKeyUnavailable('invalid key alias');
  }
}

/// Test/preview fake. Holds no real key material and is
/// explicitly NOT secure storage.
class FakeSecureKeyStore implements SecureKeyStore {
  final Set<String> _aliases = {};
  static const maxAliases = 1000;
  @override
  bool get isHardwareBacked => false;
  @override
  String get label => 'Fake key store — not secure storage';
  @override
  Future<void> createKey(String alias) async {
    _requireSecureKeyAlias(alias);
    if (_aliases.length >= maxAliases && !_aliases.contains(alias)) {
      throw const SecureKeyUnavailable('fake key store is full');
    }
    _aliases.add(alias);
  }

  @override
  Future<bool> hasKey(String alias) async {
    _requireSecureKeyAlias(alias);
    return _aliases.contains(alias);
  }

  @override
  Future<void> deleteKey(String alias) async {
    _requireSecureKeyAlias(alias);
    _aliases.remove(alias);
  }
}

/// Platform-channel provider (`adda/secure_keys`). Fails honestly
/// with [SecureKeyUnavailable] until the native Keystore side is
/// implemented (spec in MA04_INTEGRATION.md); never pretends a
/// key exists.
class PlatformChannelSecureKeyStore implements SecureKeyStore {
  static const _channel = MethodChannel('adda/secure_keys');
  const PlatformChannelSecureKeyStore();
  @override
  bool get isHardwareBacked => false; // unknown until native reports it
  @override
  String get label => 'Android Keystore (native side pending)';
  Future<T?> _call<T>(String method, String alias) async {
    _requireSecureKeyAlias(alias);
    try {
      return await _channel.invokeMethod<T>(method, {'alias': alias});
    } on MissingPluginException {
      throw const SecureKeyUnavailable(
        'Native Keystore channel is not implemented in this build',
      );
    } on PlatformException catch (e) {
      // MA94: never echo the platform message; only a bounded
      // code token is surfaced.
      if (e.code == 'key_invalidated') {
        throw const SecureKeyInvalidated('key invalidated');
      }
      final code = RegExp(r'^[a-z0-9_.-]{1,64}$').hasMatch(e.code)
          ? e.code
          : 'platform_error';
      throw SecureKeyUnavailable('native keystore error ($code)');
    }
  }

  @override
  Future<void> createKey(String alias) => _call<void>('createKey', alias);
  @override
  Future<bool> hasKey(String alias) async =>
      await _call<bool>('hasKey', alias) ?? false;
  @override
  Future<void> deleteKey(String alias) => _call<void>('deleteKey', alias);
}

// ---------------------------------------------------------------------------
// Persisted account state (schema v2)
// ---------------------------------------------------------------------------

/// MA68: shared shape check for persisted identifiers.
/// Bounded, non-empty, no surrounding whitespace or control
/// characters — anything else is corrupt residue, not an id
/// to resurrect into rooms/drafts/outbox/events.
bool persistedIdOk(Object? v) =>
    v is String &&
    v.isNotEmpty &&
    v.length <= 128 &&
    v.trim() == v &&
    !hasControlChars(v);

enum OutboxState { queued, failed }

/// One pending send. [clientId] is stable across retries and
/// restarts so the server/echo dedupes; [envelope] is produced
/// by the [EnvelopeCodec] (synthetic encoding today).
class OutboxEntry {
  final String clientId;
  final String room;
  final String envelope;
  final int? revision;
  final String? replyTo;
  int attempts;
  OutboxState state;
  final DateTime createdAt;
  DateTime? nextRetryAt;

  /// Last server/transport error code, for honest UI/diagnostics.
  /// Never contains message content or credentials.
  String? lastErrorCode;
  OutboxEntry({
    required this.clientId,
    required this.room,
    required this.envelope,
    this.revision,
    this.replyTo,
    this.attempts = 0,
    this.state = OutboxState.queued,
    required this.createdAt,
    this.nextRetryAt,
    this.lastErrorCode,
  });

  static const maxAttempts = 5;

  /// MA19 queue bound: a full outbox rejects NEW sends honestly
  /// (nothing already queued is silently dropped).
  static const maxOutboxEntries = 200;
  static const maxBackoff = Duration(seconds: 60);

  /// Exponential backoff: 2s, 4s, 8s, 16s, capped at 60s.
  /// MA42: the shift input is bounded first, so a corrupt or
  /// restored attempt count can never overflow into a small
  /// (hammering) delay; any count past the cap stays at the cap.
  static Duration backoffFor(int attempts) {
    final bounded = attempts.clamp(0, 6);
    final seconds = bounded <= 0 ? 2 : 2 << (bounded - 1);
    return Duration(seconds: seconds.clamp(2, 60));
  }

  bool dueAt(DateTime now) {
    if (state != OutboxState.queued) return false;
    final at = nextRetryAt;
    if (at == null || !at.isAfter(now)) return true;
    // Clock-skew guard: no legitimate retry is scheduled further
    // than [maxBackoff] out, so a far-future timestamp means the
    // device clock moved backwards — treat as due rather than
    // stalling the queue for hours/days.
    return at.isAfter(now.add(maxBackoff));
  }

  /// Clamp a restored retry time into the legitimate window
  /// (restart after clock change). Returns true if adjusted.
  bool clampRetryWindow(DateTime now) {
    final at = nextRetryAt;
    if (at == null || !at.isAfter(now.add(maxBackoff))) return false;
    nextRetryAt = now.add(backoffFor(attempts));
    return true;
  }

  /// Record a failed attempt. [permanent] server rejections
  /// (validation/roster/unsupported) fail immediately instead of
  /// burning automatic retries that cannot succeed; manual retry
  /// remains available. [minDelay] honours rate-limit windows;
  /// [jitter] (0..1 fraction of backoff) de-synchronises retries.
  void recordFailure(
    DateTime now, {
    String? code,
    bool permanent = false,
    Duration? minDelay,
    double jitter = 0,
  }) {
    attempts++;
    lastErrorCode = code;
    if (permanent || attempts >= maxAttempts) {
      state = OutboxState.failed;
      nextRetryAt = null;
      return;
    }
    state = OutboxState.queued;
    var delay = backoffFor(attempts);
    if (minDelay != null && minDelay > delay) delay = minDelay;
    if (jitter > 0) {
      delay += Duration(
        milliseconds: (delay.inMilliseconds * jitter.clamp(0, 1)).round(),
      );
    }
    if (delay > maxBackoff) delay = maxBackoff;
    nextRetryAt = now.add(delay);
  }

  void resetForManualRetry() {
    attempts = 0;
    state = OutboxState.queued;
    nextRetryAt = null;
    lastErrorCode = null;
  }

  Json toJson() => {
    'clientId': clientId,
    'room': room,
    'envelope': envelope,
    'revision': revision,
    'reply': replyTo,
    'attempts': attempts,
    'state': state.name,
    'createdAt': createdAt.toUtc().toIso8601String(),
    'nextRetryAt': nextRetryAt?.toUtc().toIso8601String(),
    'lastErrorCode': lastErrorCode,
  };

  static OutboxEntry? fromJson(Object? raw) {
    // MA68: every field is type/bounds checked before use.
    // The previous casts (`attempts as num?`, `revision as
    // int?`, `createdAt as String?`) threw on wrong-typed
    // corrupt entries, nuking the whole persisted state into
    // quarantine; oversized ids/envelopes and overflow dates
    // (which DateTime.tryParse normalizes into a different
    // instant) were resurrected as queued sends. A corrupt
    // entry now drops alone; valid entries are preserved.
    if (raw is! Json) return null;
    final clientId = raw['clientId'];
    final room = raw['room'];
    final envelope = raw['envelope'];
    if (!persistedIdOk(clientId) ||
        !persistedIdOk(room) ||
        envelope is! String ||
        envelope.isEmpty ||
        envelope.length > 65536 ||
        !RegExp(r'^[A-Za-z0-9_-]+={0,2}$').hasMatch(envelope)) {
      return null;
    }
    final revision = raw['revision'];
    if (revision != null && (revision is! int || revision < 0)) {
      return null;
    }
    final reply = raw['reply'];
    if (reply != null && !persistedIdOk(reply)) return null;
    final attemptsRaw = raw['attempts'];
    if (attemptsRaw != null && attemptsRaw is! int) return null;
    // MA42: clamp a corrupt/restored attempt count into the
    // honest bound. An entry that already used every automatic
    // attempt restores as failed (manual retry only), never as
    // a fresh queued entry that would burn more auto-retries.
    final attempts = ((attemptsRaw as int?) ?? 0).clamp(0, maxAttempts);
    final stateRaw = raw['state'];
    if (stateRaw != null && stateRaw != 'queued' && stateRaw != 'failed') {
      return null;
    }
    final createdRaw = raw['createdAt'];
    final createdAt = createdRaw == null
        ? DateTime.fromMillisecondsSinceEpoch(0)
        : createdRaw is String
        ? parseStrictIso8601(createdRaw)?.toLocal()
        : null;
    if (createdAt == null) return null;
    final retryRaw = raw['nextRetryAt'];
    final nextRetryAt = retryRaw == null
        ? null
        : retryRaw is String
        ? parseStrictIso8601(retryRaw)?.toLocal()
        : null;
    if (retryRaw != null && nextRetryAt == null) return null;
    final errorRaw = raw['lastErrorCode'];
    if (errorRaw != null &&
        (errorRaw is! String ||
            !RegExp(r'^[a-z][a-z0-9_]{0,63}$').hasMatch(errorRaw))) {
      return null;
    }
    return OutboxEntry(
      clientId: clientId as String,
      room: room as String,
      envelope: envelope,
      revision: revision as int?,
      replyTo: reply as String?,
      attempts: attempts,
      state: stateRaw == 'failed' || attempts >= maxAttempts
          ? OutboxState.failed
          : OutboxState.queued,
      createdAt: createdAt,
      nextRetryAt: nextRetryAt,
      lastErrorCode: errorRaw as String?,
    );
  }
}

/// Everything persisted for one account. Room summaries and
/// events are stored as their wire-shaped JSON (synthetic
/// envelopes only); cursors/private-read are plain integers.
class PersistedAccountState {
  static const schemaVersion = 2;
  final List<Json> rooms;
  final Map<String, int> cursors;
  final Map<String, int> privateReadThrough;
  final Map<String, String> drafts;
  final List<OutboxEntry> outbox;
  final Map<String, List<Json>> events;
  final DateTime? lastSyncedAt;
  const PersistedAccountState({
    this.rooms = const [],
    this.cursors = const {},
    this.privateReadThrough = const {},
    this.drafts = const {},
    this.outbox = const [],
    this.events = const {},
    this.lastSyncedAt,
  });

  Json toJson() => {
    'version': schemaVersion,
    'rooms': rooms,
    'cursors': cursors,
    'privateReadThrough': privateReadThrough,
    'drafts': drafts,
    'outbox': [for (final e in outbox) e.toJson()],
    'events': events,
    'lastSyncedAt': lastSyncedAt?.toUtc().toIso8601String(),
  };

  // MA68 restore bounds. A persisted payload larger than the
  // writers can legitimately produce is corrupt residue:
  // sections/entries beyond these caps are dropped (never
  // partially applied) and the cleaned state is rewritten by
  // AccountLocalStore.load so the residue cannot resurrect.
  static const maxRooms = 1000;
  static const maxEventsPerRoom = 200;
  static const _maxCount = 9007199254740991; // 2^53 - 1

  static bool _countOk(Object? v) => v is int && v >= 0 && v <= _maxCount;

  /// Sanitizing parse: never throws on wrong types. Valid
  /// sections/entries are preserved; corrupt ones are dropped
  /// whole and reported via `droppedCorrupt` so the caller can
  /// quarantine the original and rewrite the cleaned state.
  /// Unknown fields are stripped, so sentinel residue hiding
  /// in an extra field cannot ride back into memory or disk.
  static ({PersistedAccountState state, bool droppedCorrupt}) parseSanitized(
    Json j, {
    bool v1 = false,
  }) {
    var dropped = false;
    const topKeys = {
      'version',
      'rooms',
      'cursors',
      'privateReadThrough',
      'drafts',
      'outbox',
      'events',
      'lastSyncedAt',
    };
    if (j.keys.any((k) => !topKeys.contains(k))) dropped = true;

    Json? sanitizeRoom(Object? raw) {
      if (raw is! Json || !persistedIdOk(raw['room'])) return null;
      final kind = raw['kind'] ?? 'direct';
      if (kind != 'direct' && kind != 'group') return null;
      final owner = raw['owner'];
      if (owner != null && !persistedIdOk(owner)) return null;
      for (final k in ['rev', 'seq', 'floor', 'unread']) {
        if (raw[k] != null && !_countOk(raw[k])) return null;
      }
      for (final k in ['pinned', 'archived']) {
        if (raw[k] != null && raw[k] is! bool) return null;
      }
      final membersRaw = raw['members'] ?? const [];
      if (membersRaw is! List || membersRaw.length > 4096) return null;
      final members = <String>[];
      for (final m in membersRaw) {
        if (!persistedIdOk(m) || members.contains(m)) return null;
        members.add(m as String);
      }
      final muteRaw = raw['muteUntil'];
      if (muteRaw != null &&
          (muteRaw is! String || parseStrictIso8601(muteRaw) == null)) {
        return null;
      }
      final lastRaw = raw['lastMessage'];
      Json? lastMessage;
      if (lastRaw != null) {
        if (lastRaw is! Json) return null;
        for (final k in ['id', 'sender']) {
          if (lastRaw[k] != null && !persistedIdOk(lastRaw[k])) return null;
        }
        if (lastRaw['seq'] != null && !_countOk(lastRaw['seq'])) {
          return null;
        }
        final at = lastRaw['at'];
        if (at != null && (at is! String || parseStrictIso8601(at) == null)) {
          return null;
        }
        final env = lastRaw['envelope'];
        if (env != null && (env is! String || env.length > 65536)) {
          return null;
        }
        if (lastRaw.keys.any(
          (k) => !{'id', 'seq', 'sender', 'at', 'envelope'}.contains(k),
        )) {
          dropped = true;
        }
        lastMessage = {
          'id': lastRaw['id'],
          'seq': lastRaw['seq'],
          'sender': lastRaw['sender'],
          'at': at,
          'envelope': env,
        };
      }
      if (raw.keys.any(
        (k) => !{
          'room',
          'kind',
          'owner',
          'rev',
          'seq',
          'floor',
          'members',
          'unread',
          'pinned',
          'archived',
          'muteUntil',
          'lastMessage',
        }.contains(k),
      )) {
        dropped = true;
      }
      return {
        'room': raw['room'],
        'kind': kind,
        'owner': owner,
        'rev': raw['rev'] ?? 0,
        'seq': raw['seq'] ?? 0,
        'floor': raw['floor'] ?? 0,
        'members': members,
        'unread': raw['unread'] ?? 0,
        'pinned': raw['pinned'] ?? false,
        'archived': raw['archived'] ?? false,
        'muteUntil': muteRaw,
        'lastMessage': lastMessage,
      };
    }

    final rooms = <Json>[];
    final roomIds = <String>{};
    final roomsRaw = j['rooms'];
    if (roomsRaw != null && roomsRaw is! List) dropped = true;
    if (roomsRaw is List) {
      for (final raw in roomsRaw) {
        final room = sanitizeRoom(raw);
        if (room == null ||
            rooms.length >= maxRooms ||
            !roomIds.add(room['room'] as String)) {
          dropped = true;
          continue;
        }
        rooms.add(room);
      }
    }

    Map<String, int> intMap(Object? raw) {
      final out = <String, int>{};
      if (raw == null) return out;
      if (raw is! Json) {
        dropped = true;
        return out;
      }
      for (final e in raw.entries) {
        if (!persistedIdOk(e.key) ||
            !_countOk(e.value) ||
            out.length >= maxRooms) {
          dropped = true;
          continue;
        }
        out[e.key] = e.value as int;
      }
      return out;
    }

    final drafts = <String, String>{};
    final draftsRaw = j['drafts'];
    if (draftsRaw != null && draftsRaw is! Json) dropped = true;
    if (draftsRaw is Json) {
      for (final e in draftsRaw.entries) {
        final v = e.value;
        // MA44: oversized persisted drafts are dropped on
        // restore, never truncated or resurrected.
        if (!persistedIdOk(e.key) ||
            v is! String ||
            v.isEmpty ||
            DraftStore.isOversized(v)) {
          dropped = true;
          continue;
        }
        drafts[e.key] = v;
      }
      // MA42/MA68: shared draft bound, newest (last) kept.
      while (drafts.length > DraftStore.defaultMaxEntries) {
        drafts.remove(drafts.keys.first);
        dropped = true;
      }
    }

    final outbox = <OutboxEntry>[];
    final outboxIds = <String>{};
    final outboxRaw = v1 ? null : j['outbox'];
    if (outboxRaw != null && outboxRaw is! List) dropped = true;
    if (outboxRaw is List) {
      for (final raw in outboxRaw) {
        final entry = OutboxEntry.fromJson(raw);
        if (entry == null ||
            outbox.length >= OutboxEntry.maxOutboxEntries ||
            !outboxIds.add(entry.clientId) ||
            (raw is Json &&
                raw.keys.any(
                  (k) => !{
                    'clientId',
                    'room',
                    'envelope',
                    'revision',
                    'reply',
                    'attempts',
                    'state',
                    'createdAt',
                    'nextRetryAt',
                    'lastErrorCode',
                  }.contains(k),
                ))) {
          dropped = true;
          if (entry == null ||
              outbox.length >= OutboxEntry.maxOutboxEntries ||
              outbox.any((e) => e.clientId == entry.clientId)) {
            continue;
          }
        }
        outbox.add(entry);
      }
    }

    Json? sanitizeEvent(String roomKey, Object? raw) {
      if (raw is! Json || !_countOk(raw['seq'])) return null;
      // REV-04 hidden stubs carry no id/sender/envelope; every
      // other kind must carry a valid id.
      final hidden = raw['kind'] == 'hidden';
      if (hidden) {
        if ((raw['seq'] as int) < 1 ||
            raw.keys.any((k) => !{'room', 'seq', 'rev', 'kind'}.contains(k))) {
          return null;
        }
      } else if (!persistedIdOk(raw['id'])) {
        return null;
      }
      if (raw['rev'] != null && !_countOk(raw['rev'])) return null;
      const kinds = {'message', 'edit', 'delete', 'heart', 'unheart', 'hidden'};
      final kind = raw['kind'];
      if (kind != null && !kinds.contains(kind)) return null;
      if (raw['room'] != null && raw['room'] != roomKey) return null;
      for (final k in ['sender', 'reply', 'clientId', 'target']) {
        if (raw[k] != null && !persistedIdOk(raw[k])) return null;
      }
      final env = raw['envelope'];
      if (env != null &&
          (env is! String ||
              env.length > 65536 ||
              (env.isNotEmpty &&
                  !RegExp(r'^[A-Za-z0-9_-]+={0,2}$').hasMatch(env)))) {
        return null;
      }
      final at = raw['at'];
      if (at != null && (at is! String || parseStrictIso8601(at) == null)) {
        return null;
      }
      if (raw.keys.any(
        (k) => !{
          'id',
          'room',
          'seq',
          'kind',
          'sender',
          'envelope',
          'reply',
          'clientId',
          'target',
          'at',
          'rev',
        }.contains(k),
      )) {
        dropped = true;
      }
      return {
        if (!hidden) 'id': raw['id'],
        if (raw['rev'] != null) 'rev': raw['rev'],
        if (raw['room'] != null) 'room': raw['room'],
        'seq': raw['seq'],
        if (kind != null) 'kind': kind,
        if (raw['sender'] != null) 'sender': raw['sender'],
        if (env != null) 'envelope': env,
        if (raw['reply'] != null) 'reply': raw['reply'],
        if (raw['clientId'] != null) 'clientId': raw['clientId'],
        if (raw['target'] != null) 'target': raw['target'],
        if (at != null) 'at': at,
      };
    }

    final events = <String, List<Json>>{};
    final eventsRaw = v1 ? null : j['events'];
    if (eventsRaw != null && eventsRaw is! Json) dropped = true;
    if (eventsRaw is Json) {
      for (final e in eventsRaw.entries) {
        if (!persistedIdOk(e.key) || e.value is! List) {
          dropped = true;
          continue;
        }
        if (events.length >= maxRooms) {
          dropped = true;
          continue;
        }
        final list = <Json>[];
        final ids = <String>{};
        final seqs = <int>{};
        for (final raw in e.value as List) {
          final event = sanitizeEvent(e.key, raw);
          if (event == null ||
              !ids.add((event['id'] as String?) ?? 'hidden:${event['seq']}') ||
              !seqs.add(event['seq'] as int)) {
            dropped = true;
            continue;
          }
          list.add(event);
        }
        // Snapshot writer keeps the latest 200 per room.
        while (list.length > maxEventsPerRoom) {
          list.removeAt(0);
          dropped = true;
        }
        if (list.isNotEmpty) events[e.key] = list;
      }
    }

    DateTime? lastSyncedAt;
    final syncedRaw = v1 ? null : j['lastSyncedAt'];
    if (syncedRaw != null) {
      lastSyncedAt = syncedRaw is String
          ? parseStrictIso8601(syncedRaw)?.toLocal()
          : null;
      if (lastSyncedAt == null) dropped = true;
    }
    if (v1 &&
        (j.containsKey('privateReadThrough') ||
            j.containsKey('outbox') ||
            j.containsKey('events') ||
            j.containsKey('lastSyncedAt'))) {
      // Fields a v1 writer never produced: strip, don't apply.
      dropped = true;
    }

    return (
      state: PersistedAccountState(
        rooms: rooms,
        cursors: intMap(j['cursors']),
        privateReadThrough: v1 ? const {} : intMap(j['privateReadThrough']),
        drafts: drafts,
        outbox: outbox,
        events: events,
        lastSyncedAt: lastSyncedAt,
      ),
      droppedCorrupt: dropped,
    );
  }

  static PersistedAccountState fromJson(Json j) => parseSanitized(j).state;

  /// v1 (flat: rooms/cursors/drafts only) -> v2 migration.
  static PersistedAccountState migrateV1(Json j) =>
      parseSanitized(j, v1: true).state;
}

class LocalStoreLoad {
  final PersistedAccountState state;

  /// True when stored data was corrupt/unknown-version and was
  /// quarantined; UI must label the recovery, never crash.
  final bool recoveredFromCorruption;
  final bool migrated;
  const LocalStoreLoad(
    this.state, {
    this.recoveredFromCorruption = false,
    this.migrated = false,
  });
}

/// Versioned, per-account local store. Account ids are encoded
/// into the key namespace so one account's data can never be
/// read through another account's namespace.
///
/// MA45 purge-by-default: account switch purges the previous
/// account's namespaces; sign-out / revocation / clear-local-data
/// purge EVERY account namespace plus the global keys below.
/// There is no isolated-retention mode: data for an account that
/// is no longer the active signed-in account is not kept on the
/// device. Appearance/onboarding preferences (orbit.m03.*,
/// adda.ma02.accent) are not account data and are untouched.
class AccountLocalStore {
  final StorageBackend backend;
  final SecureKeyStore? secureKeys;
  AccountLocalStore(this.backend, {this.secureKeys});

  static String _ns(String accountId) =>
      'adda.ma04.${base64Url.encode(utf8.encode(accountId)).replaceAll('=', '')}';
  static String stateKey(String accountId) => '${_ns(accountId)}.state';
  static String _quarantineKey(String accountId) =>
      '${_ns(accountId)}.quarantine';

  /// MA94: encoded (base64url) like the storage namespace —
  /// the raw account id never appears in a native key alias.
  /// No native keys exist yet, so no legacy alias to migrate.
  static String keyAlias(String accountId) =>
      'adda-account-${base64Url.encode(utf8.encode(accountId)).replaceAll('=', '')}';

  /// MA68: hard bound on one persisted account document.
  /// Anything larger is corrupt residue: it is cleared
  /// without being decoded or copied into quarantine.
  static const maxPersistedChars = 16 * 1024 * 1024;

  /// Quarantine keeps only a bounded diagnostic copy; an
  /// oversized corrupt payload is deleted, never duplicated.
  static const maxQuarantineChars = 256 * 1024;

  Future<void> _quarantine(String accountId, String raw) async {
    if (raw.length <= maxQuarantineChars) {
      try {
        await backend.write(_quarantineKey(accountId), raw);
      } catch (_) {}
    }
    try {
      await backend.delete(stateKey(accountId));
    } catch (_) {}
  }

  Future<LocalStoreLoad> load(String accountId) async {
    final String? raw;
    try {
      raw = await backend.read(stateKey(accountId));
    } catch (_) {
      // MA68: a failing backend must not crash restore.
      // Nothing is deleted on a transient read failure.
      return const LocalStoreLoad(
        PersistedAccountState(),
        recoveredFromCorruption: true,
      );
    }
    if (raw == null) {
      return const LocalStoreLoad(PersistedAccountState());
    }
    if (raw.isEmpty || raw.length > maxPersistedChars) {
      await _quarantine(accountId, raw);
      return const LocalStoreLoad(
        PersistedAccountState(),
        recoveredFromCorruption: true,
      );
    }
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Json) throw const FormatException('not an object');
      // MA68: version must be exactly int 1 or 2. A string,
      // double (2.9 truncating to 2), bool or future version
      // is corrupt/unknown — never partially applied.
      final versionRaw = decoded['version'];
      final version = versionRaw ?? 1;
      if (version is! int || (version != 1 && version != 2)) {
        throw const FormatException('unknown schema version');
      }
      final parsed = PersistedAccountState.parseSanitized(
        decoded,
        v1: version == 1,
      );
      if (parsed.droppedCorrupt) {
        // Preserve the valid remainder, quarantine the bounded
        // original for diagnosis, and rewrite the cleaned
        // state so corrupt residue cannot resurrect next
        // launch. A failed rewrite still returns the cleaned
        // in-memory state; the state key was already cleared
        // by quarantine if the rewrite cannot land.
        await _quarantine(accountId, raw);
        try {
          await save(accountId, parsed.state);
        } catch (_) {}
        return LocalStoreLoad(
          parsed.state,
          recoveredFromCorruption: true,
          migrated: version == 1,
        );
      }
      if (version == 1) {
        try {
          await save(accountId, parsed.state);
        } catch (_) {
          // MA68: a transient write failure must not destroy
          // a valid v1 document by quarantining it. The
          // migrated state is returned; the next successful
          // persist rewrites it as v2.
        }
        return LocalStoreLoad(parsed.state, migrated: true);
      }
      return LocalStoreLoad(parsed.state);
    } catch (_) {
      // Fail safe: quarantine the bounded corrupt payload for
      // diagnosis, start clean, and label the recovery.
      // Never crash, never silently pretend the data was
      // there, and never leave the corrupt state key in place
      // to be re-applied on the next launch.
      await _quarantine(accountId, raw);
      return const LocalStoreLoad(
        PersistedAccountState(),
        recoveredFromCorruption: true,
      );
    }
  }

  Future<void> save(String accountId, PersistedAccountState state) async {
    final encoded = jsonEncode(state.toJson());
    if (encoded.length > maxPersistedChars) {
      // Refuse to write a document load() would have to clear
      // as oversized; callers surface persistFailed honestly.
      throw StateError('persisted state exceeds size bound');
    }
    await backend.write(stateKey(accountId), encoded);
  }

  /// MA45: every durable namespace that can hold account data.
  /// Enumerated over backend keys so namespaces written by
  /// other layers (attachments, vault, cache, MLS) are purged
  /// even when this store did not write them.
  static const purgePrefixes = [
    'adda.ma04.',
    'adda.ma05.',
    'adda.ma15.vault.',
    'adda.ma15.cache.',
    'adda.ma16.mls.',
  ];

  /// MA45: non-namespaced keys holding account/preview data.
  static const purgeGlobalKeys = {
    'adda.ma06.reminders',
    'adda.ma06.quietHours',
    'orbit.local.v1',
    'orbit.local.v1.meta',
  };
  static const purgeGlobalPrefixes = ['orbit.usb.queue.'];

  static bool isPurgeKey(String key) =>
      purgeGlobalKeys.contains(key) ||
      purgePrefixes.any(key.startsWith) ||
      purgeGlobalPrefixes.any(key.startsWith);

  static String _enc(String accountId) =>
      base64Url.encode(utf8.encode(accountId)).replaceAll('=', '');

  static bool _isAccountKey(String key, String accountId) {
    final enc = _enc(accountId);
    return purgePrefixes.any(
      (prefix) => key == '$prefix$enc' || key.startsWith('$prefix$enc.'),
    );
  }

  /// Delete [keys], verifying each by read-back. Returns the
  /// keys that could NOT be verified gone (delete threw, or
  /// the value is still readable) instead of silently
  /// swallowing failures on the purge path.
  Future<List<String>> _deleteVerified(Iterable<String> keys) async {
    final failures = <String>[];
    for (final key in keys.toSet()) {
      try {
        await backend.delete(key);
        if (await backend.read(key) != null) failures.add(key);
      } catch (_) {
        failures.add(key);
      }
    }
    return failures;
  }

  /// MA45: purge every account namespace + global account keys
  /// (sign-out / revocation / clear-local-data). Returns
  /// unverified keys (empty = verified clean).
  Future<List<String>> purgeAllNamespaces() async {
    final Set<String> keys;
    try {
      keys = await backend.keys();
    } catch (_) {
      return const ['<key enumeration failed>'];
    }
    return _deleteVerified({
      ...keys.where(isPurgeKey),
      // Globals are attempted even if enumeration missed them.
      ...purgeGlobalKeys,
    });
  }

  /// MA45: purge one account's namespaces across all layers
  /// (account switch). Global keys are left for the incoming
  /// account's own lifecycle; sign-out purges them too.
  Future<List<String>> purgeAccountNamespaces(String accountId) async {
    final Set<String> keys;
    try {
      keys = await backend.keys();
    } catch (_) {
      return const ['<key enumeration failed>'];
    }
    return _deleteVerified({
      ...keys.where((k) => _isAccountKey(k, accountId)),
      stateKey(accountId),
      _quarantineKey(accountId),
    });
  }

  /// Wipe one account's namespaces (all layers) and delete its
  /// secure-store key alias (crypto-shredding boundary once
  /// real wrapped keys exist). Returns unverified keys.
  Future<List<String>> wipeAccount(String accountId) async {
    final failures = await purgeAccountNamespaces(accountId);
    try {
      await secureKeys?.deleteKey(keyAlias(accountId));
    } on SecureKeyUnavailable {
      // Native side pending: namespace wipe above still applies;
      // the limitation is documented, not hidden.
    } catch (_) {
      failures.add('secure-key'); // MA94: never echo the alias/id
    }
    return failures;
  }

  Future<int> usageBytes(String accountId) async {
    var total = 0;
    for (final key in [stateKey(accountId), _quarantineKey(accountId)]) {
      try {
        final value = await backend.read(key);
        if (value != null) total += utf8.encode(value).length;
      } catch (_) {
        // MA68: measuring usage must never crash settings.
      }
    }
    return total;
  }
}

// ---------------------------------------------------------------------------
// UI: storage settings + offline/outbox status
// ---------------------------------------------------------------------------

String formatBytes(int bytes) {
  // MA83: a corrupt negative usage never renders as fact.
  if (bytes < 0) bytes = 0;
  if (bytes < 1024) return '$bytes B';
  if (bytes < 1024 * 1024) return '${(bytes / 1024).toStringAsFixed(1)} KB';
  return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
}

String formatLastSynced(DateTime? at, DateTime now) {
  if (at == null) return 'not synced yet';
  final diff = now.difference(at);
  // Future timestamp = device clock moved backwards; never show
  // a negative age.
  if (diff.isNegative || diff.inSeconds < 60) return 'just now';
  if (diff.inMinutes < 60) return '${diff.inMinutes}m ago';
  if (diff.inHours < 24) return '${diff.inHours}h ago';
  return '${diff.inDays}d ago';
}

/// Storage & offline settings. Copy is deliberately honest:
/// synthetic data, ordinary storage, not encryption.
class StorageSettingsScreen extends StatefulWidget {
  final AccountLocalStore store;
  final String accountId;
  final EnvelopeCodec codec;
  final SecureKeyStore secureKeys;
  final Future<void> Function()? onClearLocalData;
  const StorageSettingsScreen({
    super.key,
    required this.store,
    required this.accountId,
    this.codec = const SyntheticEnvelopeCodec(),
    this.secureKeys = const PlatformChannelSecureKeyStore(),
    this.onClearLocalData,
  });

  @override
  State<StorageSettingsScreen> createState() => _StorageSettingsScreenState();
}

class _StorageSettingsScreenState extends State<StorageSettingsScreen> {
  int? _usage;
  bool _cleared = false;
  bool _clearFailed = false;

  @override
  void initState() {
    super.initState();
    _refresh();
  }

  Future<void> _refresh() async {
    final usage = await widget.store.usageBytes(widget.accountId);
    if (mounted) setState(() => _usage = usage);
  }

  Future<void> _clear() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        scrollable: true,
        title: Text(chrome(context, 'Clear local data?', 'লোকাল ডেটা মুছবেন?')),
        content: SingleChildScrollView(
          child: Text(
            chrome(
              context,
              'Removes locally stored inbox, drafts and queued '
                  'messages for all accounts from this device. '
                  'Signing out or switching accounts does the same. '
                  'This local purge does not delete your account '
                  'or erase anything on a server.',
              'সব অ্যাকাউন্টের লোকাল ইনবক্স, খসড়া ও সারির বার্তা '
                  'এই ডিভাইস থেকে সরায়। সাইন আউট বা অ্যাকাউন্ট '
                  'বদলালেও একই হয়। এই লোকাল মোছা আপনার অ্যাকাউন্ট '
                  'মোছে না বা সার্ভারে কিছু মুছে ফেলে না।',
            ),
          ),
        ),
        actions: [
          TextButton(
            style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
            onPressed: () => Navigator.pop(context, false),
            child: Text(chrome(context, 'Cancel', 'বাতিল')),
          ),
          FilledButton(
            style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
            onPressed: () => Navigator.pop(context, true),
            child: Text(chrome(context, 'Clear', 'মুছুন')),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    // MA45 purge-by-default: clear-local-data removes every
    // account namespace, not just the current account's.
    // MA83: purge failures / callback errors are surfaced —
    // "cleared" is claimed only when the purge verified.
    var failed = false;
    try {
      final failures = await widget.store.purgeAllNamespaces();
      failed = failures.isNotEmpty;
      await widget.onClearLocalData?.call();
    } catch (_) {
      failed = true;
    }
    if (mounted) {
      setState(() {
        _cleared = !failed;
        _clearFailed = failed;
      });
    }
    await _refresh();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Text(
          chrome(context, 'Storage & offline', 'স্টোরেজ ও অফলাইন'),
          style: theme.textTheme.titleLarge,
        ),
        const SizedBox(height: 8),
        Text(
          chrome(
            context,
            'Offline inbox, drafts and queued messages are stored '
                'on this device for synthetic preview/lab data only. '
                'This storage is not encrypted yet — end-to-end '
                'encryption is still in review, so real conversations '
                'are not stored here.',
            'অফলাইন ইনবক্স, খসড়া ও সারির বার্তা শুধু কৃত্রিম '
                'প্রিভিউ/ল্যাব ডেটার জন্য এই ডিভাইসে থাকে। এই '
                'স্টোরেজ এখনো এনক্রিপ্ট করা নয় — এন্ড-টু-এন্ড '
                'এনক্রিপশন এখনো পর্যালোচনায়, তাই আসল কথোপকথন '
                'এখানে থাকে না।',
          ),
        ),
        const SizedBox(height: 16),
        ListTile(
          minTileHeight: 48,
          leading: const Icon(Icons.storage_outlined),
          title: Text(
            chrome(
              context,
              'Local data for this account',
              'এই অ্যাকাউন্টের লোকাল ডেটা',
            ),
          ),
          subtitle: Text(
            _usage == null
                ? chrome(context, 'Measuring…', 'মাপা হচ্ছে…')
                : formatBytes(_usage!),
          ),
        ),
        ListTile(
          minTileHeight: 48,
          leading: const Icon(Icons.lock_outline),
          title: Text(chrome(context, 'Message encoding', 'বার্তা এনকোডিং')),
          subtitle: Text(widget.codec.label),
        ),
        ListTile(
          minTileHeight: 48,
          leading: const Icon(Icons.key_outlined),
          title: Text(chrome(context, 'Key storage', 'চাবি স্টোরেজ')),
          subtitle: Text(widget.secureKeys.label),
        ),
        if (_cleared)
          ListTile(
            minTileHeight: 48,
            leading: const Icon(Icons.check_circle_outline),
            title: Text(
              chrome(
                context,
                'Local data cleared for all accounts',
                'সব অ্যাকাউন্টের লোকাল ডেটা মোছা হয়েছে',
              ),
            ),
            subtitle: Text(
              chrome(
                context,
                'This device only — your account was not deleted '
                    'and nothing was erased from a server.',
                'শুধু এই ডিভাইস — আপনার অ্যাকাউন্ট মোছা হয়নি এবং '
                    'সার্ভার থেকে কিছু মুছে ফেলা হয়নি।',
              ),
            ),
          ),
        if (_clearFailed)
          ListTile(
            minTileHeight: 48,
            leading: const Icon(Icons.error_outline),
            title: Text(
              chrome(
                context,
                'Clearing local data did not finish',
                'লোকাল ডেটা মোছা শেষ হয়নি',
              ),
            ),
            subtitle: Text(
              chrome(
                context,
                'Some local data may still be on this device. '
                    'Your account was not deleted.',
                'কিছু লোকাল ডেটা এখনো এই ডিভাইসে থাকতে পারে। '
                    'আপনার অ্যাকাউন্ট মোছা হয়নি।',
              ),
            ),
          ),
        const SizedBox(height: 16),
        FilledButton.tonalIcon(
          style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
          onPressed: _clear,
          icon: const Icon(Icons.delete_outline),
          label: Text(chrome(context, 'Clear local data', 'লোকাল ডেটা মুছুন')),
        ),
      ],
    );
  }
}
