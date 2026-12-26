import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/m03/onboarding/onboarding.dart';
import 'package:orbit/m04/advanced_chat.dart';
import 'package:orbit/m04/attachments.dart';
import 'package:orbit/m04/media.dart';
import 'package:orbit/m04/meetups.dart';
import 'package:orbit/m04/spaces.dart';
import 'package:orbit/m04/voice.dart';

/// MA108 — a11y/comfort, headless only: remaining screens at
/// 360x720 with large text (2x/2.5x, EN/BN) must not overflow,
/// key targets stay >=48dp, and errors/truncation labels are
/// live regions. This is widget/semantics testing only — no
/// TalkBack or device claim.
Widget _app(Widget child, AppLanguage language, double scale) => MaterialApp(
  locale: language.locale,
  supportedLocales: const [Locale('en'), Locale('bn')],
  localizationsDelegates: const [
    GlobalMaterialLocalizations.delegate,
    GlobalWidgetsLocalizations.delegate,
    GlobalCupertinoLocalizations.delegate,
  ],
  builder: (context, page) => AddaStringsScope(
    language: language,
    child: MediaQuery(
      data: MediaQuery.of(
        context,
      ).copyWith(textScaler: TextScaler.linear(scale)),
      child: page!,
    ),
  ),
  home: child,
);

Finder _liveRegionAncestor(Finder of) => find.ancestor(
  of: of,
  matching: find.byWidgetPredicate(
    (w) => w is Semantics && w.properties.liveRegion == true,
  ),
);

