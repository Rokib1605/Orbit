// M03 premium UI / onboarding / auth tests.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m03/auth/auth.dart';
import 'package:orbit/m03/components/design.dart';
import 'package:orbit/m03/inbox/inbox.dart';
import 'package:orbit/m03/onboarding/onboarding.dart';
import 'package:orbit/m03/profile/profile.dart';
import 'package:orbit/main.dart';
import 'package:orbit/store.dart';

final seed = File('assets/pilot.json').readAsStringSync();

Widget wrap(Widget child, {Brightness b = Brightness.dark, Size? size}) =>
    MaterialApp(
      theme: orbitTheme(Brightness.light),
      darkTheme: orbitTheme(Brightness.dark),
      themeMode: b == Brightness.dark ? ThemeMode.dark : ThemeMode.light,
      home: child,
    );

void main() {
  group('auth validation', () {
    test('email, BD phone, username, password, otp', () {
      expect(AuthValidation.email('a@b.co'), isNull);
      expect(AuthValidation.email('nope'), isNotNull);
      expect(AuthValidation.bdPhone('+8801712345678'), isNull);
      expect(AuthValidation.bdPhone('01712345678'), isNull);
      expect(AuthValidation.bdPhone('+8801212345678'), isNotNull);
      expect(AuthValidation.username('rokib_1'), isNull);
      expect(AuthValidation.username('Rokib'), isNotNull);
      expect(AuthValidation.password('short'), isNotNull);
      expect(AuthValidation.otp('123456'), isNull);
      expect(AuthValidation.otp('12345'), isNotNull);
    });

    test('mock adapter rules', () async {
      const mock = MockAuthAdapter(delay: Duration.zero);
      expect(
        (await mock.verifyOtp(destination: 'x', code: '123456')).ok,
        isTrue,
      );
      expect(
        (await mock.verifyOtp(destination: 'x', code: '000000')).error,
        AuthError.expiredOtp,
      );
      expect(await mock.usernameAvailable('orbit'), isFalse);
      expect(await mock.usernameAvailable('adda'), isFalse);
      expect(await mock.usernameAvailable('new_friend'), isTrue);
      expect(
        (await mock.signIn(
          identifier: 'offline@x.co',
          secret: 'secret1',
        )).error,
        AuthError.networkUnavailable,
      );
    });
  });

  group('onboarding + splash', () {
    testWidgets('three pages, next, get started', (t) async {
      var done = 0;
      await t.pumpWidget(wrap(OnboardingScreen(onFinish: () => done++)));
      expect(find.text('Your people, your Adda'), findsOneWidget);
      await t.tap(find.text('Next'));
      await t.pumpAndSettle();
      expect(find.text('More than messaging'), findsOneWidget);
      await t.tap(find.text('Next'));
      await t.pumpAndSettle();
      expect(find.text('Stay connected'), findsOneWidget);
      await t.tap(find.text('Get Started'));
      expect(done, 1);
    });

    testWidgets('skip finishes; reduced motion splash is fast', (t) async {
      var done = 0;
      await t.pumpWidget(
        wrap(OnboardingScreen(onFinish: () => done++, reducedMotion: true)),
      );
      await t.tap(find.text('Skip'));
      expect(done, 1);
      var splashed = 0;
      await t.pumpWidget(
        wrap(SplashScreen(onDone: () => splashed++, reducedMotion: true)),
      );
      await t.pump(const Duration(milliseconds: 400));
      expect(splashed, 1);
    });
  });

  group('auth flow', () {
    testWidgets('create account → OTP → username taken → profile → done', (
      t,
    ) async {
      var authed = 0;
      await t.pumpWidget(
        wrap(
          AuthFlow(
            gateway: const MockAuthAdapter(delay: Duration.zero),
            onAuthenticated: () => authed++,
            onSkipPreview: () {},
          ),
        ),
      );
      await t.tap(find.text('Create account'));
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextField).at(0), 'friend@example.com');
      await t.enterText(find.byType(TextField).at(1), '1712345678');
      await t.enterText(find.byType(TextField).at(2), 'password1');
      await t.tap(find.text('Continue with preview code'));
      await t.pumpAndSettle();
      expect(find.text('Enter preview code'), findsOneWidget);
      await t.enterText(find.byType(TextField).first, '000000');
      await t.tap(find.text('Check preview code'));
      await t.pumpAndSettle();
      expect(find.textContaining('expired'), findsOneWidget);
      await t.enterText(find.byType(TextField).first, '123456');
      await t.tap(find.text('Check preview code'));
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextField).first, 'orbit');
      await t.tap(find.text('Continue'));
      await t.pumpAndSettle();
      expect(find.textContaining('taken'), findsOneWidget);
      await t.enterText(find.byType(TextField).first, 'new_friend');
      await t.tap(find.text('Continue'));
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextField).at(0), 'New Friend');
      await t.tap(find.text('Finish'));
      await t.pumpAndSettle();
      await t.tap(find.text('Open Adda'));
      expect(authed, 1);
    });

    testWidgets('sign in invalid + offline errors, recovery', (t) async {
      await t.pumpWidget(
        wrap(
          AuthFlow(
            gateway: const MockAuthAdapter(delay: Duration.zero),
            onAuthenticated: () {},
            onSkipPreview: () {},
          ),
        ),
      );
      await t.tap(find.text('Sign in').first);
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextField).at(0), 'offline@example.com');
      await t.enterText(find.byType(TextField).at(1), 'password1');
      await t.tap(find.text('Sign in').last);
      await t.pumpAndSettle();
      expect(find.textContaining('Network unavailable'), findsOneWidget);
      await t.tap(find.textContaining('Forgot password'));
      await t.pumpAndSettle();
      expect(find.text('Recover account'), findsOneWidget);
    });
  });

  group('inbox row', () {
    testWidgets('same display name uses distinct conversation keys', (t) async {
      final pinned = <String>[];
      await t.pumpWidget(
        wrap(
          Scaffold(
            body: Column(
              children: [
                for (final id in ['room-a', 'room-b'])
                  InboxRow(
                    avatar: const CircleAvatar(),
                    data: InboxRowData(
                      roomId: id,
                      title: 'Study group',
                      preview: id,
                      timeLabel: '',
                    ),
                    onTap: () {},
                    onTogglePin: () => pinned.add(id),
                  ),
              ],
            ),
          ),
        ),
      );
      expect(find.byKey(const ValueKey('inbox-room-a')), findsOneWidget);
      expect(find.byKey(const ValueKey('inbox-room-b')), findsOneWidget);
      await t.fling(
        find.byKey(const ValueKey('inbox-room-b')),
        const Offset(600, 0),
        1600,
      );
      await t.pumpAndSettle();
      expect(pinned, ['room-b']);
      expect(t.takeException(), isNull);
    });

    testWidgets('swipe pin and mute, badge + draft shown', (t) async {
      t.view.physicalSize = const Size(360, 720);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      var pins = 0, mutes = 0;
      await t.pumpWidget(
        wrap(
          Scaffold(
            body: InboxRow(
              avatar: const CircleAvatar(child: Icon(Icons.person)),
              data: const InboxRowData(
                title: 'Friday Adda',
                preview: 'চলো! See you at five ✨',
                timeLabel: '3:58 PM',
                unread: 3,
                isDraft: true,
              ),
              onTap: () {},
              onTogglePin: () => pins++,
              onToggleMute: () => mutes++,
            ),
          ),
        ),
      );
      expect(find.text('3'), findsOneWidget);
      expect(find.textContaining('Draft ·'), findsOneWidget);
      await t.fling(find.text('Friday Adda'), const Offset(300, 0), 1200);
      await t.pumpAndSettle();
      expect(pins, 1);
      await t.fling(find.text('Friday Adda'), const Offset(-300, 0), 1200);
      await t.pumpAndSettle();
      expect(mutes, 1);
    });
  });

  group('settings + themes + sizes', () {
    testWidgets('appearance prefs update', (t) async {
      final prefs = AppearancePrefs();
      await t.pumpWidget(
        wrap(
          Scaffold(
            body: SettingsScreen(prefs: prefs, onLogout: () {}),
          ),
        ),
      );
      await t.tap(find.text('Light'));
      await t.pumpAndSettle();
      expect(prefs.themeMode, ThemeMode.light);
      await t.tap(find.text('Dark'));
      await t.pumpAndSettle();
      expect(prefs.themeMode, ThemeMode.dark);
    });

    for (final size in [
      const Size(320, 568),
      const Size(360, 720),
      const Size(390, 844),
      const Size(412, 915),
    ]) {
      testWidgets('app renders at $size dark+light, large text', (t) async {
        t.view.physicalSize = size;
        t.view.devicePixelRatio = 1;
        addTearDown(t.view.reset);
        for (final mode in [ThemeMode.dark, ThemeMode.light]) {
          final prefs = AppearancePrefs()..themeMode = mode;
          await t.pumpWidget(
            MediaQuery(
              data: MediaQueryData.fromView(
                t.view,
              ).copyWith(textScaler: const TextScaler.linear(1.3)),
              child: ProviderScopePreview(prefs: prefs),
            ),
          );
          await t.pumpAndSettle();
          expect(find.text('Chats'), findsWidgets, reason: '$size $mode');
          expect(t.takeException(), isNull, reason: '$size $mode');
        }
        await t.pump(const Duration(seconds: 1));
      });
    }

    testWidgets('navigation preserves tab state', (t) async {
      t.view.physicalSize = const Size(360, 720);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      await t.pumpWidget(const ProviderScopePreview());
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextField).first, 'speaker');
      await t.pumpAndSettle();
      await t.tap(find.text('Moments'));
      await t.pumpAndSettle();
      await t.tap(find.text('Chats').last);
      await t.pumpAndSettle();
      expect(find.text('speaker'), findsOneWidget);
      await t.pump(const Duration(seconds: 1));
    });
  });
}

/// preview() with appearance prefs for theme tests.
class ProviderScopePreview extends StatelessWidget {
  final AppearancePrefs? prefs;
  const ProviderScopePreview({super.key, this.prefs});

  @override
  Widget build(BuildContext context) {
    final store = OrbitStore(seed, now: () => DateTime(2026, 12, 20, 16, 0));
    return previewWithPrefs(store, prefs);
  }
}
