// MA89 — availability comfort/honesty audit.
//
// Pins: no fake online/presence claim (seeded demo invents no
// availability, Hidden is the default, friend summary excludes
// me and is labelled preview/not-live, hidden/expired never
// listed, stale `online` flags and future last-seen do not
// render as presence), honest local/preview/not-shared copy
// EN/BN at the picker and presence surfaces, sync failure
// stays local without leaking the raw error, TTL fail-closed
// (<=0 hidden/unsent, capped at the promised 2 hours), expiry
// rebuilds the picker on time, >=48dp targets, TalkBack
// header/selected/switch semantics, 360x720 at 2.5x text with
// no overflow, and reduced motion dropping the chip checkmark
// animation. Flags unchanged/off; synthetic transport only.
import 'dart:ui' show Tristate;

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/m04/advanced_chat.dart';
import 'package:orbit/m04/spaces.dart';
import 'package:orbit/network_ui.dart';

const _sentinel = 'RAW-TRANSPORT-SENTINEL-89';
final _t0 = DateTime.utc(2026, 12, 26, 10);

void _phone(WidgetTester t) {
  t.view.physicalSize = const Size(360, 720);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
}

Widget _app(
  Widget child, {
  AppLanguage language = AppLanguage.english,
  double textScale = 2.5,
  bool disableAnimations = false,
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
      data: MediaQuery.of(context).copyWith(
        textScaler: TextScaler.linear(textScale),
        disableAnimations: disableAnimations,
      ),
      child: page!,
    ),
  ),
  home: Scaffold(body: SafeArea(child: child)),
);

SpacesController _controller({
  SpacesTransport? transport,
  DateTime Function()? clock,
  Map<String, String> names = const {
    'me': 'Me',
    'nila': 'Nila',
    'rafi': 'Rafi',
  },
}) => SpacesController(
  me: 'me',
  names: names,
  transport: transport,
  clock: clock ?? () => _t0,
);

class _ThrowingTransport implements SpacesTransport {
  bool fail = true;
  final sent = <String>[];
  @override
  String get label => 'Synthetic sync — no server is contacted';
  @override
  Future<void> vote(String pollId, Set<int> options, int rev) async {}
  @override
  Future<void> rsvp(String meetupId, RsvpState state, int rev) async {}
  @override
  Future<void> setAvailability(
    AvailabilityStatus status,
    int ttlMinutes, {
    int? quietStartMinute,
    int? quietEndMinute,
  }) async {
    if (fail) throw const FormatException(_sentinel);
    sent.add('availability:${status.name}:$ttlMinutes');
  }
}

void _expect48(WidgetTester t, Finder f, String reason) {
  expect(f, findsWidgets, reason: reason);
  for (final e in f.evaluate()) {
    final size = t.getSize(find.byWidget(e.widget));
    expect(size.height, greaterThanOrEqualTo(48), reason: reason);
    expect(size.width, greaterThanOrEqualTo(48), reason: reason);
  }
}

/// Toggled state for the switch whose semantics label contains
/// [labelPart] (SwitchListTile merges label + toggled state
/// into one node that getSemantics on the tile does not return).
Tristate _toggledFor(WidgetTester t, String labelPart) {
  // ignore: deprecated_member_use
  final root = t.binding.pipelineOwner.semanticsOwner!.rootSemanticsNode!;
  final matches = <Tristate>[];
  void walk(SemanticsNode n) {
    final data = n.getSemanticsData();
    if (data.label.contains(labelPart) &&
        data.flagsCollection.isToggled != Tristate.none) {
      matches.add(data.flagsCollection.isToggled);
    }
    for (final child in n.debugListChildrenInOrder(
      DebugSemanticsDumpOrder.traversalOrder,
    )) {
      walk(child);
    }
  }

  walk(root);
  expect(matches, isNotEmpty, reason: 'switch semantics for $labelPart');
  return matches.first;
}

