// MA75 — Live comfort UX (local, flags off, no media).
//
// Audits LivePreview + the synthetic Live-tab call surfaces
// (m04/calls.dart Incoming/InCall/History, call_screen.dart):
// honest preview/no-media/no-permission copy in EN+BN, comfort
// at 360x720 with 2.5x text and reduced motion, >=48dp targets,
// TalkBack labels/live regions, empty/error states, and
// friendship-first copy (no dating/score language). Nothing here
// claims live rooms, media, encryption or permission grants.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/call_screen.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/m03/components/design.dart';
import 'package:orbit/m03/components/sections.dart';
import 'package:orbit/m04/calls.dart';
import 'package:orbit/m04/voice.dart';
import 'package:orbit/network_ui.dart';

void _phone(WidgetTester t) {
  t.view.physicalSize = const Size(360, 720);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
}

/// 360x720, 2.5x text, reduced motion, chrome language in the
/// MaterialApp builder like the real app (routes/dialogs inherit).
Widget _app(
  Widget child, {
  AppLanguage language = AppLanguage.english,
  bool scroll = true,
}) => MaterialApp(
  theme: orbitTheme(Brightness.dark),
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
      data: MediaQuery.of(context).copyWith(
        textScaler: const TextScaler.linear(2.5),
        disableAnimations: true,
      ),
      child: page!,
    ),
  ),
  home: Scaffold(
    body: SafeArea(
      child: scroll
          ? SingleChildScrollView(
              padding: const EdgeInsets.all(16),
              child: child,
            )
          : child,
    ),
  ),
);

void _expect48(WidgetTester t, Finder buttons, String reason) {
  expect(buttons, findsWidgets, reason: reason);
  for (final e in buttons.evaluate()) {
    final size = t.getSize(find.byWidget(e.widget));
    expect(size.height, greaterThanOrEqualTo(48), reason: reason);
    expect(size.width, greaterThanOrEqualTo(48), reason: reason);
  }
}

bool _isLiveRegion(WidgetTester t, Finder finder) =>
    t.getSemantics(finder).getSemanticsData().flagsCollection.isLiveRegion;

