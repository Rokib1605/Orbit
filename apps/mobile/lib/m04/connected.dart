import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:orbit_network_contract/client.dart';

import 'inbox_state.dart';

/// MA01b — connected multi-room layer (Android side).
///
/// Implements the reviewed CP03 contracts
/// (docs/ADDA_MULTIROOM_API.md @ 6b6f6b32) over the existing RPC v1
/// envelope: `inbox` pagination and `sync_all` incremental sync.
///
/// Transport: the typed `network_dart` client has no `inbox` /
/// `sync_all` methods yet and packages/ is Muse 1's ownership, so
/// this layer calls the client's existing generic
/// [NetworkClient.call] surface through an injectable [ConnectedRpc].
/// API NEED (documented for Muse 1): typed
/// `NetworkClient.inbox(limit, cursor)` and
/// `NetworkClient.syncAll(cursors, limit, waitMs)` with the same
/// validation the typed `sync` already performs, plus a typed
/// connection-state stream so UI does not parse status strings.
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
      return await client.call(op, data);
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
  if (envelope is! String || envelope.isEmpty) return null;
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
  final String? owner;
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

  factory ConnectedRoomSummary.fromJson(Json j) {
    final s = ConnectedRoomSummary(
      room: j['room'] as String,
      kind: j['kind'] as String? ?? 'direct',
      owner: j['owner'] as String?,
      rev: (j['rev'] as num?)?.toInt() ?? 0,
      seq: (j['seq'] as num?)?.toInt() ?? 0,
      floor: (j['floor'] as num?)?.toInt() ?? 0,
      members: [
        for (final m in (j['members'] as List? ?? const []))
          if (m is String) m,
      ],
      unread: (j['unread'] as num?)?.toInt() ?? 0,
      pinned: j['pinned'] == true,
      archived: j['archived'] == true,
      muteUntil: j['muteUntil'] is String
          ? DateTime.tryParse(j['muteUntil'] as String)
          : null,
    );
    s.applyLastMessage(j['lastMessage']);
    return s;
  }

  /// Server projection is authoritative. Deleted messages never
  /// appear here (contract); a null lastMessage clears the preview.
  void applyLastMessage(Object? raw) {
    previewStale = false;
    if (raw is! Json) {
      lastMessageId = null;
      lastMessageSeq = null;
      lastMessageSender = null;
      lastMessageAt = null;
      previewText = null;
      return;
    }
    lastMessageId = raw['id'] as String?;
    lastMessageSeq = (raw['seq'] as num?)?.toInt();
    lastMessageSender = raw['sender'] as String?;
    lastMessageAt = raw['at'] is String
        ? DateTime.tryParse(raw['at'] as String)
        : null;
    previewText = decodeEnvelopePreview(raw['envelope']);
  }

  void updateFrom(ConnectedRoomSummary other) {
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
  }
}

class MultiRoomController extends ChangeNotifier {
  final ConnectedRpc _rpc;
  String _accountId;
  final Map<String, _AccountState> _accounts = {};
  ConnectedState _state = ConnectedState.unknown;
  bool _disposed = false;
  Timer? _foregroundTimer;

  /// Diagnostics for tests/UI: events dropped by wrong-room
  /// protection and duplicates suppressed, current account only.
  int droppedWrongRoom = 0;
  int droppedDuplicates = 0;

  MultiRoomController({required ConnectedRpc rpc, required String accountId})
    : _rpc = rpc,
      _accountId = accountId;

  factory MultiRoomController.fromClient(
    NetworkClient client, {
    required String accountId,
  }) => MultiRoomController(
    rpc: rpcFromNetworkClient(client),
    accountId: accountId,
  );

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
      ..sort(
        (x, y) => ((x['seq'] as num?)?.toInt() ?? 0).compareTo(
          (y['seq'] as num?)?.toInt() ?? 0,
        ),
      );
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

  void _touch() {
    if (!_disposed) notifyListeners();
  }

  /// Switch the active account. The previous account's rooms,
  /// cursors, drafts and pending sends are not exposed; each
  /// account keeps its own isolated in-memory state.
  void switchAccount(String accountId) {
    if (accountId == _accountId) return;
    _accountId = accountId;
    droppedWrongRoom = 0;
    droppedDuplicates = 0;
    _state = ConnectedState.unknown;
    _touch();
  }

