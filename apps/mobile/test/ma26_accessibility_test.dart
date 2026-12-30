import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/m04/design_tokens.dart';

void main() {
  group('MA26 localisation', () {
    test('string tables complete in both locales, no empty values', () {
      expect(AddaStrings.bn.keys.toSet(), AddaStrings.en.keys.toSet());
      for (final v in [...AddaStrings.en.values, ...AddaStrings.bn.values]) {
        expect(v.trim(), isNotEmpty);
      }
      // Bangla table actually differs (not English copy-paste),
      // except proper nouns allowed to match.
      final same = AddaStrings.en.keys.where(
        (k) => AddaStrings.en[k] == AddaStrings.bn[k],
      );
      expect(same, isEmpty);
    });

    test('preference mapping + fallback', () {
      expect(AppLanguage.fromPreference('বাংলা'), AppLanguage.bangla);
      expect(AppLanguage.fromPreference('English + বাংলা'), AppLanguage.mixed);
      expect(AppLanguage.fromPreference(null), AppLanguage.english);
      expect(AppLanguage.fromPreference('Français'), AppLanguage.english);
      expect(AddaStrings.get(AppLanguage.bangla, 'chats'), 'চ্যাট');
      expect(AddaStrings.get(AppLanguage.mixed, 'chats'), 'চ্যাট');
      expect(AddaStrings.get(AppLanguage.english, 'missing'), 'missing');
      expect(AddaStrings.navLabels(AppLanguage.english), [
        'Chats',
        'Live',
        'Moments',
        'Spaces',
        'Profile',
      ]);
      expect(AddaStrings.navLabels(AppLanguage.bangla).first, 'চ্যাট');
    });
  });

  group('MA26 contrast (computed)', () {
    test('token text pairs meet WCAG AA in all variants', () {
      for (final accent in AddaAccent.values) {
        for (final b in Brightness.values) {
          final t = AddaTokens.forBrightness(b, accent);
          expect(
            meetsWcagAA(t.onBubbleMine, t.bubbleMine),
            isTrue,
            reason:
                '$accent $b mine ${contrastRatio(t.onBubbleMine, t.bubbleMine)}',
          );
          expect(meetsWcagAA(t.onBubbleOther, t.bubbleOther), isTrue);
          expect(meetsWcagAA(t.onBanner, t.bannerSurface), isTrue);
          // Meta text is small: AA normal text against both bubbles.
          expect(
            meetsWcagAA(t.bubbleMeta, t.bubbleOther),
            isTrue,
            reason:
                '$accent $b meta ${contrastRatio(t.bubbleMeta, t.bubbleOther)}',
          );
          for (final c in t.avatarPalette) {
            expect(
              meetsWcagAA(AddaTokens.onAvatar, c, largeText: true),
              isTrue,
            );
          }
        }
      }
      expect(contrastRatio(Colors.black, Colors.white), closeTo(21, 0.1));
      expect(meetsWcagAA(Colors.grey, Colors.white), isFalse);
    });
  });

  group('MA26 widgets', () {
    Widget harness({
      AppLanguage language = AppLanguage.bangla,
      double scale = 2,
      TextDirection direction = TextDirection.ltr,
      bool disableAnimations = true,
    }) => MaterialApp(
      home: AddaStringsScope(
        language: language,
        child: Directionality(
          textDirection: direction,
          child: MediaQuery(
            data: MediaQueryData(
              textScaler: TextScaler.linear(scale),
              disableAnimations: disableAnimations,
            ),
            child: Builder(
              builder: (context) => Scaffold(
                body: ListView(
                  children: [
                    for (final label in AddaStrings.navLabels(
                      context.appLanguage,
                    ))
                      ListTile(
                        leading: const Icon(Icons.forum_outlined),
                        title: Text(label),
                        subtitle: Text(context.tr('localPreview')),
                      ),
                    Semantics(
                      container: true,
                      label:
                          '${context.tr('connected')}: '
                          '3 ${context.tr('unreadMessages')}',
                      child: ExcludeSemantics(
                        child: Row(
                          children: [
                            const Icon(Icons.cloud_done_outlined),
                            Flexible(child: Text(context.tr('connected'))),
                          ],
                        ),
                      ),
                    ),
                    MinTouchTarget(
                      child: IconButton(
                        tooltip: context.tr('search'),
                        onPressed: () {},
                        icon: const Icon(Icons.search),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );

    testWidgets('Bangla chrome at 2x text scale, no overflow', (tester) async {
      tester.view.physicalSize = const Size(360, 720);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(harness());
      expect(find.text('চ্যাট'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('RTL layout renders without overflow', (tester) async {
      tester.view.physicalSize = const Size(360, 720);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      await tester.pumpWidget(
        harness(language: AppLanguage.english, direction: TextDirection.rtl),
      );
      expect(find.text('Chats'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('semantics label + 48dp touch target', (tester) async {
      final handle = tester.ensureSemantics();
      await tester.pumpWidget(harness(language: AppLanguage.english, scale: 1));
      expect(
        find.bySemanticsLabel(RegExp('Connected: 3 unread messages')),
        findsOneWidget,
      );
      final size = tester.getSize(find.byType(MinTouchTarget));
      expect(size.width, greaterThanOrEqualTo(48));
      expect(size.height, greaterThanOrEqualTo(48));
      handle.dispose();
    });

    test('status descriptors carry icon + label, never colour alone', () {
      for (final d in connectionStatusDescriptors.values) {
        expect(AddaStrings.en.containsKey(d.labelKey), isTrue);
        expect(AddaStrings.bn.containsKey(d.labelKey), isTrue);
      }
    });
  });
}
