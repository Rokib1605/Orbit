/// P13–P16 — next production batch (pure, fail-closed).
/// No device approval, message delivery, media transfer or
/// call media is performed or claimed here. These are the
/// decision/state policies the native + backend layers must
/// satisfy before any of those capabilities may be enabled.
/// Flags stay off; labels stay honest EN/BN.
library;

/// P13 device-approval decision.
///
/// A new device may be approved only by a different, already
/// trusted, non-revoked device, inside a short request window,
/// after the user confirms the exact key thumbprint shown on
/// both devices. Anything else fails closed.
enum DeviceApprovalDecision {
  approved,
  deniedByUser,
  expired,
  selfApprovalForbidden,
  approverNotTrusted,
  fingerprintMismatch,
  malformed,
}

class DeviceApprovalRequest {
  const DeviceApprovalRequest({
    required this.requestingDeviceId,
    required this.approverDeviceId,
    required this.thumbprint,
    required this.createdAtMs,
    this.approverTrusted = false,
    this.approverRevoked = false,
  });
  final String requestingDeviceId;
  final String approverDeviceId;

  /// Base64url SHA-256 thumbprint (43 chars), as in contracts.
  final String thumbprint;
  final int createdAtMs;
  final bool approverTrusted;
  final bool approverRevoked;

  static const maxAgeMs = 10 * 60 * 1000;
  static final _thumbprintRe = RegExp(r'^[A-Za-z0-9_-]{43}$');
  static final _idRe = RegExp(r'^[A-Za-z0-9_-]{8,128}$');

  bool get wellFormed =>
      _idRe.hasMatch(requestingDeviceId) &&
      _idRe.hasMatch(approverDeviceId) &&
      _thumbprintRe.hasMatch(thumbprint) &&
      createdAtMs > 0;

  /// [confirmedThumbprint] is what the user compared on the
  /// requesting device; grouping spaces/dashes are ignored,
  /// case is not (base64url is case-sensitive).
  DeviceApprovalDecision decide({
    required bool userApproved,
    required String confirmedThumbprint,
    required int nowMs,
  }) {
    if (!wellFormed || nowMs <= 0) return DeviceApprovalDecision.malformed;
    if (requestingDeviceId == approverDeviceId) {
      return DeviceApprovalDecision.selfApprovalForbidden;
    }
    if (!approverTrusted || approverRevoked) {
      return DeviceApprovalDecision.approverNotTrusted;
    }
    final age = nowMs - createdAtMs;
    if (age < 0 || age > maxAgeMs) return DeviceApprovalDecision.expired;
    final confirmed = confirmedThumbprint.replaceAll(RegExp(r'[\s-]'), '');
    if (confirmed != thumbprint) {
      return DeviceApprovalDecision.fingerprintMismatch;
    }
    return userApproved
        ? DeviceApprovalDecision.approved
        : DeviceApprovalDecision.deniedByUser;
  }
}

String deviceApprovalLabel(
  DeviceApprovalDecision d, {
  bool bangla = false,
}) => switch (d) {
  DeviceApprovalDecision.approved =>
    bangla ? 'ডিভাইস অনুমোদিত' : 'Device approved',
  DeviceApprovalDecision.deniedByUser =>
    bangla ? 'আপনি এই ডিভাইস প্রত্যাখ্যান করেছেন' : 'You declined this device',
  DeviceApprovalDecision.expired =>
    bangla
        ? 'অনুরোধের মেয়াদ শেষ — নতুন করে চেষ্টা করুন'
        : 'Request expired — start again',
  DeviceApprovalDecision.fingerprintMismatch =>
    bangla
        ? 'কোড মেলেনি — অনুমোদন দেওয়া হয়নি'
        : 'Codes do not match — not approved',
  _ =>
    bangla ? 'এই ডিভাইস অনুমোদন করা যাবে না' : 'This device cannot be approved',
};

/// P14 offline outbox ordering + safe recovery.
///
/// Send-accepted is not delivered: an entry leaves the outbox
/// only on explicit ack. A crash while `sending` recovers to
/// `queued` after a stale timeout (idempotent clientId makes
/// the retry safe). Order is stable per room.
enum OutboxState { queued, sending, failed, acked }

class OutboxEntry {
  const OutboxEntry({
    required this.clientId,
    required this.roomId,
    required this.createdAtMs,
    this.state = OutboxState.queued,
    this.attempts = 0,
    this.sendingSinceMs,
  });
  final String clientId;
  final String roomId;
  final int createdAtMs;
  final OutboxState state;
  final int attempts;
  final int? sendingSinceMs;

  static const maxAttempts = 8;
  static const staleSendingMs = 60 * 1000;

  bool get wellFormed =>
      RegExp(r'^[A-Za-z0-9_-]{8,128}$').hasMatch(clientId) &&
      roomId.isNotEmpty &&
      roomId.length <= 128 &&
      createdAtMs > 0 &&
      attempts >= 0;

  bool get retryable =>
      wellFormed &&
      attempts < maxAttempts &&
      (state == OutboxState.queued || state == OutboxState.failed);

