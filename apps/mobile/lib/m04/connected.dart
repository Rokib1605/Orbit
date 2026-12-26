import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:orbit_network_contract/client.dart';

import '../core/draft_vault.dart';
import '../core/feature_flags.dart';
import '../core/diagnostics.dart' show diagnosticsLog;
import '../core/network.dart'
    show AddaRpcGateway, hasControlChars, isValidPageCursor, parseStrictIso8601;
import 'history_backend.dart';
import 'inbox_state.dart';

export 'history_backend.dart'
    show
        BackendHistoryRepository,
        HistoryBackendFlags,
        HistoryBackendUnavailable,
        HistoryPage,
        backendHistoryLabel,
        historyExhaustedLabel,
        historyLoadFailedLabel,
        localHistoryLabel;

export '../core/draft_vault.dart' show DraftStore, DraftVault;
export '../core/feature_flags.dart'
    show BackendFlag, CoreGate, FlagMirror, parseFlagSpec;
import 'storage.dart';

/// MA01b — connected multi-room layer (Android side).
///
/// Implements the reviewed CP03 contracts
/// (docs/ADDA_MULTIROOM_API.md @ 6b6f6b32) over the existing RPC v1
/// envelope: `inbox` pagination and `sync_all` incremental sync.
///
/// Production-shaped lab requests go through NetworkClient.inbox and
/// NetworkClient.syncAll. Tests can inject a scripted ConnectedRpc.
///
/// Honesty rules: envelopes are opaque synthetic data (base64 is
/// not encryption); `live` is claimed only after a real RPC
/// round-trip succeeds; private unread progress is kept separate
/// from public read receipts (see [MultiRoomController.markPrivateRead]
/// vs [MultiRoomController.publicReadCount]).
typedef Json = Map<String, dynamic>;

/// One RPC v1 call: op + data -> result (throws [ConnectedFailure]
/// or a package failure carrying a `code`).
typedef ConnectedRpc = Future<dynamic> Function(String op, Json data);

class ConnectedFailure implements Exception {
  final String code;
  const ConnectedFailure(this.code);
  bool get isSession => sessionFailureCodes.contains(code);
  @override
  String toString() => 'ConnectedFailure($code)';
}

/// Adapter over the existing typed client surface. Converts the
/// package failure type so callers see one error shape.
ConnectedRpc rpcFromNetworkClient(NetworkClient client) {
  return (op, data) async {
    try {
      switch (op) {
        case 'inbox':
          return await client.inbox(
            limit: data['limit'] as int,
            cursor: data['cursor'] as String?,
          );
        case 'sync_all':
          return await client.syncAll(
            (data['cursors'] as Map).cast<String, int>(),
            limit: data['limit'] as int?,
            waitMs: data['waitMs'] as int,
          );
        default:
          return await client.call(op, data);
      }
    } on NetworkFailure catch (e) {
      throw ConnectedFailure(e.code);
    }
  };
}

enum ConnectedState { unknown, live, offline, error, revoked }

/// Decode a synthetic envelope for preview display. Returns null
/// when undecodable — never invents text. Synthetic/loopback only;
/// a production MLS client must derive previews from verified
/// decrypted events (contract note).
String? decodeEnvelopePreview(Object? envelope) {
  // MA41: bound before decoding — an oversized envelope must
  // not become an unbounded allocation on the sync path.
  if (envelope is! String || envelope.isEmpty || envelope.length > 65536) {
    return null;
  }
  try {
    return utf8.decode(base64Url.decode(base64Url.normalize(envelope)));
  } catch (_) {
    return null;
  }
}

/// One `inbox` room summary, mapped for UI state.
class ConnectedRoomSummary {
  final String room;
  final String kind; // direct | group
  String? owner;
  int rev;
  int seq;
  int floor;
  List<String> members;
  int unread;
  bool pinned;
  bool archived;
  DateTime? muteUntil;
  String? lastMessageId;
  int? lastMessageSeq;
  String? lastMessageSender;
  DateTime? lastMessageAt;
  String? previewText;

  /// True when the previewed message was deleted/edited locally and
  /// the authoritative preview needs the next `inbox` refresh.
  bool previewStale = false;

  ConnectedRoomSummary({
    required this.room,
    required this.kind,
    this.owner,
    this.rev = 0,
    this.seq = 0,
    this.floor = 0,
    this.members = const [],
    this.unread = 0,
    this.pinned = false,
    this.archived = false,
    this.muteUntil,
  });

  bool get isGroup => kind == 'group';
  bool mutedAt(DateTime now) => muteUntil != null && muteUntil!.isAfter(now);

  /// MA41: validating parse. Wrong types, negative/huge
  /// counters, unknown kinds, control-char ids and malformed
  /// timestamps throw [FormatException] instead of crashing
  /// with a cast error or coercing into plausible state.
  /// Callers decide: inbox fails closed, local restore skips
  /// the corrupt room.
  factory ConnectedRoomSummary.fromJson(Json j) {
    Never bad() => throw const FormatException('malformed room summary');
    String reqId(Object? v) {
      if (v is! String || v.isEmpty || v.length > 128 || hasControlChars(v)) {
        bad();
      }
      return v;
    }

    String? optId(Object? v) => v == null ? null : reqId(v);
    int reqCount(Object? v) {
      if (v == null) return 0;
      if (v is! int || v < 0) bad();
      return v;
    }

    bool reqBool(Object? v) {
      if (v == null) return false;
      if (v is! bool) bad();
      return v;
    }

    final kind = j['kind'] ?? 'direct';
    if (kind != 'direct' && kind != 'group') bad();
    final rawMembers = j['members'] ?? const [];
    // MA107: duplicate member ids inflate the member count
    // and group/direct shape — malformed, not deduped away.
    if (rawMembers is! List ||
        rawMembers.length > 4096 ||
        rawMembers.toSet().length != rawMembers.length) {
      bad();
    }
    final muteRaw = j['muteUntil'];
    DateTime? muteUntil;
    if (muteRaw != null) {
      muteUntil = muteRaw is String
          ? parseStrictIso8601(muteRaw)?.toLocal()
          : null;
      if (muteUntil == null) bad();
    }
    final s = ConnectedRoomSummary(
      room: reqId(j['room']),
      kind: kind as String,
      owner: optId(j['owner']),
      rev: reqCount(j['rev']),
      seq: reqCount(j['seq']),
      floor: reqCount(j['floor']),
      members: [for (final m in rawMembers) reqId(m)],
      unread: reqCount(j['unread']),
      pinned: reqBool(j['pinned']),
      archived: reqBool(j['archived']),
      muteUntil: muteUntil,
    );
    s.applyLastMessage(j['lastMessage']);
    return s;
  }

  /// Server projection is authoritative. Deleted messages never
  /// appear here (contract); a null lastMessage clears the preview.
  void applyLastMessage(Object? raw) {
    previewStale = false;
    if (raw == null) {
      lastMessageId = null;
      lastMessageSeq = null;
      lastMessageSender = null;
      lastMessageAt = null;
      previewText = null;
      return;
    }
    if (raw is! Json) {
      throw const FormatException('malformed lastMessage');
    }
    String? optId(Object? v) {
      if (v == null) return null;
      if (v is! String || v.isEmpty || v.length > 128 || hasControlChars(v)) {
        throw const FormatException('malformed lastMessage');
      }
      return v;
    }

    final seq = raw['seq'];
    if (seq != null && (seq is! int || seq < 0)) {
      throw const FormatException('malformed lastMessage');
    }
    final atRaw = raw['at'];
    DateTime? at;
    if (atRaw != null) {
      at = atRaw is String ? parseStrictIso8601(atRaw)?.toLocal() : null;
      if (at == null) throw const FormatException('malformed lastMessage');
    }
    final envelope = raw['envelope'];
    if (envelope != null && (envelope is! String || envelope.length > 65536)) {
      throw const FormatException('malformed lastMessage');
    }
    lastMessageId = optId(raw['id']);
    lastMessageSeq = seq as int?;
    lastMessageSender = optId(raw['sender']);
    lastMessageAt = at;
    previewText = decodeEnvelopePreview(envelope);
  }

  /// Wire-shaped JSON for MA04 local persistence (synthetic
  /// envelope only; preview text is re-encoded, never stored as
  /// a claim of encryption).
  Json toJson() => {
    'room': room,
    'kind': kind,
    'owner': owner,
    'rev': rev,
    'seq': seq,
    'floor': floor,
    'members': members,
    'unread': unread,
    'pinned': pinned,
    'archived': archived,
    'muteUntil': muteUntil?.toUtc().toIso8601String(),
    'lastMessage': lastMessageId == null
        ? null
        : {
            'id': lastMessageId,
            'seq': lastMessageSeq,
            'sender': lastMessageSender,
            'at': lastMessageAt?.toUtc().toIso8601String(),
            'envelope': previewText == null
                ? null
                : encodeEnvelope(previewText!),
          },
  };

  void updateFrom(ConnectedRoomSummary other) {
    owner = other.owner;
    rev = other.rev;
    seq = other.seq;
    floor = other.floor;
    members = other.members;
    unread = other.unread;
    pinned = other.pinned;
    archived = other.archived;
    muteUntil = other.muteUntil;
    lastMessageId = other.lastMessageId;
    lastMessageSeq = other.lastMessageSeq;
    lastMessageSender = other.lastMessageSender;
    lastMessageAt = other.lastMessageAt;
    previewText = other.previewText;
    previewStale = other.previewStale;
  }
}

/// Per-account isolated state. Rooms, cursors, events, drafts,
/// pending sends and receipts for one account never leak into
/// another account's view.
class _AccountState {
  final List<String> order = [];
  final Map<String, ConnectedRoomSummary> rooms = {};
  final Map<String, int> cursors = {};
  final Map<String, Map<String, Json>> eventsById = {};
  final Map<String, Set<int>> seqs = {};
  final Map<String, String> roomErrors = {};
  final Map<String, String> drafts = {};
  final Map<String, List<Json>> pending = {};

  /// PUBLIC receipts only: room -> accountId -> through seq, as
  /// returned by `sync_all` (server enforces receipt privacy).
  final Map<String, Map<String, int>> publicReceipts = {};

  /// PRIVATE read progress: room -> through seq. Clears unread on
  /// this account's devices; never shown as "Read by N".
  final Map<String, int> privateReadThrough = {};
  String? inboxCursor;
  bool inboxHasMore = false;
  final List<String> friendIds = [];
  final List<String> blockedIds = [];
  final Map<String, String> aliases = {};
  final Map<String, int> historyWindow = {};

  /// A-UI-02 MB14 backward-paging state, per room: next
  /// exclusive `before` cursor, rooms whose history walk is
  /// exhausted (more=false / join floor reached), and the
  /// last honest load error for retry labelling.
  final Map<String, int> historyNextBefore = {};
  final Set<String> historyExhausted = {};
  final Map<String, String> historyErrors = {};

  /// MA37: rooms where send/edit returned `unavailable` in an
  /// MLS context (group suspended; contract error is exactly
  /// `unavailable`, no distinct code). Draft/outbox are kept;
  /// UI shows "sending paused", never a delivered state.
  final Set<String> sendingPausedRooms = {};

  void clearSensitive() {
    order.clear();
    rooms.clear();
    cursors.clear();
    eventsById.clear();
    seqs.clear();
    roomErrors.clear();
    drafts.clear();
    pending.clear();
    publicReceipts.clear();
    privateReadThrough.clear();
    inboxCursor = null;
    inboxHasMore = false;
    friendIds.clear();
    blockedIds.clear();
    aliases.clear();
    historyWindow.clear();
    historyNextBefore.clear();
    historyExhausted.clear();
    historyErrors.clear();
    sendingPausedRooms.clear();
  }
}

