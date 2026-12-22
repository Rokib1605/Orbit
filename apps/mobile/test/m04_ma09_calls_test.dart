import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m03/components/design.dart';
import 'package:orbit/m04/calls.dart';
import 'package:orbit/m04/voice.dart';

void main() {
  setUpAll(() async {
    final flutterRoot = Platform.environment['FLUTTER_ROOT'];
    if (flutterRoot != null) {
      for (final (family, path) in [
        ('Roboto', 'bin/cache/artifacts/material_fonts/Roboto-Regular.ttf'),
        (
          'MaterialIcons',
          'bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf',
        ),
      ]) {
        final file = File('$flutterRoot/$path');
        if (file.existsSync()) {
          final loader = FontLoader(family)
            ..addFont(
              Future.value(ByteData.view(file.readAsBytesSync().buffer)),
            );
          await loader.load();
        }
      }
    }
  });

  var now = DateTime(2026, 12, 22, 10);
  CallController make({
    FakeCallSignallingTransport? signalling,
    FakeCallMediaTransport? media,
    FakeMicPermissionGateway? mic,
    FakeCameraPermissionGateway? camera,
    FakeAudioFocusGateway? focus,
    CallHistoryStore? history,
  }) => CallController(
    signalling: signalling ?? FakeCallSignallingTransport(),
    media: media ?? FakeCallMediaTransport(),
    micPermission: mic ?? FakeMicPermissionGateway(),
    cameraPermission: camera ?? FakeCameraPermissionGateway(),
    audioFocus: focus ?? FakeAudioFocusGateway(),
    history: history ?? CallHistoryStore(),
    now: () => now,
  );

  setUp(() => now = DateTime(2026, 12, 22, 10));

  group('state machine', () {
    test('outgoing ringing -> connected -> ended with history', () async {
      final history = CallHistoryStore();
      final c = make(history: history);
      await c.startOutgoing(peerId: 'nila', name: 'Nila');
      expect(c.phase, CallPhase.outgoingRinging);
      await c.remoteAccepted();
      expect(c.phase, CallPhase.connected);
      now = now.add(const Duration(seconds: 95));
      expect(c.durationLabel, '1:35');
      await c.endCall();
      expect(c.phase, CallPhase.ended);
      expect(c.endReason, CallEndReason.completed);
      expect(history.entries.single.duration, const Duration(seconds: 95));
      expect(history.entries.single.direction, CallDirection.outgoing);
    });

    test('outgoing ring timeout is no-answer', () async {
      final c = make();
      await c.startOutgoing(peerId: 'nila', name: 'Nila');
      now = now.add(const Duration(seconds: 46));
      await c.tick();
      expect(c.phase, CallPhase.ended);
      expect(c.endReason, CallEndReason.noAnswer);
      expect(c.statusLabel, 'No answer');
    });

    test('incoming ring timeout is missed + history', () async {
      final history = CallHistoryStore();
      final c = make(history: history);
      await c.receiveIncoming(id: 'a', callerName: 'Rahim');
      now = now.add(const Duration(seconds: 46));
      await c.tick();
      expect(c.endReason, CallEndReason.missed);
      expect(history.missedCount, 1);
    });

    test('duplicate invite deduped; busy declines second call', () async {
      final signalling = FakeCallSignallingTransport();
      final c = make(signalling: signalling);
      expect(await c.receiveIncoming(id: 'a', callerName: 'Rahim'), isTrue);
      expect(await c.receiveIncoming(id: 'a', callerName: 'Rahim'), isFalse);
      expect(await c.receiveIncoming(id: 'b', callerName: 'Karim'), isFalse);
      expect(signalling.ops, contains('decline:b'));
      expect(c.peerName, 'Rahim');
    });

    test('glare: outgoing wins, incoming declined', () async {
      final signalling = FakeCallSignallingTransport();
      final c = make(signalling: signalling);
      await c.startOutgoing(peerId: 'nila', name: 'Nila');
      expect(await c.receiveIncoming(id: 'x', callerName: 'Nila'), isFalse);
      expect(c.phase, CallPhase.outgoingRinging);
      expect(signalling.ops, contains('decline:x'));
    });

    test('decline, busy, cancel paths', () async {
      final a = make();
      await a.receiveIncoming(id: 'a', callerName: 'Rahim');
      await a.decline();
      expect(a.endReason, CallEndReason.declined);

      final b = make();
      await b.startOutgoing(peerId: 'n', name: 'Nila');
      await b.remoteBusy();
      expect(b.endReason, CallEndReason.busy);
      expect(b.statusLabel, contains('Busy'));

      final d = make();
      await d.startOutgoing(peerId: 'n', name: 'Nila');
      await d.cancel();
      expect(d.endReason, CallEndReason.cancelled);
    });
  });

  group('consent + permissions', () {
    test('camera never on without consent (outgoing video)', () async {
      final media = FakeCallMediaTransport();
      final c = make(media: media);
      await c.startOutgoing(
        peerId: 'n',
        name: 'Nila',
        video: true,
        cameraConsent: false,
      );
      expect(c.cameraOn, isFalse);
      expect(media.cameraEnabled, isFalse);
      expect(c.audioOnlyFallback, isTrue);
      expect(await c.enableCamera(consent: false), isFalse);
      expect(c.cameraOn, isFalse);
    });

    test(
      'consent + permission enables synthetic camera; switch works',
      () async {
        final media = FakeCallMediaTransport();
        final c = make(media: media);
        await c.startOutgoing(
          peerId: 'n',
          name: 'Nila',
          video: true,
          cameraConsent: true,
        );
        expect(c.cameraOn, isTrue);
        await c.switchCamera();
        expect(media.cameraSwitches, 1);
        await c.disableCamera();
        expect(c.cameraOn, isFalse);
      },
    );

    test('camera permission denied falls back audio-only', () async {
      final c = make(
        camera: FakeCameraPermissionGateway(
          onRequest: CameraPermissionState.denied,
        ),
      );
      await c.receiveIncoming(id: 'a', callerName: 'Nila', video: true);
      await c.answer(withVideo: true, cameraConsent: true);
      expect(c.phase, CallPhase.connected);
      expect(c.cameraOn, isFalse);
      expect(c.audioOnlyFallback, isTrue);
      expect(c.fallbackNote, contains('permission denied'));
    });

    test('answer video without consent answers audio-only', () async {
      final c = make();
      await c.receiveIncoming(id: 'a', callerName: 'Nila', video: true);
      await c.answer(withVideo: true, cameraConsent: false);
      expect(c.phase, CallPhase.connected);
      expect(c.cameraOn, isFalse);
      expect(c.audioOnlyFallback, isTrue);
    });

    test('mic denied: outgoing not placed, incoming not answered', () async {
      final denied = FakeMicPermissionGateway(
        current: MicPermissionState.denied,
        onRequest: MicPermissionState.denied,
      );
      final a = make(mic: denied);
      await a.startOutgoing(peerId: 'n', name: 'Nila');
      expect(a.phase, CallPhase.failed);
      expect(a.errorMessage, contains('Microphone permission denied'));

      final b = make(mic: denied);
      await b.receiveIncoming(id: 'x', callerName: 'Rahim');
      await b.answer();
      expect(b.phase, CallPhase.failed);
    });

    test('unavailable media transport fails honestly', () async {
      const media = UnavailableCallMediaTransport();
      expect(media.isSynthetic, isFalse);
      await expectLater(
        media.start(video: false),
        throwsA(isA<CallMediaUnavailable>()),
      );
    });
  });

  group('in-call controls', () {
    test('mute, route, hold, interruption', () async {
      final media = FakeCallMediaTransport();
      final c = make(media: media);
      await c.startOutgoing(peerId: 'n', name: 'Nila');
      await c.remoteAccepted();
      await c.setMuted(true);
      expect(media.muted, isTrue);
      expect(c.participants.first.muted, isTrue);
      c.setRoute(AudioRoute.speaker);
      expect(c.route, AudioRoute.speaker);
      // MA21: bluetooth only selectable when platform reports it.
      c.availableRoutes.add(AudioRoute.bluetooth);
      c.setRoute(AudioRoute.bluetooth);
      expect(c.route, AudioRoute.bluetooth);
      c.interruptionBegan();
      expect(c.onHold, isTrue);
      c.interruptionEnded();
      expect(c.onHold, isFalse);
      expect(c.addParticipantPrototype(), isFalse);
    });

    test('poor quality drops camera to audio-only', () async {
      final c = make();
      await c.startOutgoing(
        peerId: 'n',
        name: 'Nila',
        video: true,
        cameraConsent: true,
      );
      await c.remoteAccepted();
      expect(c.cameraOn, isTrue);
      await c.applyStats(const CallStats(packetLossPercent: 20));
      expect(c.quality, CallQuality.poor);
      expect(c.cameraOn, isFalse);
      expect(c.audioOnlyFallback, isTrue);
      expect(const CallStats().quality, CallQuality.excellent);
    });

    test('reconnect backoff then failure releases resources', () async {
      final media = FakeCallMediaTransport();
      final focus = FakeAudioFocusGateway();
      final c = make(media: media, focus: focus);
      await c.startOutgoing(peerId: 'n', name: 'Nila');
      await c.remoteAccepted();
      c.networkLost();
      expect(c.phase, CallPhase.reconnecting);
      for (var i = 0; i < 8; i++) {
        now = now.add(const Duration(seconds: 70));
        await c.tick();
      }
      expect(c.phase, CallPhase.failed);
      expect(c.resourcesReleased, isTrue);
      expect(media.isReleased, isTrue);
      expect(focus.hasFocus, isFalse);
    });

    test('network restored resumes connected', () async {
      final c = make();
      await c.startOutgoing(peerId: 'n', name: 'Nila');
      await c.remoteAccepted();
      c.networkLost();
      c.networkRestored();
      expect(c.phase, CallPhase.connected);
      expect(c.reconnectAttempts, 0);
    });

    test('dispose releases media and focus', () async {
      final media = FakeCallMediaTransport();
      final focus = FakeAudioFocusGateway();
      final c = make(media: media, focus: focus);
      await c.startOutgoing(peerId: 'n', name: 'Nila');
      await c.remoteAccepted();
      c.dispose();
      expect(c.resourcesReleased, isTrue);
      expect(focus.abandonCount, greaterThan(0));
    });
  });

  group('group + history', () {
    test('group roster capped, speaking, leave vs end-for-all', () async {
      final signalling = FakeCallSignallingTransport();
      final c = make(signalling: signalling);
      await c.startOutgoing(
        peerId: 'g',
        name: 'Friday Adda',
        group: true,
        roster: [
          for (var i = 0; i < 12; i++)
            CallParticipant(id: 'p$i', name: 'Person $i'),
        ],
      );
      expect(c.participants.length, CallController.maxGroupParticipants);
      await c.remoteAccepted();
      c.setSpeaking('p1', true);
      expect(c.participants[2].speaking, isTrue);
      c.updateRoster([CallParticipant(id: 'p1', name: 'Person 1')]);
      expect(c.participants.length, 2);
      await c.endCall(forAll: true);
      expect(signalling.ops.last, contains('forAll=true'));
    });

    test('history callback data + clear', () async {
      final history = CallHistoryStore();
      final c = make(history: history);
      await c.receiveIncoming(id: 'a', callerName: 'Fatima', video: true);
      await c.decline();
      expect(history.entries.single.video, isTrue);
      expect(history.entries.single.label, contains('Video'));
      history.clear();
      expect(history.entries, isEmpty);
    });
  });

  group('widgets', () {
    Future<void> pump(
      WidgetTester tester,
      Widget child, {
      Brightness brightness = Brightness.dark,
    }) async {
      tester.view.physicalSize = const Size(360, 720);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        MaterialApp(theme: orbitTheme(brightness), home: child),
      );
      await tester.pump();
    }

    testWidgets('incoming video: consent gates answer-video', (tester) async {
      final c = await syntheticIncomingCall();
      await pump(tester, IncomingCallExperience(controller: c));
      expect(find.text('Nila'), findsOneWidget);
      expect(find.textContaining('Signalling only'), findsWidgets);
      expect(find.text('Answer audio'), findsOneWidget);
      // Answer video disabled until consent checked.
      final videoButton = find.ancestor(
        of: find.byIcon(Icons.videocam_outlined),
        matching: find.byType(FilledButton),
      );
      expect(tester.widget<FilledButton>(videoButton).onPressed, isNull);
      await tester.tap(find.byType(Checkbox));
      await tester.pump();
      expect(tester.widget<FilledButton>(videoButton).onPressed, isNotNull);
      await tester.pumpWidget(const SizedBox());
    });

    testWidgets('in-call group dark + light, controls present', (tester) async {
      for (final brightness in [Brightness.dark, Brightness.light]) {
        final c = await syntheticGroupCall();
        await pump(
          tester,
          InCallExperience(controller: c),
          brightness: brightness,
        );
        expect(find.text('Friday Adda'), findsWidgets);
        expect(find.textContaining('No video feed'), findsOneWidget);
        expect(find.text('Camera off'), findsWidgets);
        expect(find.textContaining('Participants'), findsOneWidget);
        expect(find.text('Speaking'), findsOneWidget);
        expect(find.text('Leave call'), findsOneWidget);
        expect(find.text('End for all'), findsOneWidget);
        await tester.pumpWidget(const SizedBox());
      }
    });

    testWidgets('history screen lists + clears', (tester) async {
      final store = CallHistoryStore()
        ..add(
          CallHistoryEntry(
            id: '1',
            peerName: 'Rahim',
            direction: CallDirection.incoming,
            video: false,
            reason: CallEndReason.missed,
            duration: Duration.zero,
            at: now,
          ),
        );
      await pump(tester, CallHistoryScreen(store: store));
      expect(find.text('Rahim'), findsOneWidget);
      expect(find.byIcon(Icons.call_missed_outlined), findsOneWidget);
      await tester.tap(find.byTooltip('Clear history'));
      await tester.pump();
      expect(find.textContaining('No calls yet'), findsOneWidget);
    });
  });

  // Screenshot tests: run with --update-goldens to capture, then
  // copy PNGs to the goal files dir. Skipped when goldens absent.
  for (final (name, builder) in <(String, Future<Widget> Function())>[
    (
      'incoming',
      () async =>
          IncomingCallExperience(controller: await syntheticIncomingCall()),
    ),
    (
      'incall',
      () async {
        final c = CallController();
        await c.startOutgoing(peerId: 'nila', name: 'Nila', video: true);
        await c.remoteAccepted();
        return InCallExperience(controller: c);
      },
    ),
    (
      'group',
      () async => InCallExperience(controller: await syntheticGroupCall()),
    ),
  ]) {
    testWidgets(
      'screenshot ma09 $name',
      (tester) async {
        tester.view.physicalSize = const Size(360, 720);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        await tester.pumpWidget(
          MaterialApp(
            theme: orbitTheme(Brightness.dark),
            home: await builder(),
          ),
        );
        await tester.pump();
        await expectLater(
          find.byType(MaterialApp),
          matchesGoldenFile('goldens/m04_ma09_$name.png'),
        );
      },
      skip: !File('test/goldens/m04_ma09_incoming.png').existsSync(),
    );
  }
}
