import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m03/components/design.dart';
import 'package:orbit/m04/phase3.dart';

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

  group('flags', () {
    test('all Phase-3 flags default off', () {
      const flags = Phase3Flags();
      expect(flags.anyEnabled, isFalse);
      expect(flags.enabledCount, 0);
      for (final f in Phase3Feature.values) {
        expect(flags.isEnabled(f), isFalse, reason: f.title);
      }
      expect(const Phase3Flags.allEnabled().enabledCount, 10);
    });

    testWidgets('hub gated off by default, lists prototypes when on', (
      tester,
    ) async {
      await tester.pumpWidget(const MaterialApp(home: Phase3HubScreen()));
      expect(find.textContaining('feature-flagged off'), findsOneWidget);
      expect(find.text('Double Lock'), findsNothing);

      await tester.pumpWidget(
        const MaterialApp(
          home: Phase3HubScreen(flags: Phase3Flags.allEnabled()),
        ),
      );
      expect(find.text('Double Lock'), findsOneWidget);
      expect(find.textContaining('Prototype ·'), findsWidgets);
    });
  });

  group('prototype logic', () {
    test('double lock: lockout after wrong attempts, biometric required', () {
      final c = DoubleLockController();
      final now = DateTime(2026, 12, 22);
      c.setPin('1234', partnerOptedIn: true);
      expect(c.locked, isTrue);
      // PIN alone (no biometric step) never unlocks.
      expect(c.unlock('1234', now), isFalse);
      expect(c.unlock('1234', now, biometricPassed: true), isTrue);
      c.lock();
      for (var i = 0; i < 3; i++) {
        expect(c.unlock('9999', now, biometricPassed: true), isFalse);
      }
      expect(c.isLockedOut(now), isTrue);
      expect(
        c.unlock('1234', now, biometricPassed: true),
        isFalse,
        reason: 'correct PIN refused during lockout',
      );
      expect(
        c.unlock(
          '1234',
          now.add(const Duration(minutes: 6)),
          biometricPassed: true,
        ),
        isTrue,
      );
      expect(DoubleLockController.honestyCopy, contains('not encryption'));
    });

    test('parallel chat lanes, unread, merge-back', () {
      final c = ParallelChatController();
      final lane = c.addLane('Trip');
      c.post(lane.id, 'Train?', mine: false);
      c.post(lane.id, 'Bus?', mine: false);
      expect(lane.unread, 2);
      c.switchLane(lane.id);
      expect(lane.unread, 0);
      final merged = c.mergeBack(lane.id);
      expect(merged, ['Train?', 'Bus?']);
      expect(c.lanes.length, 1);
      expect(c.active.messages, contains('Train?'));
    });

    test('ghost message expiry tombstone + countdown', () {
      final sent = DateTime(2026, 12, 22, 10);
      final m = GhostMessage(
        'secret plan',
        sentAt: sent,
        ttl: const Duration(hours: 1),
      );
      expect(m.displayText(sent), 'secret plan');
      expect(m.countdownLabel(sent), '1h left');
      final later = sent.add(const Duration(hours: 2));
      expect(m.isExpired(later), isTrue);
      expect(m.displayText(later), 'Ghost message expired');
      expect(GhostMessage.honestyCopy, contains('not prevented'));
    });

    test('vault removal needs both consents', () {
      final v = FriendshipVault(me: 'You', friend: 'Nila');
      final item = v.add('Trip note', 'note');
      expect(v.consentRemoval(item.id, 'You'), isFalse);
      expect(v.items.length, 1);
      expect(v.consentRemoval(item.id, 'Nila'), isTrue);
      expect(v.items, isEmpty);
    });

    test('memory engine opt-in gate, rule-based only', () {
      final e = MemoryEngine([
        MemoryMoment('First adda', DateTime(2024, 12, 22)),
        MemoryMoment('River trip', DateTime(2025, 6, 1)),
      ]);
      expect(e.onThisDay(DateTime(2026, 12, 22)), isEmpty);
      e.optedIn = true;
      expect(e.onThisDay(DateTime(2026, 12, 22)).single.title, 'First adda');
      expect(MemoryEngine.honestyCopy, contains('no AI'));
    });

    test('sound table host-only controls', () {
      final t = SoundTable(hostId: 'You');
      t.add('A');
      t.add('B');
      expect(t.setPlaying('Nila', true), isFalse);
      expect(t.skip('Nila'), isFalse);
      expect(t.setPlaying('You', true), isTrue);
      expect(t.skip('You'), isTrue);
      expect(t.nowPlaying, 'B');
      expect(SoundTable.honestyCopy, contains('no real audio'));
    });

    test('watch room sync state host-only', () {
      final r = WatchRoom(hostId: 'You');
      expect(r.setPlaying('Nila', true), isFalse);
      expect(
        r.setPlaying('You', true, at: const Duration(minutes: 12)),
        isTrue,
      );
      expect(r.syncLabel, contains('Playing at 12:00'));
      expect(WatchRoom.honestyCopy, contains('no real video'));
    });

    test('translation labelled, original always kept', () {
      final tr = SyntheticTranslator();
      final hit = tr.translate('কেমন আছো', toEnglish: true);
      expect(hit.original, 'কেমন আছো');
      expect(hit.translated, 'How are you?');
      final miss = tr.translate('অজানা বাক্য', toEnglish: true);
      expect(miss.original, 'অজানা বাক্য');
      expect(miss.translated, contains('original kept'));
      expect(TranslationResult.label, contains('may be inaccurate'));
    });

    test('bluff scoring is a game, no detection claim', () {
      final round = BluffRound('I ate 12 fuchka', isBluff: true);
      round.vote('You', true);
      round.vote('Nila', false);
      final scores = round.reveal();
      expect(scores['You'], 10);
      expect(scores['Nila'], 0);
      expect(BluffRound.honestyCopy, contains('cannot detect lying'));
    });

    test('fair meet ranking favours even travel', () {
      final ranked = rankFairMeet(FairMeetScreen.candidates);
      expect(ranked.first.place, 'Dhanmondi Lake');
      expect(ranked.last.place, 'Uttara');
      expect(ranked.first.explanation, contains('spread'));
      expect(
        ranked.first.fairnessScore,
        greaterThan(ranked.last.fairnessScore),
      );
    });
  });

  group('widget screens', () {
    for (final brightness in [Brightness.dark, Brightness.light]) {
      testWidgets('hub + fair meet + translation 360dp $brightness', (
        tester,
      ) async {
        tester.view.physicalSize = const Size(360, 720);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        await tester.pumpWidget(
          MaterialApp(
            theme: orbitTheme(brightness),
            home: const Phase3HubScreen(flags: Phase3Flags.allEnabled()),
          ),
        );
        expect(find.text('Phase 3 prototypes'), findsOneWidget);
        await tester.scrollUntilVisible(find.text('Fair Meet'), 200);
        await tester.tap(find.text('Fair Meet'));
        await tester.pumpAndSettle();
        expect(find.textContaining('Prototype · Fair Meet'), findsOneWidget);
        expect(find.textContaining('Dhanmondi Lake'), findsOneWidget);
        expect(find.text('Plan meetup'), findsWidgets);
        // No fake claims on screen.
        expect(find.textContaining('encrypted'), findsNothing);
        expect(find.textContaining('live'), findsNothing);
      });
    }

    testWidgets('translation screen shows original + label', (tester) async {
      tester.view.physicalSize = const Size(360, 720);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        MaterialApp(
          theme: orbitTheme(Brightness.dark),
          home: const LiveTranslationScreen(),
        ),
      );
      expect(find.textContaining('may be inaccurate'), findsOneWidget);
      await tester.tap(find.text('Translate (prototype)'));
      await tester.pumpAndSettle();
      expect(find.textContaining('Original:'), findsOneWidget);
      expect(find.textContaining('How are you?'), findsOneWidget);
    });
  });

  // Screenshot tests: run with --update-goldens to capture, then copy
  // PNGs to the goal files dir. Skipped when goldens absent.
  for (final (name, screen) in <(String, Widget)>[
    ('hub', const Phase3HubScreen(flags: Phase3Flags.allEnabled())),
    ('fairmeet', const FairMeetScreen()),
    ('translation', const LiveTranslationScreen()),
  ]) {
    testWidgets(
      'screenshot ma11 $name',
      (tester) async {
        tester.view.physicalSize = const Size(360, 720);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        await tester.pumpWidget(
          MaterialApp(
            debugShowCheckedModeBanner: false,
            theme: orbitTheme(Brightness.dark),
            home: screen,
          ),
        );
        await tester.pumpAndSettle();
        await expectLater(
          find.byType(MaterialApp),
          matchesGoldenFile('goldens/m04_ma11_$name.png'),
        );
      },
      skip: !File('test/goldens/m04_ma11_hub.png').existsSync(),
    );
  }
}