void main() {
  final now = DateTime.utc(2026, 12, 26, 12);
  SpacesController spaces() {
    final c = SpacesController(
      me: 'me',
      names: const {
        'me': 'Me',
        'nila': 'Nila With A Very Long Fictional Name',
        'farhan': 'Farhan',
      },
      clock: () => now,
    );
    c.seedDemo();
    return c;
  }

  final screens = <String, Widget Function()>{
    'saved': () => SavedMomentsScreen(
      controller: SavedMomentsController()..seedDemo(now),
      now: now,
    ),
    'advancedPrivacy': () => const AdvancedPrivacyScreen(),
    'swipe': () => const Scaffold(body: SwipeArchiveDemo()),
    'spacesHome': () => Scaffold(
      body: ListView(children: [SpacesHome(controller: spaces())]),
    ),
    'spaceDetail': () {
      final c = spaces();
      return SpaceDetailScreen(controller: c, space: c.spaces.first);
    },
    'meetupDetail': () {
      final c = spaces();
      return MeetupDetailScreen(controller: c, meetup: c.meetups.first);
    },
    'createMeetup': () => CreateMeetupScreen(controller: spaces()),
    'createPoll': () => CreatePollScreen(controller: spaces()),
    'quietHours': () => QuietHoursScreen(controller: spaces()),
    'onboarding': () => OnboardingScreen(onFinish: () {}, reducedMotion: true),
    'attachmentPreview': () => Scaffold(
      body: AttachmentPreviewSheet(
        picked: Picked(
          AttachmentManifest(
            kind: AttachmentKind.photo,
            name: 'a-very-long-fictional-photo-name.jpg',
            mimeType: 'image/jpeg',
            sizeBytes: 12345,
          ),
          'synthetic-ref',
        ),
        onRemove: () {},
        onReplace: () {},
        onSendSynthetic: (_) {},
      ),
    ),
    'mediaStorage': () => Scaffold(
      body: ListView(
        children: [
          MediaStoragePanel(queue: AttachmentQueue(accountId: 'preview')),
        ],
      ),
    ),
    'mediaViewer': () => MediaViewerScreen(
      manifest: AttachmentManifest(
        kind: AttachmentKind.file,
        name: 'a-very-long-fictional-document-name.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 12345,
      ),
    ),
    'meetupSafety': () {
      final c = spaces();
      return Scaffold(
        body: ListView(
          children: [
            MeetupSafetyPanel(
              controller: c.community,
              meetup: c.meetups.first,
              nameOf: c.nameOf,
            ),
          ],
        ),
      );
    },
    'voiceNote': () => Scaffold(
      body: VoiceNotePanel(
        room: 'r1',
        controller: VoiceRecorderController(),
        player: VoicePlayerController(),
        queue: AttachmentQueue(accountId: 'preview'),
      ),
    ),
  };

  void setView(WidgetTester t) {
    t.view.physicalSize = const Size(360, 720);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
  }

  for (final entry in screens.entries) {
    for (final language in [AppLanguage.english, AppLanguage.bangla]) {
      for (final scale in [2.0, 2.5]) {
        testWidgets(
          'MA108 ${entry.key} $language ${scale}x no overflow at 360x720',
          (t) async {
            setView(t);
            await t.pumpWidget(_app(entry.value(), language, scale));
            await t.pump();
            expect(t.takeException(), isNull);
            final scrollables = find.byType(Scrollable);
            if (scrollables.evaluate().isNotEmpty) {
              await t.drag(scrollables.first, const Offset(0, -2000));
              await t.pump();
              expect(t.takeException(), isNull);
            }
          },
        );
      }
    }
  }

  testWidgets('MA108 voice notice is a live region at 2.5x', (t) async {
    setView(t);
    final controller = VoiceRecorderController();
    await controller.cancel(noticeKey: 'tooShort');
    await t.pumpWidget(
      _app(
        Scaffold(
          body: VoiceNotePanel(
            room: 'r1',
            controller: controller,
            player: VoicePlayerController(),
            queue: AttachmentQueue(accountId: 'preview'),
          ),
        ),
        AppLanguage.english,
        2.5,
      ),
    );
    await t.pump();
    expect(t.takeException(), isNull);
    expect(
      _liveRegionAncestor(find.textContaining('Too short')),
      findsOneWidget,
    );
  });

  testWidgets('MA108 saved chips >=48dp and truncation live region', (t) async {
    setView(t);
    final controller = SavedMomentsController()..online = false;
    for (var i = 0; i < 210; i++) {
      await controller.save(
        SavedItem(
          id: 'm$i',
          room: 'r1',
          roomTitle: 'Room',
          sender: 'nila',
          senderName: 'Nila',
          text: 'hello $i',
          time: now.add(Duration(minutes: i)),
        ),
      );
    }
    await t.pumpWidget(
      _app(
        SavedMomentsScreen(controller: controller, now: now),
        AppLanguage.english,
        2.0,
      ),
    );
    await t.pump();
    expect(t.takeException(), isNull);
    for (final e in find.byType(ChoiceChip).evaluate()) {
      expect(
        t.getSize(find.byWidget(e.widget)).height,
        greaterThanOrEqualTo(48),
      );
    }
    expect(
      _liveRegionAncestor(find.textContaining('Showing up to 200')),
      findsOneWidget,
    );
  });

  testWidgets('MA108 spaces offline-queue error is a live region', (t) async {
    setView(t);
    final c = spaces()..error = 'offline_queue_full';
    await t.pumpWidget(
      _app(
        Scaffold(
          body: ListView(children: [SpacesHome(controller: c)]),
        ),
        AppLanguage.bangla,
        2.5,
      ),
    );
    await t.pump();
    expect(t.takeException(), isNull);
    expect(
      _liveRegionAncestor(find.textContaining('অফলাইন সারি পূর্ণ')),
      findsOneWidget,
    );
  });

  testWidgets('MA108 attachment errors are a live region, buttons >=48dp', (
    t,
  ) async {
    setView(t);
    await t.pumpWidget(
      _app(
        Scaffold(
          body: AttachmentPreviewSheet(
            picked: Picked(
              AttachmentManifest(
                kind: AttachmentKind.file,
                name: 'broken.pdf',
                mimeType: 'application/pdf',
                sizeBytes: -1,
              ),
              'synthetic-ref',
            ),
            onRemove: () {},
            onReplace: () {},
            onSendSynthetic: (_) {},
          ),
        ),
        AppLanguage.english,
        2.5,
      ),
    );
    await t.pump();
    expect(t.takeException(), isNull);
    final liveRegions = find.byWidgetPredicate(
      (w) => w is Semantics && w.properties.liveRegion == true,
    );
    expect(liveRegions, findsWidgets);
    for (final type in [FilledButton, OutlinedButton]) {
      for (final e in find.byType(type).evaluate()) {
        final size = t.getSize(find.byWidget(e.widget));
        expect(size.height, greaterThanOrEqualTo(48), reason: '$type $size');
        expect(size.width, greaterThanOrEqualTo(48), reason: '$type $size');
      }
    }
  });

  testWidgets('MA108 switch tiles stay >=48dp at 2.5x', (t) async {
    setView(t);
    await t.pumpWidget(
      _app(const AdvancedPrivacyScreen(), AppLanguage.bangla, 2.5),
    );
    await t.pump();
    expect(t.takeException(), isNull);
    for (final e in find.byType(SwitchListTile).evaluate()) {
      expect(
        t.getSize(find.byWidget(e.widget)).height,
        greaterThanOrEqualTo(48),
      );
    }
  });
}