/// Projected connected message (from sync events + pending sends).
class ConnectedMessage {
  final String id;
  final int seq;
  final String sender;
  String? text;
  final String? replyTo;
  final String? clientId;
  bool edited = false;
  bool deleted = false;

  /// REV-02: server-redacted (`hidden`) event rendered as a
  /// placeholder only — original content is never resurrected.
  bool redacted = false;
  final Set<String> hearts = {};
  bool pending = false;
  bool failed = false;

  /// MA19: pending AND still in the durable outbox for automatic
  /// retry (vs exhausted/permanently failed). Honest label:
  /// "Queued — will retry", never "Sending" or "Sent".
  bool queued = false;
  ConnectedMessage({
    required this.id,
    required this.seq,
    required this.sender,
    this.text,
    this.replyTo,
    this.clientId,
  });
}

String newClientId() {
  final rng = Random.secure();
  final bytes = List.generate(16, (_) => rng.nextInt(256));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  final h = bytes.map((v) => v.toRadixString(16).padLeft(2, '0')).join();
  return '${h.substring(0, 8)}-${h.substring(8, 12)}-'
      '${h.substring(12, 16)}-${h.substring(16, 20)}-${h.substring(20)}';
}

String encodeEnvelope(String text) =>
    base64Url.encode(utf8.encode(text)).replaceAll('=', '');

/// MA41: wire seq/rev/floor values must be non-negative
/// ints. A string/double/negative yields null (fail closed)
/// instead of a cast crash or silent truncation.
int? seqOf(Object? v) => v is int && v >= 0 ? v : null;

class MultiRoomController extends ChangeNotifier {
  final ConnectedRpc _rpc;

  /// A-UI-02: MB14 backend history paging, default off. When
  /// on, older-message loading walks `history` pages by
  /// `nextBefore` cursor; when off, the existing local-window
  /// behaviour over already-synced events is kept and labelled.
  final HistoryBackendFlags historyFlags;

  /// MA38 REV-03 flag mirror (b01/b03/b05/b06/b07/a07/a05/
  /// core). Default: everything opt-in off, production
  /// forced off. Drives X1 core-gate labelling/preservation.
  final FlagMirror flagMirror;

  /// MA38: a core content op returned `unavailable` while
  /// the X1 core gate is off in the mirror. Rooms, drafts
  /// and outbox are preserved (never forgotten as if access
  /// was lost); account ops remain available.
  bool coreGateUnavailable = false;

  bool get coreGated => !flagMirror.coreEnabled;
  String get coreGateLabel => flagMirror.coreGateLabel;
  final BackendHistoryRepository? _historyRepository;

  /// MA04 durable local store (synthetic data only until CP02
  /// encryption lands). Null = in-memory only (preview/tests).
  final AccountLocalStore? localStore;
  final DateTime Function() _clock;

  /// MA42: jitter source for outbox retry backoff, returning a
  /// value in [0, 1). Injectable so retry timing is
  /// deterministic in tests; production uses [Random].
  final double Function() _jitterSource;

  /// MA42: bound on one write submission. A transport that
  /// never answers must not leave an entry in flight forever:
  /// on timeout the entry stays queued (code `timeout`, same
  /// clientId) for bounded retry — never marked sent/delivered
  /// without a server ack. A late ack is ignored; the retry or
  /// a sync echo dedupes by clientId. Backstop for transports
  /// without their own timeout (the MA13 gateway has one).
  final Duration sendTimeout;
  String _accountId;
  final Map<String, _AccountState> _accounts = {};
  ConnectedState _state = ConnectedState.unknown;
  bool _disposed = false;
  int _generation = 0;
  int _inboxRequest = 0;
  Timer? _foregroundTimer;

  /// Diagnostics for tests/UI: events dropped by wrong-room
  /// protection and duplicates suppressed, current account only.
  int droppedWrongRoom = 0;
  int droppedDuplicates = 0;

  /// Raw server error code of the last failed write, for
  /// honest UI surfacing.
  String? lastWriteErrorCode;

  /// MA71: clientId of the most recent sendMessage that was
  /// captured into the offline outbox without being delivered
  /// (queued behind a predecessor, or the write failed with a
  /// queued retry entry). Lets the composer clear its text —
  /// the pending bubble owns it now — instead of inviting a
  /// duplicate resend, while still labelling it not delivered.
  /// Null when the last send was delivered or rejected outright.
  String? lastQueuedClientId;

  /// MA44: surfaced when a draft exceeds the per-draft cap.
  /// The prior draft is kept; nothing is truncated.
  String? draftNotice;
  static const draftTooLongLabel =
      'Draft is too long (4000 characters max) — '
      'your previous draft was kept, nothing was truncated.';

  /// MA45: durable keys the last purge could not verify gone
  /// (empty = verified clean / nothing to purge). Surfaced
  /// honestly instead of claiming a wipe that did not happen.
  List<String> purgeFailures = const [];

  /// MA45: after a purge, stray persist/restore calls must not
  /// resurrect purged state. Cleared by an account switch or a
  /// successful inbox load (new signed-in activity).
  bool _localPurged = false;

  /// MA37 MLS-suspended UX copy. The contract error is
  /// `unavailable` (no invented code); distinguishing a
  /// suspended group from generic unavailability is only
  /// claimed as "paused", with draft/outbox kept and bounded
  /// retry (OutboxEntry), never a fake delivered state.
  static const sendingPausedLabel =
      'Sending paused — your message is kept and will retry. '
      'It has not been delivered.';

  bool isSendingPaused(String room) => _a.sendingPausedRooms.contains(room);

  /// MA19: clientIds with a send currently in flight, so a
  /// concurrent flush/manual retry cannot submit the same entry
  /// twice (server dedupes, but ordering/ack races are avoided).
  final Set<String> _inFlight = {};

  /// MA19: last durable-write failure, surfaced honestly instead
  /// of silently claiming offline state is saved.
  bool persistFailed = false;

  /// MA19: rooms whose local cursor was ahead of the server and
  /// was reset to the join floor for a clean resync (server is
  /// authoritative; pending outbox entries are kept).
  final Set<String> cursorResetRooms = {};

  /// MA105: clears held pending deep links/routes
  /// (PendingDeepLinkRegistry.clearAll). Fired first on
  /// account switch, logout/clear-local-data and revocation,
  /// before memory/durable purge, so a held item cannot
  /// survive even if the durable purge fails. A throwing
  /// callback never blocks the purge (fail-closed).
  final void Function()? onClearPendingDeepLinks;

  MultiRoomController({
    required ConnectedRpc rpc,
    required String accountId,
    this.localStore,
    this.onClearPendingDeepLinks,
    DateTime Function()? clock,
    double Function()? jitterSource,
    this.sendTimeout = const Duration(seconds: 30),
    this.historyFlags = const HistoryBackendFlags(),
    this.flagMirror = FlagMirror.defaults,
    BackendHistoryRepository? historyRepository,
  }) : _rpc = rpc,
       _accountId = accountId,
       _clock = clock ?? DateTime.now,
       _jitterSource = jitterSource ?? Random().nextDouble,
       _historyRepository = historyRepository;

  bool get backendHistoryEnabled => historyFlags.effectiveBackendHistory;

  /// Repository over the MA13 gateway; the transport goes
  /// through [_call] so session/revocation/generation rules
  /// apply exactly as for sync. Tests may inject their own.
  BackendHistoryRepository get _history =>
      _historyRepository ??
      BackendHistoryRepository(AddaRpcGateway((op, data) => _call(op, data)));

  factory MultiRoomController.fromClient(
    NetworkClient client, {
    required String accountId,
    AccountLocalStore? localStore,
    void Function()? onClearPendingDeepLinks,
  }) => MultiRoomController(
    rpc: rpcFromNetworkClient(client),
    accountId: accountId,
    localStore: localStore,
    onClearPendingDeepLinks: onClearPendingDeepLinks,
  );

  void _clearPendingDeepLinks() {
    try {
      onClearPendingDeepLinks?.call();
    } catch (_) {
      // Clearing must not abort switch/logout/purge.
    }
  }

  /// Last successful sync/inbox round-trip (persisted), for
  /// honest offline "last synced" labelling.
  DateTime? lastSyncedAt;

  /// True when local state was restored from disk (stale until
  /// the next verified-live sync) or corruption was quarantined.
  bool restoredFromLocal = false;
  bool storageRecoveredFromCorruption = false;

  List<OutboxEntry> get outboxEntries {
    final entries = [
      for (final items in _a.pending.values)
        for (final item in items)
          if (item['outbox'] is OutboxEntry) item['outbox'] as OutboxEntry,
    ];
    // MA59: stable order. Dart's List.sort is not stable, so
    // entries created in the same clock instant could flush
    // out of creation order; queue position breaks ties.
    final indexed = [for (var i = 0; i < entries.length; i++) (i, entries[i])]
      ..sort((a, b) {
        final byTime = a.$2.createdAt.compareTo(b.$2.createdAt);
        return byTime != 0 ? byTime : a.$1.compareTo(b.$1);
      });
    return [for (final e in indexed) e.$2];
  }

  int get queuedCount =>
      outboxEntries.where((e) => e.state == OutboxState.queued).length;
  int get failedOutboxCount =>
      outboxEntries.where((e) => e.state == OutboxState.failed).length;

  /// MA19 queue-full: new sends are rejected honestly; queued
  /// entries are never silently dropped to make room.
  bool get outboxFull => outboxEntries.length >= OutboxEntry.maxOutboxEntries;

  PersistedAccountState _snapshot() {
    final a = _a;
    return PersistedAccountState(
      rooms: [for (final r in rooms) r.toJson()],
      cursors: Map.of(a.cursors),
      privateReadThrough: Map.of(a.privateReadThrough),
      drafts: Map.of(a.drafts),
      outbox: outboxEntries,
      events: {
        for (final e in a.eventsById.entries)
          e.key:
              (e.value.values.toList()..sort(
                    (x, y) =>
                        (seqOf(x['seq']) ?? 0).compareTo(seqOf(y['seq']) ?? 0),
                  ))
                  .reversed
                  .take(200)
                  .toList()
                  .reversed
                  .toList(),
      },
      lastSyncedAt: lastSyncedAt,
    );
  }

  Future<void> _persistChain = Future.value();

  /// Persist current account state (synthetic only). Serialized
  /// so rapid mutations cannot interleave writes; failures keep
  /// in-memory state and never crash the UI.
  Future<void> persistLocal() {
    final store = localStore;
    if (store == null || isRevoked || _localPurged) return Future.value();
    final account = _accountId;
    final snapshot = _snapshot();
    _persistChain = _persistChain.then((_) async {
      try {
        await store.save(account, snapshot);
        if (account == _accountId && persistFailed) {
          persistFailed = false;
          _touch();
        }
      } catch (_) {
        // Keep in-memory state; label that durable offline state
        // may not survive a restart instead of hiding it.
        if (account == _accountId && !persistFailed) {
          persistFailed = true;
          _touch();
        }
      }
    });
    return _persistChain;
  }

  void _persistSoon() => unawaited(persistLocal());