void main() {
  group('MA75 LivePreview', () {
    for (final language in AppLanguage.values.where(
      (l) => l != AppLanguage.mixed,
    )) {
      testWidgets('honest preview copy + non-action semantics '
          '(${language.name}, 2.5x, reduced motion)', (t) async {
        _phone(t);
        final handle = t.ensureSemantics();
        await t.pumpWidget(_app(const LivePreview(), language: language));
        await t.pump();
        expect(t.takeException(), isNull);
        final bn = language.usesBanglaChrome;
        expect(
          find.textContaining(
            bn
                ? 'কোনো অডিও বা ভিডিও যাচ্ছে না'
                : 'No audio or video is flowing',
          ),
          findsOneWidget,
        );
        expect(
          find.textContaining(
            bn
                ? 'অনুমতি চাওয়া হয় না'
                : 'no microphone or camera permission is requested',
          ),
          findsOneWidget,
        );
        // Illustrative controls: one non-action stop, not three
        // fake buttons; rooms say they are not joinable.
        expect(
          find.bySemanticsLabel(
            RegExp(
              bn
                  ? 'প্রিভিউ নিয়ন্ত্রণ, সক্রিয় নয়'
                  : 'Preview controls, not active',
            ),
          ),
          findsOneWidget,
        );
        expect(
          find.bySemanticsLabel(
            RegExp(
              bn ? 'এখনো যোগ দেওয়া যাবে না' : 'Not available to join yet',
            ),
          ),
          findsNWidgets(2),
        );
        // Room names localized (were English-only in Bangla).
        expect(
          find.text(bn ? 'শুক্রবারের আড্ডা' : 'Friday Adda hangout'),
          findsOneWidget,
        );
        expect(
          find.text(bn ? 'একসাথে পড়াশোনা' : 'Study together'),
          findsOneWidget,
        );
        if (bn) {
          expect(find.text('Friday Adda hangout'), findsNothing);
          expect(find.text('Study together'), findsNothing);
        }
        // Nothing tappable is presented on the preview surface.
        expect(find.byType(FilledButton), findsNothing);
        expect(find.byType(IconButton), findsNothing);
        handle.dispose();
      });
    }
  });

  group('MA75 synthetic call surfaces (m04/calls)', () {
    testWidgets('incoming BN at 2.5x: consent, honest labels, '
        '>=48dp, live-region status', (t) async {
      _phone(t);
      final handle = t.ensureSemantics();
      final c = await syntheticIncomingCall();
      addTearDown(c.dispose);
      await t.pumpWidget(
        _app(
          IncomingCallExperience(controller: c),
          language: AppLanguage.bangla,
          scroll: false,
        ),
      );
      await t.pump();
      expect(t.takeException(), isNull);
      expect(find.textContaining('আগত ভিডিও কল'), findsOneWidget);
      expect(find.textContaining('কৃত্রিম ডেমো'), findsWidgets);
      expect(find.textContaining('কোনো মিডিয়া যাচ্ছে না'), findsWidgets);
      expect(find.textContaining('এনক্রিপশন সক্রিয় নয়'), findsOneWidget);
      expect(find.textContaining('কোনো ভিডিও পাঠানো হয় না'), findsOneWidget);
      // No English chrome leaks on the main labels.
      for (final en in [
        'Answer audio',
        'Answer video',
        'Decline',
        'Allow my camera for this video call',
        'Synthetic demo — no media is flowing',
      ]) {
        expect(find.text(en), findsNothing, reason: en);
      }
      _expect48(t, find.byType(FilledButton), 'round call actions');
      // Status is a live region; answer-video stays disabled
      // until explicit consent (semantics enabled state too).
      expect(
        _isLiveRegion(t, find.bySemanticsLabel(RegExp('আগত ভিডিও কল'))),
        isTrue,
      );
      final video = find.ancestor(
        of: find.byIcon(Icons.videocam_outlined),
        matching: find.byType(FilledButton),
      );
      expect(t.widget<FilledButton>(video).onPressed, isNull);
      await t.ensureVisible(find.byType(Checkbox));
      await t.tap(find.byType(Checkbox));
      await t.pump();
      expect(t.widget<FilledButton>(video).onPressed, isNotNull);
      handle.dispose();
      await t.pumpWidget(const SizedBox());
    });

    testWidgets('group in-call BN at 2.5x: participants, chips, '
        'controls fit and announce state', (t) async {
      _phone(t);
      final handle = t.ensureSemantics();
      final c = await syntheticGroupCall();
      addTearDown(c.dispose);
      await t.pumpWidget(
        _app(
          InCallExperience(controller: c),
          language: AppLanguage.bangla,
          scroll: false,
        ),
      );
      await t.pump();
      expect(t.takeException(), isNull);
      expect(find.textContaining('কোনো ভিডিও ফিড নেই'), findsOneWidget);
      expect(find.textContaining('অংশগ্রহণকারী'), findsOneWidget);
      expect(find.textContaining('ক্যামেরা বন্ধ'), findsWidgets);
      expect(find.text('No video feed'), findsNothing);
      expect(find.text('Leave call'), findsNothing);
      expect(find.text('End for all'), findsNothing);
      // One semantics stop per friend incl. icon-only state.
      expect(
        find.bySemanticsLabel(RegExp('Rahim.*আয়োজক.*কথা বলছেন')),
        findsOneWidget,
      );
      expect(find.bySemanticsLabel(RegExp('Fatima.*নীরব')), findsOneWidget);
      expect(find.bySemanticsLabel(RegExp('আপনার প্রিভিউ')), findsOneWidget);
      _expect48(t, find.byType(FilledButton), 'in-call controls');
      // Scroll the whole surface: no overflow anywhere at 2.5x.
      await t.drag(find.byType(SingleChildScrollView), const Offset(0, -900));
      await t.pump();
      expect(t.takeException(), isNull);
      handle.dispose();
      await t.pumpWidget(const SizedBox());
    });

    testWidgets('group in-call EN unchanged labels at 2.5x', (t) async {
      _phone(t);
      final c = await syntheticGroupCall();
      addTearDown(c.dispose);
      await t.pumpWidget(_app(InCallExperience(controller: c), scroll: false));
      await t.pump();
      expect(t.takeException(), isNull);
      expect(find.textContaining('No video feed'), findsOneWidget);
      expect(find.textContaining('Participants (5 of 8 max)'), findsOneWidget);
      expect(find.text('Leave call'), findsOneWidget);
      expect(find.text('End for all'), findsOneWidget);
      expect(find.text(callSyntheticLabel), findsOneWidget);
      expect(find.text(callMediaLabel), findsOneWidget);
      expect(find.text(callEncryptionLabel), findsOneWidget);
      await t.pumpWidget(const SizedBox());
    });

    testWidgets('failed/permission error state renders BN, '
        'never raw English note', (t) async {
      _phone(t);
      final handle = t.ensureSemantics();
      final c = CallController(
        micPermission: FakeMicPermissionGateway(
          current: MicPermissionState.denied,
          onRequest: MicPermissionState.denied,
        ),
      );
      addTearDown(c.dispose);
      await c.startOutgoing(peerId: 'nila', name: 'Nila');
      expect(c.phase, CallPhase.failed);
      // English status keeps the stored note byte-identical.
      expect(c.statusLabel, contains('Microphone permission denied'));
      expect(
        c.statusLabelFor(bangla: true),
        contains('মাইক্রোফোনের অনুমতি দেওয়া হয়নি'),
      );
      await t.pumpWidget(
        _app(
          InCallExperience(controller: c),
          language: AppLanguage.bangla,
          scroll: false,
        ),
      );
      await t.pump();
      expect(t.takeException(), isNull);
      expect(
        find.textContaining('মাইক্রোফোনের অনুমতি দেওয়া হয়নি'),
        findsOneWidget,
      );
      expect(find.textContaining('Microphone permission denied'), findsNothing);
      expect(find.text('বন্ধ করুন'), findsOneWidget);
      expect(
        _isLiveRegion(t, find.bySemanticsLabel(RegExp('মাইক্রোফোনের অনুমতি'))),
        isTrue,
      );
      handle.dispose();
      await t.pumpWidget(const SizedBox());
    });

    testWidgets('call history empty + rows BN at 2.5x', (t) async {
      _phone(t);
      final store = CallHistoryStore();
      await t.pumpWidget(
        _app(
          CallHistoryScreen(store: store),
          language: AppLanguage.bangla,
          scroll: false,
        ),
      );
      await t.pump();
      expect(t.takeException(), isNull);
      expect(find.text('কলের ইতিহাস'), findsOneWidget);
      expect(find.textContaining('এখনো কোনো কল নেই'), findsOneWidget);
      expect(find.textContaining('ডিভাইসেই থাকে'), findsOneWidget);
      store.add(
        CallHistoryEntry(
          id: '1',
          peerName: 'Rahim',
          direction: CallDirection.incoming,
          video: false,
          reason: CallEndReason.missed,
          duration: Duration.zero,
          at: DateTime(2026, 12, 26),
        ),
      );
      await t.pump();
      expect(t.takeException(), isNull);
      expect(find.textContaining('ভয়েস · ইনকামিং · মিসড'), findsOneWidget);
      expect(find.byTooltip('ইতিহাস মুছুন'), findsOneWidget);
      expect(find.byTooltip('Rahim-কে আবার কল করুন'), findsOneWidget);
      _expect48(t, find.byType(IconButton), 'history actions');
      await t.pumpWidget(const SizedBox());
    });
  });

  group('MA75 call_screen synthetic', () {
    testWidgets('incoming video BN at 2.5x: live-region status, '
        'camera-off chip wraps, >=48dp', (t) async {
      _phone(t);
      final handle = t.ensureSemantics();
      final ui = NetworkUiController();
      addTearDown(ui.dispose);
      await t.pumpWidget(
        _app(
          IncomingCallScreen(
            controller: ui,
            callerName: 'Nila',
            video: true,
            synthetic: true,
          ),
          language: AppLanguage.bangla,
          scroll: false,
        ),
      );
      await t.pump();
      expect(t.takeException(), isNull);
      expect(find.textContaining('আগত ভিডিও কল'), findsOneWidget);
      expect(find.text('ভিডিও কল · ক্যামেরা বন্ধ'), findsOneWidget);
      expect(find.textContaining('শুধু সিগন্যালিং'), findsOneWidget);
      expect(
        _isLiveRegion(t, find.bySemanticsLabel(RegExp('আগত ভিডিও কল'))),
        isTrue,
      );
      _expect48(t, find.byType(FilledButton), 'accept/decline');
      // Accept disabled until camera consent; then synthetic
      // accepted status announces no media.
      await t.ensureVisible(find.byType(Checkbox));
      await t.tap(find.byType(Checkbox));
      await t.pump();
      await t.ensureVisible(find.byIcon(Icons.videocam_outlined));
      await t.tap(find.byIcon(Icons.videocam_outlined));
      await t.pump();
      expect(t.takeException(), isNull);
      expect(find.textContaining('কোনো মিডিয়া যাচ্ছে না'), findsWidgets);
      handle.dispose();
      await t.pumpWidget(const SizedBox());
    });

    testWidgets('empty caller name falls back honestly (EN)', (t) async {
      _phone(t);
      final ui = NetworkUiController();
      addTearDown(ui.dispose);
      await t.pumpWidget(
        _app(
          IncomingCallScreen(controller: ui, callerName: '', synthetic: true),
          scroll: false,
        ),
      );
      await t.pump();
      expect(t.takeException(), isNull);
      expect(find.text('Unknown caller'), findsOneWidget);
      await t.pumpWidget(const SizedBox());
    });
  });

  test('MA75 friendship-first: no dating/score copy in owned '
      'Live/call surfaces', () {
    for (final path in [
      'lib/m03/components/sections.dart',
      'lib/m04/calls.dart',
      'lib/call_screen.dart',
    ]) {
      final src = File(path).readAsStringSync().toLowerCase();
      for (final banned in [
        'dating',
        'match score',
        'compatibility score',
        'swipe',
        'crush',
        'ডেটিং',
      ]) {
        expect(src, isNot(contains(banned)), reason: '$path: $banned');
      }
    }
  });
}
