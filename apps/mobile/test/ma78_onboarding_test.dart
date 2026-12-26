// MA78 — onboarding / auth-entry comfort, Bangla, honesty.
//
// Pins: EN/BN copy on splash, all three onboarding pages and
// every auth step; working entry language chips (they used to
// toggle only their own selected state while all copy stayed
// English) reported to the caller for persistence; honest
// preview state (no verified-identity, E2EE, SMS/email-code,
// recovery, discoverability or photo-upload claims — the OTP
// step was "Verify it is you" with a "Resend code" button for
// a code that is never sent, and recovery collected an
// identifier for a mock that silently "succeeded"); heading /
// page-indicator / selected / disabled semantics; and
// 360x720 at 2.5x text with >=48dp targets and buttons that
// grow instead of clipping long EN/BN labels. Flags off,
// fictional data only, local only.
import 'dart:io';
import 'dart:ui' show Tristate;

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/m03/auth/auth.dart';
import 'package:orbit/m03/components/design.dart';
import 'package:orbit/m03/onboarding/onboarding.dart';

void _phone(WidgetTester t) {
  t.view.physicalSize = const Size(360, 720);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
}

Widget _app(
  Widget home, {
  AppLanguage language = AppLanguage.english,
  double scale = 1,
  Brightness brightness = Brightness.dark,
}) => MaterialApp(
  theme: orbitTheme(brightness),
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
  home: home,
);

Widget _auth({
  ValueChanged<String>? onLanguageChanged,
  VoidCallback? onAuthenticated,
}) => AuthFlow(
  gateway: const MockAuthAdapter(delay: Duration.zero),
  onAuthenticated: onAuthenticated ?? () {},
  onSkipPreview: () {},
  onLanguageChanged: onLanguageChanged,
);

Future<void> _scrollTo(WidgetTester t, Finder finder) async {
  await t.scrollUntilVisible(
    finder,
    160,
    scrollable: find.byType(Scrollable).first,
  );
  await t.pumpAndSettle();
}

void _expect48(WidgetTester t, Finder finder, String reason) {
  expect(finder, findsWidgets, reason: reason);
  for (final e in finder.evaluate()) {
    final size = t.getSize(find.byWidget(e.widget));
    expect(size.height, greaterThanOrEqualTo(48), reason: reason);
    expect(size.width, greaterThanOrEqualTo(48), reason: reason);
  }
}