  /// Restore durable inbox/cursors/private-read/drafts/outbox/
  /// events for the current account after a restart. Restored
  /// data is stale until a verified-live sync; cursors resume
  /// exactly where they left off (never past a refused gap —
  /// the MA01b rule is preserved by _applyRoomSync).
  Future<void> restoreLocal() async {
    final store = localStore;
    if (store == null || isRevoked || _disposed || _localPurged) return;
    final generation = _generation;
    final account = _accountId;
    await _persistChain;
    if (_disposed || generation != _generation) return;
    final LocalStoreLoad load;
    try {
      load = await store.load(account);
    } catch (_) {
      // MA68: restore must never crash the launch path.
      // Prior sensitive state is cleared, recovery labelled.
      if (_disposed || generation != _generation) return;
      _a.clearSensitive();
      storageRecoveredFromCorruption = true;
      restoredFromLocal = false;
      _touch();
      return;
    }
    if (_disposed || generation != _generation) return;
    storageRecoveredFromCorruption = load.recoveredFromCorruption;
    final state = load.state;
    final a = _a;
    a.clearSensitive();
    for (final raw in state.rooms) {
      if (raw['room'] is! String) continue;
      // MA41: a corrupt persisted summary is skipped, never
      // a restore crash and never coerced state.
      final ConnectedRoomSummary summary;
      try {
        summary = ConnectedRoomSummary.fromJson(raw);
      } on FormatException {
        continue;
      }
      a.rooms[summary.room] = summary;
      if (!a.order.contains(summary.room)) a.order.add(summary.room);
    }
    a.cursors.addAll(state.cursors);
    a.privateReadThrough.addAll(state.privateReadThrough);
    // MA42: restore at most the shared draft bound (newest
    // last), matching DraftStore eviction.
    final draftEntries = state.drafts.entries.toList();
    final draftSkip = draftEntries.length > DraftStore.defaultMaxEntries
        ? draftEntries.length - DraftStore.defaultMaxEntries
        : 0;
    for (final e in draftEntries.skip(draftSkip)) {
      // MA44: oversized persisted drafts are dropped, never
      // truncated or resurrected (storage restore also filters).
      if (DraftStore.isOversized(e.value)) continue;
      a.drafts[e.key] = e.value;
      DraftVault.set(_accountId, e.key, e.value);
    }
    // MA42: clientIds the restored events already confirm as
    // accepted by the server. A crash between ack and the
    // next snapshot must not resurrect them as queued sends.
    final confirmedClientIds = <String>{
      for (final events in state.events.values)
        for (final e in events)
          if (e['sender'] == account && e['clientId'] is String)
            e['clientId'] as String,
    };
    final seenClientIds = <String>{};
    for (final entry in state.outbox) {
      // MA19: a duplicated persisted entry (crash mid-write,
      // older build) must not become two sends; first wins.
      if (!seenClientIds.add(entry.clientId) ||
          confirmedClientIds.contains(entry.clientId)) {
        droppedDuplicates++;
        continue;
      }
      // Clock may have moved while the app was dead.
      entry.clampRetryWindow(_clock());
      (a.pending[entry.room] ??= []).add({
        'clientId': entry.clientId,
        'text': decodeEnvelopePreview(entry.envelope) ?? '',
        'reply': entry.replyTo,
        'failed': entry.state == OutboxState.failed || entry.attempts > 0,
        'outbox': entry,
      });
      if (!a.order.contains(entry.room)) a.order.add(entry.room);
    }
    for (final e in state.events.entries) {
      final byId = a.eventsById.putIfAbsent(e.key, () => {});
      final seqs = a.seqs.putIfAbsent(e.key, () => {});
      for (final event in e.value) {
        final seq = seqOf(event['seq']);
        if (seq == null) continue;
        // MA68: REV-04 hidden stubs have no id; key them by
        // seq so the placeholder and seq continuity survive
        // restore instead of being silently dropped.
        final key = event['id'] is String
            ? event['id'] as String
            : event['kind'] == 'hidden'
            ? 'hidden:$seq'
            : null;
        if (key == null) continue;
        byId[key] = Map<String, dynamic>.from(event);
        seqs.add(seq);
      }
    }
    lastSyncedAt = state.lastSyncedAt;
    restoredFromLocal = state.rooms.isNotEmpty || state.outbox.isNotEmpty;
    if (_state == ConnectedState.unknown && restoredFromLocal) {
      _state = ConnectedState.offline;
    }
    _touch();
  }

  /// MA45 purge-by-default helpers. The durable purge is
  /// chained after any already-queued persist (persist-chain
  /// ordering preserved), so a queued save can never land
  /// after the purge and resurrect purged data; [_localPurged]
  /// blocks new persists/restores until fresh signed-in
  /// activity. Failures are recorded in [purgeFailures].
  Future<void> _chainPurge(Future<List<String>> Function() purge) {
    _persistChain = _persistChain.then((_) async {
      try {
        purgeFailures = await purge();
      } catch (_) {
        purgeFailures = const ['<purge failed>'];
      }
    });
    return _persistChain;
  }

  Future<void> _purgeDurableAll() => _chainPurge(
    () async => await localStore?.purgeAllNamespaces() ?? const [],
  );

  void _resetScalars() {
    droppedWrongRoom = 0;
    droppedDuplicates = 0;
    _inFlight.clear();
    lastSyncedAt = null;
    restoredFromLocal = false;
    storageRecoveredFromCorruption = false;
    persistFailed = false;
    cursorResetRooms.clear();
    coreGateUnavailable = false;
    lastWriteErrorCode = null;
    draftNotice = null;
    diagnosticsLog.clear();
  }

  /// MA45: purge ALL accounts from memory (not just the
  /// current one) — no isolated retention across sign-out,
  /// revocation or clear-local-data.
  void _purgeAllMemory() {
    for (final state in _accounts.values) {
      state.clearSensitive();
    }
    _accounts.clear();
    DraftVault.clearAll();
    _resetScalars();
    _localPurged = true;
  }

  /// Logout: purge every account's in-memory + durable state.
  Future<void> logoutLocal() async {
    _clearPendingDeepLinks();
    _generation++;
    stopForegroundSync();
    _purgeAllMemory();
    _setState(ConnectedState.unknown);
    await _purgeDurableAll();
  }

  /// Clear-local-data setting: same purge-all as logout.
  Future<void> clearLocalData() => logoutLocal();

  String get accountId => _accountId;
  ConnectedState get state => _state;
  bool get isLive => _state == ConnectedState.live;
  bool get isRevoked => _state == ConnectedState.revoked;

  _AccountState get _a => _accounts.putIfAbsent(_accountId, _AccountState.new);

  List<ConnectedRoomSummary> get rooms => [
    for (final id in _a.order)
      if (_a.rooms[id] != null) _a.rooms[id]!,
  ];
  ConnectedRoomSummary? room(String id) => _a.rooms[id];
  int cursorFor(String room) => _a.cursors[room] ?? 0;
  String? roomError(String room) => _a.roomErrors[room];
  bool get inboxHasMore => _a.inboxHasMore;
  List<Json> eventsFor(String room) {
    final list = (_a.eventsById[room]?.values.toList() ?? <Json>[])
      ..sort((x, y) => (seqOf(x['seq']) ?? 0).compareTo(seqOf(y['seq']) ?? 0));
    return List.unmodifiable(list);
  }

  int get totalUnread => rooms
      .where((r) => !r.archived && !r.mutedAt(DateTime.now()))
      .fold(0, (sum, r) => sum + r.unread);

  void _setState(ConnectedState next) {
    if (_disposed) return;
    _state = next;
    notifyListeners();
  }

  /// MA48: bumped on every state mutation signal; keys the
  /// [messagesFor] projection cache.
  int _projectionVersion = 0;
  int _batchDepth = 0;
  bool _notifyPending = false;

  void _touch() {
    _projectionVersion++;
    if (_disposed) return;
    // MA48: inside a synchronous batch (sync page apply) many
    // ingests each signalled a rebuild; coalesce to one notify
    // at batch end. State reads mid-batch are unaffected.
    if (_batchDepth > 0) {
      _notifyPending = true;
      return;
    }
    notifyListeners();
  }

  T _batched<T>(T Function() body) {
    _batchDepth++;
    try {
      return body();
    } finally {
      _batchDepth--;
      if (_batchDepth == 0 && _notifyPending) {
        _notifyPending = false;
        if (!_disposed) notifyListeners();
      }
    }
  }

  /// Switch the active account. MA45 purge-by-default: the
  /// previous account (and any other retained account) is
  /// purged from memory, the draft vault and durable storage,
  /// and is NOT persisted on the way out. Switching back later
  /// starts empty and re-syncs; nothing is retained in
  /// isolation. Only the incoming account's own durable
  /// namespace is restored.
  Future<void> switchAccount(String accountId) async {
    if (accountId == _accountId) return;
    _clearPendingDeepLinks();
    _generation++;
    stopForegroundSync();
    final outgoing = _accounts.keys.where((id) => id != accountId).toList();
    if (!outgoing.contains(_accountId)) outgoing.add(_accountId);
    for (final id in outgoing) {
      _accounts[id]?.clearSensitive();
    }
    _accounts.removeWhere((id, _) => id != accountId);
    DraftVault.clearAll();
    _accountId = accountId;
    _resetScalars();
    _localPurged = false;
    _state = ConnectedState.unknown;
    _touch();
    await _chainPurge(() async {
      final store = localStore;
      if (store == null) return const <String>[];
      final failures = <String>[];
      for (final id in outgoing) {
        failures.addAll(await store.purgeAccountNamespaces(id));
      }
      return failures;
    });
    // Restore only the new account's namespace; the previous
    // account's inbox/drafts/outbox are never exposed here.
    await restoreLocal();
  }

  // Drafts / pending: persisted synthetic-only via MA04 local
  // store when configured; in-memory otherwise. Keyed by
  // account via _AccountState.
  String draftFor(String room) => DraftVault.get(_accountId, room);

  /// MA44: returns false when [text] exceeds the per-draft
  /// cap — the prior draft (vault + persisted map) is kept
  /// exactly, [draftNotice] surfaces the rejection, and
  /// nothing is silently truncated or persisted.
  bool setDraft(String room, String text) {
    if (!DraftVault.set(_accountId, room, text)) {
      draftNotice = draftTooLongLabel;
      _touch();
      return false;
    }
    draftNotice = null;
    if (text.isEmpty) {
      _a.drafts.remove(room);
    } else {
      // MA42: persisted drafts share DraftStore's bound and
      // least-recently-written eviction, so durable state
      // cannot grow past the in-session cap.
      _a.drafts.remove(room);
      _a.drafts[room] = text;
      while (_a.drafts.length > DraftStore.defaultMaxEntries) {
        _a.drafts.remove(_a.drafts.keys.first);
      }
    }
    _persistSoon();
    _touch();
    return true;
  }

  List<Json> pendingFor(String room) =>
      List.unmodifiable(_a.pending[room] ?? const []);
  void addPending(String room, Json item) {
    (_a.pending[room] ??= []).add(item);
    _touch();
  }

  void removePending(String room, String clientId) {
    _a.pending[room]?.removeWhere((p) => p['clientId'] == clientId);
    _touch();
  }

  /// Session gone: MA45 purge ALL accounts (memory + durable),
  /// stop foreground sync, and never claim live. Returns a
  /// future completing when the durable purge has run, so
  /// callers/tests can await the wipe instead of racing it;
  /// fire-and-forget callers keep working. A repeat call while
  /// already revoked returns the in-flight purge chain.
  Future<void> handleRevoked() {
    // MA105: clear even on a repeat revocation call — a
    // link held after the first purge must not survive.
    _clearPendingDeepLinks();
    if (isRevoked || _disposed) return _persistChain;
    _generation++;
    _foregroundTimer?.cancel();
    _foregroundTimer = null;
    _purgeAllMemory();
    _setState(ConnectedState.revoked);
    // Revocation stops the outbox and purges every durable
    // namespace; nothing queued is sent after this.
    return _purgeDurableAll();
  }