  // Drafts / pending: in memory only until encrypted storage is
  // reviewed (M04 rule). Keyed by account via _AccountState.
  String draftFor(String room) => _a.drafts[room] ?? '';
  void setDraft(String room, String text) {
    if (text.isEmpty) {
      _a.drafts.remove(room);
    } else {
      _a.drafts[room] = text;
    }
    _touch();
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

  /// Session gone: clear sensitive in-memory state for this
  /// account, stop foreground sync, and never claim live.
  void handleRevoked() {
    _foregroundTimer?.cancel();
    _foregroundTimer = null;
    _a.clearSensitive();
    _accounts.remove(_accountId);
    _setState(ConnectedState.revoked);
  }

  Future<dynamic> _call(String op, Json data) async {
    try {
      final result = await _rpc(op, data);
      if (_state != ConnectedState.revoked) _state = ConnectedState.live;
      return result;
    } catch (e) {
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
      await _call('inbox', {'limit': 1, 'cursor': null});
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

  /// Load one `inbox` page. [refresh] restarts pagination (pages
  /// are live, not a frozen snapshot — contract). Rooms are
  /// de-duplicated by id across pages; existing summaries update
  /// in place and keep their position on later pages.
  Future<List<ConnectedRoomSummary>> loadInbox({
    int limit = 20,
    bool refresh = false,
  }) async {
    final a = _a;
    if (refresh) {
      a.inboxCursor = null;
      a.inboxHasMore = false;
    }
    final result = await _call('inbox', {
      'limit': limit.clamp(1, 50),
      'cursor': a.inboxCursor,
    });
    if (result is! Json || result['rooms'] is! List) {
      throw const ConnectedFailure('bad_response');
    }
    if (refresh) {
      // Authoritative first page: drop rooms the server no longer
      // lists (e.g. blocked direct rooms are excluded).
      final fresh = <String>{
        for (final raw in result['rooms'] as List)
          if (raw is Json && raw['room'] is String) raw['room'] as String,
      };
      a.order.removeWhere((id) => !fresh.contains(id));
      a.rooms.removeWhere((id, _) => !fresh.contains(id));
    }
    for (final raw in result['rooms'] as List) {
      if (raw is! Json || raw['room'] is! String) continue;
      final summary = ConnectedRoomSummary.fromJson(raw);
      final existing = a.rooms[summary.room];
      if (existing == null) {
        a.rooms[summary.room] = summary;
        a.order.add(summary.room);
        a.cursors.putIfAbsent(summary.room, () => summary.floor);
      } else {
        existing.updateFrom(summary);
      }
    }
    final next = result['nextCursor'];
    a.inboxCursor = next is String ? next : null;
    a.inboxHasMore = a.inboxCursor != null;
    _touch();
    return rooms;
  }

  /// Apply one room's `sync_all` payload. Returns true when the
  /// server says more events are available (`more`).
  bool _applyRoomSync(String roomId, Json payload) {
    final a = _a;
    final error = payload['error'];
    if (error is String) {
      // Per-room errors do not fail the whole call (contract).
      a.roomErrors[roomId] = error;
      return false;
    }
    a.roomErrors.remove(roomId);
    final summary = a.rooms[roomId];
    if (summary != null) {
      if (payload['rev'] is num) summary.rev = (payload['rev'] as num).toInt();
      if (payload['floor'] is num) {
        summary.floor = (payload['floor'] as num).toInt();
      }
    }
    final events = payload['events'];
    var expected = cursorFor(roomId) + 1;
    if (events is List) {
      final sorted =
          [
            for (final e in events)
              if (e is Json) e,
          ]..sort(
            (x, y) => ((x['seq'] as num?)?.toInt() ?? 0).compareTo(
              (y['seq'] as num?)?.toInt() ?? 0,
            ),
          );
      for (final event in sorted) {
        // Wrong-room protection: an event is only ever applied to
        // the room it claims, and only when that matches the
        // sync_all key it arrived under.
        if (event['room'] != roomId) {
          droppedWrongRoom++;
          continue;
        }
        final seq = (event['seq'] as num?)?.toInt();
        final id = event['id'];
        if (seq == null || id is! String) {
          a.roomErrors[roomId] = 'bad_response';
          break;
        }
        final byId = a.eventsById.putIfAbsent(roomId, () => {});
        final seqs = a.seqs.putIfAbsent(roomId, () => {});
        if (byId.containsKey(id) || seqs.contains(seq) || seq < expected) {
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
        _applyEventToSummary(roomId, event);
      }
    }
    final next = (payload['next'] as num?)?.toInt();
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
    if (receipts is List) {
      final map = a.publicReceipts.putIfAbsent(roomId, () => {});
      for (final r in receipts) {
        if (r is Json && r['accountId'] is String && r['through'] is num) {
          final through = (r['through'] as num).toInt();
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
    final seq = (event['seq'] as num?)?.toInt() ?? 0;
    if (seq > summary.seq) summary.seq = seq;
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
            if (_applyRoomSync(entry.key, entry.value as Json)) {
              anyMore = true;
            }
          }
        }
      }
      if (!anyMore) break;
    }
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
    final wait = sleep ?? Future.delayed;
    var delay = baseDelay;
    for (var attempt = 0; attempt < attempts; attempt++) {
      try {
        await syncAll();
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
  void startForegroundSync(Duration interval) {
    stopForegroundSync();
    _foregroundTimer = Timer.periodic(interval, (_) {
      if (!_disposed && !isRevoked) {
        unawaited(
          syncAll().catchError((Object _) {
            // State already reflects offline/revoked.
          }),
        );
      }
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

  @override
  void dispose() {
    _disposed = true;
    stopForegroundSync();
    super.dispose();
  }
}
