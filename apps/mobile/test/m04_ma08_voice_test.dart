import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m03/components/design.dart';
import 'package:orbit/m04/attachments.dart';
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

  VoiceRecorderController controller({
    FakeMicPermissionGateway? permission,
    InMemoryTempFileStore? temp,
    FakeStorageSpaceCheck? storage,
  }) => VoiceRecorderController(
    permission: permission ?? FakeMicPermissionGateway(),
    tempFiles: temp ?? InMemoryTempFileStore(),
    storage: storage ?? FakeStorageSpaceCheck(),
  );

  group('waveform + format', () {
    test('downsample peaks, clamps, empty flat', () {
      expect(downsampleAmplitudes([0.1, 0.9, 0.2, 0.4], 2), [0.9, 0.4]);
      expect(downsampleAmplitudes([], 3), [0.05, 0.05, 0.05]);
      expect(downsampleAmplitudes([2, -1], 2), [1, 0.05]);
      expect(downsampleAmplitudes([0.5], 0), isEmpty);
    });

    test('synthetic waveform deterministic + bounded', () {
      final a = syntheticWaveform(seed: 42);
      expect(a, syntheticWaveform(seed: 42));
      expect(a, isNot(syntheticWaveform(seed: 43)));
      expect(a.every((v) => v >= 0.05 && v <= 1), isTrue);
    });

    test('format size estimate + duration label', () {
      expect(
        VoiceFormat.opusOgg.estimatedBytes(const Duration(seconds: 60)),
        240000,
      );
      expect(formatVoiceDuration(const Duration(seconds: 75)), '1:15');
      expect(formatVoiceDuration(Duration.zero), '0:00');
    });

    test('voice manifest validation', () {
      final clip = VoiceClip(
        id: 'v1',
        duration: const Duration(seconds: 12),
        waveform: syntheticWaveform(seed: 1),
        sizeBytes: 49152,
      );
      expect(clip.manifest.isValid, isTrue);
      expect(clip.manifest.kind, AttachmentKind.voice);
      const bad = AttachmentManifest(
        kind: AttachmentKind.voice,
        name: 'x.ogg',
        mimeType: 'audio/ogg',
        sizeBytes: 100,
      );
      expect(bad.validate(), contains('Voice note needs a duration'));
      expect(FakeAttachmentPicker.sample(AttachmentKind.voice).isValid, isTrue);
    });
  });

  group('recorder state machine', () {
    test('hold record -> preview clip with synthetic label', () async {
      final c = controller();
      expect(await c.requestAndStart(), isTrue);
      expect(c.state, VoiceRecorderState.recording);
      await c.tick(const Duration(seconds: 3));
      expect(await c.stopToPreview(), isTrue);
      expect(c.state, VoiceRecorderState.preview);
      expect(c.clip!.duration, const Duration(seconds: 3));
      expect(c.clip!.synthetic, isTrue);
      expect(c.label, syntheticVoiceLabel);
      expect(c.clip!.waveform.length, 36);
    });

    test('too short discarded + temp cleaned', () async {
      final temp = InMemoryTempFileStore();
      final c = controller(temp: temp);
      await c.requestAndStart();
      await c.tick(const Duration(milliseconds: 400));
      expect(temp.refs, isNotEmpty);
      expect(await c.stopToPreview(), isFalse);
      expect(c.state, VoiceRecorderState.idle);
      expect(c.notice, contains('Too short'));
      expect(temp.refs, isEmpty);
    });

    test('lock, pause does not accumulate, resume', () async {
      final c = controller();
      await c.requestAndStart();
      await c.tick(const Duration(seconds: 2));
      await c.lock();
      expect(c.state, VoiceRecorderState.locked);
      await c.pause();
      await c.tick(const Duration(seconds: 10));
      expect(c.elapsed, const Duration(seconds: 2));
      await c.resume();
      await c.tick(const Duration(seconds: 1));
      expect(c.elapsed, const Duration(seconds: 3));
      expect(await c.stopToPreview(), isTrue);
    });

    test('cancel deletes temp + clip', () async {
      final temp = InMemoryTempFileStore();
      final c = controller(temp: temp);
      await c.requestAndStart(locked: true);
      await c.tick(const Duration(seconds: 5));
      await c.cancel();
      expect(c.state, VoiceRecorderState.idle);
      expect(c.clip, isNull);
      expect(temp.refs, isEmpty);
    });

    test('max duration auto-preview + near-max warning', () async {
      final c = controller();
      await c.requestAndStart(locked: true);
      await c.tick(const Duration(minutes: 4, seconds: 45));
      expect(c.nearMax, isTrue);
      await c.tick(const Duration(seconds: 30));
      expect(c.state, VoiceRecorderState.preview);
      expect(c.elapsed, VoiceRecorderController.maxDuration);
      expect(c.notice, contains('Maximum'));
    });

    test('gesture thresholds: cancel wins, lock, none', () {
      expect(
        voiceGestureDecision(const Offset(-80, -80)),
        VoiceGestureDecision.cancel,
      );
      expect(
        voiceGestureDecision(const Offset(-10, -70)),
        VoiceGestureDecision.lock,
      );
      expect(
        voiceGestureDecision(const Offset(-30, -20)),
        VoiceGestureDecision.none,
      );
    });
  });

  group('permissions, storage, interruption', () {
    test('denied + permanently denied never record', () async {
      final denied = controller(
        permission: FakeMicPermissionGateway(
          onRequest: MicPermissionState.denied,
        ),
      );
      expect(await denied.requestAndStart(), isFalse);
      expect(denied.state, VoiceRecorderState.idle);
      expect(denied.notice, contains('only while you record'));

      final permanent = controller(
        permission: FakeMicPermissionGateway(
          onRequest: MicPermissionState.permanentlyDenied,
        ),
      );
      expect(await permanent.requestAndStart(), isFalse);
      expect(permanent.notice, contains('system Settings'));
    });

    test('platform recorder/permission fail honestly', () async {
      expect(
        const PlatformChannelVoiceRecorder().start(),
        throwsA(isA<AttachmentUnavailable>()),
      );
      expect(
        const PlatformChannelMicPermissionGateway().request(),
        throwsA(isA<AttachmentUnavailable>()),
      );
      expect(const PlatformChannelVoiceRecorder().isSynthetic, isFalse);
    });

    test('low storage blocks recording', () async {
      final c = controller(storage: FakeStorageSpaceCheck(free: 1024));
      expect(await c.requestAndStart(), isFalse);
      expect(c.state, VoiceRecorderState.failed);
      expect(c.notice, contains('free storage'));
    });

    test('interruption recovers usable clip, discards short', () async {
      final temp = InMemoryTempFileStore();
      final c = controller(temp: temp);
      await c.requestAndStart(locked: true);
      await c.tick(const Duration(seconds: 8));
      await c.interrupt('incoming call');
      expect(c.state, VoiceRecorderState.preview);
      expect(c.recoveredFromInterruption, isTrue);
      expect(c.notice, contains('Recovered 0:08'));

      final short = controller(temp: temp);
      await short.requestAndStart(locked: true);
      await short.tick(const Duration(milliseconds: 300));
      await short.interrupt('backgrounded');
      expect(short.state, VoiceRecorderState.idle);
      expect(short.notice, contains('Discarded'));
    });

    test('wipe deletes temp files (logout/revocation)', () async {
      final temp = InMemoryTempFileStore();
      final c = controller(temp: temp);
      await c.requestAndStart(locked: true);
      await c.tick(const Duration(seconds: 4));
      await c.stopToPreview();
      expect(temp.refs, isNotEmpty);
      await c.wipe();
      expect(temp.refs, isEmpty);
      expect(c.clip, isNull);
      expect(c.state, VoiceRecorderState.idle);
    });
  });

  group('playback', () {
    test('single playback, pause, seek, speed, played', () {
      final p = VoicePlayerController();
      p.play('a', const Duration(seconds: 10));
      p.tick(const Duration(seconds: 3));
      expect(p.position, const Duration(seconds: 3));
      // Starting another clip stops the first.
      p.play('b', const Duration(seconds: 20));
      expect(p.activeId, 'b');
      expect(p.position, Duration.zero);
      p.pause();
      p.tick(const Duration(seconds: 5));
      expect(p.position, Duration.zero);
      p.seekFraction(0.5);
      expect(p.position, const Duration(seconds: 10));
      expect(p.cycleSpeed(), 1.5);
      p.play('b', const Duration(seconds: 20));
      p.tick(const Duration(seconds: 4)); // 6s at 1.5x
      expect(p.position, const Duration(seconds: 16));
      p.tick(const Duration(seconds: 10));
      expect(p.playing, isFalse);
      expect(p.isPlayed('b'), isTrue);
      expect(p.isPlayed('a'), isFalse);
      expect(p.cycleSpeed(), 2);
      expect(p.cycleSpeed(), 1);
    });

    test('route toggle labelled synthetic playback', () {
      final p = VoicePlayerController();
      expect(p.route, VoiceAudioRoute.speaker);
      expect(p.toggleRoute(), VoiceAudioRoute.earpiece);
      expect(p.label, syntheticPlaybackLabel);
    });
  });

  group('queue integration', () {
    test('enqueue voice dedupes, retries, synthetic label', () async {
      final queue = AttachmentQueue(accountId: 'test');
      final clip = VoiceClip(
        id: 'v9',
        duration: const Duration(seconds: 12),
        waveform: syntheticWaveform(seed: 9),
        sizeBytes: 49152,
      );
      final first = enqueueVoiceNote(queue, room: 'r1', clip: clip);
      final again = enqueueVoiceNote(queue, room: 'r1', clip: clip);
      expect(identical(first, again), isTrue);
      expect(first.manifest.kind, AttachmentKind.voice);
      queue.transport.failNext = true;
      await queue.processNext('r1');
      expect(first.state, TransferState.failed);
      queue.retry(first.clientId);
      await queue.drain('r1');
      expect(first.state, TransferState.completed);
      expect(first.stateLabel, contains('not uploaded'));
    });

    test('incoming download temp cleanup on wipe', () async {
      final temp = InMemoryTempFileStore();
      final queue = AttachmentQueue(accountId: 'test', tempFiles: temp);
      final dl = enqueueVoiceDownload(
        queue,
        room: 'r1',
        clientId: 'in-1',
        duration: const Duration(seconds: 9),
      );
      await queue.drain('r1');
      expect(dl.state, TransferState.completed);
      expect(dl.tempRef, isNotNull);
      expect(temp.refs, isNotEmpty);
      await queue.wipe();
      expect(temp.refs, isEmpty);
    });
  });

  group('widgets', () {
    Future<void> pump360(
      WidgetTester tester,
      Widget home, {
      Brightness brightness = Brightness.dark,
    }) async {
      tester.view.physicalSize = const Size(360, 720);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        MaterialApp(theme: orbitTheme(brightness), home: home),
      );
      await tester.pump();
    }

    testWidgets('voice bubble play/pause, speed, played, labels', (
      tester,
    ) async {
      final player = VoicePlayerController();
      final clip = VoiceClip(
        id: 'w1',
        duration: const Duration(seconds: 12),
        waveform: syntheticWaveform(seed: 3),
        sizeBytes: 49152,
      );
      await pump360(
        tester,
        Scaffold(
          body: VoiceBubble(clip: clip, player: player, senderName: 'Rahim'),
        ),
      );
      expect(find.text('0:12'), findsOneWidget);
      expect(find.text('Synthetic playback only'), findsOneWidget);
      await tester.tap(find.byTooltip('Play voice note'));
      await tester.pump();
      expect(player.playing, isTrue);
      expect(find.byTooltip('Pause voice note'), findsOneWidget);
      await tester.tap(find.text('1×'));
      await tester.pump();
      expect(find.text('1.5×'), findsOneWidget);
    });

    testWidgets('tap-to-record panel: record, preview, send synthetic', (
      tester,
    ) async {
      final c = controller();
      final queue = AttachmentQueue(accountId: 'test');
      var done = false;
      await pump360(
        tester,
        Scaffold(
          body: VoiceNotePanel(
            room: 'r1',
            controller: c,
            player: VoicePlayerController(),
            queue: queue,
            onDone: () => done = true,
          ),
        ),
      );
      expect(find.textContaining('no microphone recording'), findsOneWidget);
      await tester.tap(find.text('Record (synthetic)'));
      await tester.pump();
      expect(c.state, VoiceRecorderState.locked);
      expect(find.textContaining('Locked'), findsOneWidget);
      await c.tick(const Duration(seconds: 4));
      await tester.pump();
      await tester.tap(find.text('Preview'));
      await tester.pump();
      expect(c.state, VoiceRecorderState.preview);
      expect(find.text('Preview voice note'), findsOneWidget);
      await tester.enterText(find.byType(TextField), 'Shuno');
      await tester.tap(find.text('Send (synthetic)'));
      await tester.pump();
      expect(done, isTrue);
      expect(queue.forRoom('r1').single.caption, 'Shuno');
      expect(queue.forRoom('r1').single.manifest.kind, AttachmentKind.voice);
    });

    testWidgets('permission denied panel copy, no recording', (tester) async {
      final c = controller(
        permission: FakeMicPermissionGateway(
          onRequest: MicPermissionState.permanentlyDenied,
        ),
      );
      await pump360(
        tester,
        Scaffold(
          body: VoiceNotePanel(
            room: 'r1',
            controller: c,
            player: VoicePlayerController(),
            queue: AttachmentQueue(accountId: 'test'),
          ),
        ),
      );
      await tester.tap(find.text('Record (synthetic)'));
      await tester.pump();
      expect(find.textContaining('system Settings'), findsOneWidget);
      expect(c.state, VoiceRecorderState.idle);
    });

    testWidgets('composer mic tap opens sheet; light theme bubble', (
      tester,
    ) async {
      final player = VoicePlayerController();
      final clip = VoiceClip(
        id: 'w2',
        duration: const Duration(seconds: 7),
        waveform: syntheticWaveform(seed: 5),
        sizeBytes: 28672,
      );
      await pump360(
        tester,
        Scaffold(
          body: Column(
            children: [
              VoiceBubble(clip: clip, player: player, outgoing: true),
              VoiceComposerButton(
                room: 'r1',
                controller: controller(),
                player: player,
                queue: AttachmentQueue(accountId: 'test'),
              ),
            ],
          ),
        ),
        brightness: Brightness.light,
      );
      expect(find.text('0:07'), findsOneWidget);
      await tester.tap(find.byIcon(Icons.mic));
      await tester.pumpAndSettle();
      expect(find.text('Record (synthetic)'), findsOneWidget);
    });
  });

  for (final name in ['recording', 'bubble']) {
    testWidgets(
      'screenshot ma08 $name',
      (tester) async {
        tester.view.physicalSize = const Size(360, 720);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        final c = controller();
        await c.requestAndStart(locked: true);
        await c.tick(const Duration(seconds: 14));
        final player = VoicePlayerController()
          ..play('shot-1', const Duration(seconds: 24))
          ..tick(const Duration(seconds: 9));
        final clip = VoiceClip(
          id: 'shot-1',
          duration: const Duration(seconds: 24),
          waveform: syntheticWaveform(seed: 11),
          sizeBytes: 98304,
        );
        await tester.pumpWidget(
          MaterialApp(
            theme: orbitTheme(Brightness.dark),
            home: Scaffold(
              appBar: AppBar(title: const Text('Friday Adda')),
              body: Padding(
                padding: const EdgeInsets.all(16),
                child: name == 'recording'
                    ? Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Text(
                            'Voice note',
                            style: TextStyle(
                              fontSize: 18,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                          const SizedBox(height: 12),
                          VoiceRecordingBar(controller: c, onSend: () {}),
                          const SizedBox(height: 16),
                          const Text(
                            'Hold the microphone to record. Slide left '
                            'to cancel, slide up to lock. Tap for the '
                            'accessible tap-to-record controls.',
                          ),
                        ],
                      )
                    : Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          VoiceBubble(
                            clip: clip,
                            player: player,
                            senderName: 'Rahim',
                          ),
                          VoiceBubble(
                            clip: VoiceClip(
                              id: 'shot-2',
                              duration: const Duration(seconds: 8),
                              waveform: syntheticWaveform(seed: 23),
                              sizeBytes: 32768,
                            ),
                            player: player,
                            outgoing: true,
                          ),
                        ],
                      ),
              ),
            ),
          ),
        );
        await tester.pump();
        await expectLater(
          find.byType(MaterialApp),
          matchesGoldenFile('goldens/m04_ma08_$name.png'),
        );
      },
      skip: !File('test/goldens/m04_ma08_recording.png').existsSync(),
    );
  }
}