  Future<dynamic> _call(String op, Json data) async {
    if (isRevoked || _disposed) throw const ConnectedFailure('sign_in');
    final generation = _generation;
    try {
      final result = await _rpc(op, data);
      if (_disposed || generation != _generation) {
        throw const ConnectedFailure('session_changed');
      }
      if (_state != ConnectedState.revoked) _state = ConnectedState.live;
      return result;
    } catch (e) {
      if (_disposed || generation != _generation) {
        throw const ConnectedFailure('session_changed');
      }
      if (isSessionFailure(e)) {
        handleRevoked();
        throw e is ConnectedFailure
            ? e
            : ConnectedFailure(failureCodeOf(e) ?? 'sign_in');
      }
      if (_state != ConnectedState.revoked) {
        _state = ConnectedState.offline;
      }
      rethrow;
    }
  }

  /// Genuine liveness probe for verified retry: a real `inbox`
  /// round-trip. Success -> verifiedLive; soft failure ->
  /// stillOffline; session failure -> revoked (state cleared).
  Future<RetryOutcome> verifyLive() async {
    try {
      final response = await _call('inbox', {'limit': 1, 'cursor': null});
      if (response is! Json || response['rooms'] is! List) {
        _setState(ConnectedState.error);
        return RetryOutcome.stillOffline;
      }
      _touch();
      return RetryOutcome.verifiedLive;
    } on ConnectedFailure catch (e) {
      _touch();
      return e.isSession ? RetryOutcome.revoked : RetryOutcome.stillOffline;
    } catch (_) {
      _touch();
      return RetryOutcome.stillOffline;
    }
  }

  // A removed room must disappear from both the UI and the next durable
  // snapshot. The draft vault also outlives individual controllers.
  void _forgetRoom(String id) {
    _inboxRequest++;
    final a = _a;
    a.order.remove(id);
    a.rooms.remove(id);
    a.cursors.remove(id);
    a.eventsById.remove(id);
    a.seqs.remove(id);
    a.roomErrors.remove(id);
    a.drafts.remove(id);
    a.pending.remove(id);
    a.publicReceipts.remove(id);
    a.privateReadThrough.remove(id);
    a.historyWindow.remove(id);
    a.historyNextBefore.remove(id);
    a.historyExhausted.remove(id);
    a.historyErrors.remove(id);
    DraftVault.set(_accountId, id, '');
  }

  /// Load one `inbox` page. [refresh] restarts pagination (pages
  /// are live, not a frozen snapshot — contract). Rooms are
  /// de-duplicated by id across pages; existing summaries update
  /// in place and keep their position on later pages.
  Future<List<ConnectedRoomSummary>> loadInbox({
    int limit = 20,
    bool refresh = false,
  }) async {
    final a = _a;
    final request = ++_inboxRequest;
    // MA44: published inbox limit is 1..50 with cursor paging.
    final requestedLimit = limit.clamp(1, 50);
    dynamic result;
    try {
      result = await _call('inbox', {
        'limit': requestedLimit,
        'cursor': refresh ? null : a.inboxCursor,
      });
    } catch (e) {
      if (flagMirror.coreGateBlocksContent &&
          failureCodeOf(e) == 'unavailable') {
        // MA38 X1: inbox is content-gated; keep local rooms,
        // drafts and outbox exactly as they are.
        coreGateUnavailable = true;
        _touch();
        return rooms;
      }
      rethrow;
    }
    if (request != _inboxRequest) return rooms;
    if (result is! Json || result['rooms'] is! List) {
      throw const ConnectedFailure('bad_response');
    }
    // MA41: validate the WHOLE page before mutating any
    // state. Previously a malformed entry mid-page threw a
    // cast error after refresh had already forgotten rooms
    // (partial state), and oversized pages / duplicate room
    // ids / malformed cursors were accepted.
    final rawRooms = result['rooms'] as List;
    // MA44 (Muse 1): a page longer than the clamped requested
    // limit is a contract violation — fail closed with
    // bad_response BEFORE any mutation, keeping prior rooms,
    // drafts and inbox cursor exactly as they were.
    if (rawRooms.length > requestedLimit ||
        !isValidPageCursor(result['nextCursor'])) {
      throw const ConnectedFailure('bad_response');
    }
    final summaries = <ConnectedRoomSummary>[];
    final seenRooms = <String>{};
    for (final raw in rawRooms) {
      if (raw is! Json) throw const ConnectedFailure('bad_response');
      final ConnectedRoomSummary summary;
      try {
        summary = ConnectedRoomSummary.fromJson(raw);
      } on FormatException {
        throw const ConnectedFailure('bad_response');
      }
      if (!seenRooms.add(summary.room)) {
        throw const ConnectedFailure('bad_response');
      }
      summaries.add(summary);
    }
    coreGateUnavailable = false;
    if (refresh) {
      // Authoritative first page: drop rooms the server no longer
      // lists (e.g. blocked direct rooms are excluded).
      final fresh = seenRooms;
      for (final id in a.order.toList()) {
        if (!fresh.contains(id)) {
          if (result['nextCursor'] == null) {
            _forgetRoom(id);
          } else {
            // A partial page gives no evidence of access loss.
            a.rooms.remove(id);
          }
        }
      }
      a.order.clear();
    }
    for (final summary in summaries) {
      final prior = a.rooms[summary.room];
      if (prior != null &&
          (summary.rev < prior.rev || summary.seq < prior.seq)) {
        if (!a.order.contains(summary.room)) a.order.add(summary.room);
        continue;
      }
      if (prior != null && summary.floor > prior.floor) {
        _forgetRoom(summary.room);
      }
      final existing = a.rooms[summary.room];
      a.roomErrors.remove(summary.room);
      if (!a.order.contains(summary.room)) a.order.add(summary.room);
      if (existing == null) {
        a.rooms[summary.room] = summary;
        a.cursors.putIfAbsent(summary.room, () => summary.floor);
      } else {
        existing.updateFrom(summary);
      }
    }
    final next = result['nextCursor'];
    a.inboxCursor = next is String ? next : null;
    a.inboxHasMore = a.inboxCursor != null;
    _localPurged = false; // fresh signed-in activity
    lastSyncedAt = _clock();
    restoredFromLocal = false;
    _persistSoon();
    _touch();
    return rooms;
  }

  /// MA44: the only event kinds any sync/history path may
  /// ingest (parity with history_backend's allowlist; `hidden`
  /// is the server-redacted placeholder). An unknown kind is a
  /// contract violation: page-level paths fail closed with
  /// bad_response before any mutation and keep the prior
  /// cursor; single-event ingest rejects the event. Unknown
  /// kinds are never stored or projected.
  static const syncEventKinds = {
    'message',
    'edit',
    'delete',
    'heart',
    'unheart',
    'hidden',
  };

  /// MA44 page pre-validation for `sync` responses: raw list
  /// bounded by the requested [limit], every entry a map, and
  /// every right-room entry's kind allowlisted. Wrong-room
  /// entries are left for the existing drop-and-count path.
  bool _validSyncPage(String roomId, List<dynamic> raw, int limit) {
    if (raw.length > limit) return false;
    for (final e in raw) {
      if (e is! Json) return false;
      if (e['room'] == roomId && !syncEventKinds.contains(e['kind'])) {
        return false;
      }
    }
    return true;
  }

  /// Apply one room's `sync_all` payload. Returns true when the
  /// server says more events are available (`more`).
  /// [limit] is the per-room limit requested for this batch;
  /// an events list longer than it fails closed (MA44).
  bool _applyRoomSync(String roomId, Json payload, {int limit = 100}) {
    final a = _a;
    final error = payload['error'];
    if (error is String) {
      // Per-room errors do not fail the whole call (contract).
      if (error == 'unavailable' && flagMirror.coreGateBlocksContent) {
        // MA38 X1 core gate: content ops are unavailable by
        // gate, not by access loss. Preserve room, draft and
        // outbox; label preview. Account ops still work.
        coreGateUnavailable = true;
        a.roomErrors[roomId] = 'unavailable';
        return false;
      }
      if (error == 'unavailable') _forgetRoom(roomId);
      if (error == 'cursor_ahead') {
        // MA19 conflict recovery: local cursor is beyond the
        // server's history (server reset / restored backup).
        // Server is authoritative — drop local events/seqs for
        // the room and resync from the join floor next round.
        // Pending outbox entries keep their clientIds, so a
        // resend still dedupes server-side.
        final summary = a.rooms[roomId];
        a.eventsById.remove(roomId);
        a.seqs.remove(roomId);
        a.cursors[roomId] = summary?.floor ?? 0;
        if (summary != null) {
          summary.seq = summary.floor;
          summary.unread = 0;
          summary.previewStale = true;
        }
        cursorResetRooms.add(roomId);
        a.roomErrors[roomId] = 'cursor_reset';
        _persistSoon();
        return true; // resync this room in the next round
      }
      a.roomErrors[roomId] = error;
      return false;
    }
    final summary = a.rooms[roomId];
    if (summary == null) return false;
    final rev = seqOf(payload['rev']) ?? summary.rev;
    final floor = seqOf(payload['floor']) ?? summary.floor;
    if ((payload['rev'] != null && seqOf(payload['rev']) == null) ||
        (payload['floor'] != null && seqOf(payload['floor']) == null)) {
      a.roomErrors[roomId] = 'bad_response';
      return false;
    }
    if (rev < summary.rev || floor < summary.floor) return false;
    // MA44: validate the events page BEFORE mutating rev,
    // floor/cursor, room error or receipts. Oversized page
    // (longer than the requested per-room limit), a non-list
    // events field, a non-map entry, or an unknown right-room
    // kind fails closed per-room: bad_response, prior cursor
    // and state kept.
    final events = payload['events'];
    if (events != null &&
        (events is! List || !_validSyncPage(roomId, events, limit))) {
      a.roomErrors[roomId] = 'bad_response';
      return false;
    }
    a.roomErrors.remove(roomId);
    if (floor > summary.floor) {
      // A new admission cannot inherit drafts, receipts, history or pending
      // sends. Obtain a fresh roster before allowing any further writes.
      _forgetRoom(roomId);
      a.roomErrors[roomId] = 'roster_changed';
      return false;
    }
    summary.rev = rev;
    if (floor > cursorFor(roomId)) a.cursors[roomId] = floor;
    var expected = cursorFor(roomId) + 1;
    if (events is List) {
      final sorted = [
        for (final e in events)
          if (e is Json) e,
      ]..sort((x, y) => (seqOf(x['seq']) ?? 0).compareTo(seqOf(y['seq']) ?? 0));
      for (final event in sorted) {
        // Wrong-room protection: an event is only ever applied to
        // the room it claims, and only when that matches the
        // sync_all key it arrived under.
        if (event['room'] != roomId) {
          droppedWrongRoom++;
          continue;
        }
        final seq = seqOf(event['seq']);
        // A server-redacted event has only a sequence and room.
        // Advance over it without manufacturing a message or exposing history.
        if (seq == expected && event['kind'] == 'hidden') {
          _ingestEvent(roomId, event, advanceCursor: false);
          expected++;
          continue;
        }
        final id = event['id'];
        if (seq == null || id is! String) {
          a.roomErrors[roomId] = 'bad_response';
          break;
        }
        final byId = a.eventsById.putIfAbsent(roomId, () => {});
        final seqs = a.seqs.putIfAbsent(roomId, () => {});
        if (seq == expected &&
            event['sender'] is String &&
            event['clientId'] is String &&
            byId.values.any(
              (e) =>
                  e['sender'] == event['sender'] &&
                  e['clientId'] == event['clientId'],
            )) {
          // MA59: the same (sender, clientId) submission
          // replayed under a new id/seq is still one message
          // (the _ingestEvent rule). Drop the replay but
          // advance over its seq slot so continuity is kept.
          if (event['sender'] == _accountId) {
            removePending(roomId, event['clientId'] as String);
          }
          expected++;
          droppedDuplicates++;
          continue;
        }
        if (seq == expected && seqs.contains(seq)) {
          // MA42: this seq was already ingested ahead of the
          // cursor (history fetch, send ack, or restored
          // events), possibly under a different id. Advance
          // over it instead of stalling the room on a false
          // gap; the server copy is authoritative, so it
          // replaces any stale local copy of that seq.
          if (!byId.containsKey(id)) {
            byId.removeWhere((_, e) => (e['seq'] as num?)?.toInt() == seq);
            byId[id] = Map<String, dynamic>.from(event);
            if (event['sender'] == _accountId && event['clientId'] is String) {
              removePending(roomId, event['clientId'] as String);
            }
            _applyEventToSummary(roomId, event);
          }
          expected++;
          droppedDuplicates++;
          continue;
        }
        if (byId.containsKey(id) || seqs.contains(seq) || seq < expected) {
          // MA42: a duplicate echo of my own send still
          // confirms it — clear any pending copy so the outbox
          // entry is not resent after the server accepted it.
          if (event['sender'] == _accountId && event['clientId'] is String) {
            removePending(roomId, event['clientId'] as String);
          }
          droppedDuplicates++;
          continue;
        }
        if (seq > expected) {
          // Gap: do not apply out of order or advance past it.
          a.roomErrors[roomId] = 'sync_gap';
          break;
        }
        byId[id] = Map<String, dynamic>.from(event);
        seqs.add(seq);
        expected = seq + 1;
        if (event['sender'] == _accountId && event['clientId'] is String) {
          removePending(roomId, event['clientId'] as String);
        }
        _applyEventToSummary(roomId, event);
      }
    }
    final next = seqOf(payload['next']);
    // Advance only over contiguously applied events; never trust a
    // `next` that jumps over a gap we refused to apply.
    final appliedThrough = expected - 1;
    if (next != null && next <= appliedThrough) {
      a.cursors[roomId] = next > cursorFor(roomId) ? next : cursorFor(roomId);
    } else {
      a.cursors[roomId] = appliedThrough > cursorFor(roomId)
          ? appliedThrough
          : cursorFor(roomId);
    }
    // Public receipts (server-enforced privacy). Private progress
    // is tracked separately and never merged into this map.
    final receipts = payload['receipts'];
    if (receipts is List && receipts.length <= 4096) {
      final map = a.publicReceipts[roomId] = <String, int>{};
      for (final r in receipts) {
        // MA107: receipt ids are account ids — shape-filter
        // so a huge/control-char id cannot enter the map or
        // inflate the public read count.
        if (r is Json &&
            r['accountId'] is String &&
            (r['accountId'] as String).isNotEmpty &&
            (r['accountId'] as String).length <= 128 &&
            !hasControlChars(r['accountId'] as String) &&
            seqOf(r['through']) != null) {
          final through = seqOf(r['through'])!;
          final prev = map[r['accountId'] as String] ?? 0;
          if (through > prev) map[r['accountId'] as String] = through;
        }
      }
    }
    return payload['more'] == true;
  }

