import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/art.dart' as art;
import 'package:orbit/chrome_l10n.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/m02/theme.dart';
import 'package:orbit/m03/components/design.dart';

/// MA57 — visual token + Bangla widget tests.
///
/// Pins the midnight/panel/mint/lilac/gold identity across its
/// three declaration sites (art.dart constants, M02Colors,
/// OrbitColors) and the configurable AddaTokens/addaTheme, checks
/// WCAG AA contrast for every text-bearing token pair in all
/// brightness x accent combinations, and exercises the Bangla
/// chrome helpers in real widgets (scope switching, digits,
/// clock, avatar/state-panel/date-separator rendering).
void main() {
  group('MA57 identity tokens', () {
    test('midnight/panel/mint/lilac/gold agree across all sources', () {
      const midnight = Color(0xff0e151d);
      const panel = Color(0xff1d2732);
      const mint = Color(0xffa1f7d2);
      const lilac = Color(0xffc4b3ff);
      const gold = Color(0xfff9da82);

      // art.dart top-level constants.
      expect(art.night, midnight);
      expect(art.panel, panel);
      expect(art.mint, mint);
      expect(art.lilac, lilac);
      expect(art.gold, gold);

      // Legacy M02 palette.
      expect(M02Colors.night, midnight);
      expect(M02Colors.panel, panel);
      expect(M02Colors.mint, mint);
      expect(M02Colors.lilac, lilac);
      expect(M02Colors.gold, gold);

      // OrbitColors aliases.
      expect(OrbitColors.night, midnight);
      expect(OrbitColors.panel, panel);
      expect(OrbitColors.mint, mint);
      expect(OrbitColors.lilac, lilac);
      expect(OrbitColors.gold, gold);

      // The configurable theme carries the same identity: dark
      // mint-orbit scaffold is midnight, panels are panel,
      // primary is mint and secondary is lilac; gold is in the
      // sender/avatar palettes.
      final darkMint = addaTheme(Brightness.dark);
      expect(darkMint.scaffoldBackgroundColor, midnight);
      expect(darkMint.colorScheme.surface, midnight);
      expect(darkMint.colorScheme.surfaceContainerHigh, panel);
      expect(darkMint.colorScheme.primary, mint);
      expect(darkMint.colorScheme.secondary, lilac);
      final tokens = AddaTokens.forBrightness(
        Brightness.dark,
        AddaAccent.mintOrbit,
      );
      expect(tokens.bubbleOther, panel);
      expect(tokens.senderPalette, containsAll([mint, lilac, gold]));
      expect(tokens.avatarPalette, containsAll([mint, lilac, gold]));
    });

    test('lilac accent swaps primary/secondary and deepens scaffold', () {
      final darkLilac = addaTheme(
        Brightness.dark,
        accent: AddaAccent.lilacDusk,
      );
      expect(darkLilac.colorScheme.primary, const Color(0xffc4b3ff));
      expect(darkLilac.colorScheme.secondary, const Color(0xffa1f7d2));
      expect(darkLilac.scaffoldBackgroundColor, const Color(0xff100e1a));
      expect(
        darkLilac.colorScheme.surfaceContainerHigh,
        const Color(0xff211d33),
      );
      // Palette order follows the accent: lilac leads.
      final tokens = AddaTokens.forBrightness(
        Brightness.dark,
        AddaAccent.lilacDusk,
      );
      expect(tokens.senderPalette.first, const Color(0xffc4b3ff));
      expect(tokens.avatarPalette.first, const Color(0xffc4b3ff));
      final mintTokens = AddaTokens.forBrightness(
        Brightness.dark,
        AddaAccent.mintOrbit,
      );
      expect(mintTokens.senderPalette.first, const Color(0xffa1f7d2));
    });

    test('light themes use deep accents on pale scaffolds, white panels', () {
      final lightMint = addaTheme(Brightness.light);
      expect(lightMint.scaffoldBackgroundColor, const Color(0xfff4f7f5));
      expect(lightMint.colorScheme.primary, const Color(0xff0b6b52));
      expect(lightMint.colorScheme.surfaceContainerHigh, Colors.white);
      expect(lightMint.cardTheme.color, Colors.white);

      final lightLilac = addaTheme(
        Brightness.light,
        accent: AddaAccent.lilacDusk,
      );
      expect(lightLilac.scaffoldBackgroundColor, const Color(0xfff7f5ff));
      expect(lightLilac.colorScheme.primary, const Color(0xff5b3df0));
      expect(lightLilac.colorScheme.surfaceContainerHigh, Colors.white);
    });

    test('panel surfaces are wired through component themes (dark)', () {
      final theme = addaTheme(Brightness.dark);
      const panel = Color(0xff1d2732);
      expect(theme.cardTheme.color, panel);
      expect(theme.inputDecorationTheme.fillColor, panel);
      expect(theme.bottomSheetTheme.backgroundColor, panel);
      expect(theme.chipTheme.backgroundColor, panel);
      expect(theme.appBarTheme.backgroundColor, const Color(0xff0e151d));
      expect(theme.navigationBarTheme.indicatorColor, const Color(0xffa1f7d2));
      // Focus ring is a visible mint wash, not the invisible default.
      expect(theme.focusColor, const Color(0xffa1f7d2).withValues(alpha: .35));
    });

    test('spacing/radius/icon scales are monotonic; touch target 48', () {
      final spaces = [
        AddaSpace.xs,
        AddaSpace.sm,
        AddaSpace.md,
        AddaSpace.lg,
        AddaSpace.xl,
        AddaSpace.xxl,
      ];
      final radii = [
        AddaRadius.bubbleTight,
        AddaRadius.sm,
        AddaRadius.md,
        AddaRadius.lg,
        AddaRadius.bubble,
        AddaRadius.pill,
      ];
      final icons = [AddaIcon.sm, AddaIcon.md, AddaIcon.lg];
      for (final scale in [spaces, radii, icons]) {
        for (var i = 1; i < scale.length; i++) {
          expect(scale[i], greaterThan(scale[i - 1]));
        }
      }
      expect(AddaSpace.touchTarget, 48);
      final theme = addaTheme(Brightness.dark);
      expect(
        theme.iconButtonTheme.style?.minimumSize?.resolve({}),
        const Size.square(48),
      );
      expect(
        theme.filledButtonTheme.style?.minimumSize?.resolve({})?.height,
        48,
      );
      expect(theme.listTileTheme.minTileHeight, 48);
    });

    test('accent names round-trip; unknown names fall back to mint', () {
      expect(AddaAccent.fromName('lilacDusk'), AddaAccent.lilacDusk);
      expect(AddaAccent.fromName('mintOrbit'), AddaAccent.mintOrbit);
      expect(AddaAccent.fromName(null), AddaAccent.mintOrbit);
      expect(AddaAccent.fromName('goldRush'), AddaAccent.mintOrbit);
      expect(AddaAccent.mintOrbit.label, 'Mint orbit');
      expect(AddaAccent.lilacDusk.label, 'Lilac dusk');
    });

    test('copyWith replaces one token; lerp hits endpoints and midpoint', () {
      final a = AddaTokens.forBrightness(Brightness.dark, AddaAccent.mintOrbit);
      final b = AddaTokens.forBrightness(Brightness.dark, AddaAccent.lilacDusk);
      final copied = a.copyWith(bubbleMine: const Color(0xff000000));
      expect(copied.bubbleMine, const Color(0xff000000));
      expect(copied.bubbleOther, a.bubbleOther);
      expect(copied.accent, a.accent);

      expect(a.lerp(b, 0).bubbleMine, a.bubbleMine);
      expect(a.lerp(b, 1).bubbleMine, b.bubbleMine);
      expect(a.lerp(b, .49).accent, AddaAccent.mintOrbit);
      expect(a.lerp(b, .5).accent, AddaAccent.lilacDusk);
      expect(a.lerp(null, .5), same(a));
    });

    test('sender/avatar colours are deterministic palette members', () {
      for (final brightness in Brightness.values) {
        for (final accent in AddaAccent.values) {
          final tokens = AddaTokens.forBrightness(brightness, accent);
          for (final name in ['Nila', 'রকিব', '', '😀', 'a very long name']) {
            expect(tokens.senderPalette, contains(tokens.senderColor(name)));
            expect(tokens.avatarPalette, contains(tokens.avatarColor(name)));
            expect(tokens.senderColor(name), tokens.senderColor(name));
            expect(tokens.avatarColor(name), tokens.avatarColor(name));
          }
          expect(tokens.senderPalette.length, 5);
          expect(tokens.avatarPalette.length, 5);
          expect(tokens.senderPalette.toSet().length, 5);
        }
      }
    });
  });

  group('MA57 contrast', () {
    test('contrast helper: black/white 21, identical 1, symmetric', () {
      expect(addaContrastRatio(Colors.black, Colors.white), closeTo(21, .01));
      expect(addaContrastRatio(Colors.white, Colors.white), closeTo(1, .001));
      expect(
        addaContrastRatio(M02Colors.mint, M02Colors.night),
        closeTo(addaContrastRatio(M02Colors.night, M02Colors.mint), .001),
      );
      // The l10n copy of the helper agrees with the token copy.
      expect(
        contrastRatio(M02Colors.gold, M02Colors.panel),
        closeTo(addaContrastRatio(M02Colors.gold, M02Colors.panel), .001),
      );
      expect(meetsWcagAA(M02Colors.mint, M02Colors.night), isTrue);
      expect(meetsWcagAA(M02Colors.mint, Colors.white), isFalse);
    });

    test('mint/lilac/gold text meets AA on midnight and panel', () {
      for (final fg in [M02Colors.mint, M02Colors.lilac, M02Colors.gold]) {
        for (final bg in [M02Colors.night, M02Colors.panel]) {
          expect(
            addaContrastRatio(fg, bg),
            greaterThanOrEqualTo(4.5),
            reason: '$fg on $bg',
          );
        }
      }
      expect(
        addaContrastRatio(M02Colors.muted, M02Colors.panel),
        greaterThanOrEqualTo(4.5),
      );
    });

    test('every text-bearing token pair meets AA in all 4 themes', () {
      for (final brightness in Brightness.values) {
        for (final accent in AddaAccent.values) {
          final theme = addaTheme(brightness, accent: accent);
          final scheme = theme.colorScheme;
          final tokens = theme.extension<AddaTokens>()!;
          final label = '$brightness/$accent';
          final pairs = <String, (Color, Color)>{
            'onBubbleMine/bubbleMine': (tokens.onBubbleMine, tokens.bubbleMine),
            'onBubbleOther/bubbleOther': (
              tokens.onBubbleOther,
              tokens.bubbleOther,
            ),
            'bubbleMeta/bubbleMine': (tokens.bubbleMeta, tokens.bubbleMine),
            'bubbleMeta/bubbleOther': (tokens.bubbleMeta, tokens.bubbleOther),
            'onBanner/banner': (tokens.onBanner, tokens.bannerSurface),
            'primary/onPrimary': (scheme.onPrimary, scheme.primary),
            'onSurface/surface': (scheme.onSurface, scheme.surface),
            'onSurfaceVariant/surface': (
              scheme.onSurfaceVariant,
              scheme.surface,
            ),
            'onSurfaceVariant/panel': (
              scheme.onSurfaceVariant,
              scheme.surfaceContainerHigh,
            ),
            'primary/surface': (scheme.primary, scheme.surface),
          };
          pairs.forEach((name, pair) {
            expect(
              addaContrastRatio(pair.$1, pair.$2),
              greaterThanOrEqualTo(4.5),
              reason: '$label $name',
            );
          });
          for (final c in tokens.senderPalette) {
            expect(
              addaContrastRatio(c, tokens.bubbleOther),
              greaterThanOrEqualTo(4.5),
              reason: '$label sender $c',
            );
          }
          for (final c in tokens.avatarPalette) {
            expect(
              addaContrastRatio(AddaTokens.onAvatar, c),
              greaterThanOrEqualTo(4.5),
              reason: '$label avatar $c',
            );
          }
        }
      }
    });
  });

  group('MA57 Bangla strings and helpers', () {
    test('en/bn tables have identical keys and non-empty values', () {
      expect(AddaStrings.bn.keys.toSet(), AddaStrings.en.keys.toSet());
      final bengali = RegExp(r'[\u0980-\u09FF]');
      for (final entry in AddaStrings.bn.entries) {
        expect(entry.value.trim(), isNotEmpty, reason: entry.key);
        expect(
          bengali.hasMatch(entry.value),
          isTrue,
          reason: 'bn ${entry.key} has no Bengali script',
        );
      }
      for (final entry in AddaStrings.en.entries) {
        expect(entry.value.trim(), isNotEmpty, reason: entry.key);
        if (entry.key != 'languageWorking') {
          expect(
            bengali.hasMatch(entry.value),
            isFalse,
            reason: 'en ${entry.key} unexpectedly contains Bengali',
          );
        }
      }
    });

    test('language preference round-trips; mixed uses Bangla chrome', () {
      for (final language in AppLanguage.values) {
        expect(AppLanguage.fromPreference(language.label), language);
      }
      expect(AppLanguage.fromPreference(null), AppLanguage.english);
      expect(AppLanguage.fromPreference('Français'), AppLanguage.english);
      expect(AppLanguage.english.usesBanglaChrome, isFalse);
      expect(AppLanguage.bangla.usesBanglaChrome, isTrue);
      expect(AppLanguage.mixed.usesBanglaChrome, isTrue);
      expect(AppLanguage.bangla.locale, const Locale('bn'));
      expect(AppLanguage.mixed.locale, const Locale('bn'));
      expect(AppLanguage.english.locale, const Locale('en'));
    });

    test('get/navLabels localize, fall back to key for unknown', () {
      expect(AddaStrings.get(AppLanguage.english, 'chats'), 'Chats');
      expect(AddaStrings.get(AppLanguage.bangla, 'chats'), 'চ্যাট');
      expect(AddaStrings.get(AppLanguage.mixed, 'chats'), 'চ্যাট');
      expect(AddaStrings.get(AppLanguage.bangla, 'noSuchKey'), 'noSuchKey');
      expect(AddaStrings.navLabels(AppLanguage.english), [
        'Chats',
        'Live',
        'Moments',
        'Spaces',
        'Profile',
      ]);
      expect(AddaStrings.navLabels(AppLanguage.bangla), [
        'চ্যাট',
        'লাইভ',
        'মুহূর্ত',
        'স্পেস',
        'প্রোফাইল',
      ]);
    });

    test('bnDigits converts every digit, leaves other text untouched', () {
      expect(bnDigits('0123456789'), '০১২৩৪৫৬৭৮৯');
      expect(bnDigits('Room 12, 3.5 km'), 'Room ১২, ৩.৫ km');
      expect(bnDigits('-42'), '-৪২');
      expect(bnDigits(''), '');
      expect(bnDigits('ইতিমধ্যে ৫'), 'ইতিমধ্যে ৫');
      expect(bnDigits('no digits'), 'no digits');
    });

    test('bnClockLabel localizes digits and standalone AM/PM only', () {
      expect(bnClockLabel('4:05 PM'), '৪:০৫ অপরাহ্ণ');
      expect(bnClockLabel('11:59 AM'), '১১:৫৯ পূর্বাহ্ণ');
      // AM/PM inside a name must survive (MA53 guard).
      expect(bnClockLabel('CAM 4 PM'), 'CAM ৪ অপরাহ্ণ');
      expect(bnClockLabel('no clock'), 'no clock');
      expect(chromeFor(true, 'Chats', 'চ্যাট'), 'চ্যাট');
      expect(chromeFor(false, 'Chats', 'চ্যাট'), 'Chats');
    });

    test('theme carries Bangla font fallback and readable line heights', () {
      for (final brightness in Brightness.values) {
        final theme = addaTheme(brightness);
        expect(theme.textTheme.bodyLarge?.fontFamily, 'Roboto');
        expect(
          theme.textTheme.bodyLarge?.fontFamilyFallback,
          containsAll(['Noto Sans Bengali', 'Noto Color Emoji']),
        );
        expect(theme.textTheme.bodyLarge?.height, greaterThanOrEqualTo(1.4));
        expect(theme.textTheme.bodyMedium?.height, greaterThanOrEqualTo(1.4));
        expect(theme.textTheme.bodySmall?.height, greaterThanOrEqualTo(1.4));
      }
    });
  });

  group('MA57 Bangla widgets', () {
    Widget harness(AppLanguage language) => MaterialApp(
      theme: addaTheme(Brightness.dark),
      home: AddaStringsScope(
        language: language,
        child: Scaffold(
          body: Builder(
            builder: (context) => Column(
              children: [
                Text(context.tr('chats')),
                Text(chrome(context, 'Friends', 'বন্ধুরা')),
                Text(localizedDigits(context, '12 unread')),
                Text(localizedClockLabel(context, '4:05 PM')),
              ],
            ),
          ),
        ),
      ),
    );

    testWidgets('bn scope renders Bangla chrome, digits and clock', (
      tester,
    ) async {
      await tester.pumpWidget(harness(AppLanguage.bangla));
      expect(find.text('চ্যাট'), findsOneWidget);
      expect(find.text('বন্ধুরা'), findsOneWidget);
      expect(find.text('১২ unread'), findsOneWidget);
      expect(find.text('৪:০৫ অপরাহ্ণ'), findsOneWidget);
      expect(find.text('Chats'), findsNothing);
    });

    testWidgets('english scope is byte-identical English; switching works', (
      tester,
    ) async {
      await tester.pumpWidget(harness(AppLanguage.english));
      expect(find.text('Chats'), findsOneWidget);
      expect(find.text('Friends'), findsOneWidget);
      expect(find.text('12 unread'), findsOneWidget);
      expect(find.text('4:05 PM'), findsOneWidget);

      await tester.pumpWidget(harness(AppLanguage.mixed));
      expect(find.text('চ্যাট'), findsOneWidget);
      expect(find.text('বন্ধুরা'), findsOneWidget);
      expect(find.text('Chats'), findsNothing);

      await tester.pumpWidget(harness(AppLanguage.english));
      expect(find.text('Chats'), findsOneWidget);
      expect(find.text('চ্যাট'), findsNothing);
    });

    testWidgets('no scope defaults to English chrome', (tester) async {
      await tester.pumpWidget(
        MaterialApp(
          home: Builder(
            builder: (context) => Text(
              '${context.tr('settings')}|${chrome(context, 'Friends', 'বন্ধুরা')}',
            ),
          ),
        ),
      );
      expect(find.text('Settings|Friends'), findsOneWidget);
    });

    testWidgets('avatar: initials, palette colour, online semantics', (
      tester,
    ) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: addaTheme(Brightness.dark),
          home: const Scaffold(
            body: Row(
              children: [
                AddaAvatar(name: 'Nila Rahman', online: true),
                AddaAvatar(name: 'রকিব'),
                AddaAvatar(name: ''),
                AddaAvatar(name: '😀'),
              ],
            ),
          ),
        ),
      );
      expect(find.text('NR'), findsOneWidget);
      expect(find.text('?'), findsOneWidget);
      // Note: the initials Text merges into the semantics label
      // (announced redundantly after the name) — matched by
      // pattern rather than exact label.
      expect(
        find.bySemanticsLabel(RegExp(r'Nila Rahman, online')),
        findsOneWidget,
      );
      expect(find.bySemanticsLabel(RegExp('রকিব')), findsOneWidget);
      final tokens = AddaTokens.forBrightness(
        Brightness.dark,
        AddaAccent.mintOrbit,
      );
      for (final avatar in tester.widgetList<CircleAvatar>(
        find.byType(CircleAvatar),
      )) {
        expect(tokens.avatarPalette, contains(avatar.backgroundColor));
        final initials = avatar.child! as Text;
        expect(initials.style?.color, AddaTokens.onAvatar);
        expect(initials.data, isNotEmpty);
      }
      expect(tester.takeException(), isNull);
    });

    testWidgets('group avatar semantics carry Bangla title and count', (
      tester,
    ) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: addaTheme(Brightness.dark),
          home: const Scaffold(
            body: AddaGroupAvatar(
              title: 'পরিবার',
              memberNames: ['Nila', 'Farhan', 'Maya'],
            ),
          ),
        ),
      );
      expect(find.bySemanticsLabel('পরিবার, group, 3 members'), findsOneWidget);
      expect(find.byType(CircleAvatar), findsNWidgets(2));
      expect(tester.takeException(), isNull);
    });

    testWidgets('state panel: Bangla copy, action fires, 2.5x no overflow', (
      tester,
    ) async {
      var taps = 0;
      tester.view.physicalSize = const Size(360, 720);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        MaterialApp(
          theme: addaTheme(Brightness.dark),
          home: MediaQuery(
            data: const MediaQueryData(
              size: Size(360, 720),
              textScaler: TextScaler.linear(2.5),
            ),
            child: Scaffold(
              body: AddaStatePanel(
                icon: Icons.cloud_off_outlined,
                title: 'অফলাইন',
                body: 'সংযোগ ফিরে এলে বার্তা পাঠানো হবে।',
                actionLabel: 'আবার চেষ্টা করুন',
                onAction: () => taps++,
              ),
            ),
          ),
        ),
      );
      expect(find.text('অফলাইন'), findsOneWidget);
      expect(find.text('সংযোগ ফিরে এলে বার্তা পাঠানো হবে।'), findsOneWidget);
      await tester.ensureVisible(find.text('আবার চেষ্টা করুন'));
      await tester.tap(find.text('আবার চেষ্টা করুন'));
      expect(taps, 1);
      expect(tester.takeException(), isNull);
    });

    testWidgets('date separator renders Bangla label on token pill', (
      tester,
    ) async {
      await tester.pumpWidget(
        MaterialApp(
          theme: addaTheme(Brightness.dark),
          home: const Scaffold(body: AddaDateSeparator('আজ')),
        ),
      );
      expect(find.text('আজ'), findsOneWidget);
      final pill = tester
          .widgetList<Container>(find.byType(Container))
          .firstWhere((c) => c.decoration is BoxDecoration);
      final decoration = pill.decoration! as BoxDecoration;
      expect(decoration.color, const Color(0xff2a3644));
      expect(decoration.borderRadius, BorderRadius.circular(AddaRadius.pill));
    });
  });
}
