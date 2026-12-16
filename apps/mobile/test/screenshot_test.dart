import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit_mobile/app.dart';
import 'package:orbit_mobile/data/repository.dart';
import 'package:orbit_mobile/state/providers.dart';

/// Golden renders used as PR screenshot evidence (360x720, small screen).
/// Regenerate with: flutter test --update-goldens test/screenshot_test.dart
/// These are headless renders, not device captures.
late String _fixture;
final _clock = DateTime(2026, 12, 18, 16, 0);

Future<void> _pump(WidgetTester tester) async {
  tester.view.physicalSize = const Size(720, 1440);
  tester.view.devicePixelRatio = 2.0;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    ProviderScope(
      overrides: [
        clockProvider.overrideWithValue(() => _clock),
        repositoryProvider.overrideWithValue(
          InlineFixtureRepository(_fixture, clock: () => _clock),
        ),
      ],
      child: const OrbitApp(),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  setUpAll(() async {
    _fixture = await File('assets/pilot.json').readAsString();
    // Headless renders otherwise use the Ahem test font (blocks). Load the
    // SDK's Roboto under the theme family names for readable evidence;
    // the shipped app declares Space Grotesk / DM Sans with fallbacks.
    final fontsDir = Platform.environment['FLUTTER_ROOT'] != null
        ? '${Platform.environment['FLUTTER_ROOT']}/bin/cache/artifacts/material_fonts'
        : '${Platform.environment['HOME']}/workspace/tools/flutter/bin/cache/artifacts/material_fonts';
    Future<void> load(String family, List<String> files) async {
      final loader = FontLoader(family);
      for (final file in files) {
        final bytes = await File('$fontsDir/$file').readAsBytes();
        loader.addFont(Future.value(ByteData.view(bytes.buffer)));
      }
      await loader.load();
    }

    await load('Space Grotesk', ['Roboto-Bold.ttf', 'Roboto-Regular.ttf']);
    await load('DM Sans', [
      'Roboto-Regular.ttf',
      'Roboto-Medium.ttf',
      'Roboto-Bold.ttf',
    ]);
    await load('MaterialIcons', ['MaterialIcons-Regular.otf']);
  });

  testWidgets('screenshot: inbox', (tester) async {
    await _pump(tester);
    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('goldens/inbox.png'),
    );
  });

  testWidgets('screenshot: group chat', (tester) async {
    await _pump(tester);
    await tester.tap(find.text('Friday Adda'));
    await tester.pumpAndSettle();
    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('goldens/group_chat.png'),
    );
  });

  testWidgets('screenshot: direct chat', (tester) async {
    await _pump(tester);
    await tester.tap(find.text('Nila').first);
    await tester.pumpAndSettle();
    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('goldens/direct_chat.png'),
    );
  });

  testWidgets('screenshot: magic menu', (tester) async {
    await _pump(tester);
    await tester.tap(find.text('Friday Adda'));
    await tester.pumpAndSettle();
    await tester.tap(find.byTooltip('Magic actions').first);
    await tester.pumpAndSettle();
    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('goldens/magic_menu.png'),
    );
  });
}