  void _applyEventToSummary(String roomId, Json event) {
    final summary = _a.rooms[roomId];
    if (summary == null) return;
    final seq = seqOf(event['seq']) ?? 0;
    // The inbox already accounts for its snapshot. Catch-up should
    // populate history without counting the same message twice.
    if (seq <= summary.seq) return;
    summary.seq = seq;
    switch (event['kind']) {
      case 'message':
        summary.lastMessageId = event['id'] as String?;
        summary.lastMessageSeq = seq;
        summary.lastMessageSender = event['sender'] as String?;
        summary.previewText = decodeEnvelopePreview(event['envelope']);
        summary.previewStale = false;
        if (event['sender'] != _accountId &&
            seq > (_a.privateReadThrough[roomId] ?? 0)) {
          summary.unread++;
        }
      case 'edit':
        // Latest edit supplies the preview; id/seq stay stable.
        if (event['target'] == summary.lastMessageId) {
          summary.previewText = decodeEnvelopePreview(event['envelope']);
        }
      case 'delete':
        // Deleted messages never preview. The next-best preview is
        // unknown locally, so mark stale for the next inbox load.
        if (event['target'] == summary.lastMessageId) {
          summary.previewText = null;
          summary.previewStale = true;
        }
    }
  }

  /// Incremental multi-room sync. Batches respect the contract
  /// limits (<=20 rooms per call, rooms x limit <= 200 slots) and
  /// loop while any room reports `more` (bounded rounds).
  /// Session failure (401-class) fails the whole call and revokes;
  /// per-room errors are isolated in [roomError].
  Future<void> syncAll({int waitMs = 0, int maxRounds = 20}) async {
    final a = _a;
    final roomIds = a.order.toList();
    if (roomIds.isEmpty) {
      // Empty cursor set returns immediately after authentication:
      // a genuine auth/liveness probe.
      await _call('sync_all', {'cursors': <String, int>{}, 'waitMs': 0});
      lastSyncedAt = _clock();
      _persistSoon();
      _touch();
      return;
    }
    for (var round = 0; round < maxRounds; round++) {
      var anyMore = false;
      for (var i = 0; i < roomIds.length; i += 20) {
        final batch = roomIds.skip(i).take(20).toList();
        final limit = (200 ~/ batch.length).clamp(1, 100);
        final result = await _call('sync_all', {
          'cursors': {for (final id in batch) id: cursorFor(id)},
          'limit': limit,
          'waitMs': waitMs.clamp(0, 25000),
        });
        if (result is! Json || result['rooms'] is! Json) {
          throw const ConnectedFailure('bad_response');
        }
        final payloads = (result['rooms'] as Json).cast<String, dynamic>();
        for (final entry in payloads.entries) {
          if (!batch.contains(entry.key)) {
            // Unsolicited room payload: never applied.
            droppedWrongRoom++;
            continue;
          }
          if (entry.value is Json) {
            final applied = _batched(
              () =>
                  _applyRoomSync(entry.key, entry.value as Json, limit: limit),
            );
            if (applied) anyMore = true;
          }
        }
        // MA19 partial-sync recovery: persist each applied batch
        // immediately, so a kill/failure mid-sync resumes from
        // the advanced cursors instead of replaying everything.
        _persistSoon();
      }
      if (!anyMore) break;
    }
    // MA19 gap recovery: a refused gap (missing seq) would
    // otherwise stall the room forever. Fetch the missing slice
    // with the contract `sync` op from the retained cursor and
    // ingest contiguously; if it still gaps, the honest
    // `sync_gap` error stays.
    for (final roomId in roomIds) {
      if (_a.roomErrors[roomId] != 'sync_gap') continue;
      try {
        final result = await _call('sync', {
          'room': roomId,
          'after': cursorFor(roomId),
          'limit': 100,
        });
        if (result is Json && result['events'] is List) {
          // MA44: oversized/unknown-kind page rejected whole;
          // prior cursor kept, sync_gap stays honest.
          if (!_validSyncPage(roomId, result['events'] as List, 100)) {
            _a.roomErrors[roomId] = 'bad_response';
            continue;
          }
          final events =
              [
                for (final e in result['events'] as List)
                  if (e is Json) e,
              ]..sort(
                (x, y) =>
                    (seqOf(x['seq']) ?? 0).compareTo(seqOf(y['seq']) ?? 0),
              );
          var expected = cursorFor(roomId) + 1;
          for (final e in events) {
            final seq = seqOf(e['seq']);
            if (seq == null || seq < expected) continue;
            if (seq > expected) break; // still gapped: stop honestly
            if (e['room'] != roomId) {
              // MA59: a wrong-room event (including a redacted
              // stub, which carries no id to check) must never
              // advance this room's cursor over a missing seq.
              droppedWrongRoom++;
              continue;
            }
            if (e['kind'] == 'hidden') {
              // Server-redacted: placeholder only, invent nothing.
              _ingestEvent(roomId, e, advanceCursor: false);
              _a.cursors[roomId] = seq;
              expected = seq + 1;
            } else if (_ingestEvent(roomId, e)) {
              expected = seq + 1;
            } else if (e['room'] == roomId &&
                e['id'] is String &&
                (seq == cursorFor(roomId) || seq == expected)) {
              // MA42: duplicate already applied locally (maybe
              // ahead of the cursor) — advance over it; a
              // wrong-room event never advances the cursor.
              if (seq == expected) _a.cursors[roomId] = seq;
              expected = seq + 1;
            }
          }
          if (cursorFor(roomId) >= expected - 1 &&
              events.isNotEmpty &&
              (seqOf(events.last['seq']) ?? 0) <= cursorFor(roomId)) {
            _a.roomErrors.remove(roomId);
          }
        }
      } catch (e) {
        if (isSessionFailure(e)) rethrow;
        // Keep sync_gap; next reconnect retries. Gap-fill is
        // best-effort recovery, never a new failure mode for a
        // sync that otherwise succeeded.
      }
    }
    lastSyncedAt = _clock();
    restoredFromLocal = false;
    _persistSoon();
    _touch();
  }

  /// Reconnect recovery: retry sync with exponential backoff,
  /// resuming from retained per-room cursors. Session failure
  /// stops immediately (revoked, state cleared). [sleep] is
  /// injectable for tests.
  Future<bool> reconnect({
    int attempts = 4,
    Duration baseDelay = const Duration(milliseconds: 250),
    Future<void> Function(Duration)? sleep,
  }) async {
    final generation = _generation;
    final wait = sleep ?? Future.delayed;
    var delay = baseDelay;
    for (var attempt = 0; attempt < attempts; attempt++) {
      try {
        if (generation != _generation) return false;
        await syncAll();
        if (generation != _generation) return false;
        // Verified-live only (sync round-trip succeeded): resume
        // cursors (done by syncAll) and flush the outbox in
        // per-room order. Flush failures do not negate liveness.
        await flushOutbox();
        return true;
      } on ConnectedFailure catch (e) {
        if (e.isSession) return false;
      } catch (e) {
        if (isSessionFailure(e)) return false;
      }
      if (attempt + 1 < attempts) {
        await wait(delay);
        delay *= 2;
      }
    }
    return false;
  }

  /// Foreground periodic sync. Stopped on dispose/revoke; the
  /// caller owns lifecycle (pause in background).
  bool _foregroundSyncInFlight = false;

  void startForegroundSync(Duration interval) {
    stopForegroundSync();
    // MA48: floor the poll interval (entry-level battery/radio)
    // and never overlap syncs — a slow round-trip must not pile
    // up concurrent sync_all calls behind the timer.
    final effective = interval < const Duration(seconds: 5)
        ? const Duration(seconds: 5)
        : interval;
    _foregroundTimer = Timer.periodic(effective, (_) {
      if (_disposed || isRevoked || _foregroundSyncInFlight) return;
      _foregroundSyncInFlight = true;
      unawaited(
        syncAll()
            .catchError((Object _) {
              // State already reflects offline/revoked.
            })
            .whenComplete(() => _foregroundSyncInFlight = false),
      );
    });
  }

  void stopForegroundSync() {
    _foregroundTimer?.cancel();
    _foregroundTimer = null;
  }

  /// PRIVATE read progress: clears this account's unread (and, via
  /// the server contract, unread on its other devices) without
  /// publishing a public receipt. Never affects [publicReadCount].
  void markPrivateRead(String room, int throughSeq) {
    final a = _a;
    final prev = a.privateReadThrough[room] ?? 0;
    if (throughSeq > prev) a.privateReadThrough[room] = throughSeq;
    final summary = a.rooms[room];
    if (summary != null && throughSeq >= summary.seq) summary.unread = 0;
    _persistSoon();
    _touch();
  }

