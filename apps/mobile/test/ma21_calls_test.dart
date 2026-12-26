import 'dart:convert';

import 'package:orbit/m04/calls.dart';
import 'package:orbit/core/network.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('MA21 MB19 signal contract', () {
    test('payload encode/decode round-trip and 16KiB cap', () {
      final payload = utf8.encode('v=0 synthetic sdp');
      final encoded = encodeCallSignalPayload(payload);
      expect(decodeCallSignalPayload(encoded), payload);
      expect(decodeCallSignalPayload('not base64!!'), isNull);
      expect(decodeCallSignalPayload(''), isNull);
      expect(
        () => encodeCallSignalPayload(List.filled(16 * 1024 + 1, 1)),
        throwsA(isA<CallSignallingUnavailable>()),
      );
      expect(
        decodeCallSignalPayload(
          base64Url.encode(List.filled(16 * 1024 + 1, 1)),
        ),
        isNull,
      );
    });

    test('repository exact payloads, poll dedupe/sort/cursor', () async {
      final calls = <(String, Map<String, dynamic>)>[];
      final gateway = AddaRpcGateway((op, data) async {
        calls.add((op, data));
        if (op == 'call_signal_poll') {
          return {
            'signals': [
              {
                'seq': 3,
                'kind': 'ice',
                'payload': encodeCallSignalPayload([3]),
              },
              {
                'seq': 2,
                'kind': 'answer',
                'payload': encodeCallSignalPayload([2]),
              },
              {
                'seq': 2,
                'kind': 'answer',
                'payload': encodeCallSignalPayload([2]),
              },
              {
                'seq': 1,
                'kind': 'offer',
                'payload': encodeCallSignalPayload([1]),
              },
            ],
          };
        }
        return {'ok': true};
      });
      final repo = BackendCallSignallingRepository(gateway);
      await repo.sendSignal('c1', CallSignalKind.offer, [9, 9]);
      expect(calls.last.$1, 'call_signal');
      expect(calls.last.$2.keys.toSet(), {'id', 'kind', 'payload'});
      expect(calls.last.$2['kind'], 'offer');
      final signals = await repo.pollSignals('c1', after: 1);
      expect(signals.map((s) => s.seq), [2, 3]);
      expect(calls.last.$2, {'id': 'c1', 'after': 1});
      await repo.reconnect('c1');
      expect(calls.last.$1, 'call_reconnect');
      expect(calls.last.$2, {'id': 'c1'});
    });

    test('malformed poll fails closed', () async {
      final repo = BackendCallSignallingRepository(
        AddaRpcGateway(
          (op, data) async => {
            'signals': [
              {'seq': 1, 'kind': 'bogus', 'payload': 'AQ'},
            ],
          },
        ),
      );
      expect(
        () => repo.pollSignals('c1'),
        throwsA(isA<CallSignallingUnavailable>()),
      );
    });
  });

  group('MA21 controller signalling rules', () {
    BackendCallSignallingRepository repo(List<String> ops) =>
        BackendCallSignallingRepository(
          AddaRpcGateway((op, data) async {
            ops.add(op);
            if (op == 'call_signal_poll') {
              return {
                'signals': [
                  {
                    'seq': 1,
                    'kind': 'answer',
                    'payload': encodeCallSignalPayload([1]),
                  },
                  {
                    'seq': 3,
                    'kind': 'ice',
                    'payload': encodeCallSignalPayload([3]),
                  },
                ],
              };
            }
            return {'ok': true};
          }),
        );

    test('offer only caller, answer only callee, phase gated', () async {
      final ops = <String>[];
      final caller = CallController(signalRepository: repo(ops));
      await caller.startOutgoing(peerId: 'p', name: 'Peer');
      // Still ringing: MB19 allows signals only once accepted+.
      expect(await caller.sendSignal(CallSignalKind.offer, [1]), isFalse);
      await caller.remoteAccepted();
      expect(await caller.sendSignal(CallSignalKind.offer, [1]), isTrue);
      expect(await caller.sendSignal(CallSignalKind.answer, [1]), isFalse);
      expect(await caller.sendSignal(CallSignalKind.ice, [1]), isTrue);
      final polled = await caller.pollSignals();
      expect(polled.map((s) => s.seq), [1, 3]);
      // MA36: cursor advances through the last returned signal
      // (gap at 2 = seq not addressed to this device; waiting
      // for contiguity would stall polling forever).
      expect(caller.signalCursor, 3);

      final callee = CallController(signalRepository: repo(ops));
      await callee.receiveIncoming(id: 'c9', callerName: 'Peer');
      await callee.answer();
      expect(await callee.sendSignal(CallSignalKind.offer, [1]), isFalse);
      expect(await callee.sendSignal(CallSignalKind.answer, [1]), isTrue);
    });

    test(
      'poll over published max 50 is rejected, cursor kept (MA44)',
      () async {
        var oversized = true;
        final c = CallController(
          signalRepository: BackendCallSignallingRepository(
            AddaRpcGateway((op, data) async {
              final after = (data['after'] as int?) ?? 0;
              // First response violates the published max-50 page;
              // afterwards the server pages compliantly.
              final end = oversized ? 60 : (after + 50).clamp(0, 60);
              return {
                'signals': [
                  for (var seq = after + 1; seq <= end; seq++)
                    {
                      'seq': seq,
                      'kind': 'ice',
                      'payload': encodeCallSignalPayload([seq]),
                    },
                ],
              };
            }),
          ),
        );
        await c.startOutgoing(peerId: 'p', name: 'Peer');
        await c.remoteAccepted();
        // MA44: rejected whole, not truncated; cursor does not
        // advance past signals that were never processed.
        await expectLater(
          c.pollSignals(),
          throwsA(isA<CallSignallingUnavailable>()),
        );
        expect(c.signalCursor, 0);
        oversized = false;
        final first = await c.pollSignals();
        expect(first.length, 50);
        expect(c.signalCursor, 50);
        final rest = await c.pollSignals();
        expect(rest.map((s) => s.seq), [for (var i = 51; i <= 60; i++) i]);
        expect(c.signalCursor, 60);
      },
    );

    test('reconnect requires server confirmation', () async {
      var fail = true;
      final c = CallController(
        signalRepository: BackendCallSignallingRepository(
          AddaRpcGateway((op, data) async {
            if (fail) throw StateError('down');
            return {'ok': true};
          }),
        ),
      );
      await c.startOutgoing(peerId: 'p', name: 'Peer');
      await c.remoteAccepted();
      c.networkLost();
      await c.networkRestored();
      expect(c.phase, CallPhase.reconnecting);
      expect(c.signalNote, contains('not confirmed'));
      fail = false;
      await c.networkRestored();
      expect(c.phase, CallPhase.connected);
    });
  });

  group('MA21 honesty fixes', () {
    test('unavailable media never shows connected', () async {
      final signalling = FakeCallSignallingTransport();
      final c = CallController(
        signalling: signalling,
        media: const UnavailableCallMediaTransport(),
      );
      await c.receiveIncoming(id: 'c1', callerName: 'Nila', video: true);
      await c.answer(withVideo: true, cameraConsent: true);
      expect(c.phase, CallPhase.failed);
      expect(c.cameraOn, isFalse);
      expect(c.errorMessage, contains('no audio/video can flow'));
      expect(signalling.ops, contains('end:c1:forAll=false'));
      expect(c.history.entries.single.reason, CallEndReason.failed);
    });

    test('signalling invite failure is honest, no ringing forever', () async {
      final c = CallController(signalling: _FailingSignalling());
      await c.startOutgoing(peerId: 'p', name: 'Peer');
      expect(c.phase, CallPhase.failed);
      expect(c.errorMessage, contains('not placed'));
    });

    test('camera stays off without consent on outgoing video', () async {
      final c = CallController();
      await c.startOutgoing(peerId: 'p', name: 'Peer', video: true);
      expect(c.cameraOn, isFalse);
      expect(c.fallbackNote, contains('Camera stays off'));
    });

    test('route cycling never fakes bluetooth/wired', () async {
      final c = CallController();
      await c.startOutgoing(peerId: 'p', name: 'Peer');
      c.cycleRoute();
      expect(c.route, AudioRoute.speaker);
      c.cycleRoute();
      expect(c.route, AudioRoute.earpiece);
      c.setRoute(AudioRoute.bluetooth);
      expect(c.route, AudioRoute.earpiece);
    });

    test('PiP honest when unsupported, works when supported', () async {
      final c = CallController();
      await c.startOutgoing(peerId: 'p', name: 'Peer');
      expect(await c.minimise(), isFalse);
      expect(c.minimised, isFalse);
      final c2 = CallController(pip: FakePipGateway(supported: true));
      await c2.startOutgoing(peerId: 'p', name: 'Peer');
      expect(await c2.minimise(), isTrue);
      expect(c2.minimised, isTrue);
    });

    test('history bounded and account-isolated', () {
      final store = CallHistoryStore()..setAccount('a');
      for (var i = 0; i < 105; i++) {
        store.add(
          CallHistoryEntry(
            id: '$i',
            peerName: 'P$i',
            direction: CallDirection.incoming,
            video: false,
            reason: CallEndReason.missed,
            duration: Duration.zero,
            at: DateTime(2026),
          ),
        );
      }
      expect(store.entries.length, CallHistoryStore.maxEntries);
      expect(store.entries.first.id, '104');
      store.setAccount('b');
      expect(store.entries, isEmpty);
    });

    testWidgets('in-call UI: minimise + signalling-only labels', (
      tester,
    ) async {
      final c = CallController();
      await c.startOutgoing(peerId: 'p', name: 'Nila', video: true);
      await c.remoteAccepted();
      await tester.pumpWidget(
        MaterialApp(home: InCallExperience(controller: c)),
      );
      await tester.pump();
      expect(find.text('Minimise'), findsOneWidget);
      expect(find.textContaining('no audio/video media'), findsOneWidget);
      expect(find.textContaining('Camera off'), findsWidgets);
      await tester.ensureVisible(find.text('Minimise'));
      await tester.tap(find.byIcon(Icons.picture_in_picture_alt_outlined));
      await tester.pump();
      await tester.pump();
      expect(
        find.textContaining('Picture-in-picture is not available'),
        findsOneWidget,
      );
      await tester.pumpWidget(const SizedBox());
      await tester.pump(const Duration(seconds: 5));
    });
  });
}

class _FailingSignalling extends FakeCallSignallingTransport {
  @override
  Future<void> invite(
    String callId,
    String peerId, {
    required bool video,
  }) async => throw StateError('unreachable');
}
