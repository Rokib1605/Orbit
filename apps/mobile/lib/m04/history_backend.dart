import '../core/network.dart';

/// A-UI-02 — History backward pagination (MB14 contract).
///
/// Contract source: `docs/ADDA_API_CONTRACT.md` on
/// `muse/adda-backend-next` (fetched 2026-12-25):
/// - `history` data `{room, before? (seq, exclusive),
///   limit? (1–100, default 50)}`. Active members only, join
///   floor enforced, hidden pre-join targets redacted exactly
///   as in `sync`.
/// - Result `{rev, floor, events (newest first),
///   nextBefore (seq cursor or null), more}`.
/// - Delivery semantics: `send` accepted is not delivered;
///   submission idempotent on `(sender, clientId)`; ordering
///   is the per-room integer `seq`, never timestamps.
///
/// MA37: exact shapes from docs/ADDA_API_CONTRACT.md on
/// integration-next b6c034a4. Result exact {rev, floor,
/// events, nextBefore, more}; full event exact {id, room, seq,
/// sender, deviceId, clientId, rev, envelope, reply, kind,
/// target, at}; hidden exact {room, seq, rev, kind:"hidden"}
/// only. nextBefore null exactly when more is false.
/// cursor_ahead (before > last_seq+1) is surfaced by the
/// caller, never retried in a loop. No feature flag on the
/// backend op; client flag below stays off until review.
///
////// HONESTY: behind [HistoryBackendFlags.backendHistory]
/// (default off, unreviewed). Flag off keeps the existing
/// local-window older-message loading over already-synced
/// events, labelled as such. A failed fetch changes nothing:
/// no window widening, no cursor movement, no dropped pending
/// or outbox messages — the error surfaces for retry.

const localHistoryLabel =
    'Older messages load from history already on this device '
    '(synthetic/lab) — backend history paging is off in this build';
const backendHistoryLabel = 'Backend history paging (lab/synthetic server)';
const historyLoadFailedLabel =
    'Loading older messages failed — nothing changed. '
    'Tap Load older messages to retry.';
const historyExhaustedLabel = 'Start of history reached';

/// REV-04: a `hidden` stub may be a pre-join target, a
/// compacted payload, or a blocked sender's heart/unheart.
/// The stub carries no sender/target/reason and the client
/// must not infer one (in particular it must not attribute
/// the stub to a blocked person). Render only this neutral
/// placeholder, keeping seq continuity. Blocked-pair read
/// receipts are likewise not served; absence of a receipt is
/// never evidence about who read or reacted.
const historyHiddenStubLabel = 'Message unavailable';

/// True only for the exact REV-04 hidden stub shape
/// `{room, seq, rev, kind:"hidden"}` — no sender, id,
/// envelope, target or reason fields.
bool isHistoryHiddenStub(Map<String, dynamic> event) =>
    event.length == 4 &&
    event['kind'] == 'hidden' &&
    event['room'] is String &&
    (event['room'] as String).isNotEmpty &&
    (event['room'] as String).length <= 128 &&
    (event['room'] as String).trim() == event['room'] &&
    !hasControlChars(event['room'] as String) &&
    event['seq'] is int &&
    (event['seq'] as int) >= 1 &&
    event['rev'] is int &&
    (event['rev'] as int) >= 0;

class HistoryBackendFlags {
  /// Unreviewed MB14 wiring; stays off until Muse 1 confirms
  /// the contract gaps above and independent review passes.
  /// MA36: production forces it off regardless of
  /// [backendHistory] (central resolver in core/network.dart).
  /// MA63: `history` is a `core` content op (CoreGate), so
  /// staging additionally needs the synthetic-data
  /// acknowledgement, mirroring `FlagMirror.core` and
  /// `PollBackendFlags`; without it staging stays off.
  final bool backendHistory;
  final AddaEnvironment environment;
  final bool syntheticAck;
  const HistoryBackendFlags({
    this.backendHistory = false,
    this.environment = AddaEnvironment.lab,
    this.syntheticAck = false,
  });

