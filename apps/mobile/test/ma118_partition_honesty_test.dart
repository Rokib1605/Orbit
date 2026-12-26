import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/m03/inbox/inbox.dart';
import 'package:orbit/m03/onboarding/onboarding.dart';
import 'package:orbit/m03/profile/profile.dart';
import 'package:orbit/m04/settings.dart';

/// MA118 — honesty qualifiers in this partition: queued is not
/// delivered, local preference is not push, privacy enforcement
/// is on-device only. EN and BN carry the same qualifier.
Widget _app(Widget child, AppLanguage language) => MaterialApp(
  locale: language.locale,
  supportedLocales: const [Locale('en'), Locale('bn')],
  localizationsDelegates: const [
    GlobalMaterialLocalizations.delegate,
    GlobalWidgetsLocalizations.delegate,
    GlobalCupertinoLocalizations.delegate,
  ],
  builder: (context, page) =>
      AddaStringsScope(language: language, child: page!),
  home: child,
);

void main() {
  for (final (language, offline, queued) in [
    (
      AppLanguage.english,
      'You are offline.',
      'Queued messages are not delivered yet',
    ),
    (AppLanguage.bangla, 'আপনি অফলাইন।', 'সারিতে থাকা বার্তা এখনো পৌঁছায়নি'),
  ]) {
    testWidgets('MA118 offline banner not-delivered $language', (t) async {
      await t.pumpWidget(
        _app(
          Scaffold(
            body: ListView(children: const [ConnectionBanner(offline: true)]),
          ),
          language,
        ),
      );
      expect(find.textContaining(offline), findsOneWidget);
      expect(find.textContaining(queued), findsOneWidget);
      expect(find.textContaining('Messages will send'), findsNothing);
    });
  }

  for (final (language, off, privacy) in [
    (
      AppLanguage.english,
      'Off — local preference; push delivery not active yet',
      'on this device; server enforcement arrives with verified accounts',
    ),
    (
      AppLanguage.bangla,
      'বন্ধ — লোকাল পছন্দ; পুশ ডেলিভারি এখনো সক্রিয় নয়',
      'এই ডিভাইসে; সার্ভার কার্যকরকরণ যাচাই করা অ্যাকাউন্টের সঙ্গে আসবে',
    ),
  ]) {
    testWidgets('MA118 profile qualifiers $language', (t) async {
      t.view.physicalSize = const Size(360, 720);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      final prefs = AppearancePrefs()..notifications = false;
      await t.pumpWidget(
        _app(
          Scaffold(
            body: SettingsScreen(
              prefs: prefs,
              onPrivacy: () {},
              onLogout: () {},
            ),
          ),
          language,
        ),
      );
      await t.scrollUntilVisible(
        find.textContaining(off),
        300,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.textContaining(off), findsOneWidget);
      await t.scrollUntilVisible(
        find.textContaining(privacy),
        300,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.textContaining(privacy), findsOneWidget);
      expect(t.takeException(), isNull);
    });
  }

  test('MA118 unknown audit id generic, raw never echoed', () {
    for (final bangla in [false, true]) {
      final label = settingAuditLabel('raw-secret-id', bangla: bangla);
      expect(label, bangla ? 'শুধু প্রিভিউ' : 'Preview only');
      expect(label, isNot(contains('raw-secret-id')));
    }
    expect(
      settingAuditLabel('encryption'),
      'End-to-end encryption is not active yet',
    );
    expect(
      settingAuditLabel('encryption', bangla: true),
      'এন্ড-টু-এন্ড এনক্রিপশন এখনো চালু হয়নি',
    );
  });
}
