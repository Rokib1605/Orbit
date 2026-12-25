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
  if (raw is! String || raw.isEmpty || !_base64UrlPattern.hasMatch(raw)) {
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
  if (bytes.isEmpty || bytes.length > maxCallSignalPayloadBytes) {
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
    if (raw is! Map) {
      throw const CallSignallingUnavailable('Malformed call signal');
    }
    final seq = raw['seq'];
    final kind = CallSignalKindWire.parse(raw['kind']);
    final payload = decodeCallSignalPayload(raw['payload']);
    if (seq is! num ||
        seq.toInt() != seq ||
        seq <= 0 ||
        kind == null ||
        payload == null) {
      throw const CallSignallingUnavailable('Malformed call signal');
    }
    return CallSignal(seq: seq.toInt(), kind: kind, payload: payload);
  }
}

/// MB19 ops over the MA13 gateway. Exact payloads; strict
/// parsing; a malformed poll response fails closed (nothing is
/// applied) rather than partially trusting it.
class BackendCallSignallingRepository {
  final AddaRpcGateway gateway;
  const BackendCallSignallingRepository(this.gateway);

  Future<void> sendSignal(
    String callId,
    CallSignalKind kind,
    List<int> payload,
  ) async {
    if (callId.isEmpty) {
      throw const CallSignallingUnavailable('Missing call id');
    }
    await gateway.call('call_signal', {
      'id': callId,
      'kind': kind.wire,
      'payload': encodeCallSignalPayload(payload),
    });
  }

  /// Signals after [after] (exclusive cursor), ascending by seq,
  /// duplicates removed. Throws on any malformed entry.
  Future<List<CallSignal>> pollSignals(String callId, {int after = 0}) async {
    if (callId.isEmpty || after < 0) {
      throw const CallSignallingUnavailable('Invalid poll cursor');
    }
    final raw = await gateway.call('call_signal_poll', {
      'id': callId,
      if (after > 0) 'after': after,
    }, idempotent: true);
    final list = raw is Map ? raw['signals'] : raw;
    if (list is! List || list.length > maxCallSignalsPerPoll) {
      throw const CallSignallingUnavailable('Malformed signal poll response');
    }
    final bySeq = <int, CallSignal>{};
    for (final entry in list) {
      final signal = CallSignal.parse(entry);
      if (signal.seq > after) bySeq[signal.seq] = signal;
    }
    final sorted = bySeq.values.toList()
      ..sort((a, b) => a.seq.compareTo(b.seq));
    return sorted;
  }

  Future<void> reconnect(String callId) async {
    if (callId.isEmpty) {
      throw const CallSignallingUnavailable('Missing call id');
    }
    await gateway.call('call_reconnect', {'id': callId});
  }
}
