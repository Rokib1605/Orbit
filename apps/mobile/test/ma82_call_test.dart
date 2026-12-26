// MA82 — call honesty (signalling-only) EN/BN.
//
// Pins: every call surface says signalling-only / no media /
// no TURN / call encryption not active with camera AND
// microphone off by default, chosen at display time; camera
// consent stays explicit (unchecked, accept/answer-video
// disabled, dialog default No); no "audio-only" claim while
// no audio flows; Bangla call chrome with no English leaks;
// >=48dp targets and named/live-region semantics at
// 360x720 with 2.5x text. Flags off, no push, no media.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/call_screen.dart';
import 'package:orbit/chrome_l10n.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/m03/components/design.dart' show orbitTheme;
import 'package:orbit/m04/calls.dart';
import 'package:orbit/network_ui.dart';

void _phone(WidgetTester t) {
  t.view.physicalSize = const Size(360, 720);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
}

Widget _app(Widget child, {AppLanguage language = AppLanguage.bangla}) =>
    MaterialApp(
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
          data: MediaQuery.of(
            context,
          ).copyWith(textScaler: const TextScaler.linear(2.5)),
          child: page!,
        ),
      ),
      home: child,
    );

void _expect48(WidgetTester t, Finder finder, String reason) {
  expect(finder, findsWidgets, reason: reason);
  for (final e in finder.evaluate()) {
    final size = t.getSize(find.byWidget(e.widget));
    expect(size.height, greaterThanOrEqualTo(48), reason: reason);
    expect(size.width, greaterThanOrEqualTo(48), reason: reason);
  }
}

bool _isLiveRegion(WidgetTester t, Finder finder) =>
    t.getSemantics(finder).getSemanticsData().flagsCollection.isLiveRegion;