  factory HistoryBackendFlags.forEnvironment(
    EnvironmentConfig config, {
    bool requested = false,
    bool syntheticAck = false,
  }) => HistoryBackendFlags(
    backendHistory: requested,
    environment: config.environment,
    syntheticAck: syntheticAck,
  );

  bool get effectiveBackendHistory =>
      prototypeEnabled(environment, backendHistory) &&
      (environment != AddaEnvironment.staging || syntheticAck);
}

class HistoryBackendUnavailable implements Exception {
  final String message;
  const HistoryBackendUnavailable(this.message);
  @override
  String toString() => message;
}

/// One parsed `history` page. [events] stays newest-first, as
/// the contract returns it; callers ingest oldest-first.
class HistoryPage {
  final int rev;
  final int floor;
  final List<Map<String, dynamic>> events;
  final int? nextBefore;
  final bool more;
  const HistoryPage({
    required this.rev,
    required this.floor,
    required this.events,
    required this.nextBefore,
    required this.more,
  });

  /// Oldest seq in the page, or null when empty.
  int? get oldestSeq =>
      events.isEmpty ? null : (events.last['seq'] as num).toInt();

  /// True when no older page can exist: server says no more,
  /// no cursor, or the cursor reached the join floor (events
  /// at or below [floor] are pre-join and never returned).
  bool get exhausted =>
      !more || nextBefore == null || nextBefore! <= floor + 1 || events.isEmpty;

  /// REV-04 hidden stubs in this page (blocked-sender hearts,
  /// pre-join targets, compacted payloads — indistinguishable
  /// by design; never attribute them to a sender).
  int get hiddenStubCount => events.where(isHistoryHiddenStub).length;
}

/// MB14 `history` op over the MA13 gateway. Exact contract
/// payload; limit clamped to the published 1–100 range.
/// Parsing is strict and fail-closed: wrong types, wrong-room
/// events, pre-join (seq ≤ floor) events, events at/after the
/// exclusive `before` cursor, non-descending or duplicated
/// seqs, and a `more` page without a progressing cursor all
/// throw instead of being coerced into plausible history.
class BackendHistoryRepository {
  final AddaRpcGateway gateway;
  BackendHistoryRepository(this.gateway);

  static const defaultLimit = 50;
  static const maxLimit = 100;

  Future<HistoryPage> fetch(
    String room, {
    int? before,
    int limit = defaultLimit,
  }) async {
    if (room.trim().isEmpty ||
        room.trim() != room ||
        room.length > 128 ||
        hasControlChars(room)) {
      throw const HistoryBackendUnavailable('Missing room');
    }
    if (before != null && before < 1) {
      throw const HistoryBackendUnavailable(
        'History cursor must be a positive seq',
      );
    }
    final raw = await gateway.call('history', {
      'room': room,
      if (before != null) 'before': before,
      'limit': limit.clamp(1, maxLimit),
    }, idempotent: true);
    return parsePage(
      raw,
      room: room,
      before: before,
      limit: limit.clamp(1, maxLimit),
    );
  }

  static const _resultFields = {'rev', 'floor', 'events', 'nextBefore', 'more'};
  static const _eventFields = {
    'id',
    'room',
    'seq',
    'sender',
    'deviceId',
    'clientId',
    'rev',
    'envelope',
    'reply',
    'kind',
    'target',
    'at',
  };
  static const _hiddenFields = {'room', 'seq', 'rev', 'kind'};

  static bool _exactKeys(Map raw, Set<String> fields) {
    final keys = raw.keys.map((k) => '$k').toSet();
    return keys.length == raw.length &&
        keys.length == fields.length &&
        keys.containsAll(fields);
  }