  /// Exponential backoff, capped; deterministic (no jitter
  /// source is trusted here — caller may add bounded jitter).
  int get retryDelayMs {
    if (!retryable) return -1;
    final shift = attempts > 6 ? 6 : attempts;
    final delay = 1000 << shift;
    return delay > 60000 ? 60000 : delay;
  }

  OutboxEntry recoverIfStale(int nowMs) {
    if (state != OutboxState.sending) return this;
    final since = sendingSinceMs;
    if (since == null || nowMs - since > staleSendingMs || nowMs < since) {
      return OutboxEntry(
        clientId: clientId,
        roomId: roomId,
        createdAtMs: createdAtMs,
        state: OutboxState.queued,
        attempts: attempts,
      );
    }
    return this;
  }
}

/// An acknowledgment wins over stale copies in either order. For other
/// duplicates keep the first valid entry. Drop malformed records,
/// cap total, stable order: room, then createdAt, then id.
List<OutboxEntry> normalizeOutbox(List<OutboxEntry> entries, {int cap = 500}) {
  if (cap <= 0) return <OutboxEntry>[];
  final seen = <String>{
    for (final e in entries)
      if (e.wellFormed && e.state == OutboxState.acked) e.clientId,
  };
  final kept = <OutboxEntry>[];
  for (final e in entries) {
    if (!e.wellFormed || e.state == OutboxState.acked) continue;
    if (!seen.add(e.clientId)) continue;
    kept.add(e);
  }
  kept.sort((a, b) {
    final r = a.roomId.compareTo(b.roomId);
    if (r != 0) return r;
    final t = a.createdAtMs.compareTo(b.createdAtMs);
    if (t != 0) return t;
    return a.clientId.compareTo(b.clientId);
  });
  return kept.length <= cap ? kept : kept.sublist(0, cap);
}

String outboxLabel(OutboxEntry e, {bool bangla = false}) => switch (e.state) {
  OutboxState.queued =>
    bangla
        ? 'পাঠানোর অপেক্ষায় — এখনো পৌঁছায়নি'
        : 'Waiting to send — not delivered yet',
  OutboxState.sending => bangla ? 'পাঠানো হচ্ছে…' : 'Sending…',
  OutboxState.failed =>
    bangla
        ? 'পাঠানো যায়নি — বার্তা সংরক্ষিত আছে'
        : 'Could not send — message is kept',
  OutboxState.acked => bangla ? 'সার্ভার গ্রহণ করেছে' : 'Accepted by server',
};

/// P15 attachment transfer state machine.
///
/// Bytes are not transferred here. A transfer may reach
/// `done` only after digest verification; cancel is
/// terminal; resume offset must lie within the declared
/// size (25 MiB cap, matching the attachment contract).
enum TransferState {
  queued,
  transferring,
  paused,
  verifying,
  done,
  failed,
  cancelled,
}

class AttachmentTransfer {
  const AttachmentTransfer({
    required this.sizeBytes,
    this.state = TransferState.queued,
    this.offsetBytes = 0,
    this.digestVerified = false,
  });
  final int sizeBytes;
  final TransferState state;
  final int offsetBytes;
  final bool digestVerified;

  static const maxSizeBytes = 25 * 1024 * 1024;

  bool get wellFormed =>
      sizeBytes > 0 &&
      sizeBytes <= maxSizeBytes &&
      offsetBytes >= 0 &&
      offsetBytes <= sizeBytes &&
      (state != TransferState.verifying || offsetBytes == sizeBytes) &&
      (state != TransferState.done || offsetBytes == sizeBytes) &&
      digestVerified == (state == TransferState.done);

  double get progress =>
      wellFormed && sizeBytes > 0 ? offsetBytes / sizeBytes : 0;

  bool get canResume =>
      wellFormed &&
      (state == TransferState.paused || state == TransferState.failed);

  /// Returns null for an illegal transition (fail closed).
  AttachmentTransfer? advance(
    TransferState next, {
    int? newOffsetBytes,
    bool? digestOk,
  }) {
    if (!wellFormed) return null;
    if (state == TransferState.done || state == TransferState.cancelled) {
      return null;
    }
    if (digestOk != null && state != TransferState.verifying) return null;
    final offset = newOffsetBytes ?? offsetBytes;
    if (offset < offsetBytes || offset > sizeBytes) return null;
    final legal = switch ((state, next)) {
      (TransferState.queued, TransferState.transferring) => true,
      (TransferState.queued, TransferState.cancelled) => true,
      (TransferState.transferring, TransferState.paused) => true,
      (TransferState.transferring, TransferState.failed) => true,
      (TransferState.transferring, TransferState.cancelled) => true,
      (TransferState.transferring, TransferState.verifying) =>
        offset == sizeBytes,
      (TransferState.paused, TransferState.transferring) => true,
      (TransferState.paused, TransferState.cancelled) => true,
      (TransferState.failed, TransferState.transferring) => true,
      (TransferState.failed, TransferState.cancelled) => true,
      (TransferState.verifying, TransferState.done) => digestOk == true,
      (TransferState.verifying, TransferState.failed) => digestOk == false,
      _ => false,
    };
    if (!legal) return null;
    return AttachmentTransfer(
      sizeBytes: sizeBytes,
      state: next,
      // A digest mismatch invalidates the entire partial file.
      offsetBytes: digestOk == false ? 0 : offset,
      digestVerified: next == TransferState.done,
    );
  }
}

