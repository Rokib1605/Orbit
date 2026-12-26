import 'dart:convert';
import 'dart:typed_data';

import '../core/network.dart';

/// MA21 — backend call signalling (brief §14).
///
/// Contract (muse/adda-backend-next @ 3cd1b583, MB19):
/// `call_signal` {id, kind: offer|answer|ice, payload base64url
/// ≤16 KiB} — call parties only, accepted/connecting/connected/
/// reconnecting calls only; offer from caller, answer from
/// callee, ICE from either. Signals are queued per call with
/// sequence numbers and expire with the call.
/// `call_signal_poll` {id, after?} returns signals addressed to
/// the caller after the cursor. `call_reconnect` {id} moves
/// connected → reconnecting → connected for a party.
/// Signalling only: no media, NAT or TURN claim follows from
/// these ops. WebRTC/TURN remain blocked on a reviewed
/// dependency + provider decision; no real-call claim is made
/// until a two-device media test passes (MA32).
///
/// REV-04: a call binds to the accepting device and the
/// server deletes signal queues at call end. [CallSignalSession]
/// mirrors that locally: only the bound device may send/poll,
/// and ending the call clears local signals + cursor and fails
/// closed on any further send/poll (the deleted queue is never
/// re-polled and stale signals are never replayed).

const maxCallSignalPayloadBytes = 16 * 1024;

/// MA44: published `call_signal_poll` page maximum. A raw list
/// longer than this is a contract violation and is rejected
/// whole (before parsing any payload) rather than truncated:
/// truncation would silently drop signals the server believes
/// it delivered and advance past them.
const maxCallSignalsPerPoll = 50;

enum CallSignalKind { offer, answer, ice }

extension CallSignalKindWire on CallSignalKind {
  String get wire => name;
  static CallSignalKind? parse(Object? raw) => switch (raw) {
    'offer' => CallSignalKind.offer,
    'answer' => CallSignalKind.answer,
    'ice' => CallSignalKind.ice,
    _ => null,
  };
}

class CallSignallingUnavailable implements Exception {
  final String message;
  const CallSignallingUnavailable(this.message);
  @override
  String toString() => message;
}

final _base64UrlPattern = RegExp(r'^[A-Za-z0-9_-]+={0,2}$');

/// Validate + decode a contract payload. Null when malformed or
/// over the 16 KiB cap — malformed signals are never handed to a
/// media engine.
Uint8List? decodeCallSignalPayload(Object? raw) {
  // MA53: bound the encoded form before regex/decode — a
  // multi-MB string must not be decoded to learn it is over
  // the 16 KiB cap. 21848 chars encode 16386 bytes max.
  if (raw is! String ||
      raw.isEmpty ||
      raw.length > 21848 ||
      !_base64UrlPattern.hasMatch(raw)) {
    return null;
  }
  try {
    final padded = raw.padRight((raw.length + 3) ~/ 4 * 4, '=');
    final bytes = base64Url.decode(padded);
    if (bytes.isEmpty || bytes.length > maxCallSignalPayloadBytes) return null;
    return bytes;
  } on FormatException {
    return null;
  }
}

String encodeCallSignalPayload(List<int> bytes) {
  if (bytes.isEmpty ||
      bytes.length > maxCallSignalPayloadBytes ||
      bytes.any((b) => b < 0 || b > 255)) {
    throw const CallSignallingUnavailable(
      'Signal payload must be 1 byte to 16 KiB',
    );
  }
  return base64Url.encode(bytes).replaceAll('=', '');
}

class CallSignal {
  final int seq;
  final CallSignalKind kind;
  final Uint8List payload;
  const CallSignal({
    required this.seq,
    required this.kind,
    required this.payload,
  });

  static CallSignal parse(Object? raw) {
    // Exact {seq, kind, payload}; seq an exact positive int
    // (a double seq is a contract violation, not coerced).
    if (raw is! Map ||
        raw.length != 3 ||
        !raw.keys.every({'seq', 'kind', 'payload'}.contains)) {
      throw const CallSignallingUnavailable('Malformed call signal');
    }
    final seq = raw['seq'];
    final kind = CallSignalKindWire.parse(raw['kind']);
    final payload = decodeCallSignalPayload(raw['payload']);
    if (seq is! int || seq <= 0 || kind == null || payload == null) {
      throw const CallSignallingUnavailable('Malformed call signal');
    }
    return CallSignal(seq: seq, kind: kind, payload: payload);
  }
}