  int privateReadThrough(String room) => _a.privateReadThrough[room] ?? 0;

  /// PUBLIC read count for a message seq: other accounts whose
  /// server-published receipt (privacy-enforced) covers [seq].
  /// Private progress — mine or anyone's — is never counted here.
  int publicReadCount(String room, int seq) {
    final map = _a.publicReceipts[room] ?? const {};
    return map.entries
        .where((e) => e.key != _accountId && e.value >= seq)
        .length;
  }

  // ---- MA01c: connected conversation, groups, friends ----

  int _revFor(String room) => _a.rooms[room]?.rev ?? 1;

  /// Project messages for [room] from synced events (message /
  /// edit / delete / heart / unheart), oldest first, plus pending
  /// optimistic sends at the end. [window] limits to the latest N
  /// projected messages for history pagination.
  /// MA48: bounded projection cache (<=8 rooms). Re-projecting
  /// re-sorts all events and re-decodes every envelope on each
  /// build; keyed by _projectionVersion so any mutation signal
  /// invalidates exactly. Returned lists are unmodifiable and
  /// message objects are shared until the next mutation.
  final Map<String, (int, String, int?, List<ConnectedMessage>)>
  _projectionCache = {};

  List<ConnectedMessage> messagesFor(String room, {int? window}) {
    final effectiveWindow = window ?? _a.historyWindow[room];
    final hit = _projectionCache[room];
    if (hit != null &&
        hit.$1 == _projectionVersion &&
        hit.$2 == _accountId &&
        hit.$3 == effectiveWindow) {
      return hit.$4;
    }
    final result = _projectMessages(room, effectiveWindow);
    if (_projectionCache.length >= 8) _projectionCache.clear();
    _projectionCache[room] = (
      _projectionVersion,
      _accountId,
      effectiveWindow,
      result,
    );
    return result;
  }

  List<ConnectedMessage> _projectMessages(String room, int? window) {
    final byId = <String, ConnectedMessage>{};
    for (final e in eventsFor(room)) {
      final kind = e['kind'];
      if (kind == 'hidden') {
        final seq = seqOf(e['seq']) ?? 0;
        byId['hidden:$seq'] = ConnectedMessage(
          id: 'hidden:$seq',
          seq: seq,
          sender: '',
          // MA38: hidden-history divider, not a message.
          text: '— Earlier message hidden —',
        )..redacted = true;
      } else if (kind == 'message') {
        final id = e['id'] as String;
        byId[id] = ConnectedMessage(
          id: id,
          seq: seqOf(e['seq']) ?? 0,
          sender: e['sender'] as String? ?? '',
          text: decodeEnvelopePreview(e['envelope']),
          replyTo: e['reply'] as String?,
          clientId: e['clientId'] as String?,
        );
      } else if (kind == 'edit' || kind == 'delete') {
        final m = byId[e['target']];
        if (m != null && e['sender'] == m.sender) {
          m.deleted = kind == 'delete';
          m.edited = !m.deleted;
          m.text = m.deleted
              ? 'Message deleted'
              : decodeEnvelopePreview(e['envelope']);
          if (m.deleted) m.hearts.clear();
        }
      } else if (kind == 'heart' || kind == 'unheart') {
        final m = byId[e['target']];
        final sender = e['sender'];
        // MA107: a missing/malformed sender is not a reaction
        // (previously '' counted as a heart), and the set is
        // capped at the member bound.
        if (m != null &&
            !m.deleted &&
            sender is String &&
            sender.isNotEmpty &&
            sender.length <= 128 &&
            !hasControlChars(sender)) {
          if (kind == 'heart') {
            if (m.hearts.length < 4096) m.hearts.add(sender);
          } else {
            m.hearts.remove(sender);
          }
        }
      }
    }
    final list = byId.values.toList()..sort((a, b) => a.seq.compareTo(b.seq));
    for (final p in _a.pending[room] ?? const <Json>[]) {
      if (list.any((m) => m.clientId == p['clientId'])) continue;
      list.add(
        ConnectedMessage(
            id: 'pending:${p['clientId']}',
            seq: 1 << 30,
            sender: _accountId,
            text: p['text'] as String?,
            replyTo: p['reply'] as String?,
            clientId: p['clientId'] as String?,
          )
          ..pending = true
          ..failed = p['failed'] == true
          ..queued =
              p['outbox'] is OutboxEntry &&
              (p['outbox'] as OutboxEntry).state == OutboxState.queued,
      );
    }
    if (window != null && list.length > window) {
      return List.unmodifiable(list.sublist(list.length - window));
    }
    return List.unmodifiable(list);
  }

  bool _hasLocalOlder(String room) {
    final w = _a.historyWindow[room];
    if (w == null) return false;
    return messagesFor(room, window: 1 << 30).length > w;
  }

  /// Older messages may exist locally beyond the visible
  /// window, or (A-UI-02 flag on) on the server beyond the
  /// oldest loaded seq, until the history walk is exhausted
  /// at the join floor / `more=false`.
  bool hasOlderMessages(String room) {
    if (_hasLocalOlder(room)) return true;
    if (!backendHistoryEnabled) return false;
    final a = _a;
    if (a.historyExhausted.contains(room)) return false;
    if (a.historyNextBefore.containsKey(room)) return true;
    final summary = a.rooms[room];
    if (summary == null) return false;
    final loaded = eventsFor(room);
    if (loaded.isEmpty) return summary.seq > summary.floor;
    final firstSeq = seqOf(loaded.first['seq']);
    return firstSeq != null && firstSeq > summary.floor + 1;
  }

  String? historyError(String room) => _a.historyErrors[room];

  /// Honest label for how older messages load in this build.
  String historyStatusLabel(String room) {
    if (!backendHistoryEnabled) return localHistoryLabel;
    if (_a.historyErrors.containsKey(room)) {
      return historyLoadFailedLabel;
    }
    if (_a.historyExhausted.contains(room) && !_hasLocalOlder(room)) {
      return historyExhaustedLabel;
    }
    return backendHistoryLabel;
  }

  /// History pagination: widen the visible window by [pageSize].
  ///
  /// Flag off (default): existing behaviour — widen over
  /// already-synced events and, when the window reaches beyond
  /// loaded events, fetch the next older slice with the
  /// existing `sync` op (forward from the room floor,
  /// de-duplicated by id/seq).
  ///
  /// Flag on (A-UI-02): when no older messages are loaded
  /// locally, fetch one MB14 `history` page first — cursor is
  /// the previous page's `nextBefore` (initially the oldest
  /// loaded seq) — ingest it oldest-first through the same
  /// sync-event path (dedupe by id, seq and (sender,
  /// clientId); pending/outbox entries are never dropped),
  /// stop at the join floor or `more=false`, and only then
  /// widen the window. A failed fetch changes nothing (no
  /// widening, no cursor move) and surfaces [historyError]
  /// for retry. Returns whether older messages may still
  /// exist. Scroll retention is the caller's responsibility.
  Future<bool> loadOlderMessages(String room, {int pageSize = 20}) async {
    final a = _a;
    if (backendHistoryEnabled && !_hasLocalOlder(room)) {
      final fetched = await _loadOlderFromHistory(room, pageSize: pageSize);
      if (!fetched) {
        _touch();
        return hasOlderMessages(room);
      }
    }
    final current = a.historyWindow[room] ?? pageSize;
    a.historyWindow[room] = current + pageSize;
    if (!backendHistoryEnabled) {
      final loaded = eventsFor(room);
      final summary = a.rooms[room];
      final firstSeq = loaded.isEmpty ? null : seqOf(loaded.first['seq']);
      if (summary != null && firstSeq != null && firstSeq > summary.floor + 1) {
        try {
          final requested = (firstSeq - summary.floor - 1).clamp(1, 100);
          final result = await _call('sync', {
            'room': room,
            'after': summary.floor,
            'limit': requested,
          });
          if (result is Json && result['events'] is List) {
            // MA44: bound + kind parity before ingesting any.
            if (!_validSyncPage(room, result['events'] as List, requested)) {
              a.roomErrors[room] = 'bad_response';
            } else {
              for (final e in result['events'] as List) {
                if (e is Json) _ingestEvent(room, e, advanceCursor: false);
              }
            }
          }
        } on ConnectedFailure catch (e) {
          if (e.isSession) rethrow;
          a.roomErrors[room] = e.code;
        }
      }
    }
    _touch();
    return hasOlderMessages(room);
  }

  /// One MB14 history page. Returns false when nothing was
  /// fetched (exhausted, at floor, or failure) so the caller
  /// does not widen the window over a failed/empty fetch.
  Future<bool> _loadOlderFromHistory(
    String room, {
    required int pageSize,
  }) async {
    final a = _a;
    final summary = a.rooms[room];
    if (summary == null || a.historyExhausted.contains(room)) {
      return false;
    }
    final loaded = eventsFor(room);
    final firstSeq = loaded.isEmpty ? null : seqOf(loaded.first['seq']);
    final before = a.historyNextBefore[room] ?? firstSeq;
    if (before != null && before <= summary.floor + 1) {
      a.historyExhausted.add(room);
      return false;
    }
    final HistoryPage page;
    try {
      page = await _history.fetch(room, before: before, limit: pageSize);
    } catch (e) {
      if (isSessionFailure(e)) rethrow;
      if (failureCodeOf(e) == 'cursor_ahead') {
        // REV-02: our cursor is ahead of the server (reset /
        // restored backup). Stop paging entirely — never loop
        // or auto-retry the same cursor — and surface it.
        a.historyExhausted.add(room);
        a.historyNextBefore.remove(room);
        a.historyErrors[room] =
            'History cursor is ahead of the server '
            '(cursor_ahead) — paging stopped. Reconnect to '
            'resync; nothing was changed.';
        return false;
      }
      // Failure honesty: cursor, window, events and pending
      // are untouched; the error is surfaced for retry.
      a.historyErrors[room] = e.toString();
      return false;
    }
    if (!identical(_a, a) || !identical(a.rooms[room], summary)) {
      return false; // account/room changed mid-fetch: discard
    }
    if (page.floor > summary.floor) {
      // Join floor moved under us (new admission): paging
      // across it could expose pre-join history. Stop and
      // let inbox/sync re-establish the roster, as sync does.
      a.historyErrors[room] = 'roster_changed';
      a.roomErrors[room] = 'roster_changed';
      return false;
    }
    a.historyErrors.remove(room);
    // Ingest oldest-first; dedupe by id/seq/(sender, clientId)
    // inside _ingestEvent. Redacted `hidden` events carry no
    // id and manufacture nothing, but the cursor still moves
    // past them via nextBefore below.
    for (final event in page.events.reversed) {
      _ingestEvent(room, event, advanceCursor: false);
    }
    if (page.exhausted) {
      a.historyExhausted.add(room);
      a.historyNextBefore.remove(room);
    } else {
      a.historyNextBefore[room] = page.nextBefore!;
    }
    _persistSoon();
    return page.events.isNotEmpty;
  }

  void setHistoryWindow(String room, int window) {
    _a.historyWindow[room] = window;
    _touch();
  }

