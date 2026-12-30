import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/alpha/phone_screen.dart';
import 'package:orbit/core/l10n.dart';

/// MA116 — remaining EN-only phone pairing copy renders EN/BN
/// at display time (EN byte-identical), incl. on language switch.
Widget _app(AppLanguage language) => MaterialApp(
  locale: language.locale,
  supportedLocales: const [Locale('en'), Locale('bn')],
  localizationsDelegates: const [
    GlobalMaterialLocalizations.delegate,
    GlobalWidgetsLocalizations.delegate,
    GlobalCupertinoLocalizations.delegate,
  ],
  builder: (context, page) =>
      AddaStringsScope(language: language, child: page!),
  home: const PhoneScreen(),
);

void main() {
  testWidgets('MA116 pairing EN unchanged', (t) async {
    await t.pumpWidget(_app(AppLanguage.english));
    expect(find.text('Adda   /   Alpha 1'), findsOneWidget);
    expect(find.text('Link your phone'), findsOneWidget);
    expect(
      find.textContaining('Connect to your laptop with USB forwarding'),
      findsOneWidget,
    );
    expect(find.text('Phone pairing code'), findsOneWidget);
    expect(find.text('Link phone'), findsOneWidget);
    expect(
      find.textContaining('Local test only · Use fictional data'),
      findsOneWidget,
    );
    expect(t.takeException(), isNull);
  });

  testWidgets('MA116 pairing BN, no EN chrome left, switch re-renders', (
    t,
  ) async {
    await t.pumpWidget(_app(AppLanguage.english));
    await t.pumpWidget(_app(AppLanguage.bangla));
    await t.pump();
    expect(find.text('Adda   /   আলফা ১'), findsOneWidget);
    expect(find.text('আপনার ফোন যুক্ত করুন'), findsOneWidget);
    expect(find.textContaining('USB ফরওয়ার্ডিং'), findsOneWidget);
    expect(find.text('ফোন যুক্ত করার কোড'), findsOneWidget);
    expect(find.text('ফোন যুক্ত করুন'), findsOneWidget);
    expect(find.textContaining('শুধু লোকাল পরীক্ষা'), findsOneWidget);
    for (final en in [
      'Link your phone',
      'Phone pairing code',
      'Link phone',
      'Alpha 1',
    ]) {
      expect(find.textContaining(en), findsNothing, reason: en);
    }
    // Heading semantics carry the Bangla title.
    final handle = t.ensureSemantics();
    expect(find.bySemanticsLabel('আপনার ফোন যুক্ত করুন'), findsOneWidget);
    handle.dispose();
    expect(t.takeException(), isNull);
  });
}
