import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/alpha/phone_screen.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/m03/auth/auth.dart';
import 'package:orbit/m03/onboarding/onboarding.dart';
import 'package:orbit/m03/profile/profile.dart';
import 'package:orbit/m04/settings.dart';

/// MA117 — partition screens not already covered: 360x720 at
/// 2x/2.5x EN/BN, no overflow, targets >=48dp. Headless
/// widget/semantics only; no TalkBack/device claim.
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

void _size(WidgetTester t) {
  t.view.physicalSize = const Size(360, 720);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.reset);
}

void main() {
  for (final language in [AppLanguage.english, AppLanguage.bangla]) {
    for (final scale in [2.0, 2.5]) {
      testWidgets('MA117 phone pairing $language ${scale}x', (t) async {
        _size(t);
        await t.pumpWidget(_app(const PhoneScreen(), language, scale));
        await t.pump();
        expect(t.takeException(), isNull);
        // Scan the whole scroll range: field, button and the
        // honesty footer must each build (reachable) at this
        // size/scale, with >=48dp targets when built.
        final scroll = t.state<ScrollableState>(find.byType(Scrollable).first);
        var sawField = false, sawButton = false, sawFooter = false;
        for (
          var offset = 0.0;
          offset <= scroll.position.maxScrollExtent + 300;
          offset += 300
        ) {
          scroll.position.jumpTo(
            offset.clamp(0, scroll.position.maxScrollExtent),
          );
          await t.pump();
          expect(t.takeException(), isNull);
          if (find.byType(TextField).evaluate().isNotEmpty) {
            sawField = true;
            expect(
              t.getSize(find.byType(TextField)).height,
              greaterThanOrEqualTo(48),
            );
          }
          if (find.bySubtype<FilledButton>().evaluate().isNotEmpty) {
            sawButton = true;
            expect(
              t.getSize(find.bySubtype<FilledButton>()).height,
              greaterThanOrEqualTo(48),
            );
          }
          if (find
              .textContaining(
                language == AppLanguage.bangla
                    ? 'এনক্রিপ্ট করা নয়'
                    : 'unencrypted',
              )
              .evaluate()
              .isNotEmpty) {
            sawFooter = true;
          }
        }
        expect(
          sawField && sawButton && sawFooter,
          isTrue,
          reason:
              'field=$sawField button=$sawButton footer=$sawFooter '
              'max=${scroll.position.maxScrollExtent}',
        );
      });

      testWidgets('MA117 help/blocked/data $language ${scale}x', (t) async {
        _size(t);
        for (final screen in <Widget>[
          const HelpAboutScreen(),
          BlockedUsersScreen(blockedNames: () => const {}, onUnblock: (_) {}),
          DataControlsScreen(localSummary: () => const {'Conversations': 1}),
        ]) {
          await t.pumpWidget(_app(screen, language, scale));
          await t.pump();
          expect(t.takeException(), isNull);
          for (final tile in find.byType(ListTile).evaluate()) {
            expect(
              t.getSize(find.byWidget(tile.widget)).height,
              greaterThanOrEqualTo(48),
            );
          }
          await t.drag(find.byType(ListView), const Offset(0, -600));
          await t.pump();
          expect(t.takeException(), isNull);
        }
      });
    }
  }

  testWidgets('MA117 profile language sheet 2.5x BN rows >=48dp', (t) async {
    _size(t);
    final prefs = AppearancePrefs()..language = 'বাংলা';
    await t.pumpWidget(
      _app(
        Scaffold(
          body: SettingsScreen(prefs: prefs, onLogout: () {}),
        ),
        AppLanguage.bangla,
        2.5,
      ),
    );
    await t.scrollUntilVisible(
      find.textContaining('বাংলা ·'),
      300,
      scrollable: find.byType(Scrollable).first,
    );
    await t.ensureVisible(find.textContaining('বাংলা ·'));
    await t.pump();
    await t.tap(
      find.ancestor(
        of: find.byIcon(Icons.language),
        matching: find.byType(ListTile),
      ),
    );
    await t.pumpAndSettle();
    expect(t.takeException(), isNull);
    for (final lang in ['English', 'বাংলা', 'English + বাংলা']) {
      final tile = find.ancestor(
        of: find.text(lang).last,
        matching: find.byType(ListTile),
      );
      expect(tile, findsOneWidget, reason: lang);
      expect(t.getSize(tile).height, greaterThanOrEqualTo(48), reason: lang);
    }
  });

  testWidgets('MA117 auth back/show-password targets >=48dp', (t) async {
    _size(t);
    await t.pumpWidget(
      _app(
        AuthFlow(
          gateway: const MockAuthAdapter(delay: Duration.zero),
          onAuthenticated: () {},
          onSkipPreview: () {},
        ),
        AppLanguage.english,
        1,
      ),
    );
    await t.tap(find.text('Create account'));
    await t.pumpAndSettle();
    expect(t.takeException(), isNull);
    final scroll = t.state<ScrollableState>(find.byType(Scrollable).first);
    for (final tip in ['Back', 'Show password']) {
      scroll.position.jumpTo(
        tip == 'Back' ? 0 : scroll.position.maxScrollExtent * 0.7,
      );
      await t.pump();
      final button = find.byTooltip(tip);
      expect(button, findsOneWidget, reason: tip);
      final size = t.getSize(button);
      expect(size.width, greaterThanOrEqualTo(48), reason: tip);
      expect(size.height, greaterThanOrEqualTo(48), reason: tip);
    }
  });
}