  /// Ingest one event outside sync_all ordering (send/edit/etc.
  /// result or older-history fetch). De-duplicates by id, seq and
  /// clientId; a matching pending send is confirmed and removed,
  /// so echo/retry never duplicates a bubble.
  bool _ingestEvent(String room, Json event, {bool advanceCursor = true}) {
    final a = _a;
    if (event['room'] != room) {
      droppedWrongRoom++;
      return false;
    }
    // MA44 kind parity: unknown kinds are rejected with an
    // honest room error, never stored/projected, cursor kept.
    if (!syncEventKinds.contains(event['kind'])) {
      a.roomErrors[room] = 'bad_response';
      return false;
    }
    final seq = seqOf(event['seq']);
    if (seq == null) return false;
    // REV-02: redacted hidden events are stored as placeholders
    // (seq only, no content) so the thread renders the redaction
    // honestly and paging/dedupe treat the seq as present.
    final id = event['kind'] == 'hidden' ? 'hidden:$seq' : event['id'];
    if (id is! String) return false;
    final byId = a.eventsById.putIfAbsent(room, () => {});
    final seqs = a.seqs.putIfAbsent(room, () => {});
    if (event['sender'] == _accountId && event['clientId'] is String) {
      removePending(room, event['clientId'] as String);
    }
    if (byId.containsKey(id) || seqs.contains(seq)) {
      droppedDuplicates++;
      return false;
    }
    // MB14 idempotency key: the same (sender, clientId) under
    // a different id/seq is the same submission, never a
    // second bubble.
    final sender = event['sender'];
    final clientId = event['clientId'];
    if (sender is String && clientId is String) {
      final duplicate = byId.values.any(
        (e) => e['sender'] == sender && e['clientId'] == clientId,
      );
      if (duplicate) {
        droppedDuplicates++;
        return false;
      }
    }
    byId[id] = Map<String, dynamic>.from(event);
    seqs.add(seq);
    if (advanceCursor && seq == cursorFor(room) + 1) {
      a.cursors[room] = seq;
    }
    _applyEventToSummary(room, event);
    return true;
  }

  /// MA42: [_call] bounded by [sendTimeout] for write ops.
  /// Handlers stay attached to the underlying future, so a
  /// late success/failure after the timeout is observed (and
  /// session revocation inside [_call] still applies) but
  /// never resurrects the timed-out submission as sent.
  Future<dynamic> _callWrite(String op, Json data) {
    final completer = Completer<dynamic>();
    final timer = Timer(sendTimeout, () {
      if (!completer.isCompleted) {
        completer.completeError(const ConnectedFailure('timeout'));
      }
    });
    _call(op, data).then(
      (value) {
        timer.cancel();
        if (!completer.isCompleted) completer.complete(value);
      },
      onError: (Object e, StackTrace st) {
        timer.cancel();
        if (!completer.isCompleted) completer.completeError(e, st);
      },
    );
    return completer.future;
  }

  /// MA19: server rejections automatic retry cannot fix.
  /// `unavailable` is deliberately NOT here: existing transports
  /// also surface it for offline, and per-room unavailability is
  /// handled by roster checks.
  static const permanentSendCodes = {
    'invalid_request',
    'bad_reply',
    'roster_changed',
    'room_full',
    'id_conflict',
    'room_conflict',
    'unsupported_operation',
    'unsupported_version',
  };

  Future<bool> _writeOp(
    String op,
    String room,
    Json data, {
    Json? pendingItem,
  }) async {
    final clientId = data['clientId'] as String?;
    if (clientId != null && !_inFlight.add(clientId)) {
      return false; // already submitting this exact message
    }
    try {
      final membership = _a.rooms[room];
      if (membership == null) return false;
      final revision = membership.rev;
      final result = await _callWrite(op, data);
      if (!identical(membership, _a.rooms[room]) ||
          membership.rev != revision) {
        return false;
      }
      final event = result is Json ? result['event'] : null;
      if (event is! Json ||
          event['room'] != room ||
          event['sender'] != _accountId ||
          event['clientId'] != data['clientId'] ||
          // MA44: an ack carrying an unknown/hidden kind is
          // not a valid confirmation of this write.
          !syncEventKinds.contains(event['kind']) ||
          event['kind'] == 'hidden' ||
          event['id'] is! String ||
          event['seq'] is! int ||
          (event['seq'] as int) < 1) {
        throw const ConnectedFailure('bad_ack');
      }
      _ingestEvent(room, event);
      lastWriteErrorCode = null;
      _a.sendingPausedRooms.remove(room);
      coreGateUnavailable = false;
      if (pendingItem != null) {
        removePending(room, pendingItem['clientId'] as String);
      }
      _persistSoon();
      _touch();
      return true;
    } catch (e) {
      lastWriteErrorCode = failureCodeOf(e) ?? 'unknown_error';
      // MA37: MLS-suspended send/edit fails `unavailable`.
      // Keep draft/outbox (below), mark paused; bounded
      // retry applies (unavailable is not permanent).
      if ((op == 'send' || op == 'edit') && failureCodeOf(e) == 'unavailable') {
        _a.sendingPausedRooms.add(room);
        if (flagMirror.coreGateBlocksContent) {
          coreGateUnavailable = true;
        }
      }
      if (pendingItem != null && !isSessionFailure(e)) {
        pendingItem['failed'] = true;
        final entry = pendingItem['outbox'];
        if (entry is OutboxEntry) {
          final code = failureCodeOf(e);
          entry.recordFailure(
            _clock(),
            code: code,
            permanent: permanentSendCodes.contains(code),
            // Contract send limit is 60/min: wait out the window
            // instead of hammering (capped by maxBackoff).
            minDelay: code == 'rate_limited'
                ? const Duration(seconds: 30)
                : null,
            jitter: _jitterSource().clamp(0.0, 1.0) * 0.25,
          );
        }
        _persistSoon();
      }
      _touch();
      if (isSessionFailure(e)) rethrow;
      return false;
    } finally {
      if (clientId != null) _inFlight.remove(clientId);
    }
  }

  /// MA59: a queued (not exhausted/failed) outbox entry ahead
  /// of [beforeClientId] in [room] — or any queued entry when
  /// [beforeClientId] is null. A later send/retry must not
  /// overtake it, or per-room order inverts once it lands.
  bool _hasQueuedPredecessor(String room, {String? beforeClientId}) {
    for (final p in _a.pending[room] ?? const <Json>[]) {
      if (beforeClientId != null && p['clientId'] == beforeClientId) {
        return false;
      }
      final entry = p['outbox'];
      if (entry is OutboxEntry && entry.state == OutboxState.queued) {
        return true;
      }
    }
    return false;
  }

  /// Send with a stable client message ID. The pending bubble is
  /// shown immediately; failure keeps it (failed, retryable with
  /// the SAME clientId, so the server dedupes). Returns success.
  Future<bool> sendMessage(
    String room,
    String text, {
    String? replyTo,
    String? clientId,
  }) async {
    // MA71: controller-level composer validation — empty/
    // whitespace and over-cap text must never enter the
    // offline outbox or reach the wire, whoever the caller is.
    final trimmed = text.trim();
    if (trimmed.isEmpty || trimmed.runes.length > DraftStore.maxDraftRunes) {
      return false;
    }
    text = trimmed;
    lastQueuedClientId = null;
    if (isRevoked || _disposed || !_a.rooms.containsKey(room)) return false;
    final id = clientId ?? newClientId();
    bool duplicate() =>
        (_a.pending[room] ?? const <Json>[]).any((p) => p['clientId'] == id);
    // MA19: same clientId already queued/in flight — never create
    // a second outbox entry for one message.
    if (duplicate()) return false;
    // MA19 queue-full: reject the new send honestly (caller shows
    // the failure); existing queued messages are kept.
    if (outboxFull) {
      _touch();
      return false;
    }
    Json newItem() => <String, dynamic>{
      'clientId': id,
      'text': text,
      'reply': replyTo,
      'failed': false,
      'outbox': OutboxEntry(
        clientId: id,
        room: room,
        revision: _revFor(room),
        envelope: encodeEnvelope(text),
        replyTo: replyTo,
        createdAt: _clock(),
      ),
    };
    if (_hasQueuedPredecessor(room)) {
      // MA59: due predecessors get their ordered flush first
      // (liveness); if one is still queued afterwards (backoff
      // not due, in flight, or failed again), this send queues
      // behind it unattempted instead of leapfrogging it.
      final generation = _generation;
      await flushOutbox();
      if (generation != _generation ||
          isRevoked ||
          _disposed ||
          !_a.rooms.containsKey(room)) {
        return false;
      }
      if (duplicate() || outboxFull) {
        _touch();
        return false;
      }
      if (_hasQueuedPredecessor(room)) {
        addPending(room, newItem());
        lastQueuedClientId = id;
        _persistSoon();
        _touch();
        return false;
      }
    }
    final item = newItem();
    addPending(room, item);
    _persistSoon();
    final ok = await _writeOp('send', room, {
      'room': room,
      'rev': _revFor(room),
      'clientId': id,
      'envelope': encodeEnvelope(text),
      if (replyTo != null) 'reply': replyTo,
    }, pendingItem: item);
    if (!ok) {
      final entry = item['outbox'];
      if (entry is OutboxEntry && entry.state == OutboxState.queued) {
        lastQueuedClientId = id;
      }
    }
    return ok;
  }

  /// Retry a failed pending send reusing its clientId.
  Future<bool> retryPending(String room, String clientId) async {
    Json? findItem() => (_a.pending[room] ?? const <Json>[])
        .where((p) => p['clientId'] == clientId)
        .firstOrNull;
    var item = findItem();
    if (item == null) return false;
    if (_hasQueuedPredecessor(room, beforeClientId: clientId)) {
      // MA59: same no-overtake rule as sendMessage. Due
      // predecessors flush in order first (which may send this
      // entry too); a still-queued predecessor refuses the
      // retry without touching this entry's attempts/state.
      final generation = _generation;
      await flushOutbox();
      if (generation != _generation || isRevoked || _disposed) {
        return false; // account changed/revoked mid-flush: not sent
      }
      item = findItem();
      if (item == null) return true; // sent by the ordered flush
      if (_hasQueuedPredecessor(room, beforeClientId: clientId)) {
        _touch();
        return false;
      }
    }
    final entry = item['outbox'];
    if (entry is! OutboxEntry || !_sameRoster(entry)) {
      item['failed'] = true;
      _touch();
      return false;
    }
    item['failed'] = false;
    entry.resetForManualRetry();
    _touch();
    return _writeOp('send', room, {
      'room': room,
      'rev': _revFor(room),
      'clientId': clientId,
      'envelope': encodeEnvelope(item['text'] as String? ?? ''),
      if (item['reply'] != null) 'reply': item['reply'],
    }, pendingItem: item);
  }

  bool _sameRoster(OutboxEntry entry) {
    if (entry.revision != null &&
        _a.rooms[entry.room]?.rev == entry.revision &&
        _a.roomErrors[entry.room] != 'unavailable')
      return true;
    entry.state = OutboxState.failed;
    _pendingItem(entry)?['failed'] = true;
    _persistSoon();
    _touch();
    return false;
  }

  /// Flush queued outbox entries that are due (or all queued
  /// when [force]), preserving per-room order: a failure stops
  /// later entries in that room but not other rooms. Ack/echo
  /// removes the entry (dedupe by clientId); exhausted entries
  /// stay failed for manual retry. Never runs when revoked.
  Future<int> flushOutbox({bool force = false}) async {
    if (isRevoked) return 0;
    final generation = _generation;
    var sent = 0;
    final blockedRooms = <String>{};
    for (final entry in outboxEntries) {
      // MA19 stale-account guard: an account switch/revocation
      // mid-flush must never submit the previous account's queued
      // envelopes under the new account.
      if (generation != _generation || isRevoked || _disposed) break;
      if (_inFlight.contains(entry.clientId)) {
        blockedRooms.add(entry.room);
        continue;
      }
      if (blockedRooms.contains(entry.room)) continue;
      if (!_sameRoster(entry)) {
        blockedRooms.add(entry.room);
        continue;
      }
      if (!force && !entry.dueAt(_clock())) {
        if (entry.state == OutboxState.queued) blockedRooms.add(entry.room);
        continue;
      }
      if (entry.state == OutboxState.failed && !force) continue;
      bool ok;
      try {
        ok = await _writeOp('send', entry.room, {
          'room': entry.room,
          'rev': _revFor(entry.room),
          'clientId': entry.clientId,
          'envelope': entry.envelope,
          if (entry.replyTo != null) 'reply': entry.replyTo,
        }, pendingItem: _pendingItem(entry));
      } catch (e) {
        // Session failure mid-flush: revocation already wiped
        // state; stop cleanly instead of leaking an unhandled
        // error to fire-and-forget callers.
        if (isSessionFailure(e)) break;
        rethrow;
      }
      if (ok) {
        sent++;
      } else {
        blockedRooms.add(entry.room);
        if (isRevoked) break;
      }
    }
    _persistSoon();
    return sent;
  }