void main() {
  group('MA78 source audit', () {
    test('no dishonest entry claims outside comments', () {
      for (final path in [
        'lib/m03/onboarding/onboarding.dart',
        'lib/m03/auth/auth.dart',
      ]) {
        final code = File(path)
            .readAsLinesSync()
            .where((l) => !l.trimLeft().startsWith('//'))
            .join('\n');
        for (final banned in [
          'Verify it is you',
          'Verification code',
          'Resend code',
          'Friends will find you',
          'Profile picture',
          'Start recovery',
          'end-to-end encrypted conversations',
          'securely encrypted',
        ]) {
          expect(code, isNot(contains(banned)), reason: '$path/$banned');
        }
        // "verified identity" only negated or gated on a
        // future condition ("until verified identity and
        // encryption gates pass"), never claimed present.
        for (final m in RegExp('verified identity').allMatches(code)) {
          final before = code.substring(m.start - 30, m.start);
          expect(
            before.contains('not ') || before.contains('until '),
            isTrue,
            reason: '$path verified-identity claim: ...$before',
          );
        }
      }
      final auth = File('lib/m03/auth/auth.dart').readAsStringSync();
      expect(auth, contains('No SMS or email code was sent'));
      expect(auth, contains('কোনো SMS বা ইমেইল কোড পাঠানো হয়নি'));
      expect(auth, contains('no photo is uploaded'));
      expect(auth, contains('কোনো ছবি আপলোড হয় না'));
    });
  });

  group('MA78 onboarding', () {
    testWidgets('BN 360x720 2.5x: copy, heading, indicator, targets', (
      t,
    ) async {
      final handle = t.ensureSemantics();
      _phone(t);
      var done = 0;
      await t.pumpWidget(
        _app(
          OnboardingScreen(onFinish: () => done++),
          language: AppLanguage.bangla,
          scale: 2.5,
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('আপনার মানুষ, আপনার আড্ডা'), findsOneWidget);
      expect(
        find.textContaining('এন্ড-টু-এন্ড এনক্রিপ্টেড নয়'),
        findsOneWidget,
      );
      expect(find.text('এড়িয়ে যান'), findsOneWidget);
      expect(find.text('পরবর্তী'), findsOneWidget);
      expect(find.text('Your people, your Adda'), findsNothing);
      // Page title is a heading; dots announce the position.
      final title = t.getSemantics(find.text('আপনার মানুষ, আপনার আড্ডা'));
      expect(title.getSemanticsData().flagsCollection.isHeader, isTrue);
      expect(
        find.bySemanticsLabel('৩টির মধ্যে ১ নম্বর পৃষ্ঠা'),
        findsOneWidget,
      );
      _expect48(t, find.byType(ChoiceChip), 'language chips >=48dp');
      _expect48(t, find.text('এড়িয়ে যান'), 'skip >=48dp');
      // Next grows past the old fixed 54dp instead of clipping.
      final next = find.ancestor(
        of: find.text('পরবর্তী'),
        matching: find.byWidgetPredicate((w) => w is ButtonStyleButton),
      );
      expect(t.getSize(next.first).height, greaterThan(54));
      expect(t.takeException(), isNull);

      await t.tap(find.text('পরবর্তী'));
      await t.pumpAndSettle();
      expect(find.text('শুধু মেসেজিং নয়'), findsOneWidget);
      // Page 2 no longer promises sharing/upload.
      expect(find.textContaining('কিছু শেয়ার বা আপলোড হয়নি'), findsOneWidget);
      expect(
        find.bySemanticsLabel('৩টির মধ্যে ২ নম্বর পৃষ্ঠা'),
        findsOneWidget,
      );
      await t.tap(find.text('পরবর্তী'));
      await t.pumpAndSettle();
      expect(find.text('সংযুক্ত থাকুন'), findsOneWidget);
      expect(find.textContaining('আসল অ্যাকাউন্ট সমর্থিত নয়'), findsOneWidget);
      await t.tap(find.text('শুরু করুন'));
      expect(done, 1);
      expect(t.takeException(), isNull);
      handle.dispose();
    });

    testWidgets('language chip retranslates and reports the pick', (t) async {
      _phone(t);
      final picks = <String>[];
      await t.pumpWidget(
        _app(OnboardingScreen(onFinish: () {}, onLanguageChanged: picks.add)),
      );
      await t.pumpAndSettle();
      expect(find.text('Your people, your Adda'), findsOneWidget);
      expect(
        find.textContaining('nothing is shared or uploaded'),
        findsNothing,
      );
      await t.tap(find.text('বাংলা'));
      await t.pumpAndSettle();
      expect(find.text('আপনার মানুষ, আপনার আড্ডা'), findsOneWidget);
      expect(find.text('পরবর্তী'), findsOneWidget);
      expect(picks, ['বাংলা']);
      await t.tap(find.text('English'));
      await t.pumpAndSettle();
      expect(find.text('Your people, your Adda'), findsOneWidget);
      expect(find.text('Next'), findsOneWidget);
      expect(picks, ['বাংলা', 'English']);
    });

    testWidgets('splash BN tagline at 2.5x, no overflow', (t) async {
      _phone(t);
      await t.pumpWidget(
        _app(
          SplashScreen(onDone: () {}, reducedMotion: true),
          language: AppLanguage.bangla,
          scale: 2.5,
        ),
      );
      await t.pump();
      expect(find.text('আপনার মানুষ, আপনার আড্ডা'), findsOneWidget);
      expect(t.takeException(), isNull);
      await t.pump(const Duration(milliseconds: 400));
    });
  });

  group('MA78 auth entry', () {
    testWidgets('BN welcome 360x720 2.5x: honest copy, disabled provider', (
      t,
    ) async {
      final handle = t.ensureSemantics();
      _phone(t);
      await t.pumpWidget(
        _app(_auth(), language: AppLanguage.bangla, scale: 2.5),
      );
      await t.pumpAndSettle();
      expect(find.text('আড্ডায় স্বাগতম'), findsOneWidget);
      expect(find.text('Welcome to Adda'), findsNothing);
      await t.drag(find.byType(ListView), const Offset(0, -600));
      await t.pumpAndSettle();
      _expect48(t, find.byType(ChoiceChip), 'language chips >=48dp');
      await _scrollTo(t, find.text('অ্যাকাউন্ট তৈরি করুন'));
      expect(find.text('অ্যাকাউন্ট তৈরি করুন'), findsOneWidget);
      await _scrollTo(t, find.textContaining('যাচাইকৃত প্রদানকারী'));
      final provider = t.getSemantics(
        find.textContaining('যাচাইকৃত প্রদানকারী'),
      );
      expect(provider.getSemanticsData().flagsCollection.isButton, isTrue);
      expect(
        provider.getSemanticsData().flagsCollection.isEnabled,
        isNot(Tristate.isTrue),
      );
      await _scrollTo(t, find.text('লোকাল প্রিভিউতে যান'));
      expect(find.textContaining('যাচাইকৃত পরিচয় নয়'), findsWidgets);
      expect(t.takeException(), isNull);
      handle.dispose();
    });

    testWidgets('welcome chip retranslates flow + validation error', (t) async {
      _phone(t);
      final picks = <String>[];
      await t.pumpWidget(_app(_auth(onLanguageChanged: picks.add)));
      await t.pumpAndSettle();
      expect(find.text('Welcome to Adda'), findsOneWidget);
      await t.tap(find.text('বাংলা'));
      await t.pumpAndSettle();
      expect(find.text('আড্ডায় স্বাগতম'), findsOneWidget);
      expect(find.text('Create account'), findsNothing);
      expect(picks, ['বাংলা']);
      await t.tap(find.text('অ্যাকাউন্ট তৈরি করুন'));
      await t.pumpAndSettle();
      expect(find.text('ইমেইল'), findsOneWidget);
      expect(find.text('ফোন নম্বর'), findsOneWidget);
      expect(find.textContaining('আসল পাসওয়ার্ড দেবেন না'), findsOneWidget);
      await _scrollTo(t, find.text('প্রিভিউ কোড দিয়ে চালিয়ে যান'));
      await t.tap(find.text('প্রিভিউ কোড দিয়ে চালিয়ে যান'));
      await t.pumpAndSettle();
      expect(find.text('সঠিক ইমেইল ঠিকানা দিন'), findsOneWidget);
      expect(find.text('Enter a valid email address'), findsNothing);
    });

    testWidgets('EN honest flow: preview code, username, profile, done', (
      t,
    ) async {
      final handle = t.ensureSemantics();
      _phone(t);
      var authed = 0;
      await t.pumpWidget(_app(_auth(onAuthenticated: () => authed++)));
      await t.pumpAndSettle();
      await t.tap(find.text('Create account'));
      await t.pumpAndSettle();
      expect(
        find.textContaining('do not enter a real password'),
        findsOneWidget,
      );
      await t.enterText(find.byType(TextField).at(0), 'friend@example.com');
      await t.enterText(find.byType(TextField).at(1), '1712345678');
      await t.enterText(find.byType(TextField).at(2), 'password1');
      await _scrollTo(t, find.text('Continue with preview code'));
      await t.tap(find.text('Continue with preview code'));
      await t.pumpAndSettle();
      expect(find.text('Enter preview code'), findsOneWidget);
      expect(
        find.textContaining('No SMS or email code was sent'),
        findsOneWidget,
      );
      expect(
        find.textContaining('does not verify your identity'),
        findsOneWidget,
      );
      expect(find.textContaining('Resend'), findsNothing);
      expect(find.textContaining('Nothing is sent'), findsOneWidget);
      await t.enterText(find.byType(TextField).first, '123456');
      await t.tap(find.text('Check preview code'));
      await t.pumpAndSettle();
      expect(
        find.textContaining('friends cannot find you by it yet'),
        findsOneWidget,
      );
      expect(find.textContaining('nothing is uploaded'), findsOneWidget);
      await t.enterText(find.byType(TextField).first, 'new_friend');
      await t.tap(find.text('Continue'));
      await t.pumpAndSettle();
      expect(find.textContaining('no photo is uploaded'), findsWidgets);
      expect(
        find.text('Colour icon preview — no photo upload'),
        findsOneWidget,
      );
      final opt2 = t.getSemantics(
        find.bySemanticsLabel('Colour icon option 2'),
      );
      expect(opt2.getSemanticsData().flagsCollection.isButton, isTrue);
      await t.tap(find.bySemanticsLabel('Colour icon option 2'));
      await t.pumpAndSettle();
      final opt2After = t.getSemantics(
        find.bySemanticsLabel('Colour icon option 2'),
      );
      expect(
        opt2After.getSemanticsData().flagsCollection.isSelected,
        Tristate.isTrue,
      );
      await t.enterText(find.byType(TextField).at(0), 'New Friend');
      await _scrollTo(t, find.text('Finish'));
      await t.tap(find.text('Finish'));
      await t.pumpAndSettle();
      expect(find.textContaining('not a verified account'), findsOneWidget);
      expect(find.textContaining('nothing was uploaded'), findsOneWidget);
      await _scrollTo(t, find.text('Open Adda'));
      await t.tap(find.text('Open Adda'));
      expect(authed, 1);
      handle.dispose();
    });

    testWidgets('recovery collects nothing and is disabled; '
        'password toggle labelled', (t) async {
      final handle = t.ensureSemantics();
      _phone(t);
      await t.pumpWidget(_app(_auth()));
      await t.pumpAndSettle();
      await _scrollTo(t, find.text('Sign in').first);
      await t.tap(find.text('Sign in').first);
      await t.pumpAndSettle();
      expect(find.textContaining('not verified identity'), findsWidgets);
      // Password starts obscured; toggle has a tooltip label.
      TextField secret() => t.widget<TextField>(find.byType(TextField).at(1));
      expect(secret().obscureText, isTrue);
      await t.tap(find.byTooltip('Show password'));
      await t.pumpAndSettle();
      expect(secret().obscureText, isFalse);
      await _scrollTo(t, find.textContaining('Forgot password'));
      await t.tap(find.textContaining('Forgot password'));
      await t.pumpAndSettle();
      expect(find.text('Recover account'), findsOneWidget);
      expect(find.byType(TextField), findsNothing);
      final recovery = t.getSemantics(
        find.text('Recovery not available in this preview'),
      );
      expect(
        recovery.getSemanticsData().flagsCollection.isEnabled,
        isNot(Tristate.isTrue),
      );
      await _scrollTo(t, find.text('Back to sign in'));
      await t.tap(find.text('Back to sign in'));
      await t.pumpAndSettle();
      expect(find.text('Sign in'), findsWidgets);
      handle.dispose();
    });

    testWidgets('BN create + preview-code steps at 2.5x, no overflow', (
      t,
    ) async {
      _phone(t);
      await t.pumpWidget(
        _app(_auth(), language: AppLanguage.bangla, scale: 2.5),
      );
      await t.pumpAndSettle();
      await _scrollTo(t, find.text('অ্যাকাউন্ট তৈরি করুন'));
      await t.ensureVisible(find.text('অ্যাকাউন্ট তৈরি করুন'));
      await t.pumpAndSettle();
      await t.tap(find.text('অ্যাকাউন্ট তৈরি করুন'));
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
      expect(find.text('অ্যাকাউন্ট তৈরি করুন'), findsOneWidget);
      // MA78: the new step opens at the top (heading visible),
      // not at the welcome step's scroll offset.
      expect(t.getTopLeft(find.text('অ্যাকাউন্ট তৈরি করুন')).dy, lessThan(200));
      // ListView builds lazily at 2.5x and unbuilds fields
      // scrolled past: reveal by label, enter, move on.
      Future<void> enterByLabel(String label, String value) async {
        for (var i = 0; i < 8 && find.text(label).evaluate().isEmpty; i++) {
          await t.drag(find.byType(ListView), const Offset(0, -300));
          await t.pumpAndSettle();
        }
        final field = find.ancestor(
          of: find.text(label),
          matching: find.byType(TextField),
        );
        expect(field, findsOneWidget, reason: label);
        await t.ensureVisible(field);
        await t.pumpAndSettle();
        await t.enterText(field, value);
      }

      await enterByLabel('ইমেইল', 'a@b.co');
      await enterByLabel('ফোন নম্বর', '1712345678');
      await enterByLabel('পাসওয়ার্ড', 'password1');
      await _scrollTo(t, find.text('প্রিভিউ কোড দিয়ে চালিয়ে যান'));
      // Long BN label grows the button instead of clipping.
      final button = find.ancestor(
        of: find.text('প্রিভিউ কোড দিয়ে চালিয়ে যান'),
        matching: find.byWidgetPredicate((w) => w is ButtonStyleButton),
      );
      expect(t.getSize(button.first).height, greaterThan(54));
      await t.tap(find.text('প্রিভিউ কোড দিয়ে চালিয়ে যান'));
      await t.pumpAndSettle();
      expect(find.text('প্রিভিউ কোড দিন'), findsOneWidget);
      expect(
        find.textContaining('কোনো SMS বা ইমেইল কোড পাঠানো হয়নি'),
        findsOneWidget,
      );
      expect(find.textContaining('পরিচয় যাচাই হয় না'), findsOneWidget);
      expect(t.takeException(), isNull);
    });

    testWidgets('OrbitButton long BN label grows at 2.5x (light)', (t) async {
      _phone(t);
      await t.pumpWidget(
        _app(
          Scaffold(
            body: Padding(
              padding: const EdgeInsets.all(24),
              child: OrbitButton(
                label: 'এই প্রিভিউতে পুনরুদ্ধার পাওয়া যাচ্ছে না',
                onPressed: () {},
              ),
            ),
          ),
          language: AppLanguage.bangla,
          scale: 2.5,
          brightness: Brightness.light,
        ),
      );
      await t.pumpAndSettle();
      final button = find.byType(FilledButton);
      expect(t.getSize(button).height, greaterThan(54));
      expect(t.takeException(), isNull);
    });
  });
}