void main() {
  group('MA89 controller honesty', () {
    test('seedDemo invents no presence; Hidden is the default', () {
      final c = _controller()..seedDemo();
      addTearDown(c.dispose);
      expect(c.availability, isEmpty);
      expect(c.availabilitySummary(), isEmpty);
    });

    test('summary excludes me/hidden/expired, stable order', () {
      final c = _controller();
      addTearDown(c.dispose);
      c.availability['me'] = Availability('me', AvailabilityStatus.available);
      // MA98: bounded expiry required — no-expiry statuses
      // previously read Busy forever and are now hidden.
      c.availability['rafi'] = Availability(
        'rafi',
        AvailabilityStatus.busy,
        expiresAtUtc: _t0.add(const Duration(hours: 1)),
      );
      c.availability['nila'] = Availability(
        'nila',
        AvailabilityStatus.busy,
        expiresAtUtc: _t0.add(const Duration(hours: 1)),
      );
      c.availability['hidden-friend'] = Availability(
        'hidden-friend',
        AvailabilityStatus.hidden,
      );
      c.availability['expired-friend'] = Availability(
        'expired-friend',
        AvailabilityStatus.available,
        expiresAtUtc: _t0.subtract(const Duration(minutes: 1)),
      );
      final summary = c.availabilitySummary();
      expect(summary.keys, [AvailabilityStatus.busy]);
      expect(summary[AvailabilityStatus.busy], ['nila', 'rafi']);
    });

    test('TTL fail-closed: <=0 hidden and unsent, huge capped at 2h', () async {
      final fake = FakeSpacesTransport();
      final c = _controller(transport: fake);
      addTearDown(c.dispose);
      await c.setMyAvailability(AvailabilityStatus.available, ttlMinutes: 0);
      expect(c.availability['me']?.effectiveAt(_t0), AvailabilityStatus.hidden);
      expect(fake.sent, isEmpty);
      await c.setMyAvailability(AvailabilityStatus.busy, ttlMinutes: 100000);
      expect(fake.sent, ['availability:busy:120']);
      expect(
        c.availability['me']?.expiresAtUtc,
        _t0.add(const Duration(hours: 2)),
      );
      expect(c.availabilitySyncFailed, isFalse);
    });

    test('any transport failure stays local, flag clears on success', () async {
      final transport = _ThrowingTransport();
      final c = _controller(transport: transport);
      addTearDown(c.dispose);
      // Must not throw (chip onSelected ignores the future).
      await c.setMyAvailability(AvailabilityStatus.quiet);
      expect(c.availabilitySyncFailed, isTrue);
      expect(c.availability['me']?.effectiveAt(_t0), AvailabilityStatus.quiet);
      transport.fail = false;
      await c.setMyAvailability(AvailabilityStatus.away);
      expect(c.availabilitySyncFailed, isFalse);
      expect(transport.sent, ['availability:away:120']);
    });

    test('offline fake transport also flags sync failure', () async {
      final fake = FakeSpacesTransport()..online = false;
      final c = _controller(transport: fake);
      addTearDown(c.dispose);
      await c.setMyAvailability(AvailabilityStatus.available);
      expect(c.availabilitySyncFailed, isTrue);
      expect(fake.sent, isEmpty);
    });
  });

  group('MA89 presenceLabel honesty', () {
    PresenceInfo info({
      bool visible = true,
      bool online = true,
      DateTime? lastSeen,
      DateTime? expiresAt,
    }) => PresenceInfo(
      user: 'rahim',
      visible: visible,
      online: online,
      lastSeen: lastSeen,
      expiresAt: expiresAt,
    );

    String? label(
      PresenceInfo i, {
      String viewer = 'me',
      bool bangla = false,
    }) => presenceLabel(
      i,
      viewer: viewer,
      now: _t0,
      viewerIsContact: true,
      blockedEitherWay: false,
      bangla: bangla,
    );

    test('stale online flag falls back to last seen, never Online', () {
      expect(
        label(info(lastSeen: _t0.subtract(const Duration(days: 2)))),
        'Last seen 2d ago',
      );
      expect(
        label(info(lastSeen: _t0.subtract(const Duration(minutes: 30)))),
        'Last seen 30m ago',
      );
      // Fresh corroboration still reads Online (EN unchanged).
      expect(
        label(info(lastSeen: _t0.subtract(const Duration(minutes: 1)))),
        'Online',
      );
    });

    test('future last-seen is bogus; small skew tolerated', () {
      // MA92 supersedes the skew tolerance: any future
      // timestamp reads unknown, never presence.
      expect(
        label(info(online: false, lastSeen: _t0.add(const Duration(hours: 3)))),
        'Online status unknown',
      );
      expect(
        label(
          info(online: false, lastSeen: _t0.add(const Duration(minutes: 2))),
        ),
        'Online status unknown',
      );
    });

    test('hidden/expired presence does not render even for self', () {
      expect(label(info(visible: false), viewer: 'rahim'), isNull);
      expect(
        label(
          info(expiresAt: _t0.subtract(const Duration(minutes: 1))),
          viewer: 'rahim',
        ),
        isNull,
      );
    });

    test('Bangla labels with Bengali digits', () {
      // MA92: corroborated online (bounded last-seen).
      expect(label(info(lastSeen: _t0), bangla: true), 'অনলাইন');
      expect(
        label(
          info(online: false, lastSeen: _t0.subtract(const Duration(hours: 3))),
          bangla: true,
        ),
        'শেষ দেখা ৩ ঘণ্টা আগে',
      );
      expect(
        label(
          info(
            online: false,
            lastSeen: _t0.subtract(const Duration(minutes: 5)),
          ),
          bangla: true,
        ),
        'শেষ দেখা ৫ মিনিট আগে',
      );
    });
  });

  group('MA89 AvailabilityPicker 360x720 2.5x', () {
    testWidgets('EN seeded: Hidden default, honest empty, 48dp, semantics', (
      t,
    ) async {
      _phone(t);
      final handle = t.ensureSemantics();
      final c = _controller()..seedDemo();
      addTearDown(c.dispose);
      await t.pumpWidget(
        _app(ListView(children: [AvailabilityPicker(controller: c)])),
      );

      expect(
        t.getSemantics(find.text('My status')),
        matchesSemantics(isHeader: true, label: 'My status'),
      );
      for (final label in ['Available', 'Busy', 'Quiet', 'Away', 'Hidden']) {
        _expect48(t, find.widgetWithText(ChoiceChip, label), label);
      }
      expect(
        t
            .getSemantics(find.widgetWithText(ChoiceChip, 'Hidden'))
            .flagsCollection
            .isSelected,
        Tristate.isTrue,
      );
      expect(
        t
            .getSemantics(find.widgetWithText(ChoiceChip, 'Available'))
            .flagsCollection
            .isSelected,
        isNot(Tristate.isTrue),
      );
      expect(find.textContaining('stays on this phone'), findsOneWidget);
      expect(find.textContaining('is not shared yet'), findsOneWidget);
      expect(find.textContaining('Expires after 2 hours'), findsOneWidget);
      expect(find.text('No friend availability to show yet.'), findsOneWidget);
      // No fake presence claim anywhere on the surface.
      expect(find.textContaining('Online'), findsNothing);
      expect(find.textContaining('Available:'), findsNothing);
      expect(find.textContaining('Nila'), findsNothing);

      // Choosing a status keeps it local and does not turn me
      // into a "friend" summary row.
      final busy = find.widgetWithText(ChoiceChip, 'Busy');
      await t.ensureVisible(busy);
      await t.tap(busy);
      await t.pump();
      expect(c.availability['me']?.effectiveAt(_t0), AvailabilityStatus.busy);
      expect(find.text('No friend availability to show yet.'), findsOneWidget);
      expect(find.textContaining('Busy:'), findsNothing);
      expect(t.takeException(), isNull);
      handle.dispose();
    });

    testWidgets('BN: chips/heading/preview/friend list all Bangla', (t) async {
      _phone(t);
      final c = _controller(
        names: const {
          'me': 'Me',
          'nila': 'Nila',
          'long': 'Averylongfriendnamewithoutspacesfortesting',
        },
      );
      addTearDown(c.dispose);
      c.availability['nila'] = Availability(
        'nila',
        AvailabilityStatus.available,
        expiresAtUtc: _t0.add(const Duration(hours: 1)),
      );
      c.availability['long'] = Availability(
        'long',
        AvailabilityStatus.busy,
        expiresAtUtc: _t0.add(const Duration(hours: 1)),
      );
      await t.pumpWidget(
        _app(
          ListView(children: [AvailabilityPicker(controller: c)]),
          language: AppLanguage.bangla,
        ),
      );

      expect(find.text('আমার অবস্থা'), findsOneWidget);
      for (final label in ['উপলব্ধ', 'ব্যস্ত', 'নীরব', 'অনুপস্থিত', 'লুকানো']) {
        _expect48(t, find.widgetWithText(ChoiceChip, label), label);
      }
      expect(find.text('Available'), findsNothing);
      expect(find.textContaining('এই অবস্থা এই ফোনেই থাকবে'), findsOneWidget);
      expect(find.textContaining('শেয়ার হয়নি'), findsOneWidget);
      // Friend rows are labelled preview/not-live at the list.
      expect(
        find.text('বন্ধুদের অবস্থা (প্রিভিউ — লাইভ নয়):'),
        findsOneWidget,
      );
      expect(find.textContaining('উপলব্ধ: Nila'), findsOneWidget);
      expect(find.textContaining('ব্যস্ত:'), findsOneWidget);
      expect(find.textContaining('Online'), findsNothing);
      expect(t.takeException(), isNull);
    });

    testWidgets('sync failure is honest EN/BN and leaks no raw error', (
      t,
    ) async {
      _phone(t);
      for (final (language, copy) in [
        (AppLanguage.english, 'Could not sync'),
        (AppLanguage.bangla, 'সিঙ্ক করা যায়নি'),
      ]) {
        final c = _controller(transport: _ThrowingTransport());
        await c.setMyAvailability(AvailabilityStatus.available);
        await t.pumpWidget(
          _app(
            ListView(children: [AvailabilityPicker(controller: c)]),
            language: language,
          ),
        );
        expect(find.textContaining(copy), findsOneWidget);
        expect(find.textContaining(_sentinel), findsNothing);
        expect(t.takeException(), isNull);
        await t.pumpWidget(const SizedBox());
        c.dispose();
      }
    });

    testWidgets('expiry rebuilds on time: no stale presence lingers', (
      t,
    ) async {
      _phone(t);
      var now = _t0;
      final c = _controller(clock: () => now);
      addTearDown(c.dispose);
      c.availability['nila'] = Availability(
        'nila',
        AvailabilityStatus.available,
        expiresAtUtc: _t0.add(const Duration(minutes: 30)),
      );
      await c.setMyAvailability(AvailabilityStatus.busy, ttlMinutes: 30);
      await t.pumpWidget(
        _app(ListView(children: [AvailabilityPicker(controller: c)])),
      );
      expect(find.textContaining('Available: Nila'), findsOneWidget);

      now = _t0.add(const Duration(minutes: 31));
      await t.pump(const Duration(minutes: 31));
      expect(find.textContaining('Available: Nila'), findsNothing);
      expect(find.text('No friend availability to show yet.'), findsOneWidget);
      final handle = t.ensureSemantics();
      expect(
        t
            .getSemantics(find.widgetWithText(ChoiceChip, 'Hidden'))
            .flagsCollection
            .isSelected,
        Tristate.isTrue,
      );
      expect(t.takeException(), isNull);
      handle.dispose();
    });

    testWidgets('reduced motion drops chip checkmark animation', (t) async {
      _phone(t);
      final c = _controller();
      addTearDown(c.dispose);
      await t.pumpWidget(
        _app(
          ListView(children: [AvailabilityPicker(controller: c)]),
          textScale: 1,
          disableAnimations: true,
        ),
      );
      for (final e in find.byType(ChoiceChip).evaluate()) {
        expect((e.widget as ChoiceChip).showCheckmark, isFalse);
      }
      await t.tap(find.widgetWithText(ChoiceChip, 'Quiet'));
      await t.pump();
      expect(c.availability['me']?.effectiveAt(_t0), AvailabilityStatus.quiet);
      expect(t.takeException(), isNull);
    });
  });

  group('MA89 presence surfaces 360x720 2.5x', () {
    testWidgets('AdvancedPrivacyScreen BN presence/last-seen rows', (t) async {
      _phone(t);
      final handle = t.ensureSemantics();
      await t.pumpWidget(
        _app(const AdvancedPrivacyScreen(), language: AppLanguage.bangla),
      );

      expect(find.text('গোপনীয়তা ও চ্যাট'), findsOneWidget);
      expect(find.textContaining('ডিফল্টভাবে লুকানো'), findsOneWidget);
      expect(find.text('আমার অনলাইন অবস্থা দেখান'), findsOneWidget);
      expect(find.text('Show my online status'), findsNothing);
      expect(find.textContaining('প্রিভিউতে লুকানো'), findsOneWidget);
      _expect48(t, find.byType(SwitchListTile).first, 'presence switch');
      expect(_toggledFor(t, 'আমার অনলাইন অবস্থা দেখান'), Tristate.isFalse);

      // Last-seen audience: BN, Nobody default, selected semantics.
      await t.scrollUntilVisible(
        find.text('শেষ দেখা'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await t.pump();
      final lastSeen = find.widgetWithText(ListTile, 'শেষ দেখা');
      _expect48(t, lastSeen, 'last seen tile');
      expect(find.text('কেউ না'), findsOneWidget);
      await t.tap(lastSeen);
      await t.pump(const Duration(milliseconds: 400));
      for (final label in ['সবাই', 'আমার পরিচিতরা', 'কেউ না']) {
        _expect48(t, find.widgetWithText(ListTile, label), label);
      }
      expect(
        t
            .getSemantics(find.widgetWithText(ListTile, 'কেউ না').last)
            .flagsCollection
            .isSelected,
        Tristate.isTrue,
      );
      // MA89: sheet scrolls at 2.5x instead of clipping options
      // off-screen; scroll the option into reach, then tap.
      await t.ensureVisible(find.widgetWithText(ListTile, 'সবাই'));
      await t.pumpAndSettle();
      await t.tap(find.widgetWithText(ListTile, 'সবাই'));
      await t.pumpAndSettle();
      expect(find.text('সবাই'), findsOneWidget);
      expect(t.takeException(), isNull);
      handle.dispose();
    });

    testWidgets('AdvancedPrivacyScreen EN presence copy unchanged', (t) async {
      _phone(t);
      await t.pumpWidget(_app(const AdvancedPrivacyScreen(), textScale: 1));
      expect(find.text('Privacy & chat'), findsOneWidget);
      expect(find.text('Show my online status'), findsOneWidget);
      expect(
        find.textContaining('Off — hidden in preview surfaces'),
        findsOneWidget,
      );
      expect(find.text('Last seen'), findsOneWidget);
      expect(find.text('Nobody'), findsOneWidget);
      expect(t.takeException(), isNull);
    });

    testWidgets('PresenceToggleTile local preview never claims shared', (
      t,
    ) async {
      _phone(t);
      final handle = t.ensureSemantics();
      for (final (language, title, localCopy) in [
        (
          AppLanguage.english,
          'Show my online status',
          'Local preview only — not shared with anyone.',
        ),
        (
          AppLanguage.bangla,
          'আমার অনলাইন অবস্থা দেখান',
          'শুধু লোকাল প্রিভিউ — কারো সঙ্গে ভাগ করা হয় না।',
        ),
      ]) {
        final controller = NetworkUiController();
        await t.pumpWidget(
          _app(
            ListView(children: [PresenceToggleTile(controller: controller)]),
            language: language,
          ),
        );
        expect(controller.presenceVisible, isFalse);
        expect(find.text(title), findsOneWidget);
        expect(find.textContaining(localCopy), findsOneWidget);
        _expect48(t, find.byType(SwitchListTile), 'presence toggle');
        expect(_toggledFor(t, title), Tristate.isFalse);
        await t.tap(find.byType(SwitchListTile));
        await t.pump();
        expect(controller.presenceVisible, isTrue);
        // Even on, local mode still says not shared — no fake
        // "friends can see you online" claim.
        expect(find.textContaining(localCopy), findsOneWidget);
        expect(find.textContaining('can see you are online'), findsNothing);
        expect(_toggledFor(t, title), Tristate.isTrue);
        expect(t.takeException(), isNull);
        await t.pumpWidget(const SizedBox());
        controller.dispose();
      }
      handle.dispose();
    });
  });
}
