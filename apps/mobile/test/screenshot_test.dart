// Golden screenshots at 360x720 for before/after review.
// Regenerate: flutter test --update-goldens test/screenshot_test.dart
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/main.dart';
import 'package:orbit/store.dart';

void main() {
  final seed = File('assets/pilot.json').readAsStringSync();
  // Golden PNGs are binary and may not be present in every checkout
  // (e.g. text-only branch pushes); skip instead of failing CI.
  final goldensPresent =
      File('test/goldens/inbox.png').existsSync() &&
      File('test/goldens/thread.png').existsSync() &&
      File('test/goldens/direct.png').existsSync();

  setUpAll(() async {
    // Load real fonts so goldens are readable (test harness only).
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

  Future<void> pump(WidgetTester t) async {
    t.view.physicalSize = const Size(720, 1440);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    await t.pumpWidget(
      MediaQuery(
        data: MediaQueryData.fromView(t.view),
        child: preview(
          OrbitStore(seed, now: () => DateTime(2026, 12, 18, 16, 0)),
        ),
      ),
    );
    await t.pumpAndSettle();
  }

  testWidgets('screenshot: inbox', skip: !goldensPresent, (t) async {
    await pump(t);
    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('goldens/inbox.png'),
    );
  });

  testWidgets('screenshot: direct thread', skip: !goldensPresent, (t) async {
    await pump(t);
    await t.tap(find.text('Nila').first);
    await t.pumpAndSettle();
    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('goldens/direct.png'),
    );
  });

  testWidgets('screenshot: group thread', skip: !goldensPresent, (t) async {
    await pump(t);
    await t.tap(find.text('Friday Adda'));
    await t.pumpAndSettle();
    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('goldens/thread.png'),
    );
  });
}
