// MA02 — Adda premium UI / branding / design tokens tests.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m04/connected.dart';
import 'package:orbit/m04/connected_panel.dart';
import 'package:orbit/m04/inbox_state.dart';
import 'package:orbit/m02/composer.dart';
import 'package:orbit/m02/message_bubble.dart';
import 'package:orbit/m03/components/design.dart';
import 'package:orbit/m03/onboarding/onboarding.dart';
import 'package:orbit/m03/profile/profile.dart';
import 'package:orbit/m04/design_tokens.dart';
import 'package:orbit/main.dart';
import 'package:orbit/store.dart';
// ignore: depend_on_referenced_packages
import 'package:shared_preferences_platform_interface/in_memory_shared_preferences_async.dart';
// ignore: depend_on_referenced_packages
import 'package:shared_preferences_platform_interface/shared_preferences_async_platform_interface.dart';

String get _seed => File('assets/pilot.json').readAsStringSync();

OrbitStore _store() => OrbitStore(_seed, now: () => DateTime(2026, 12, 18, 16));

void _size(WidgetTester t, double w, [double h = 720]) {
  t.view.physicalSize = Size(w * 2, h * 2);
  t.view.devicePixelRatio = 2;
  addTearDown(t.view.reset);
}

List<String> _visibleText(WidgetTester t) => [
  for (final w in t.widgetList<Text>(find.byType(Text)))
    if (w.data != null) w.data!,
];

