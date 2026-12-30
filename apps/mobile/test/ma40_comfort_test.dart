// MA40 comfort UX: 360x720, large text, Bangla chrome,
// reduced motion, single inbox-row announcement.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/main.dart';
import 'package:orbit/m03/onboarding/onboarding.dart';
import 'package:orbit/m03/profile/profile.dart';
import 'package:orbit/store.dart';

String get _seed => File('assets/pilot.json').readAsStringSync();

void main() {
  testWidgets('360x720 Bangla large text reduced motion: inbox usable, '
      'search hint Bangla, no overflow', (t) async {
    t.view.physicalSize = const Size(720, 1440);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    final prefs = AppearancePrefs()
      ..language = 'বাংলা'
      ..textScale = 1.4
      ..reducedMotion = true;
    await t.pumpWidget(
      previewWithPrefs(
        OrbitStore(_seed, now: () => DateTime(2026, 12, 18, 16)),
        prefs,
      ),
    );
    await t.pump(const Duration(milliseconds: 300));
    expect(t.takeException(), isNull);
    expect(find.text('চ্যাট ও বার্তা খুঁজুন'), findsWidgets);
    expect(find.text('Search chats and messages'), findsNothing);
  });

  testWidgets('inbox row announced once as button with preview', (t) async {
    t.view.physicalSize = const Size(720, 1440);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    final handle = t.ensureSemantics();
    await t.pumpWidget(
      preview(OrbitStore(_seed, now: () => DateTime(2026, 12, 18, 16))),
    );
    await t.pump(const Duration(milliseconds: 300));
    expect(t.takeException(), isNull);
    await t.pumpAndSettle();
    final rows = find.bySemanticsLabel(RegExp(r'(group|direct) chat'));
    expect(rows, findsWidgets);
    final labels = [
      for (final e in rows.evaluate())
        t.getSemantics(find.byWidget(e.widget)).label,
    ];
    expect(
      labels.toSet().length,
      labels.length,
      reason: 'duplicate row announcements: $labels',
    );
    handle.dispose();
  });

  testWidgets('settings reduced-motion switch reports system state', (t) async {
    await t.pumpWidget(
      MaterialApp(
        home: MediaQuery(
          data: const MediaQueryData(disableAnimations: true),
          child: Scaffold(
            body: SettingsScreen(prefs: AppearancePrefs(), onLogout: () {}),
          ),
        ),
      ),
    );
    await t.pump();
    final tile = find.widgetWithText(SwitchListTile, 'Reduced motion');
    await t.scrollUntilVisible(tile, 200);
    final widget = t.widget<SwitchListTile>(tile);
    expect(widget.value, isTrue);
    expect(find.text('On from system settings'), findsOneWidget);
    expect(find.textContaining('Text size'), findsWidgets);
    expect(find.textContaining('Chat text size'), findsNothing);
  });
}
