// Standalone Dart contract check. No Flutter engine or device required.
import 'dart:io';

import 'package:orbit/core/production_p09.dart';
import 'package:orbit/core/production_p13.dart';

void check(bool ok, String label) {
  if (!ok) throw StateError(label);
}

void main() {
  const state = '0123456789abcdef0123';
  const link = 'https://adda.example/auth/callback';
  const query = 'code=abc&state=$state';
  bool accepted(String raw) => validateOidcCallback(
    raw,
    expectedHost: 'adda.example',
    expectedPath: '/auth/callback',
    expectedState: state,
  ).isEmpty;
  check(accepted('$link?$query'), 'valid callback rejected');
  for (final raw in [
    '$link?$query&code=xyz',
    '$link?$query&%73tate=$state',
    '$link?$query#other',
    '$link?code=%00&state=$state',
    '$link?code=%ZZ&state=$state',
    '$link?code=%FF&state=$state',
    'https://user@adda.example/auth/callback?$query',
    'https://adda.example:8443/auth/callback?$query',
    'https://adda.example/other/../auth/callback?$query',
  ]) {
    check(!accepted(raw), 'ambiguous callback accepted');
  }

  const queued = OutboxEntry(
    clientId: 'client-001',
    roomId: 'room-a',
    createdAtMs: 10,
  );
  const ack = OutboxEntry(
    clientId: 'client-001',
    roomId: 'room-a',
    createdAtMs: 11,
    state: OutboxState.acked,
  );
  const pending = OutboxEntry(
    clientId: 'client-002',
    roomId: 'room-a',
    createdAtMs: 12,
  );
  for (final records in [
    [queued, pending, ack],
    [ack, queued, pending],
  ]) {
    final result = normalizeOutbox(records, cap: 1);
    check(result.single == pending, 'acknowledged send resurrected');
  }
  check(normalizeOutbox([pending], cap: -1).isEmpty, 'invalid cap');

  const partial = AttachmentTransfer(
    sizeBytes: 20,
    offsetBytes: 19,
    state: TransferState.verifying,
  );
  check(!partial.wellFormed, 'partial verification restored');
  check(
    partial.advance(TransferState.done, digestOk: true) == null,
    'partial transfer completed',
  );
  const start = AttachmentTransfer(sizeBytes: 20);
  check(
    start.advance(TransferState.transferring, digestOk: true) == null,
    'premature digest accepted',
  );
  final verifying = start
      .advance(TransferState.transferring)!
      .advance(TransferState.verifying, newOffsetBytes: 20)!;
  final failed = verifying.advance(TransferState.failed, digestOk: false)!;
  check(failed.canResume && failed.offsetBytes == 0, 'bad bytes reused');
  final done = failed
      .advance(TransferState.transferring)!
      .advance(TransferState.verifying, newOffsetBytes: 20)!
      .advance(TransferState.done, digestOk: true)!;
  check(done.digestVerified && done.wellFormed, 'valid retry rejected');
  stdout.writeln('recovery contracts passed');
}
