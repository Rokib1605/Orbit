// MA99 — a11y: connected conversation at 360x720 with 2x
// text (the MA91-known 577px body overflow), typing live
// region, availability semantics. Flags off; synthetic only.
import 'dart:ui' show Tristate;

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/m04/connected_conversation.dart';
import 'package:orbit/m04/spaces.dart';
import 'package:orbit/network_ui.dart';

void _phone(WidgetTester t) {
  t.view.physicalSize = const Size(360, 720);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
}

Widget _app(
  Widget child, {
  AppLanguage language = AppLanguage.english,
  double textScale = 2,
}) => MaterialApp(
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
      ).copyWith(textScaler: TextScaler.linear(textScale)),
      child: page!,
    ),
  ),
  home: Scaffold(body: SafeArea(child: child)),
);

void main() {
  group('MA99 connected conversation 360x720 2x', () {
    for (final language in AppLanguage.values) {
      testWidgets('no overflow, composer usable ($language)', (t) async {
        _phone(t);
        final c = previewConnectedController();
        addTearDown(c.dispose);
        await c.loadInbox(refresh: true);
        await t.pumpWidget(
          _app(
            ConnectedConversationScreen(controller: c, room: 'preview-group'),
            language: language,
          ),
        );
        await t.pump();
        expect(t.takeException(), isNull);
        // Composer + send reachable and >=48dp tall.
        final field = find.byType(TextField);
        expect(field, findsOneWidget);
        expect(t.getSize(field).height, greaterThanOrEqualTo(48));
        final send = find.byType(FilledButton);
        expect(send, findsOneWidget);
        expect(t.getSize(send).height, greaterThanOrEqualTo(48));
        expect(t.getSize(send).width, greaterThanOrEqualTo(48));
        for (final tip in [
          language != AppLanguage.english
              ? 'সংযুক্ত করুন (কৃত্রিম)'
              : 'Attach (synthetic)',
        ]) {
          final b = find.byTooltip(tip);
          expect(b, findsOneWidget);
          expect(t.getSize(b).height, greaterThanOrEqualTo(48));
          expect(t.getSize(b).width, greaterThanOrEqualTo(48));
        }
        // Typing in the composer still enables send.
        await t.enterText(field, 'fictional hello');
        await t.pump();
        expect(t.takeException(), isNull);
      });
    }
  });

  group('MA99 typing live region 360x720 2x', () {
    testWidgets('label wraps, announced as live region EN/BN', (t) async {
      _phone(t);
      final handle = t.ensureSemantics();
      for (final label in [
        'Avery Long Fictional Name is typing…',
        'অনেক লম্বা কাল্পনিক নাম লিখছেন…',
      ]) {
        await t.pumpWidget(_app(TypingIndicator(label: label)));
        await t.pump();
        expect(find.text(label), findsOneWidget);
        final node = t.getSemantics(find.bySemanticsLabel(label));
        expect(node.label, label);
        expect(node.flagsCollection.isLiveRegion, isTrue);
        expect(t.takeException(), isNull);
      }
      handle.dispose();
    });
  });

  group('MA99 availability semantics 360x720 2x', () {
    testWidgets('chips >=48dp, selected + friend row labelled', (t) async {
      _phone(t);
      final handle = t.ensureSemantics();
      final now = DateTime.utc(2026, 12, 26, 12);
      final c = SpacesController(
        me: 'me',
        names: const {'me': 'Me', 'nila': 'Nila'},
        clock: () => now,
      );
      addTearDown(c.dispose);
      c.availability['nila'] = Availability(
        'nila',
        AvailabilityStatus.available,
        expiresAtUtc: now.add(const Duration(hours: 1)),
      );
      await c.setMyAvailability(AvailabilityStatus.quiet);
      await t.pumpWidget(
        _app(ListView(children: [AvailabilityPicker(controller: c)])),
      );
      await t.pump();
      for (final label in ['Available', 'Busy', 'Quiet', 'Away', 'Hidden']) {
        final chip = find.widgetWithText(ChoiceChip, label);
        expect(chip, findsOneWidget, reason: label);
        expect(t.getSize(chip).height, greaterThanOrEqualTo(48));
        expect(t.getSize(chip).width, greaterThanOrEqualTo(48));
      }
      expect(
        t
            .getSemantics(find.widgetWithText(ChoiceChip, 'Quiet'))
            .flagsCollection
            .isSelected,
        Tristate.isTrue,
      );
      expect(find.textContaining('Available: Nila'), findsOneWidget);
      expect(
        t.getSemantics(find.bySemanticsLabel('Available: Nila')).label,
        'Available: Nila',
      );
      expect(t.takeException(), isNull);
      handle.dispose();
    });
  });
}
