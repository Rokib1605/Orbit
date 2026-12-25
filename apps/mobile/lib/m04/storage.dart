import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../core/draft_vault.dart' show DraftStore;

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

/// Test/preview fake. Holds no real key material and is
/// explicitly NOT secure storage.
class FakeSecureKeyStore implements SecureKeyStore {
  final Set<String> _aliases = {};
  @override
  bool get isHardwareBacked => false;
  @override
  String get label => 'Fake key store — not secure storage';
  @override
  Future<void> createKey(String alias) async => _aliases.add(alias);
  @override
  Future<bool> hasKey(String alias) async => _aliases.contains(alias);
  @override
  Future<void> deleteKey(String alias) async => _aliases.remove(alias);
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
    try {
      return await _channel.invokeMethod<T>(method, {'alias': alias});
    } on MissingPluginException {
      throw const SecureKeyUnavailable(
        'Native Keystore channel is not implemented in this build',
      );
    } on PlatformException catch (e) {
      if (e.code == 'key_invalidated') {
        throw SecureKeyInvalidated(e.message ?? 'key invalidated');
      }
      throw SecureKeyUnavailable(e.message ?? e.code);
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
    'createdAt': createdAt.toIso8601String(),
    'nextRetryAt': nextRetryAt?.toIso8601String(),
    'lastErrorCode': lastErrorCode,
  };

  static OutboxEntry? fromJson(Object? raw) {
    if (raw is! Json ||
        raw['clientId'] is! String ||
        raw['room'] is! String ||
        raw['envelope'] is! String) {
      return null;
    }
    // MA42: clamp a corrupt/restored attempt count into the
    // honest bound. An entry that already used every automatic
    // attempt restores as failed (manual retry only), never as
    // a fresh queued entry that would burn more auto-retries.
    final attempts = ((raw['attempts'] as num?)?.toInt() ?? 0).clamp(
      0,
      maxAttempts,
    );
    return OutboxEntry(
      clientId: raw['clientId'] as String,
      room: raw['room'] as String,
      envelope: raw['envelope'] as String,
      revision: raw['revision'] as int?,
      replyTo: raw['reply'] as String?,
      attempts: attempts,
      state: raw['state'] == 'failed' || attempts >= maxAttempts
          ? OutboxState.failed
          : OutboxState.queued,
      createdAt:
          DateTime.tryParse(raw['createdAt'] as String? ?? '') ??
          DateTime.fromMillisecondsSinceEpoch(0),
      nextRetryAt: raw['nextRetryAt'] is String
          ? DateTime.tryParse(raw['nextRetryAt'] as String)
          : null,
      lastErrorCode: raw['lastErrorCode'] is String
          ? raw['lastErrorCode'] as String
          : null,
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
    'lastSyncedAt': lastSyncedAt?.toIso8601String(),
  };

  static Map<String, int> _intMap(Object? raw) => {
    if (raw is Json)
      for (final e in raw.entries)
        if (e.value is num) e.key: (e.value as num).toInt(),
  };

  static PersistedAccountState fromJson(Json j) => PersistedAccountState(
    rooms: [
      for (final r in (j['rooms'] as List? ?? const []))
        if (r is Json) r,
    ],
    cursors: _intMap(j['cursors']),
    privateReadThrough: _intMap(j['privateReadThrough']),
    drafts: {
      if (j['drafts'] is Json)
        for (final e in (j['drafts'] as Json).entries)
          // MA44: oversized persisted drafts are dropped on
          // restore, never truncated or resurrected.
          if (e.value is String && !DraftStore.isOversized(e.value as String))
            e.key: e.value as String,
    },
    outbox: [
      for (final e in (j['outbox'] as List? ?? const []))
        if (OutboxEntry.fromJson(e) != null) OutboxEntry.fromJson(e)!,
    ],
    events: {
      if (j['events'] is Json)
        for (final e in (j['events'] as Json).entries)
          if (e.value is List)
            e.key: [
              for (final v in e.value as List)
                if (v is Json) v,
            ],
    },
    lastSyncedAt: j['lastSyncedAt'] is String
        ? DateTime.tryParse(j['lastSyncedAt'] as String)
        : null,
  );

  /// v1 (flat: rooms/cursors/drafts only) -> v2 migration.
  static PersistedAccountState migrateV1(Json j) => PersistedAccountState(
    rooms: [
      for (final r in (j['rooms'] as List? ?? const []))
        if (r is Json) r,
    ],
    cursors: _intMap(j['cursors']),
    drafts: {
      if (j['drafts'] is Json)
        for (final e in (j['drafts'] as Json).entries)
          // MA44: oversized persisted drafts are dropped on
          // restore, never truncated or resurrected.
          if (e.value is String && !DraftStore.isOversized(e.value as String))
            e.key: e.value as String,
    },
  );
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
  static String keyAlias(String accountId) => 'adda-account-$accountId';

  Future<LocalStoreLoad> load(String accountId) async {
    final raw = await backend.read(stateKey(accountId));
    if (raw == null || raw.isEmpty) {
      return const LocalStoreLoad(PersistedAccountState());
    }
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Json) throw const FormatException('not an object');
      final version = (decoded['version'] as num?)?.toInt() ?? 1;
      if (version == PersistedAccountState.schemaVersion) {
        return LocalStoreLoad(PersistedAccountState.fromJson(decoded));
      }
      if (version == 1) {
        final migrated = PersistedAccountState.migrateV1(decoded);
        await save(accountId, migrated);
        return LocalStoreLoad(migrated, migrated: true);
      }
      throw FormatException('unknown schema version $version');
    } catch (_) {
      // Fail safe: quarantine the corrupt payload for diagnosis,
      // start clean, and label the recovery. Never crash, never
      // silently pretend the data was there.
      try {
        await backend.write(_quarantineKey(accountId), raw);
        await backend.delete(stateKey(accountId));
      } catch (_) {}
      return const LocalStoreLoad(
        PersistedAccountState(),
        recoveredFromCorruption: true,
      );
    }
  }

  Future<void> save(String accountId, PersistedAccountState state) =>
      backend.write(stateKey(accountId), jsonEncode(state.toJson()));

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
      failures.add('secure-key:${keyAlias(accountId)}');
    }
    return failures;
  }

  Future<int> usageBytes(String accountId) async {
    var total = 0;
    for (final key in [stateKey(accountId), _quarantineKey(accountId)]) {
      final value = await backend.read(key);
      if (value != null) total += utf8.encode(value).length;
    }
    return total;
  }
}

