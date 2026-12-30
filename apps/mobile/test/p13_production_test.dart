import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/production_p13.dart';

void main() {
  const thumb = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  DeviceApprovalRequest req({
    String from = 'device-new1',
    String by = 'device-old1',
    bool trusted = true,
    bool revoked = false,
    int created = 1000000,
  }) => DeviceApprovalRequest(
    requestingDeviceId: from,
    approverDeviceId: by,
    thumbprint: thumb,
    createdAtMs: created,
    approverTrusted: trusted,
    approverRevoked: revoked,
  );

  group('P13 device approval', () {
    test('trusted approver + matching code approves', () {
      expect(
        req().decide(
          userApproved: true,
          confirmedThumbprint: thumb,
          nowMs: 1001000,
        ),
        DeviceApprovalDecision.approved,
      );
    });
    test('grouped code matches, wrong code fails closed', () {
      final grouped = thumb.replaceAllMapped(
        RegExp(r'.{4}'),
        (m) => '${m[0]}-',
      );
      expect(
        req().decide(
          userApproved: true,
          confirmedThumbprint: grouped,
          nowMs: 1001000,
        ),
        DeviceApprovalDecision.approved,
      );
      expect(
        req().decide(
          userApproved: true,
          confirmedThumbprint: 'B${thumb.substring(1)}',
          nowMs: 1001000,
        ),
        DeviceApprovalDecision.fingerprintMismatch,
      );
    });
    test('self, untrusted, revoked, expired all fail closed', () {
      expect(
        req(from: 'device-old1').decide(
          userApproved: true,
          confirmedThumbprint: thumb,
          nowMs: 1001000,
        ),
        DeviceApprovalDecision.selfApprovalForbidden,
      );
      expect(
        req(trusted: false).decide(
          userApproved: true,
          confirmedThumbprint: thumb,
          nowMs: 1001000,
        ),
        DeviceApprovalDecision.approverNotTrusted,
      );
      expect(
        req(revoked: true).decide(
          userApproved: true,
          confirmedThumbprint: thumb,
          nowMs: 1001000,
        ),
        DeviceApprovalDecision.approverNotTrusted,
      );
      expect(
        req().decide(
          userApproved: true,
          confirmedThumbprint: thumb,
          nowMs: 1000000 + DeviceApprovalRequest.maxAgeMs + 1,
        ),
        DeviceApprovalDecision.expired,
      );
    });
    test('labels EN/BN, no raw thumbprint echoed', () {
      for (final d in DeviceApprovalDecision.values) {
        expect(deviceApprovalLabel(d), isNot(contains(thumb)));
        expect(deviceApprovalLabel(d, bangla: true), isNotEmpty);
      }
    });
  });

  group('P14 outbox', () {
    OutboxEntry e(
      String id,
      String room,
      int t, {
      OutboxState s = OutboxState.queued,
      int attempts = 0,
      int? since,
    }) => OutboxEntry(
      clientId: id,
      roomId: room,
      createdAtMs: t,
      state: s,
      attempts: attempts,
      sendingSinceMs: since,
    );

    test('dedupe, drop acked/malformed, stable per-room order', () {
      final out = normalizeOutbox([
        e('client-002', 'room-b', 200),
        e('client-001', 'room-a', 300),
        e('client-001', 'room-a', 100),
        e('client-003', 'room-a', 100, s: OutboxState.acked),
        e('x', 'room-a', 50),
        e('client-004', 'room-a', 100),
      ]);
      expect(out.map((x) => x.clientId), [
        'client-004',
        'client-001',
        'client-002',
      ]);
    });
    test('stale sending recovers to queued, fresh sending stays', () {
      final stale = e(
        'client-001',
        'r',
        100,
        s: OutboxState.sending,
        since: 1000,
      );
      expect(
        stale.recoverIfStale(1000 + OutboxEntry.staleSendingMs + 1).state,
        OutboxState.queued,
      );
      expect(stale.recoverIfStale(2000).state, OutboxState.sending);
      expect(
        e(
          'client-001',
          'r',
          100,
          s: OutboxState.sending,
        ).recoverIfStale(999999).state,
        OutboxState.queued,
      );
    });
    test('backoff capped, attempts exhausted not retryable', () {
      expect(e('client-001', 'r', 1).retryDelayMs, 1000);
      expect(e('client-001', 'r', 1, attempts: 6).retryDelayMs, 60000);
      final dead = e(
        'client-001',
        'r',
        1,
        s: OutboxState.failed,
        attempts: OutboxEntry.maxAttempts,
      );
      expect(dead.retryable, isFalse);
      expect(dead.retryDelayMs, -1);
      expect(outboxLabel(e('client-001', 'r', 1)), contains('not delivered'));
    });
  });

  group('P15 transfer', () {
    test('happy path requires full offset + digest to finish', () {
      var t = const AttachmentTransfer(sizeBytes: 100);
      t = t.advance(TransferState.transferring)!;
      t = t.advance(TransferState.paused, newOffsetBytes: 40)!;
      expect(t.canResume, isTrue);
      expect(t.progress, 0.4);
      t = t.advance(TransferState.transferring)!;
      expect(t.advance(TransferState.verifying, newOffsetBytes: 99), isNull);
      t = t.advance(TransferState.verifying, newOffsetBytes: 100)!;
      expect(t.advance(TransferState.done), isNull);
      expect(t.advance(TransferState.done, digestOk: false), isNull);
      t = t.advance(TransferState.done, digestOk: true)!;
      expect(t.state, TransferState.done);
      expect(t.advance(TransferState.cancelled), isNull);
    });
    test('cancel terminal, offset never regresses or overruns', () {
      var t = const AttachmentTransfer(
        sizeBytes: 100,
      ).advance(TransferState.transferring, newOffsetBytes: 10)!;
      expect(t.advance(TransferState.paused, newOffsetBytes: 5), isNull);
      expect(t.advance(TransferState.paused, newOffsetBytes: 101), isNull);
      t = t.advance(TransferState.cancelled)!;
      expect(t.advance(TransferState.transferring), isNull);
    });
    test('oversize malformed, digest failure goes to failed', () {
      const big = AttachmentTransfer(
        sizeBytes: AttachmentTransfer.maxSizeBytes + 1,
      );
      expect(big.wellFormed, isFalse);
      expect(big.advance(TransferState.transferring), isNull);
      var t = const AttachmentTransfer(sizeBytes: 10)
          .advance(TransferState.transferring, newOffsetBytes: 10)!
          .advance(TransferState.verifying)!;
      t = t.advance(TransferState.failed, digestOk: false)!;
      expect(t.canResume, isTrue);
      expect(transferLabel(TransferState.done, bangla: true), isNotEmpty);
    });
  });

  group('P16 call policy', () {
    test('mic/camera off without consent and media evidence', () {
      const c = CallSessionPolicy(phase: CallPhase.connected);
      expect(c.micOn, isFalse);
      expect(c.cameraOn, isFalse);
      expect(c.label(), contains('signalling only'));
      const ready = CallSessionPolicy(
        phase: CallPhase.connected,
        micConsented: true,
        mediaEvidenceReady: true,
      );
      expect(ready.micOn, isTrue);
      expect(ready.cameraOn, isFalse);
    });
    test('connected unreachable without media evidence', () {
      const c = CallSessionPolicy(phase: CallPhase.connecting);
      expect(c.transitionLegal(CallPhase.connected), isFalse);
      const ready = CallSessionPolicy(
        phase: CallPhase.connecting,
        mediaEvidenceReady: true,
      );
      expect(ready.transitionLegal(CallPhase.connected), isTrue);
      const ended = CallSessionPolicy(phase: CallPhase.ended);
      expect(ended.transitionLegal(CallPhase.ringing), isFalse);
      expect(ended.transitionLegal(CallPhase.idle), isTrue);
    });
    test('bluetooth route gated, reconnect capped with backoff', () {
      const c = CallSessionPolicy(
        phase: CallPhase.reconnecting,
        mediaEvidenceReady: true,
      );
      expect(c.routeAllowed(AudioRoute.bluetooth), isFalse);
      expect(c.routeAllowed(AudioRoute.speaker), isTrue);
      expect(c.reconnectDelayMs, 1000);
      const exhausted = CallSessionPolicy(
        phase: CallPhase.reconnecting,
        mediaEvidenceReady: true,
        reconnectAttempts: CallSessionPolicy.maxReconnectAttempts,
      );
      expect(exhausted.canReconnect, isFalse);
      expect(exhausted.reconnectDelayMs, -1);
      expect(exhausted.transitionLegal(CallPhase.connected), isFalse);
      expect(c.label(bangla: true), isNotEmpty);
    });
  });
}
