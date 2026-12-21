// MA02 golden screenshots at 360x720 for before/after review.
// Regenerate: flutter test --update-goldens \
//   test/m04_ma02_screenshot_test.dart
// PNGs are binary and may not be present in every checkout
// (text-only branch pushes); skip instead of failing CI.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/main.dart';
import 'package:orbit/m03/onboarding/onboarding.dart';
import 'package:orbit/store.dart';

void main() {
  final seed = File('assets/pilot.json').readAsStringSync();
  final goldensPresent = File('test/goldens/ma02_inbox_dark.png').existsSync();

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
              Future.value(ByteData.sublistView(file.readAsBytesSync())),
            );
          await loader.load();
        }
      }
    }
  });

  Future<void> pump(WidgetTester t, ThemeMode mode) async {
    t.view.physicalSize = const Size(720, 1440);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    final prefs = AppearancePrefs()..themeMode = mode;
    await t.pumpWidget(
      MediaQuery(
        data: MediaQueryData.fromView(t.view),
        child: previewWithPrefs(
          OrbitStore(seed, now: () => DateTime(2026, 12, 18, 16)),
          prefs,
        ),
      ),
    );
    await t.pumpAndSettle();
  }

  for (final (name, mode) in [
    ('dark', ThemeMode.dark),
    ('light', ThemeMode.light),
  ]) {
    testWidgets('screenshot: ma02 inbox $name', skip: !goldensPresent, (
      t,
    ) async {
      await pump(t, mode);
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('goldens/ma02_inbox_$name.png'),
      );
    });

    testWidgets('screenshot: ma02 thread $name', skip: !goldensPresent, (
      t,
    ) async {
      await pump(t, mode);
      await t.tap(find.text('Friday Adda').first);
      await t.pumpAndSettle();
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('goldens/ma02_thread_$name.png'),
      );
    });
  }
}