// ---------------------------------------------------------------------------
// UI: storage settings + offline/outbox status
// ---------------------------------------------------------------------------

String formatBytes(int bytes) {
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
        title: const Text('Clear local data?'),
        content: const Text(
          'Removes locally stored inbox, drafts and queued '
          'messages for all accounts from this device. '
          'Signing out or switching accounts does the same.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Clear'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    // MA45 purge-by-default: clear-local-data removes every
    // account namespace, not just the current account's.
    await widget.store.purgeAllNamespaces();
    await widget.onClearLocalData?.call();
    if (mounted) setState(() => _cleared = true);
    await _refresh();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Text('Storage & offline', style: theme.textTheme.titleLarge),
        const SizedBox(height: 8),
        const Text(
          'Offline inbox, drafts and queued messages are stored '
          'on this device for synthetic preview/lab data only. '
          'This storage is not encrypted yet — end-to-end '
          'encryption is still in review, so real conversations '
          'are not stored here.',
        ),
        const SizedBox(height: 16),
        ListTile(
          leading: const Icon(Icons.storage_outlined),
          title: const Text('Local data for this account'),
          subtitle: Text(_usage == null ? 'Measuring…' : formatBytes(_usage!)),
        ),
        ListTile(
          leading: const Icon(Icons.lock_outline),
          title: const Text('Message encoding'),
          subtitle: Text(widget.codec.label),
        ),
        ListTile(
          leading: const Icon(Icons.key_outlined),
          title: const Text('Key storage'),
          subtitle: Text(widget.secureKeys.label),
        ),
        if (_cleared)
          const ListTile(
            leading: Icon(Icons.check_circle_outline),
            title: Text('Local data cleared for all accounts'),
          ),
        const SizedBox(height: 16),
        FilledButton.tonalIcon(
          onPressed: _clear,
          icon: const Icon(Icons.delete_outline),
          label: const Text('Clear local data'),
        ),
      ],
    );
  }
}