String transferLabel(TransferState s, {bool bangla = false}) => switch (s) {
  TransferState.queued => bangla ? 'অপেক্ষায় আছে' : 'Waiting',
  TransferState.transferring => bangla ? 'স্থানান্তর হচ্ছে…' : 'Transferring…',
  TransferState.paused => bangla ? 'বিরতি দেওয়া হয়েছে' : 'Paused',
  TransferState.verifying => bangla ? 'যাচাই করা হচ্ছে…' : 'Verifying…',
  TransferState.done =>
    bangla ? 'সম্পন্ন — ডাইজেস্ট মিলেছে' : 'Done — digest matched',
  TransferState.failed =>
    bangla ? 'ব্যর্থ — আবার চেষ্টা করা যাবে' : 'Failed — you can retry',
  TransferState.cancelled => bangla ? 'বাতিল করা হয়েছে' : 'Cancelled',
};

/// P16 call-session policy.
///
/// Signalling only today: no audio/video media, no TURN and
/// no call-encryption claim until evidence gates (P06) pass.
/// Mic and camera start off and need explicit consent;
/// Bluetooth routing only when a device is actually
/// connected; reconnect is capped with backoff.
enum CallPhase {
  idle,
  ringing,
  connecting,
  connected,
  reconnecting,
  ended,
  failed,
}

enum AudioRoute { earpiece, speaker, bluetooth }

class CallSessionPolicy {
  const CallSessionPolicy({
    this.phase = CallPhase.idle,
    this.micConsented = false,
    this.cameraConsented = false,
    this.mediaEvidenceReady = false,
    this.bluetoothConnected = false,
    this.reconnectAttempts = 0,
  });
  final CallPhase phase;
  final bool micConsented;
  final bool cameraConsented;

  /// True only when P06 WebRTC/TURN evidence gates pass.
  final bool mediaEvidenceReady;
  final bool bluetoothConnected;
  final int reconnectAttempts;

  static const maxReconnectAttempts = 5;

  bool get micOn =>
      micConsented && mediaEvidenceReady && phase == CallPhase.connected;
  bool get cameraOn =>
      cameraConsented && mediaEvidenceReady && phase == CallPhase.connected;

  bool routeAllowed(AudioRoute r) =>
      r != AudioRoute.bluetooth || bluetoothConnected;

  bool get canReconnect =>
      phase == CallPhase.reconnecting &&
      reconnectAttempts >= 0 &&
      reconnectAttempts < maxReconnectAttempts;

  int get reconnectDelayMs {
    if (!canReconnect) return -1;
    final shift = reconnectAttempts > 4 ? 4 : reconnectAttempts;
    final delay = 1000 << shift;
    return delay > 15000 ? 15000 : delay;
  }

  bool transitionLegal(CallPhase next) {
    if (phase == CallPhase.ended || phase == CallPhase.failed) {
      return next == CallPhase.idle;
    }
    return switch ((phase, next)) {
      (CallPhase.idle, CallPhase.ringing) => true,
      (CallPhase.idle, CallPhase.connecting) => true,
      (CallPhase.ringing, CallPhase.connecting) => true,
      (CallPhase.ringing, CallPhase.ended) => true,
      (CallPhase.connecting, CallPhase.connected) => mediaEvidenceReady,
      (CallPhase.connecting, CallPhase.failed) => true,
      (CallPhase.connecting, CallPhase.ended) => true,
      (CallPhase.connected, CallPhase.reconnecting) => true,
      (CallPhase.connected, CallPhase.ended) => true,
      (CallPhase.reconnecting, CallPhase.connected) =>
        mediaEvidenceReady && canReconnect,
      (CallPhase.reconnecting, CallPhase.failed) => true,
      (CallPhase.reconnecting, CallPhase.ended) => true,
      _ => false,
    };
  }

  String label({bool bangla = false}) {
    if (!mediaEvidenceReady) {
      return bangla
          ? 'কল মিডিয়া এখনো সক্রিয় নয় — শুধু সিগন্যালিং'
          : 'Call media is not active yet — signalling only';
    }
    return switch (phase) {
      CallPhase.connected => bangla ? 'কলে আছেন' : 'In call',
      CallPhase.reconnecting => bangla ? 'আবার সংযোগ হচ্ছে…' : 'Reconnecting…',
      CallPhase.ended => bangla ? 'কল শেষ' : 'Call ended',
      CallPhase.failed => bangla ? 'কল ব্যর্থ' : 'Call failed',
      _ => bangla ? 'কল প্রস্তুত হচ্ছে…' : 'Preparing call…',
    };
  }
}