void main() {
  group('MA82 honesty labels', () {
    test('helpers byte-identical to surface constants, EN+BN', () {
      expect(callMediaHonestyLabel(), callMediaLabel);
      expect(callMediaHonestyLabel(bangla: true), callMediaLabelBn);
      expect(callFullHonestyLabel(), callSignallingLabel);
      expect(callFullHonestyLabel(bangla: true), callSignallingLabelBn);
      for (final label in [callMediaLabel, callSignallingLabel]) {
        expect(label, contains('Signalling only'));
        expect(label, contains('no audio/video media'));
        expect(label, contains('no TURN'));
        expect(label, contains('Camera and microphone are off by default'));
        expect(label, contains('explicit consent'));
      }
      expect(callSignallingLabel, contains('encryption is not active'));
      expect(callEncryptionLabel, contains('not active'));
      for (final label in [callMediaLabelBn, callSignallingLabelBn]) {
        expect(label, contains('শুধু সিগন্যালিং'));
        expect(label, contains('TURN নেই'));
        expect(label, contains('ক্যামেরা ও মাইক্রোফোন ডিফল্টভাবে বন্ধ'));
        expect(label, contains('স্পষ্ট সম্মতি'));
      }
      expect(callSignallingLabelBn, contains('এনক্রিপশন সক্রিয় নয়'));
    });

    test('no media/encryption claim copy in call UI source', () {
      for (final path in ['lib/call_screen.dart', 'lib/m04/calls.dart']) {
        final src = File(path).readAsStringSync();
        for (final banned in [
          'end-to-end encrypted',
          'E2EE',
          'secure call',
          'Continuing audio-only',
          'Answered audio-only',
          "'Audio-only'",
          'শুধু অডিওতে চলছে',
        ]) {
          expect(src, isNot(contains(banned)), reason: '$path: $banned');
        }
      }
    });
  });

  group('MA82 consent defaults', () {
    test('camera and microphone off by default everywhere', () async {
      final media = FakeCallMediaTransport();
      expect(media.muted, isTrue);
      expect(media.cameraEnabled, isFalse);
      final c = CallController(media: media);
      addTearDown(c.dispose);
      expect(c.muted, isTrue);
      expect(c.cameraOn, isFalse);
      expect(c.cameraConsentGiven, isFalse);
      // Video without consent: camera stays off, mic stays
      // off, and the note never claims audio is flowing.
      await c.startOutgoing(peerId: 'n', name: 'Nila', video: true);
      await c.remoteAccepted();
      expect(c.cameraOn, isFalse);
      expect(c.muted, isTrue);
      expect(media.muted, isTrue);
      expect(c.participants.first.muted, isTrue);
      expect(c.fallbackNote, contains('No audio/video media is flowing'));
      expect(c.fallbackNote, isNot(contains('audio-only')));
      // Explicit unmute is synthetic state only; ending the
      // call restores mic-off for the next call.
      await c.setMuted(false);
      expect(c.muted, isFalse);
      await c.endCall();
      expect(c.muted, isTrue);
      expect(media.muted, isTrue);
    });

    test('incoming defaults reset consent and mic', () async {
      final c = await syntheticIncomingCall();
      addTearDown(c.dispose);
      expect(c.muted, isTrue);
      expect(c.cameraOn, isFalse);
      expect(c.cameraConsentGiven, isFalse);
    });
  });

  group('MA82 synthetic surfaces at 360x720 / 2.5x', () {
    testWidgets('incoming BN: consent gate, honesty, >=48dp, '
        'live-region status', (t) async {
      _phone(t);
      final handle = t.ensureSemantics();
      final c = await syntheticIncomingCall();
      addTearDown(c.dispose);
      await t.pumpWidget(_app(IncomingCallExperience(controller: c)));
      await t.pump();
      expect(t.takeException(), isNull);
      expect(find.text(callMediaLabelBn), findsOneWidget);
      expect(find.text(callEncryptionLabelBn), findsOneWidget);
      expect(
        find.textContaining('ক্যামেরা ও মাইক্রোফোন ডিফল্টভাবে বন্ধ'),
        findsWidgets,
      );
      expect(
        _isLiveRegion(t, find.bySemanticsLabel(RegExp('আগত ভিডিও কল'))),
        isTrue,
      );
      final checkbox = t.widget<CheckboxListTile>(
        find.byType(CheckboxListTile),
      );
      expect(checkbox.value, isFalse);
      final video = find.ancestor(
        of: find.byIcon(Icons.videocam_outlined),
        matching: find.byType(FilledButton),
      );
      expect(t.widget<FilledButton>(video).onPressed, isNull);
      for (final en in ['Answer audio', 'Decline', 'Block', 'Report']) {
        expect(find.textContaining(en), findsNothing, reason: en);
      }
      _expect48(t, find.byType(FilledButton), 'incoming actions');
      _expect48(
        t,
        find.byWidgetPredicate((w) => w is TextButton),
        'block/report',
      );
      _expect48(t, find.byType(CheckboxListTile), 'consent tile');
      handle.dispose();
      await t.pumpWidget(const SizedBox());
    });

    testWidgets('group in-call BN: mic-off chip, unmute label, '
        'honesty, >=48dp', (t) async {
      _phone(t);
      final handle = t.ensureSemantics();
      final c = await syntheticGroupCall();
      addTearDown(c.dispose);
      expect(c.muted, isTrue);
      await t.pumpWidget(_app(InCallExperience(controller: c)));
      await t.pump();
      expect(t.takeException(), isNull);
      expect(find.text('মাইক্রোফোন বন্ধ'), findsOneWidget);
      expect(find.text('ক্যামেরা বন্ধ'), findsWidgets);
      expect(find.text(callMediaLabelBn), findsOneWidget);
      expect(find.text(callEncryptionLabelBn), findsOneWidget);
      // Mic starts off, so the control offers unmute (named
      // in Bangla semantics), never implying a live mic.
      expect(find.bySemanticsLabel('নীরবতা তুলুন'), findsOneWidget);
      expect(find.text('Microphone off'), findsNothing);
      expect(find.text('Unmute'), findsNothing);
      _expect48(t, find.byType(FilledButton), 'in-call controls');
      await t.drag(find.byType(SingleChildScrollView), const Offset(0, -900));
      await t.pump();
      expect(t.takeException(), isNull);
      handle.dispose();
      await t.pumpWidget(const SizedBox());
    });

    testWidgets('history BN: stored Unknown peer renders Bangla, '
        'callback tooltip named, >=48dp', (t) async {
      _phone(t);
      final store = CallHistoryStore()
        ..add(
          CallHistoryEntry(
            id: '1',
            peerName: 'Unknown',
            direction: CallDirection.incoming,
            video: false,
            reason: CallEndReason.missed,
            duration: Duration.zero,
            at: DateTime(2026, 12, 26),
          ),
        );
      await t.pumpWidget(
        _app(CallHistoryScreen(store: store, onCallback: (_) {})),
      );
      await t.pump();
      expect(t.takeException(), isNull);
      expect(find.text('অজানা'), findsOneWidget);
      expect(find.text('Unknown'), findsNothing);
      expect(find.byTooltip('অজানা-কে আবার কল করুন'), findsOneWidget);
      _expect48(t, find.byType(IconButton), 'history actions');
    });
  });

  group('MA82 call_screen at 360x720 / 2.5x', () {
    testWidgets('incoming video BN then EN switch re-renders '
        'local status at display time', (t) async {
      _phone(t);
      final handle = t.ensureSemantics();
      final ui = NetworkUiController();
      addTearDown(ui.dispose);
      Widget screen(AppLanguage language) => _app(
        IncomingCallScreen(
          controller: ui,
          callerName: 'Nila',
          video: true,
          synthetic: true,
        ),
        language: language,
      );
      await t.pumpWidget(screen(AppLanguage.bangla));
      await t.pump();
      expect(t.takeException(), isNull);
      expect(find.text(callSignallingLabelBn), findsOneWidget);
      expect(
        t.widget<CheckboxListTile>(find.byType(CheckboxListTile)).value,
        isFalse,
      );
      final accept = find.ancestor(
        of: find.byIcon(Icons.videocam_outlined),
        matching: find.byType(FilledButton),
      );
      expect(t.widget<FilledButton>(accept).onPressed, isNull);
      _expect48(t, find.byType(FilledButton), 'accept/decline');
      await t.ensureVisible(find.byType(Checkbox));
      await t.tap(find.byType(Checkbox));
      await t.pump();
      await t.ensureVisible(find.byIcon(Icons.videocam_outlined));
      await t.tap(find.byIcon(Icons.videocam_outlined));
      await t.pump();
      expect(find.textContaining('গৃহীত (কৃত্রিম ডেমো'), findsOneWidget);
      // Language switch: the retained outcome re-renders in
      // English instead of replaying capture-time Bangla.
      await t.pumpWidget(screen(AppLanguage.english));
      await t.pump();
      expect(t.takeException(), isNull);
      expect(
        find.text('Accepted (synthetic demo — no media is flowing)'),
        findsOneWidget,
      );
      expect(find.text(callSignallingLabel), findsOneWidget);
      expect(find.textContaining('গৃহীত'), findsNothing);
      handle.dispose();
      await t.pumpWidget(const SizedBox());
    });

    testWidgets('outgoing video consent dialog BN: default No '
        'places no call, Yes signals only', (t) async {
      _phone(t);
      final ui = NetworkUiController();
      addTearDown(ui.dispose);
      await t.pumpWidget(
        _app(
          Builder(
            builder: (context) => Scaffold(
              body: Center(
                child: FilledButton(
                  onPressed: () => startOutgoingCall(
                    context,
                    controller: ui,
                    calleeId: 'nila',
                    calleeName: 'Nila',
                    video: true,
                  ),
                  child: const Text('go'),
                ),
              ),
            ),
          ),
        ),
      );
      await t.tap(find.text('go'));
      await t.pumpAndSettle();
      expect(find.text('ভিডিও কল শুরু করবেন?'), findsOneWidget);
      expect(
        find.textContaining('ক্যামেরা ও মাইক্রোফোন বন্ধ থাকে'),
        findsOneWidget,
      );
      expect(find.textContaining('TURN বা কল এনক্রিপশন'), findsOneWidget);
      _expect48(t, find.byWidgetPredicate((w) => w is TextButton), 'dialog No');
      _expect48(t, find.byType(FilledButton), 'dialog Yes');
      await t.tap(find.text('না'));
      await t.pumpAndSettle();
      expect(find.text('go'), findsOneWidget);
      expect(find.byType(OutgoingCallScreen), findsNothing);
      // Explicit Yes: local preview only, full honesty footer.
      await t.tap(find.text('go'));
      await t.pumpAndSettle();
      await t.tap(find.text('হ্যাঁ, ভিডিও সংকেত পাঠান'));
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
      expect(find.byType(OutgoingCallScreen), findsOneWidget);
      expect(find.textContaining('কোনো কল করা হয়নি'), findsOneWidget);
      expect(find.text(callSignallingLabelBn), findsOneWidget);
      _expect48(t, find.byType(FilledButton), 'cancel call');
      await t.pumpWidget(const SizedBox());
    });
  });
}