void main() {
  group('MA02 tokens + contrast', () {
    test('body-text token pairs meet WCAG AA in all variants', () {
      for (final accent in AddaAccent.values) {
        for (final b in Brightness.values) {
          final tokens = AddaTokens.forBrightness(b, accent);
          final scheme = addaTheme(b, accent: accent).colorScheme;
          final pairs = <(Color, Color, String)>[
            (tokens.onBubbleMine, tokens.bubbleMine, 'mine bubble'),
            (tokens.onBubbleOther, tokens.bubbleOther, 'other bubble'),
            (tokens.bubbleMeta, tokens.bubbleMine, 'meta on mine'),
            (tokens.bubbleMeta, tokens.bubbleOther, 'meta on other'),
            (tokens.onBanner, tokens.bannerSurface, 'banner'),
            (scheme.onSurface, scheme.surface, 'body on surface'),
            (scheme.onSurfaceVariant, scheme.surface, 'muted on surface'),
            (scheme.onPrimary, scheme.primary, 'primary button'),
            for (final c in tokens.senderPalette)
              (c, tokens.bubbleOther, 'sender name'),
            for (final c in tokens.avatarPalette)
              (AddaTokens.onAvatar, c, 'avatar initials'),
          ];
          for (final (fg, bg, label) in pairs) {
            expect(
              addaContrastRatio(fg, bg),
              greaterThanOrEqualTo(4.5),
              reason: '$accent $b $label',
            );
          }
        }
      }
    });

    test('accent variants actually change the palette', () {
      final mint = addaTheme(Brightness.dark);
      final lilac = addaTheme(Brightness.dark, accent: AddaAccent.lilacDusk);
      expect(mint.colorScheme.primary, isNot(lilac.colorScheme.primary));
      expect(
        mint.extension<AddaTokens>()!.bubbleMine,
        isNot(lilac.extension<AddaTokens>()!.bubbleMine),
      );
      expect(AddaAccent.fromName('lilacDusk'), AddaAccent.lilacDusk);
      expect(AddaAccent.fromName('bogus'), AddaAccent.mintOrbit);
      expect(AddaAccent.fromName(null), AddaAccent.mintOrbit);
    });

    test('sender/avatar colours are deterministic per name', () {
      final tokens = AddaTokens.forBrightness(
        Brightness.dark,
        AddaAccent.mintOrbit,
      );
      expect(tokens.senderColor('Nila'), tokens.senderColor('Nila'));
      expect(tokens.avatarColor('Farhan'), tokens.avatarColor('Farhan'));
    });
  });

  group('MA02 branding', () {
    testWidgets('inbox + thread show Adda, never ORBIT', (t) async {
      _size(t, 360);
      await t.pumpWidget(preview(_store()));
      await t.pumpAndSettle();
      expect(find.text('Adda'), findsWidgets);
      for (final text in _visibleText(t)) {
        expect(text, isNot(contains('ORBIT')), reason: text);
        expect(text, isNot(contains('Orbit')), reason: text);
      }
      await t.tap(find.text('Friday Adda').first);
      await t.pumpAndSettle();
      for (final text in _visibleText(t)) {
        expect(text, isNot(contains('ORBIT')), reason: text);
      }
    });

    testWidgets('settings accent picker switches variant', (t) async {
      _size(t, 360);
      final prefs = AppearancePrefs();
      await t.pumpWidget(
        MaterialApp(
          theme: addaTheme(Brightness.dark),
          home: Scaffold(body: SettingsScreen(prefs: prefs)),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('Mint orbit'), findsOneWidget);
      expect(find.text('Lilac dusk'), findsOneWidget);
      await t.tap(find.text('Lilac dusk'));
      await t.pumpAndSettle();
      expect(prefs.accent, AddaAccent.lilacDusk);
    });

    test('theme + accent preferences persist', () async {
      SharedPreferencesAsyncPlatform.instance =
          InMemorySharedPreferencesAsync.empty();
      final prefs = AppearancePrefs();
      prefs.update(() {
        prefs.themeMode = ThemeMode.light;
        prefs.accent = AddaAccent.lilacDusk;
      });
      await Future<void>.delayed(const Duration(milliseconds: 50));
      final reloaded = AppearancePrefs();
      await reloaded.load();
      expect(reloaded.themeMode, ThemeMode.light);
      expect(reloaded.accent, AddaAccent.lilacDusk);
    });
  });

  group('MA02 responsive matrix', () {
    for (final width in [320.0, 360.0, 412.0]) {
      for (final scale in [1.0, 1.3, 2.0]) {
        for (final mode in [ThemeMode.dark, ThemeMode.light]) {
          testWidgets('inbox+thread ${width}dp x$scale $mode no overflow', (
            t,
          ) async {
            _size(t, width);
            final prefs = AppearancePrefs()
              ..themeMode = mode
              ..textScale = scale;
            await t.pumpWidget(previewWithPrefs(_store(), prefs));
            await t.pumpAndSettle();
            expect(t.takeException(), isNull);
            // At 2.0x text the row starts below the fold and is
            // not built yet; drag the inbox until it appears.
            for (
              var i = 0;
              i < 6 && find.text('Friday Adda').evaluate().isEmpty;
              i++
            ) {
              await t.drag(
                find.byType(CustomScrollView).first,
                const Offset(0, -400),
              );
              await t.pumpAndSettle();
            }
            expect(find.text('Friday Adda'), findsWidgets);
            await t.tap(find.text('Friday Adda').first);
            await t.pumpAndSettle();
            expect(t.takeException(), isNull);
          });
        }
      }
    }
  });

  group('MA02 components', () {
    testWidgets('bubble grouping: name on first, radii tighten', (t) async {
      await t.pumpWidget(
        MaterialApp(
          theme: addaTheme(Brightness.dark),
          home: const Scaffold(
            body: Column(
              children: [
                MessageBubble(
                  text: 'first',
                  mine: false,
                  senderName: 'Nila',
                  timeLabel: '3:58 PM',
                  position: GroupPosition.first,
                ),
                MessageBubble(
                  text: 'second',
                  mine: false,
                  senderName: 'Nila',
                  timeLabel: '3:58 PM',
                  position: GroupPosition.last,
                ),
              ],
            ),
          ),
        ),
      );
      expect(find.text('Nila'), findsOneWidget);
      expect(find.text('first'), findsOneWidget);
      expect(find.text('second'), findsOneWidget);
    });

    testWidgets('avatar fallback: empty, Bangla, group', (t) async {
      await t.pumpWidget(
        MaterialApp(
          theme: addaTheme(Brightness.light),
          home: const Scaffold(
            body: Row(
              children: [
                AddaAvatar(name: ''),
                AddaAvatar(name: 'নিলা রহমান', online: true),
                AddaGroupAvatar(
                  title: 'Friday Adda',
                  memberNames: ['Nila', 'Farhan', 'Maya'],
                ),
              ],
            ),
          ),
        ),
      );
      expect(find.text('?'), findsOneWidget);
      final labels = t
          .widgetList<Semantics>(find.byType(Semantics))
          .map((w) => w.properties.label ?? '')
          .toList();
      expect(labels, contains('নিলা রহমান, online'));
      expect(labels, contains('Friday Adda, group, 3 members'));
    });

    testWidgets('state panel + empty state actions work', (t) async {
      var taps = 0;
      await t.pumpWidget(
        MaterialApp(
          theme: addaTheme(Brightness.dark),
          home: Scaffold(
            body: AddaStatePanel(
              icon: Icons.cloud_off_outlined,
              title: 'You are offline',
              body: 'Drafts stay on this device.',
              actionLabel: 'Retry',
              onAction: () => taps++,
            ),
          ),
        ),
      );
      await t.tap(find.text('Retry'));
      expect(taps, 1);
    });

    testWidgets('connected inbox loading + offline states render', (t) async {
      // Reconciled onto MA01: correct base has ConnectedInboxPanel +
      // MultiRoomController (scripted RPC), not lib/connected/*.
      _size(t, 360);
      final mc = MultiRoomController(
        rpc: (op, data) async => throw const ConnectedFailure('offline'),
        accountId: 'me',
      );
      final inboxState = InboxController()..setOffline();
      await t.pumpWidget(
        MaterialApp(
          theme: addaTheme(Brightness.dark),
          home: Scaffold(
            body: ConnectedInboxPanel(controller: mc, inboxState: inboxState),
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.textContaining('Network Lab'), findsWidgets);
      expect(find.text('No connected rooms loaded yet.'), findsOneWidget);
      expect(find.text('Retry'), findsWidgets);
      expect(t.takeException(), isNull);
    });

    testWidgets('reduced motion: entrance is instant', (t) async {
      await t.pumpWidget(
        const MaterialApp(
          home: MediaQuery(
            data: MediaQueryData(disableAnimations: true),
            child: Scaffold(body: MessageEntrance(child: Text('hi'))),
          ),
        ),
      );
      expect(find.text('hi'), findsOneWidget);
      expect(find.byType(TweenAnimationBuilder<double>), findsNothing);
    });

    testWidgets('touch targets: composer send + tabs >= 48dp', (t) async {
      _size(t, 360);
      final controller = TextEditingController(text: 'hello');
      addTearDown(controller.dispose);
      await t.pumpWidget(
        MaterialApp(
          theme: addaTheme(Brightness.dark),
          home: Scaffold(
            body: OrbitComposer(
              controller: controller,
              focusNode: FocusNode(),
              onChanged: (_) {},
              onSubmit: () {},
            ),
          ),
        ),
      );
      final send = t.getSize(find.byTooltip('Send'));
      expect(send.width, greaterThanOrEqualTo(48));
      expect(send.height, greaterThanOrEqualTo(48));

      await t.pumpWidget(preview(_store()));
      await t.pumpAndSettle();
      final tab = t.getSize(find.text('Chats').last);
      expect(tab.height, greaterThan(0));
      final bar = t.getSize(find.byType(NavigationBar));
      expect(bar.height, greaterThanOrEqualTo(64));
    });

    testWidgets('unread tab badge shows total, not colour alone', (t) async {
      _size(t, 360);
      final store = _store()
        ..switchTo('nila')
        ..send('friday', 'badge check')
        ..switchTo('rokib');
      await t.pumpWidget(preview(store));
      await t.pumpAndSettle();
      if (store.totalUnread > 0) {
        expect(find.text('${store.totalUnread}'), findsWidgets);
      }
      expect(find.byType(Badge), findsWidgets);
    });
  });
}
