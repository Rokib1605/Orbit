// B01–B06 golden screenshots at 360x720 for review.
// Regenerate: flutter test --update-goldens test/b01_b06_screenshot_test.dart
// PNG goldens are binary and not committed on text-only branches;
// tests skip when goldens are absent (same convention as
// screenshot_test.dart).
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/art.dart' show portrait;
import 'package:orbit/call_screen.dart';
import 'package:orbit/main.dart';
import 'package:orbit/m03/components/design.dart' show orbitTheme;
import 'package:orbit/network_ui.dart';
import 'package:orbit/store.dart' hide Json;

void main() {
  final seed = File('assets/pilot.json').readAsStringSync();
  const names = [
    'thread_typing_online',
    'scheduled_pending',
    'inbox_archived_pinned_muted',
    'incoming_call',
    'outgoing_call',
    'availability_picker',
  ];
  final goldensPresent = names.every(
    (n) => File('test/goldens/b01_b06/$n.png').existsSync(),
  );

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

  void size(WidgetTester t) {
    t.view.physicalSize = const Size(720, 1440);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
  }

  Widget app(Widget home) => MaterialApp(
    debugShowCheckedModeBanner: false,
    theme: orbitTheme(Brightness.dark),
    home: home,
  );

  OrbitStore store() => OrbitStore(seed, now: () => DateTime(2026, 12, 18, 16));

  testWidgets('screenshot: thread typing + online', skip: !goldensPresent, (
    t,
  ) async {
    size(t);
    final s = store();
    s.networkUi.debugSetRoomState(online: ['nila'], typing: ['nila']);
    await t.pumpWidget(
      MediaQuery(data: MediaQueryData.fromView(t.view), child: preview(s)),
    );
    await t.pumpAndSettle();
    await t.tap(find.text('Nila').first);
    await t.pumpAndSettle();
    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('goldens/b01_b06/thread_typing_online.png'),
    );
  });

  testWidgets('screenshot: scheduled pending list', skip: !goldensPresent, (
    t,
  ) async {
    size(t);
    final ui = NetworkUiController(me: 'rokib');
    addTearDown(ui.dispose);
    ui.scheduledJobs = [
      ScheduledJob(
        id: 'local-1',
        room: 'nila-rokib',
        sendAt: DateTime(2026, 12, 19, 9),
        status: 'pending (local preview)',
        text: 'Good morning! Lake plan still on?',
      ),
      ScheduledJob(
        id: 'local-2',
        room: 'friday',
        sendAt: DateTime(2026, 12, 19, 17),
        status: 'pending (local preview)',
        text: 'See everyone at Chikli Lake at five',
      ),
    ];
    await t.pumpWidget(
      app(
        ScheduledListScreen(
          controller: ui,
          roomNames: const {'nila-rokib': 'Nila', 'friday': 'Friday Adda'},
        ),
      ),
    );
    await t.pumpAndSettle();
    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('goldens/b01_b06/scheduled_pending.png'),
    );
  });

  testWidgets(
    'screenshot: inbox archived pinned muted',
    skip: !goldensPresent,
    (t) async {
      size(t);
      final s = store();
      s.pin('maya-rokib');
      s.muteFor('maya-rokib', const Duration(hours: 8));
      s.setArchived('maya-rokib', true);
      s.setArchived('farhan-rokib', true);
      s.setFilter('Archived');
      await t.pumpWidget(
        MediaQuery(data: MediaQueryData.fromView(t.view), child: preview(s)),
      );
      await t.pumpAndSettle();
      await t.ensureVisible(find.text('Archived'));
      await t.pumpAndSettle();
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('goldens/b01_b06/inbox_archived_pinned_muted.png'),
      );
    },
  );

  testWidgets('screenshot: incoming call', skip: !goldensPresent, (t) async {
    size(t);
    final ui = NetworkUiController(me: 'rokib');
    addTearDown(ui.dispose);
    await t.pumpWidget(
      app(
        IncomingCallScreen(
          controller: ui,
          callerName: 'Nila',
          video: true,
          synthetic: true,
          avatar: portrait('nila', 104),
        ),
      ),
    );
    await t.pumpAndSettle();
    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('goldens/b01_b06/incoming_call.png'),
    );
  });

  testWidgets('screenshot: outgoing call', skip: !goldensPresent, (t) async {
    size(t);
    final ui = NetworkUiController(me: 'rokib');
    addTearDown(ui.dispose);
    await t.pumpWidget(
      app(
        OutgoingCallScreen(
          controller: ui,
          calleeId: 'nila',
          calleeName: 'Nila',
          avatar: portrait('nila', 104),
        ),
      ),
    );
    await t.pumpAndSettle();
    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('goldens/b01_b06/outgoing_call.png'),
    );
  });

  testWidgets('screenshot: availability picker', skip: !goldensPresent, (
    t,
  ) async {
    size(t);
    final ui = NetworkUiController(
      me: 'rokib',
      clock: () => DateTime(2026, 12, 18, 16),
    );
    addTearDown(ui.dispose);
    await ui.setAvailabilityStatus('busy', 240);
    await t.pumpWidget(app(AvailabilityPickerScreen(controller: ui)));
    await t.pumpAndSettle();
    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('goldens/b01_b06/availability_picker.png'),
    );
  });
}