/// MB19 ops over the MA13 gateway. Exact payloads; strict
/// parsing; a malformed poll response fails closed (nothing is
/// applied) rather than partially trusting it.
class BackendCallSignallingRepository {
  final AddaRpcGateway gateway;
  const BackendCallSignallingRepository(this.gateway);

  static bool _validId(String v) =>
      v.isNotEmpty && v.length <= 128 && v.trim() == v && !hasControlChars(v);

  Future<void> sendSignal(
    String callId,
    CallSignalKind kind,
    List<int> payload,
  ) async {
    if (!_validId(callId)) {
      throw const CallSignallingUnavailable('Missing call id');
    }
    await gateway.call('call_signal', {
      'id': callId,
      'kind': kind.wire,
      'payload': encodeCallSignalPayload(payload),
    });
  }

  static bool _sameSignal(CallSignal a, CallSignal b) =>
      a.kind == b.kind &&
      a.payload.length == b.payload.length &&
      a.payload.asMap().entries.every((e) => e.value == b.payload[e.key]);

  /// MA62 (Muse 1): seq gaps are FILTERED seqs — signals
  /// addressed to the peer (or expired) are not returned to
  /// this device, so gaps are expected and documented, not an
  /// error. The server cursor (`next`) is authoritative: it
  /// may run past the last returned seq over filtered tail
  /// seqs, and callers advance to it (see [pollSignalsPage]).
  ///
  /// MA56: a gap in the returned seqs may be permanent (seqs
  /// addressed to the peer / expired — MA36) or transient (a
  /// concurrent insert became visible out of seq order, so the
  /// missing signal exists but was not yet readable). Advancing
  /// the cursor past a transient gap would drop that signal
  /// forever, since later polls filter seq <= cursor. So a
  /// gapped page triggers exactly one confirmation re-poll at
  /// the same cursor and the pages are merged; a gap that
  /// persists is then accepted as permanent (never stall
  /// waiting for contiguity). Cost: one extra poll, only when
  /// a gap is present.
  Future<List<CallSignal>> pollSignals(String callId, {int after = 0}) async =>
      (await pollSignalsPage(callId, after: after)).signals;

  /// One poll with its authoritative next cursor: [nextCursor]
  /// is the server `next` when sent (≥ last returned seq;
  /// filtered tail seqs included), else the last returned seq,
  /// else [after]. Advance the local cursor to it — never
  /// re-poll filtered seqs, never jump past a returned signal
  /// that was not processed.
  Future<({List<CallSignal> signals, int nextCursor})> pollSignalsPage(
    String callId, {
    int after = 0,
  }) async {
    final firstPage = await _pollPage(callId, after: after);
    final first = firstPage.signals;
    var expected = after + 1;
    var gapped = false;
    for (final signal in first) {
      if (signal.seq > expected) gapped = true;
      expected = signal.seq + 1;
    }
    if (!gapped) return firstPage;
    final secondPage = await _pollPage(callId, after: after);
    final second = secondPage.signals;
    final bySeq = {for (final signal in first) signal.seq: signal};
    for (final signal in second) {
      final prior = bySeq[signal.seq];
      if (prior != null && !_sameSignal(prior, signal)) {
        throw const CallSignallingUnavailable(
          'Conflicting call signal sequence',
        );
      }
      bySeq[signal.seq] = signal;
    }
    final merged = bySeq.values.toList()
      ..sort((a, b) => a.seq.compareTo(b.seq));
    final cursor = [
      after,
      firstPage.nextCursor,
      secondPage.nextCursor,
      if (merged.isNotEmpty) merged.last.seq,
    ].reduce((a, b) => a > b ? a : b);
    return (signals: merged, nextCursor: cursor);
  }

