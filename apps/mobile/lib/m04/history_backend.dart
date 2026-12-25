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
/// CONTRACT GAPS (for Muse 1): the published contract does not
/// state (1) whether `history` event objects are byte-identical
/// in shape to `sync`/`sync_all` events (assumed here, so the
/// existing sync-event ingestion in connected.dart is reused),
/// (2) `rev` semantics for history (roster revision at fetch
/// time? must the client abort paging if it changes mid-walk?),
/// (3) whether `nextBefore` equals the oldest returned seq or
/// may skip redacted seqs, and whether it is null exactly when
/// `more` is false, (4) error codes specific to history (e.g.
/// `before` beyond head / below floor, non-member: assumed the
/// shared codes `invalid_request`/`unavailable`), (5) whether
/// edit/delete/heart events are included or only messages.
///
/// HONESTY: behind [HistoryBackendFlags.backendHistory]
/// (default off, unreviewed). Flag off keeps the existing
/// local-window older-message loading over already-synced
/// events, labelled as such. A failed fetch changes nothing:
/// no window widening, no cursor movement, no dropped pending
/// or outbox messages — the error surfaces for retry.

const localHistoryLabel =
    'Older messages load from history already synced to this '
    'device — backend history paging is off in this build';
const backendHistoryLabel = 'Backend history paging (lab/synthetic server)';
const historyLoadFailedLabel =
    'Loading older messages failed — nothing changed. '
    'Tap Load older messages to retry.';
const historyExhaustedLabel = 'Start of history reached';

class HistoryBackendFlags {
  /// Unreviewed MB14 wiring; stays off until Muse 1 confirms
  /// the contract gaps above and independent review passes.
  /// MA36: production forces it off regardless of
  /// [backendHistory] (central resolver in core/network.dart).
  final bool backendHistory;
  final AddaEnvironment environment;
  const HistoryBackendFlags({
    this.backendHistory = false,
    this.environment = AddaEnvironment.lab,
  });

  factory HistoryBackendFlags.forEnvironment(
    EnvironmentConfig config, {
    bool requested = false,
  }) => HistoryBackendFlags(
    backendHistory: requested,
    environment: config.environment,
  );

  bool get effectiveBackendHistory =>
      prototypeEnabled(environment, backendHistory);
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
    if (room.trim().isEmpty) {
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
    return parsePage(raw, room: room, before: before);
  }

  static HistoryPage parsePage(
    Object? raw, {
    required String room,
    int? before,
  }) {
    HistoryBackendUnavailable bad() =>
        const HistoryBackendUnavailable('Malformed history response');
    if (raw is! Map) throw bad();
    int reqInt(String key) {
      final v = raw[key];
      if (v is! num || v.toInt() != v || v < 0) throw bad();
      return v.toInt();
    }

    final rev = reqInt('rev');
    final floor = reqInt('floor');
    final more = raw['more'];
    if (more is! bool) throw bad();
    final nextRaw = raw['nextBefore'];
    int? nextBefore;
    if (nextRaw != null) {
      if (nextRaw is! num || nextRaw.toInt() != nextRaw || nextRaw < 0) {
        throw bad();
      }
      nextBefore = nextRaw.toInt();
    }
    if (more && nextBefore == null) throw bad();
    // The cursor must make progress, or paging would loop.
    if (before != null && nextBefore != null && nextBefore >= before) {
      throw bad();
    }
    final rawEvents = raw['events'];
    if (rawEvents is! List) throw bad();
    final events = <Map<String, dynamic>>[];
    int? previousSeq;
    for (final entry in rawEvents) {
      if (entry is! Map) throw bad();
      final event = Map<String, dynamic>.from(entry);
      if (event['room'] != room) throw bad();
      final seqRaw = event['seq'];
      if (seqRaw is! num || seqRaw.toInt() != seqRaw) throw bad();
      final seq = seqRaw.toInt();
      // Join floor: pre-join history is never returned.
      if (seq <= floor) throw bad();
      // `before` is exclusive.
      if (before != null && seq >= before) throw bad();
      // Newest first, strictly descending, no duplicate seq.
      if (previousSeq != null && seq >= previousSeq) throw bad();
      previousSeq = seq;
      final kind = event['kind'];
      if (kind != null && kind is! String) throw bad();
      // Server-redacted events carry only seq/room/kind, as in
      // sync; every other event must carry its id.
      if (kind != 'hidden') {
        final id = event['id'];
        if (id is! String || id.isEmpty) throw bad();
      }
      for (final key in ['sender', 'clientId']) {
        final v = event[key];
        if (v != null && v is! String) throw bad();
      }
      events.add(event);
    }
    return HistoryPage(
      rev: rev,
      floor: floor,
      events: events,
      nextBefore: nextBefore,
      more: more,
    );
  }
}