  Json? _pendingItem(OutboxEntry entry) =>
      (_a.pending[entry.room] ?? const <Json>[])
          .where((p) => p['clientId'] == entry.clientId)
          .firstOrNull;

  Future<bool> editMessage(String room, String target, String text) {
    // MA71: same empty/over-cap guard as sendMessage.
    final trimmed = text.trim();
    if (trimmed.isEmpty || trimmed.runes.length > DraftStore.maxDraftRunes) {
      return Future.value(false);
    }
    return _writeOp('edit', room, {
      'room': room,
      'rev': _revFor(room),
      'clientId': newClientId(),
      'envelope': encodeEnvelope(trimmed),
      'target': target,
    });
  }

  Future<bool> deleteMessage(String room, String target) =>
      _writeOp('delete', room, {
        'room': room,
        'rev': _revFor(room),
        'clientId': newClientId(),
        'target': target,
      });

  Future<bool> heartMessage(
    String room,
    String target, {
    required bool active,
  }) => _writeOp('heart', room, {
    'room': room,
    'rev': _revFor(room),
    'clientId': newClientId(),
    'target': target,
    'active': active,
  });

  /// Mark read through the synced cursor. The server contract
  /// separates PRIVATE unread progress from PUBLIC receipts and
  /// enforces the account's receipt-privacy preference; locally
  /// this only clears private unread and never adds a public
  /// receipt for this account.
  Future<bool> markRead(String room) async {
    final through = cursorFor(room);
    try {
      if (through > 0) {
        await _call('read', {
          'room': room,
          'rev': _revFor(room),
          'through': through,
        });
      }
      markPrivateRead(room, through);
      return true;
    } catch (e) {
      if (isSessionFailure(e)) rethrow;
      return false;
    }
  }

  bool canManageGroup(String room) => _a.rooms[room]?.owner == _accountId;
  bool isOwner(String room, String member) => _a.rooms[room]?.owner == member;

  /// MA107: validate the whole roster before mutating. The
  /// old filter kept any string list of any size (duplicates,
  /// control-char ids, a rev rollback) and the op still
  /// reported success. Malformed = keep prior roster/owner/
  /// rev and report failure via [_membershipOp].
  bool _applyMembershipResult(String room, dynamic result) {
    final summary = _a.rooms[room];
    if (summary == null || result is! Json) return false;
    bool idOk(Object? v) =>
        v is String &&
        v.isNotEmpty &&
        v.length <= 128 &&
        v.trim() == v &&
        !hasControlChars(v);
    List<String>? members;
    if (result.containsKey('members')) {
      final raw = result['members'];
      if (raw is! List ||
          raw.length > 4096 ||
          raw.any((m) => !idOk(m)) ||
          raw.toSet().length != raw.length) {
        return false;
      }
      members = raw.cast<String>().toList();
    }
    if (result.containsKey('owner') &&
        result['owner'] != null &&
        !idOk(result['owner'])) {
      return false;
    }
    final rev = seqOf(result['rev']);
    if (result.containsKey('rev') && (rev == null || rev < summary.rev)) {
      return false;
    }
    if (members != null) summary.members = members;
    if (result['owner'] is String) summary.owner = result['owner'] as String;
    if (rev != null) summary.rev = rev;
    return true;
  }

  Future<bool> _membershipOp(String op, String room, Json data) async {
    try {
      final result = await _call(op, data);
      if (result is! Json || result['rev'] is! int) {
        throw const ConnectedFailure('bad_response');
      }
      if (result['closed'] == true ||
          (op == 'remove' && data['member'] == _accountId)) {
        _forgetRoom(room);
      } else {
        _inboxRequest++;
        if (!_applyMembershipResult(room, result)) {
          _a.roomErrors[room] = 'bad_response';
          _touch();
          return false;
        }
        // The remove operation replies with {rev, closed}, unlike
        // add_member and transfer_owner, which return a full roster.
        final summary = _a.rooms[room];
        if (summary != null && op == 'remove') {
          summary.members = summary.members
              .where((id) => id != data['member'])
              .toList();
          _a.publicReceipts[room]?.remove(data['member']);
        }
      }
      _persistSoon();
      _touch();
      return true;
    } catch (e) {
      if (isSessionFailure(e)) rethrow;
      _a.roomErrors[room] = failureCodeOf(e) ?? 'unavailable';
      _touch();
      return false;
    }
  }

  Future<bool> addMember(String room, String memberId) => _membershipOp(
    'add_member',
    room,
    {'room': room, 'rev': _revFor(room), 'member': memberId},
  );

  Future<bool> removeMember(String room, String memberId) => _membershipOp(
    'remove',
    room,
    {'room': room, 'rev': _revFor(room), 'member': memberId},
  );

  /// Leave = remove self (where the contract supports it; the
  /// server may reject owner-leave until ownership transfers).
  Future<bool> leaveRoom(String room) => removeMember(room, _accountId);

  Future<bool> transferOwner(String room, String memberId) => _membershipOp(
    'transfer_owner',
    room,
    {'room': room, 'rev': _revFor(room), 'member': memberId},
  );

  // Friends / blocking (existing ops; shapes from the
  // network_dart contract tests: invite->{code},
  // accept {code}->{friends:[ids]}, block/unblock {id}).
  List<String> get friendIds => List.unmodifiable(_a.friendIds);
  List<String> get blockedIds => List.unmodifiable(_a.blockedIds);
  String aliasFor(String id) => _a.aliases[id] ?? id;

  /// MA107: friends/blocked lists are capped, deduped and
  /// shape-filtered; an oversized list keeps the prior list
  /// (fail closed) instead of replacing it with a truncated
  /// subset that could unblock someone. Blocked wins over
  /// friends when a payload lists an id in both.
  static const maxFriendIds = 4096;

  void _applyFriends(dynamic result) {
    if (result is! Json) return;
    bool idOk(Object? v) =>
        v is String &&
        v.isNotEmpty &&
        v.length <= 128 &&
        v.trim() == v &&
        !hasControlChars(v);
    // Returns null when the key is absent or oversized
    // (prior list stands); otherwise the bounded id list.
    List<String>? ids(String key) {
      if (!result.containsKey(key)) return null;
      final raw = result[key];
      if (raw is! List || raw.length > maxFriendIds) return null;
      final out = <String>[];
      final seen = <String>{};
      for (final e in raw) {
        final id = e is String
            ? e
            : e is Json && e['id'] is String
            ? e['id'] as String
            : null;
        if (idOk(id) && seen.add(id!)) out.add(id);
        if (e is Json && idOk(e['id'])) {
          final alias = e['alias'];
          if (alias is String &&
              alias.trim().isNotEmpty &&
              alias.length <= 256 &&
              !hasControlChars(alias) &&
              _a.aliases.length < maxFriendIds) {
            _a.aliases[e['id'] as String] = alias;
          }
        }
      }
      return out;
    }

    final blocked = ids('blocked');
    if (blocked != null) {
      _a.blockedIds
        ..clear()
        ..addAll(blocked);
    }
    final friends = ids('friends');
    if (friends != null) {
      _a.friendIds
        ..clear()
        ..addAll(friends.where((id) => !_a.blockedIds.contains(id)));
    } else if (blocked != null) {
      _a.friendIds.removeWhere(_a.blockedIds.contains);
    }
  }

  Future<bool> loadFriends() async {
    try {
      _applyFriends(await _call('friends', {}));
      _touch();
      return true;
    } catch (e) {
      if (isSessionFailure(e)) rethrow;
      return false;
    }
  }

  Future<String?> createInvite() async {
    try {
      final result = await _call('invite', {});
      _applyFriends(result);
      _touch();
      return result is Json ? result['code'] as String? : null;
    } catch (e) {
      if (isSessionFailure(e)) rethrow;
      return null;
    }
  }

  Future<bool> acceptInvite(String code) async {
    try {
      _applyFriends(await _call('accept', {'code': code}));
      _touch();
      return true;
    } catch (e) {
      if (isSessionFailure(e)) rethrow;
      return false;
    }
  }

  /// Block: direct rooms with this member are excluded locally at
  /// once (contract: blocked direct rooms are excluded from
  /// inbox); shared groups stay visible.
  Future<bool> blockFriend(String id) async {
    try {
      _applyFriends(await _call('block', {'id': id}));
      if (!_a.blockedIds.contains(id)) _a.blockedIds.add(id);
      _a.friendIds.remove(id);
      final direct = _a.order
          .where(
            (r) =>
                _a.rooms[r] != null &&
                !_a.rooms[r]!.isGroup &&
                _a.rooms[r]!.members.contains(id),
          )
          .toList();
      for (final r in direct) {
        _forgetRoom(r);
      }
      _persistSoon();
      _touch();
      return true;
    } catch (e) {
      if (isSessionFailure(e)) rethrow;
      return false;
    }
  }

  /// Unblock allows new invitations; it does not restore the old
  /// direct chat. Inbox refresh re-lists whatever the server
  /// still exposes.
  Future<bool> unblockFriend(String id) async {
    try {
      _applyFriends(await _call('unblock', {'id': id}));
      _a.blockedIds.remove(id);
      _touch();
      return true;
    } catch (e) {
      if (isSessionFailure(e)) rethrow;
      return false;
    }
  }

  /// Multi-device chat-control sync: apply server chat prefs
  /// (pin/archive/mute set on another device) to local summaries.
  Future<bool> syncChatPrefs() async {
    try {
      final result = await _call('chat_pref_list', {});
      // MA107: an oversized/non-list page applies nothing
      // and reports failure; entries are deduped by room,
      // wrong-typed fields are skipped (not coerced), and a
      // malformed muteUntil never clears/sets a mute.
      if (result is! List || result.length > 1000) return false;
      final seenRooms = <String>{};
      for (final raw in result) {
        if (raw is! Json || raw['room'] is! String) continue;
        if (!seenRooms.add(raw['room'] as String)) continue;
        final summary = _a.rooms[raw['room'] as String];
        if (summary == null) continue;
        if (raw['pinned'] != null && raw['pinned'] is! bool) continue;
        if (raw['archived'] != null && raw['archived'] is! bool) continue;
        DateTime? muteUntil;
        if (raw.containsKey('muteUntil') && raw['muteUntil'] != null) {
          muteUntil = raw['muteUntil'] is String
              ? parseStrictIso8601(raw['muteUntil'] as String)?.toLocal()
              : null;
          if (muteUntil == null) continue;
        }
        if (raw['pinned'] is bool) summary.pinned = raw['pinned'] as bool;
        if (raw['archived'] is bool) {
          summary.archived = raw['archived'] as bool;
        }
        if (raw.containsKey('muteUntil')) summary.muteUntil = muteUntil;
      }
      _touch();
      return true;
    } catch (e) {
      if (isSessionFailure(e)) rethrow;
      return false;
    }
  }

  @override
  void dispose() {
    _generation++;
    _disposed = true;
    stopForegroundSync();
    super.dispose();
  }
}