  static bool _strictIso(Object? v) =>
      // MA41: shared strict validator; the previous regex +
      // tryParse accepted overflow dates (2026-13-40, +99:99)
      // by normalization.
      v is String && parseStrictIso8601(v) != null;

  static HistoryPage parsePage(
    Object? raw, {
    required String room,
    int? before,
    int limit = defaultLimit,
  }) {
    HistoryBackendUnavailable bad() =>
        const HistoryBackendUnavailable('Malformed history response');
    // MA44: the published limit range is 1..100; a caller
    // asking outside it is a programming/contract error, not
    // something to clamp silently at parse time (fetch()
    // already clamps before the wire). Fail closed.
    if (limit < 1 || limit > maxLimit) throw bad();
    if (raw is! Map || !_exactKeys(raw, _resultFields)) throw bad();
    int reqInt(String key, {int min = 0}) {
      final v = raw[key];
      if (v is! int || v < min) throw bad();
      return v;
    }

    final rev = reqInt('rev');
    final floor = reqInt('floor');
    final more = raw['more'];
    if (more is! bool) throw bad();
    final nextRaw = raw['nextBefore'];
    int? nextBefore;
    if (nextRaw != null) {
      if (nextRaw is! int || nextRaw < 1) throw bad();
      nextBefore = nextRaw;
    }
    // Contract: nextBefore null exactly when more is false.
    if (more != (nextBefore != null)) throw bad();
    if (before != null && nextBefore != null && nextBefore >= before) {
      throw bad();
    }
    final rawEvents = raw['events'];
    if (rawEvents is! List || rawEvents.length > limit) throw bad();
    if (more && rawEvents.isEmpty) throw bad();
    final events = <Map<String, dynamic>>[];
    final seenIds = <String>{};
    int? previousSeq;
    for (final entry in rawEvents) {
      if (entry is! Map) throw bad();
      final event = Map<String, dynamic>.from(entry);
      final hidden = event['kind'] == 'hidden';
      if (!_exactKeys(event, hidden ? _hiddenFields : _eventFields)) {
        throw bad();
      }
      if (event['room'] != room) throw bad();
      final seq = event['seq'];
      if (seq is! int || seq < 1) throw bad();
      if (event['rev'] is! int ||
          (event['rev'] as int) < 0 ||
          (event['rev'] as int) > rev) {
        throw bad();
      }
      if (seq <= floor) throw bad();
      if (before != null && seq >= before) throw bad();
      if (previousSeq != null && seq >= previousSeq) throw bad();
      previousSeq = seq;
      if (!hidden) {
        // MA41: kind allowlist (unknown kinds fail closed,
        // never stored/projected), bounded control-free ids,
        // bounded envelope, no duplicate event ids in a page.
        const kinds = {'message', 'edit', 'delete', 'heart', 'unheart'};
        if (!kinds.contains(event['kind'])) throw bad();
        for (final key in ['id', 'sender', 'deviceId', 'clientId']) {
          final v = event[key];
          if (v is! String ||
              v.isEmpty ||
              v.length > 128 ||
              hasControlChars(v)) {
            throw bad();
          }
        }
        final envelope = event['envelope'];
        if (envelope is! String ||
            envelope.isEmpty ||
            envelope.length > 65536 ||
            hasControlChars(envelope)) {
          throw bad();
        }
        if (!seenIds.add(event['id'] as String)) throw bad();
        for (final key in ['reply', 'target']) {
          final v = event[key];
          if (v != null &&
              (v is! String ||
                  v.isEmpty ||
                  v.length > 128 ||
                  hasControlChars(v))) {
            throw bad();
          }
        }
        if (!_strictIso(event['at'])) throw bad();
      }
      events.add(event);
    }
    // Cursor is the oldest returned seq (next exclusive before).
    if (more && nextBefore != events.last['seq']) throw bad();
    return HistoryPage(
      rev: rev,
      floor: floor,
      events: events,
      nextBefore: nextBefore,
      more: more,
    );
  }
}
