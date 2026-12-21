// M03 screenshots of every major screen, dark + light.
// Regenerate: flutter test --update-goldens test/m03_screenshot_test.dart
// Skipped in CI when golden PNGs are absent (binary push limit).
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m03/auth/auth.dart';
import 'package:orbit/m03/components/design.dart';
import 'package:orbit/m03/onboarding/onboarding.dart';
import 'package:orbit/m03/profile/profile.dart';
import 'package:orbit/main.dart';
import 'package:orbit/store.dart';

final seed = File('assets/pilot.json').readAsStringSync();
final goldensPresent = File('test/goldens/m03_inbox_dark.png').existsSync();

void main() {
  setUpAll(() async {
    final root = Platform.environment['FLUTTER_ROOT'];
    if (root != null) {
      for (final (family, path) in [
        ('Roboto', 'bin/cache/artifacts/material_fonts/Roboto-Regular.ttf'),
        (
          'MaterialIcons',
          'bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf',
        ),
      ]) {
        final f = File('$root/$path');
        if (f.existsSync()) {
          await (FontLoader(family)..addFont(
                Future.value(ByteData.sublistView(f.readAsBytesSync())),
              ))
              .load();
        }
      }
    }
  });

  Future<void> shot(
    WidgetTester t,
    String name,
    Widget child, {
    ThemeMode mode = ThemeMode.dark,
  }) async {
    t.view.physicalSize = const Size(720, 1440);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    await t.pumpWidget(
      MaterialApp(
        debugShowCheckedModeBanner: false,
        theme: orbitTheme(Brightness.light),
        darkTheme: orbitTheme(Brightness.dark),
        themeMode: mode,
        home: child,
      ),
    );
    await t.pumpAndSettle();
    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('goldens/$name.png'),
    );
  }

  OrbitStore store() =>
      OrbitStore(seed, now: () => DateTime(2026, 12, 20, 16, 0));

  testWidgets('m03 splash', skip: !goldensPresent, (t) async {
    await shot(
      t,
      'm03_splash',
      SplashScreen(onDone: () {}, reducedMotion: true),
    );
    await t.pump(const Duration(seconds: 1));
  });

  testWidgets('m03 onboarding', skip: !goldensPresent, (t) async {
    await shot(t, 'm03_onboarding', OnboardingScreen(onFinish: () {}));
  });

  testWidgets('m03 auth welcome + create', skip: !goldensPresent, (t) async {
    await shot(
      t,
      'm03_auth_welcome',
      AuthFlow(
        gateway: const MockAuthAdapter(delay: Duration.zero),
        onAuthenticated: () {},
        onSkipPreview: () {},
      ),
    );
    await t.tap(find.text('Create account'));
    await t.pumpAndSettle();
    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('goldens/m03_auth_create.png'),
    );
  });

  for (final (suffix, mode) in [
    ('dark', ThemeMode.dark),
    ('light', ThemeMode.light),
  ]) {
    testWidgets('m03 inbox $suffix', skip: !goldensPresent, (t) async {
      final prefs = AppearancePrefs()..themeMode = mode;
      t.view.physicalSize = const Size(720, 1440);
      t.view.devicePixelRatio = 2;
      addTearDown(t.view.reset);
      await t.pumpWidget(previewWithPrefs(store(), prefs));
      await t.pumpAndSettle();
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('goldens/m03_inbox_$suffix.png'),
      );
      await t.pump(const Duration(seconds: 1));
    });

    testWidgets('m03 profile+settings $suffix', skip: !goldensPresent, (
      t,
    ) async {
      final prefs = AppearancePrefs()..themeMode = mode;
      t.view.physicalSize = const Size(720, 1440);
      t.view.devicePixelRatio = 2;
      addTearDown(t.view.reset);
      await t.pumpWidget(previewWithPrefs(store(), prefs));
      await t.pumpAndSettle();
      await t.tap(find.text('Profile').last);
      await t.pumpAndSettle();
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('goldens/m03_profile_$suffix.png'),
      );
      await t.pump(const Duration(seconds: 1));
    });
  }

  testWidgets('m03 live + spaces + moments', skip: !goldensPresent, (t) async {
    t.view.physicalSize = const Size(720, 1440);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    await t.pumpWidget(preview(store()));
    await t.pumpAndSettle();
    for (final tab in ['Live', 'Spaces', 'Moments']) {
      await t.tap(find.text(tab).last);
      await t.pumpAndSettle();
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('goldens/m03_${tab.toLowerCase()}.png'),
      );
    }
    await t.pump(const Duration(seconds: 1));
  });

  testWidgets('m03 settings screen', skip: !goldensPresent, (t) async {
    await shot(
      t,
      'm03_settings',
      Scaffold(
        appBar: AppBar(title: const Text('Settings')),
        body: SettingsScreen(prefs: AppearancePrefs(), onLogout: () {}),
      ),
    );
  });
}