  /// Signals after [after] (exclusive cursor), ascending by seq,
  /// duplicates removed. Throws on any malformed entry.
  Future<({List<CallSignal> signals, int nextCursor})> _pollPage(
    String callId, {
    int after = 0,
  }) async {
    if (!_validId(callId) || after < 0) {
      throw const CallSignallingUnavailable('Invalid poll cursor');
    }
    final raw = await gateway.call('call_signal_poll', {
      'id': callId,
      if (after > 0) 'after': after,
    }, idempotent: true);
    // Exact {signals, next?} (REV-02: next is the last
    // returned seq); a bare list is tolerated for pre-REV-02
    // lab fakes. Unknown fields fail closed.
    final Object? list;
    int? next;
    if (raw is Map) {
      if (!raw.keys.every({'signals', 'next'}.contains) ||
          !raw.containsKey('signals')) {
        throw const CallSignallingUnavailable('Malformed signal poll response');
      }
      list = raw['signals'];
      final rawNext = raw['next'];
      if (rawNext != null) {
        if (rawNext is! int || rawNext < after) {
          throw const CallSignallingUnavailable(
            'Malformed signal poll response',
          );
        }
        next = rawNext;
      }
    } else {
      list = raw;
    }
    if (list is! List || list.length > maxCallSignalsPerPoll) {
      throw const CallSignallingUnavailable('Malformed signal poll response');
    }
    final bySeq = <int, CallSignal>{};
    var maxSeq = after;
    for (final entry in list) {
      final signal = CallSignal.parse(entry);
      if (signal.seq > maxSeq) maxSeq = signal.seq;
      if (signal.seq <= after) continue;
      final prior = bySeq[signal.seq];
      if (prior != null && !_sameSignal(prior, signal)) {
        // Same seq, different signal: ambiguous — fail closed
        // rather than pick one.
        throw const CallSignallingUnavailable(
          'Conflicting call signal sequence',
        );
      }
      bySeq[signal.seq] = signal;
    }
    // MA62: `next` is authoritative and may exceed the last
    // returned seq (filtered peer/expired tail seqs); a `next`
    // BEHIND a returned seq would re-deliver it — malformed.
    if (next != null && next < maxSeq) {
      throw const CallSignallingUnavailable('Malformed signal poll response');
    }
    final sorted = bySeq.values.toList()
      ..sort((a, b) => a.seq.compareTo(b.seq));
    return (signals: sorted, nextCursor: next ?? maxSeq);
  }

  Future<void> reconnect(String callId) async {
    if (!_validId(callId)) {
      throw const CallSignallingUnavailable('Missing call id');
    }
    await gateway.call('call_reconnect', {'id': callId});
  }
}

/// REV-04 device-bound signalling session for one call.
///
/// The call is bound to [boundDeviceId] (the accepting device
/// for an incoming call; the calling device for outgoing).
/// Send/poll from any other device id fail closed locally,
/// mirroring the server binding, so a second signed-in device
/// can never inject or drain this call's signals. [end]
/// clears the local signal list and cursor (server queues are
/// deleted at call end) and every later send/poll throws —
/// no re-polling a deleted queue, no replaying stale signals
/// into a later call.
class CallSignalSession {
  final BackendCallSignallingRepository repository;
  final String callId;
  final String boundDeviceId;
  final List<CallSignal> _signals = [];
  int _cursor = 0;
  bool _ended = false;

  CallSignalSession({
    required this.repository,
    required this.callId,
    required this.boundDeviceId,
  }) {
    if (!BackendCallSignallingRepository._validId(callId) ||
        !BackendCallSignallingRepository._validId(boundDeviceId)) {
      throw const CallSignallingUnavailable('Invalid call binding');
    }
  }

  bool get ended => _ended;
  int get cursor => _cursor;
  List<CallSignal> get signals => List.unmodifiable(_signals);

  void _assertBound(String deviceId) {
    if (_ended) {
      throw const CallSignallingUnavailable('Call ended; signalling is closed');
    }
    if (deviceId != boundDeviceId) {
      throw const CallSignallingUnavailable('Call is bound to another device');
    }
  }

  Future<void> send(
    CallSignalKind kind,
    List<int> payload, {
    required String deviceId,
  }) async {
    _assertBound(deviceId);
    await repository.sendSignal(callId, kind, payload);
    if (_ended) {
      throw const CallSignallingUnavailable('Call ended; signalling is closed');
    }
  }

  Future<List<CallSignal>>? _pollInFlight;

  /// Poll after the local cursor; appends new signals and
  /// advances the cursor only on a fully valid page.
  Future<List<CallSignal>> poll({required String deviceId}) async {
    _assertBound(deviceId);
    // MA53: concurrent polls share one request; two polls at
    // the same cursor would append every signal twice.
    return _pollInFlight ??= _poll().whenComplete(() => _pollInFlight = null);
  }

  Future<List<CallSignal>> _poll() async {
    final page = await repository.pollSignalsPage(callId, after: _cursor);
    final fresh = page.signals;
    if (_ended) {
      // Ended while the poll was in flight: discard, never
      // surface signals from a deleted queue.
      throw const CallSignallingUnavailable('Call ended; signalling is closed');
    }
    _signals.addAll(fresh);
    // MA62: advance to the authoritative server cursor, over
    // filtered seqs too — even when no signal was returned.
    if (page.nextCursor > _cursor) _cursor = page.nextCursor;
    return fresh;
  }

  /// Call ended (hangup/timeout/decline): clear local signals
  /// and cursor. Idempotent.
  void end() {
    _ended = true;
    _signals.clear();
    _cursor = 0;
  }
}
