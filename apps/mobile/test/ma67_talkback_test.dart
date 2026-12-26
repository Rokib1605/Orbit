// MA67 — TalkBack traversal pass.
//
// Audits semantics/traversal order/labels on the main screens
// (inbox, conversation, composer, nav, settings, auth) at
// 360x720 in English and Bangla. Traversal order is read from
// the semantics tree the way TalkBack receives it
// (debugListChildrenInOrder(traversalOrder)), not from widget
// order. Fixes covered: duplicate merged announcements
// (avatar initials, message bubbles, receipts, banners,
// loading rows, hit rows, jump button), unlabelled controls
// (avatar picker, notifications switch, loading button),
// ambiguous repeated labels (Join/Chat/Unblock/remove),
// gesture-only actions (pin/mute/chat options, schedule,
// message actions), missing header/selected/expanded states,
// and a send button that announced enabled while empty.
import 'dart:io';

import 'dart:ui' show CheckedState, Tristate;

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/main.dart';
import 'package:orbit/m02/composer.dart';
import 'package:orbit/m02/message_bubble.dart';
import 'package:orbit/m03/auth/auth.dart';
import 'package:orbit/m03/components/design.dart';
import 'package:orbit/m03/components/sections.dart';
import 'package:orbit/m03/inbox/inbox.dart';
import 'package:orbit/m03/onboarding/onboarding.dart';
import 'package:orbit/m03/profile/profile.dart';
import 'package:orbit/m04/inbox.dart';
import 'package:orbit/m04/settings.dart';
import 'package:orbit/m04/thread_extras.dart';
import 'package:orbit/store.dart';

String get _seed => File('assets/pilot.json').readAsStringSync();
final _now = DateTime(2026, 12, 18, 16);

void _phone(WidgetTester t) {
  t.view.physicalSize = const Size(720, 1440);
  t.view.devicePixelRatio = 2; // 360x720 logical
  addTearDown(t.view.reset);
}

/// One TalkBack stop: a semantics node that is not merged into
/// its parent and carries a label and/or tooltip.
class _Stop {
  _Stop(this.node)
    : data = node.getSemanticsData(),
      label = node.getSemanticsData().label,
      tooltip = node.getSemanticsData().tooltip;
  final SemanticsNode node;
  final SemanticsData data;
  final String label;
  final String tooltip;
  String get text => label.isNotEmpty ? label : tooltip;
  SemanticsFlags get _flags => data.flagsCollection;
  bool get isButton => _flags.isButton;
  bool get isHeader => _flags.isHeader;
  bool get isSelected => _flags.isSelected == Tristate.isTrue;
  bool get isChecked => _flags.isChecked == CheckedState.isTrue;
  bool get hasToggledState => _flags.isToggled != Tristate.none;
  bool get isToggled => _flags.isToggled == Tristate.isTrue;
  bool get hasEnabledState => _flags.isEnabled != Tristate.none;
  bool get isEnabled => _flags.isEnabled == Tristate.isTrue;
  bool get isTextField => _flags.isTextField;
  bool get isSlider => _flags.isSlider;
  bool get isImage => _flags.isImage;
  bool get hasExpandedState => _flags.isExpanded != Tristate.none;
  bool get isExpanded => _flags.isExpanded == Tristate.isTrue;
  @override
  String toString() => 'Stop($text)';
}

List<_Stop> _traversal(WidgetTester t) {
  // ignore: deprecated_member_use
  final root = t.binding.pipelineOwner.semanticsOwner!.rootSemanticsNode!;
  final stops = <_Stop>[];
  void walk(SemanticsNode n) {
    final d = n.getSemanticsData();
    if (!n.isMergedIntoParent && (d.label.isNotEmpty || d.tooltip.isNotEmpty)) {
      stops.add(_Stop(n));
    }
    for (final c in n.debugListChildrenInOrder(
      DebugSemanticsDumpOrder.traversalOrder,
    )) {
      walk(c);
    }
  }

  walk(root);
  return stops;
}

int _indexOf(List<_Stop> stops, String needle) {
  // Exact match first so e.g. 'Message' finds the composer
  // field, not 'Message status: ...' inside a bubble label.
  var i = stops.indexWhere((s) => s.text == needle);
  if (i < 0) i = stops.indexWhere((s) => s.text.contains(needle));
  expect(i, isNonNegative, reason: '"$needle" not in traversal: $stops');
  return i;
}

/// Asserts each needle appears in traversal, in the given order.
void _expectOrder(List<_Stop> stops, List<String> needles) {
  var last = -1;
  for (final needle in needles) {
    final i = _indexOf(stops, needle);
    expect(
      i,
      greaterThan(last),
      reason: '"$needle" out of order in traversal: $stops',
    );
    last = i;
  }
}

/// No button/toggle/text-field stop may be unlabelled.
void _expectNoUnlabelledControls(List<_Stop> stops) {
  for (final s in stops) {
    if (s.isButton || s.hasToggledState || s.isTextField) {
      expect(s.text.trim(), isNotEmpty, reason: 'unlabelled control $s');
    }
  }
}

/// [needle] is announced exactly once across the whole tree.
void _expectAnnouncedOnce(List<_Stop> stops, String needle) {
  final count = stops
      .map((s) => s.text.split(needle).length - 1)
      .fold(0, (a, b) => a + b);
  expect(count, 1, reason: '"$needle" announced $count times: $stops');
}

void _invokeCustomAction(_Stop stop, String actionLabel) {
  final id = CustomSemanticsAction.getIdentifier(
    CustomSemanticsAction(label: actionLabel),
  );
  expect(
    stop.data.customSemanticsActionIds,
    contains(id),
    reason: 'custom action "$actionLabel" missing on $stop',
  );
  stop.node.owner!.performAction(
    stop.node.id,
    SemanticsAction.customAction,
    id,
  );
}

AppearancePrefs _prefs({bool bangla = false}) => AppearancePrefs()
  ..language = bangla ? 'বাংলা' : 'English'
  ..reducedMotion = true;

Future<OrbitStore> _pumpHome(WidgetTester t, {bool bangla = false}) async {
  _phone(t);
  final store = OrbitStore(_seed, now: () => _now);
  await t.pumpWidget(previewWithPrefs(store, _prefs(bangla: bangla)));
  await t.pump(const Duration(milliseconds: 300));
  expect(t.takeException(), isNull);
  return store;
}

Widget _scoped({required bool bangla, required Widget child}) => MaterialApp(
  theme: orbitTheme(Brightness.dark),
  home: AddaStringsScope(
    language: bangla ? AppLanguage.bangla : AppLanguage.english,
    child: Scaffold(body: child),
  ),
);

void main() {
  group('inbox + nav traversal', () {
    testWidgets('EN 360x720: order, headers, row actions, nav last', (t) async {
      final handle = t.ensureSemantics();
      final store = await _pumpHome(t);
      final stops = _traversal(t);
      _expectNoUnlabelledControls(stops);
      _expectOrder(stops, [
        'Adda',
        'Profile: Rokib',
        'Local preview',
        'Chats',
        'New group',
        'Search chats and messages',
        'All',
        'Groups',
        'Archived',
        'Chikli Lake plan, open Friday Adda chat',
        'Join Chikli Lake plan',
        'Friday Adda, group chat',
        'Nila, direct chat',
        'Tab 1 of 5',
        'Tab 2 of 5',
        'Tab 3 of 5',
        'Tab 4 of 5',
        'Tab 5 of 5',
      ]);
      // Tab title and app-bar title are headings.
      expect(stops[_indexOf(stops, 'Chats')].isHeader, isTrue);
      // Selected nav destination carries selected state.
      final chatsTab = stops.lastWhere((s) => s.text.contains('Tab 1 of 5'));
      expect(chatsTab.isSelected, isTrue);
      expect(chatsTab.isButton, isTrue);
      // Plan card is a button, not a bare focusable.
      final plan = stops[_indexOf(stops, 'Chikli Lake plan')];
      expect(plan.isButton, isTrue);
      _expectAnnouncedOnce(stops, 'Chikli Lake plan, open Friday Adda chat');
      // Row: one button announcement, preview read once, and
      // pin/mute/options are TalkBack custom actions.
      final row = stops[_indexOf(stops, 'Friday Adda, group chat')];
      expect(row.isButton, isTrue);
      expect(row.label, isNot(contains('\n')));
      _expectAnnouncedOnce(stops, 'See you at five');
      expect(store.pinned('friday'), isFalse);
      _invokeCustomAction(row, 'Pin chat');
      await t.pump(const Duration(milliseconds: 300));
      expect(store.pinned('friday'), isTrue);
      final pinnedRow = _traversal(
        t,
      )[_indexOf(_traversal(t), 'Friday Adda, group chat')];
      expect(pinnedRow.label, contains('pinned'));
      _invokeCustomAction(pinnedRow, 'Unpin chat');
      await t.pump(const Duration(milliseconds: 300));
      expect(store.pinned('friday'), isFalse);
      handle.dispose();
    });

    testWidgets('BN 360x720: Bangla order and labels, no English rows', (
      t,
    ) async {
      final handle = t.ensureSemantics();
      await _pumpHome(t, bangla: true);
      final stops = _traversal(t);
      _expectNoUnlabelledControls(stops);
      _expectOrder(stops, [
        'প্রোফাইল: Rokib',
        'চ্যাট',
        'নতুন গ্রুপ',
        'চ্যাট ও বার্তা খুঁজুন',
        'সব',
        'গ্রুপ',
        'চিকলি লেক পরিকল্পনা',
        'Friday Adda, গ্রুপ চ্যাট',
        'Nila, সরাসরি চ্যাট',
        'লাইভ',
        'মুহূর্ত',
        'স্পেস',
        '৫টি ট্যাব',
      ]);
      expect(
        stops.any((s) => s.text.contains('group chat')),
        isFalse,
        reason: 'English row announcement in BN: $stops',
      );
      final row = stops[_indexOf(stops, 'Friday Adda, গ্রুপ চ্যাট')];
      _invokeCustomAction(row, 'চ্যাট পিন করুন');
      await t.pump(const Duration(milliseconds: 300));
      handle.dispose();
    });

    testWidgets('nav badge unread count is in the Chats announcement', (
      t,
    ) async {
      final handle = t.ensureSemantics();
      _phone(t);
      final store = OrbitStore(_seed, now: () => _now)
        ..switchTo('nila')
        ..send('friday', 'badge check')
        ..switchTo('rokib');
      expect(store.totalUnread, greaterThan(0));
      await t.pumpWidget(previewWithPrefs(store, _prefs()));
      await t.pump(const Duration(milliseconds: 300));
      final stops = _traversal(t);
      final chatsTab = stops.lastWhere((s) => s.text.contains('Tab 1 of 5'));
      expect(chatsTab.text, contains('${store.totalUnread}'));
      handle.dispose();
    });
  });

  group('conversation + composer traversal', () {
    Future<void> openFriday(WidgetTester t, {bool bangla = false}) async {
      await _pumpHome(t, bangla: bangla);
      await t.tap(find.bySemanticsLabel(RegExp(r'Friday Adda,')));
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
    }

    testWidgets('EN: app bar, meetup, oldest-to-newest, composer last', (
      t,
    ) async {
      final handle = t.ensureSemantics();
      await openFriday(t);
      final stops = _traversal(t);
      _expectNoUnlabelledControls(stops);
      _expectOrder(stops, [
        'Back',
        'Friday Adda',
        'Search this chat',
        'Chat settings',
        'Chikli Lake',
        'Join Chikli Lake',
        'Show attendees',
        'Sunset at Chikli Lake today?',
        'Count me in!',
        'This was last Friday',
        'I’ll bring the speaker.',
        'See you at five',
        'Attach (synthetic)',
        'Voice note.',
        'Magic',
        'Message',
        'Send',
      ]);
      // Day separator is its own header, not merged into the
      // oldest bubble (it sits above the viewport here, so
      // scroll it into view first).
      expect(
        stops.any((s) => s.label.startsWith('Today')),
        isFalse,
        reason: 'separator merged into bubble: $stops',
      );
      await t.drag(find.byType(ListView), const Offset(0, 400));
      await t.pumpAndSettle();
      final scrolled = _traversal(t);
      final today = scrolled[_indexOf(scrolled, 'Today')];
      expect(today.label, 'Today');
      expect(today.isHeader, isTrue);
      _expectOrder(scrolled, ['Today', 'Sunset at Chikli Lake today?']);
      await t.drag(find.byType(ListView), const Offset(0, -400));
      await t.pumpAndSettle();
      final stops2 = _traversal(t);
      // Bubbles: single announcement, no merged duplicates,
      // media flag does not leak onto the whole bubble.
      for (final s in stops2.where((s) => s.label.contains('PM'))) {
        expect(s.label, isNot(contains('\n')), reason: 'merged dup: $s');
      }
      _expectAnnouncedOnce(stops2, 'See you at five');
      _expectAnnouncedOnce(stops2, 'Sailboat at sunset');
      _expectAnnouncedOnce(stops2, 'Message status: Local preview');
      final media = stops2[_indexOf(stops2, 'This was last Friday')];
      expect(media.isImage, isFalse);
      // Meetup expand carries expanded state.
      final expand = stops2[_indexOf(stops2, 'Show attendees')];
      expect(expand.hasExpandedState, isTrue);
      expect(expand.isExpanded, isFalse);
      // Send is honestly disabled while the composer is empty,
      // and schedule is a custom action, not gesture-only.
      final send = stops2[_indexOf(stops2, 'Send')];
      expect(send.hasEnabledState, isTrue);
      expect(send.isEnabled, isFalse);
      _invokeCustomAction(send, 'Schedule message (Experimental)');
      await t.pump(const Duration(milliseconds: 300));
      expect(find.textContaining('Type a message first'), findsOneWidget);
      await t.pump(const Duration(seconds: 5));
      // Typing enables send.
      await t.enterText(find.byType(TextField).last, 'hello');
      await t.pump(const Duration(milliseconds: 300));
      final send2 = _traversal(t)[_indexOf(_traversal(t), 'Send')];
      expect(send2.isEnabled, isTrue);
      handle.dispose();
    });

    testWidgets('EN: message custom actions Reply/Heart, reply bar label', (
      t,
    ) async {
      final handle = t.ensureSemantics();
      await openFriday(t);
      final stops = _traversal(t);
      final bubble = stops[_indexOf(stops, 'See you at five')];
      _invokeCustomAction(bubble, 'Reply');
      await t.pump(const Duration(milliseconds: 300));
      var now = _traversal(t);
      expect(now.any((s) => s.text.contains('Reply to Nila')), isTrue);
      expect(now.any((s) => s.tooltip == 'Cancel reply'), isTrue);
      await t.tap(find.byTooltip('Cancel reply'));
      await t.pump(const Duration(milliseconds: 300));
      now = _traversal(t);
      expect(now.any((s) => s.text.contains('Reply to Nila')), isFalse);
      handle.dispose();
    });

    testWidgets('BN: conversation chrome and actions in Bangla', (t) async {
      final handle = t.ensureSemantics();
      await openFriday(t, bangla: true);
      final stops = _traversal(t);
      _expectNoUnlabelledControls(stops);
      _expectOrder(stops, [
        'Friday Adda',
        'এই চ্যাটে খুঁজুন',
        'চ্যাট সেটিংস',
        'Chikli Lake',
        'বার্তা লিখুন',
        'পাঠান',
      ]);
      final bubble = stops[_indexOf(stops, 'See you at five')];
      _invokeCustomAction(bubble, 'উত্তর দিন');
      await t.pump(const Duration(milliseconds: 300));
      final now = _traversal(t);
      expect(now.any((s) => s.tooltip == 'উত্তর বাতিল করুন'), isTrue);
      handle.dispose();
    });
  });

  group('settings traversal', () {
    Future<void> pumpSettings(WidgetTester t, {bool bangla = false}) async {
      _phone(t);
      await t.pumpWidget(
        MaterialApp(
          theme: orbitTheme(Brightness.dark),
          home: AddaStringsScope(
            language: bangla ? AppLanguage.bangla : AppLanguage.english,
            child: Scaffold(
              appBar: AppBar(title: Text(bangla ? 'সেটিংস' : 'Settings')),
              body: SettingsScreen(
                prefs: _prefs(bangla: bangla),
                onLogout: () {},
              ),
            ),
          ),
        ),
      );
      await t.pump(const Duration(milliseconds: 300));
      expect(t.takeException(), isNull);
    }

    testWidgets('EN: headings, checked segments, labelled slider/switches', (
      t,
    ) async {
      final handle = t.ensureSemantics();
      await pumpSettings(t);
      final stops = _traversal(t);
      _expectNoUnlabelledControls(stops);
      _expectOrder(stops, [
        'Settings',
        'Appearance',
        'System',
        'Dark',
        'Light',
        'Accent',
        'Mint orbit',
        'Lilac dusk',
        'Text size',
        'Reduced motion',
        'Notifications',
      ]);
      expect(stops[_indexOf(stops, 'Appearance')].isHeader, isTrue);
      final dark = stops[_indexOf(stops, 'Dark')];
      expect(dark.isChecked, isTrue);
      // Slider node names what it controls.
      final slider = stops.firstWhere((s) => s.isSlider);
      expect(slider.text, contains('Text size'));
      // Notifications is one labelled toggle node.
      final notif = stops[_indexOf(stops, 'Notifications')];
      expect(notif.hasToggledState, isTrue);
      expect(notif.isToggled, isTrue);
      _expectAnnouncedOnce(stops, 'Notifications');
      // Language sheet announces the current selection.
      await t.scrollUntilVisible(find.text('Language'), 200);
      await t.tap(find.text('Language'));
      await t.pumpAndSettle();
      final sheet = _traversal(t);
      final english = sheet.lastWhere((s) => s.text.trim() == 'English');
      expect(english.isSelected, isTrue);
      handle.dispose();
    });

    testWidgets('BN: settings chrome in Bangla', (t) async {
      final handle = t.ensureSemantics();
      await pumpSettings(t, bangla: true);
      final stops = _traversal(t);
      _expectNoUnlabelledControls(stops);
      _expectOrder(stops, [
        'সেটিংস',
        'রূপ',
        'সিস্টেম',
        'ডার্ক',
        'অ্যাকসেন্ট',
        'লেখার আকার',
      ]);
      final slider = stops.firstWhere((s) => s.isSlider);
      expect(slider.text, contains('লেখার আকার'));
      handle.dispose();
    });
  });

  group('auth traversal', () {
    testWidgets('EN welcome -> create -> otp -> username -> avatar picker', (
      t,
    ) async {
      final handle = t.ensureSemantics();
      _phone(t);
      await t.pumpWidget(
        MaterialApp(
          theme: orbitTheme(Brightness.dark),
          home: AuthFlow(
            gateway: const MockAuthAdapter(delay: Duration.zero),
            onAuthenticated: () {},
            onSkipPreview: () {},
          ),
        ),
      );
      await t.pump(const Duration(milliseconds: 300));
      var stops = _traversal(t);
      _expectNoUnlabelledControls(stops);
      _expectOrder(stops, [
        'Welcome to Adda',
        'English',
        'বাংলা',
        'Create account',
        'Sign in',
        'Verified provider — not configured in this build',
        'Use a passkey',
        'Continue to local preview',
      ]);
      expect(stops[_indexOf(stops, 'Welcome to Adda')].isHeader, isTrue);
      expect(stops[_indexOf(stops, 'English')].isSelected, isTrue);
      final disabled =
          stops[_indexOf(
            stops,
            'Verified provider — not configured in this build',
          )];
      expect(disabled.isButton, isTrue);
      expect(disabled.isEnabled, isFalse);

      await t.tap(find.text('Create account'));
      await t.pumpAndSettle();
      stops = _traversal(t);
      _expectOrder(stops, [
        'Create account',
        'Email',
        'Phone number',
        'Password',
        'Continue with preview code',
      ]);
      await t.enterText(find.byType(TextField).at(0), 'a@b.co');
      await t.enterText(find.byType(TextField).at(1), '1712345678');
      await t.enterText(find.byType(TextField).at(2), 'password1');
      await t.scrollUntilVisible(
        find.text('Continue with preview code'),
        120,
        scrollable: find.byType(Scrollable).first,
      );
      await t.ensureVisible(find.text('Continue with preview code'));
      await t.pumpAndSettle();
      await t.tap(find.text('Continue with preview code'));
      await t.pumpAndSettle();
      stops = _traversal(t);
      _expectOrder(stops, [
        'Enter preview code',
        'Preview code',
        'Check preview code',
      ]);
      await t.enterText(find.byType(TextField).first, '123456');
      await t.scrollUntilVisible(
        find.text('Check preview code'),
        120,
        scrollable: find.byType(Scrollable).first,
      );
      await t.tap(find.text('Check preview code'));
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextField).first, 'adda_user');
      await t.scrollUntilVisible(
        find.text('Continue'),
        120,
        scrollable: find.byType(Scrollable).first,
      );
      await t.tap(find.text('Continue'));
      await t.pumpAndSettle();
      stops = _traversal(t);
      _expectNoUnlabelledControls(stops);
      _expectOrder(stops, [
        'Make it yours',
        'Colour icon option 1',
        'Colour icon option 2',
        'Colour icon option 4',
        'Display name',
        'Finish',
      ]);
      final opt1 = stops[_indexOf(stops, 'Colour icon option 1')];
      expect(opt1.isButton, isTrue);
      expect(opt1.isSelected, isTrue);
      await t.tap(find.bySemanticsLabel('Colour icon option 2'));
      await t.pumpAndSettle();
      stops = _traversal(t);
      expect(stops[_indexOf(stops, 'Colour icon option 2')].isSelected, isTrue);
      expect(
        stops[_indexOf(stops, 'Colour icon option 1')].isSelected,
        isFalse,
      );
      handle.dispose();
    });

    testWidgets('loading OrbitButton keeps its label, disabled', (t) async {
      final handle = t.ensureSemantics();
      _phone(t);
      await t.pumpWidget(
        _scoped(
          bangla: false,
          child: const OrbitButton(
            label: 'Sign in',
            loading: true,
            onPressed: null,
          ),
        ),
      );
      final stops = _traversal(t);
      final btn = stops[_indexOf(stops, 'Sign in, loading')];
      expect(btn.isButton, isTrue);
      expect(btn.isEnabled, isFalse);
      handle.dispose();
    });
  });

  group('shared components', () {
    testWidgets('avatars: initials/nested names not announced (EN+BN)', (
      t,
    ) async {
      final handle = t.ensureSemantics();
      _phone(t);
      await t.pumpWidget(
        _scoped(
          bangla: false,
          child: const Column(
            children: [
              AddaAvatar(name: 'Nila Rahman', online: true),
              AddaGroupAvatar(
                title: 'Friday Adda',
                memberNames: ['Nila', 'Farhan', 'Maya'],
              ),
            ],
          ),
        ),
      );
      var stops = _traversal(t);
      expect(stops.map((s) => s.label), [
        'Nila Rahman, online',
        'Friday Adda, group, 3 members',
      ]);
      await t.pumpWidget(
        _scoped(
          bangla: true,
          child: const AddaGroupAvatar(
            title: 'পরিবার',
            memberNames: ['Nila', 'Farhan', 'Maya'],
          ),
        ),
      );
      stops = _traversal(t);
      expect(stops.map((s) => s.label), ['পরিবার, গ্রুপ, ৩ জন সদস্য']);
      handle.dispose();
    });

    testWidgets('banner/loading/hit-row/inbox-row announce once', (t) async {
      final handle = t.ensureSemantics();
      _phone(t);
      var pins = 0, mutes = 0, options = 0;
      await t.pumpWidget(
        _scoped(
          bangla: false,
          child: ListView(
            children: [
              InboxStateBanner(
                state: InboxLoadState.offline,
                connected: false,
                onRetry: () {},
              ),
              const InboxLoadingList(),
              MessageHitRow(
                roomTitle: 'Friday Adda',
                senderName: 'Nila',
                snippet: 'See you at five',
                timeLabel: '3:58 PM',
                onTap: () {},
              ),
              InboxRow(
                avatar: const CircleAvatar(),
                data: const InboxRowData(
                  roomId: 'r1',
                  title: 'Maya',
                  preview: 'track sent',
                  timeLabel: '2:49 PM',
                  unread: 2,
                ),
                onTap: () {},
                onLongPress: () => options++,
                onTogglePin: () => pins++,
                onToggleMute: () => mutes++,
              ),
            ],
          ),
        ),
      );
      await t.pump(const Duration(milliseconds: 300));
      final stops = _traversal(t);
      _expectNoUnlabelledControls(stops);
      _expectAnnouncedOnce(stops, 'Loading conversations');
      _expectAnnouncedOnce(stops, 'Offline (local preview)');
      _expectAnnouncedOnce(stops, 'See you at five');
      _expectAnnouncedOnce(stops, 'track sent');
      final retry = stops[_indexOf(stops, 'Retry')];
      expect(retry.isButton, isTrue);
      final row = stops[_indexOf(stops, 'Maya, direct chat, 2 unread')];
      _invokeCustomAction(row, 'Pin chat');
      _invokeCustomAction(row, 'Mute chat');
      _invokeCustomAction(row, 'Chat options');
      expect((pins, mutes, options), (1, 1, 1));
      handle.dispose();
    });

    testWidgets('receipt/selection/jump single announcements EN+BN', (t) async {
      final handle = t.ensureSemantics();
      _phone(t);
      await t.pumpWidget(
        _scoped(
          bangla: false,
          child: Column(
            children: [
              const ReceiptChip(state: ReceiptState.sent, label: 'Sent'),
              SelectionBar(count: 2, onCopy: () {}, onClose: () {}),
              JumpToLatestButton(newCount: 3, onPressed: () {}),
            ],
          ),
        ),
      );
      var stops = _traversal(t);
      _expectAnnouncedOnce(stops, 'Message status: Sent');
      _expectAnnouncedOnce(stops, '2 selected');
      final jump = stops[_indexOf(stops, 'Jump to latest message, 3 new')];
      expect(jump.isButton, isTrue);
      expect(stops.where((s) => s.text.contains('Latest')), isEmpty);
      await t.pumpWidget(
        _scoped(
          bangla: true,
          child: Column(
            children: [
              SelectionBar(count: 2, onCopy: () {}, onClose: () {}),
              JumpToLatestButton(newCount: 0, onPressed: () {}),
            ],
          ),
        ),
      );
      stops = _traversal(t);
      expect(stops.any((s) => s.text.contains('২টি বাছাই করা')), isTrue);
      expect(stops.any((s) => s.text.contains('সর্বশেষ বার্তায় যান')), isTrue);
      expect(stops.any((s) => s.tooltip == 'বাছাই থেকে বের হন'), isTrue);
      handle.dispose();
    });

    testWidgets('moment card, profile header, friend code, unblock', (t) async {
      final handle = t.ensureSemantics();
      _phone(t);
      await t.pumpWidget(
        _scoped(
          bangla: false,
          child: ListView(
            children: [
              MomentCard(
                text: 'See you at five',
                conversation: 'Friday Adda',
                sender: 'Nila',
                avatar: const CircleAvatar(),
                onOpen: () {},
                onRemove: () {},
              ),
              const ProfileHeader(
                avatar: CircleAvatar(),
                displayName: 'Rokib',
                username: 'rokib',
                bio: 'Local preview profile',
              ),
              const FriendCodeCard(username: 'rokib'),
            ],
          ),
        ),
      );
      await t.pump(const Duration(milliseconds: 300));
      var stops = _traversal(t);
      _expectNoUnlabelledControls(stops);
      final card = stops[_indexOf(stops, 'Saved message from Nila')];
      expect(card.isButton, isTrue);
      _expectAnnouncedOnce(stops, 'See you at five');
      expect(
        stops.any((s) => s.tooltip == 'Remove bookmark from Nila'),
        isTrue,
      );
      final header = stops[_indexOf(stops, 'Rokib, @rokib')];
      expect(header.isHeader, isTrue);
      _expectAnnouncedOnce(stops, 'Local preview profile');
      expect(
        stops.any((s) => s.label == 'Friend code for @rokib (preview)'),
        isTrue,
      );

      await t.pumpWidget(
        MaterialApp(
          theme: orbitTheme(Brightness.dark),
          home: BlockedUsersScreen(
            blockedNames: () => {'nila': 'Nila', 'maya': 'Maya'},
            onUnblock: (_) {},
          ),
        ),
      );
      await t.pump(const Duration(milliseconds: 300));
      stops = _traversal(t);
      expect(stops.any((s) => s.label == 'Unblock Nila'), isTrue);
      expect(stops.any((s) => s.label == 'Unblock Maya'), isTrue);
      handle.dispose();
    });

    testWidgets('composer counter and reply/edit cancel labels', (t) async {
      final handle = t.ensureSemantics();
      _phone(t);
      final controller = TextEditingController(text: 'x' * 3600);
      addTearDown(controller.dispose);
      await t.pumpWidget(
        _scoped(
          bangla: false,
          child: Column(
            children: [
              ReplyBar(
                label: 'Editing message',
                cancelLabel: 'Cancel edit',
                onCancel: () {},
              ),
              OrbitComposer(
                controller: controller,
                focusNode: FocusNode(),
                onChanged: (_) {},
                onSubmit: () {},
                onLongPressSubmit: () {},
              ),
            ],
          ),
        ),
      );
      await t.pump(const Duration(milliseconds: 300));
      final stops = _traversal(t);
      expect(stops.any((s) => s.tooltip == 'Cancel edit'), isTrue);
      expect(stops.any((s) => s.tooltip == 'Cancel reply'), isFalse);
      expect(stops.any((s) => s.label == '3600 of 4000 characters'), isTrue);
      handle.dispose();
    });
  });

  group('profile + moments tabs', () {
    testWidgets('EN profile: header, tiles, named friend actions', (t) async {
      final handle = t.ensureSemantics();
      await _pumpHome(t);
      await t.tap(find.text('Profile').last);
      await t.pump(const Duration(milliseconds: 300));
      var stops = _traversal(t);
      _expectNoUnlabelledControls(stops);
      _expectOrder(stops, [
        'Profile: Rokib',
        'Rokib, @rokib',
        'Friend code',
        'Account & devices',
        'Storage & offline',
        'Privacy & chat',
      ]);
      expect(stops[_indexOf(stops, 'Rokib, @rokib')].isHeader, isTrue);
      await t.drag(find.byType(ListView).last, const Offset(0, -500));
      await t.pump(const Duration(milliseconds: 300));
      stops = _traversal(t);
      final previews = stops[_indexOf(stops, 'Message previews')];
      expect(previews.hasToggledState, isTrue);
      // Scroll to friends: repeated actions name the person.
      for (var i = 0; i < 6; i++) {
        await t.drag(find.byType(ListView).last, const Offset(0, -600));
        await t.pump(const Duration(milliseconds: 200));
      }
      stops = _traversal(t);
      _expectNoUnlabelledControls(stops);
      expect(
        stops.any(
          (s) =>
              s.label.startsWith('Chat with ') ||
              s.label.startsWith('Add ') ||
              s.label.startsWith('Accept '),
        ),
        isTrue,
        reason: 'named friend action missing: $stops',
      );
      expect(stops.any((s) => s.label == 'Chat'), isFalse);
      handle.dispose();
    });

    testWidgets('EN moments: header, search, filters labelled', (t) async {
      final handle = t.ensureSemantics();
      await _pumpHome(t);
      await t.tap(find.text('Moments').last);
      await t.pump(const Duration(milliseconds: 300));
      final stops = _traversal(t);
      _expectNoUnlabelledControls(stops);
      _expectOrder(stops, [
        'Moments',
        'Saved & Moments',
        'Search saved messages',
        'All chats',
      ]);
      handle.dispose();
    });

    testWidgets('selection-mode bubble is a selected button', (t) async {
      final handle = t.ensureSemantics();
      _phone(t);
      var taps = 0;
      await t.pumpWidget(
        _scoped(
          bangla: false,
          child: MessageBubble(
            text: 'hello',
            mine: false,
            senderName: 'Nila',
            timeLabel: '3:58 PM',
            selected: true,
            onTap: () => taps++,
            onActions: () {},
          ),
        ),
      );
      final stops = _traversal(t);
      final bubble = stops[_indexOf(stops, 'Nila, hello, 3:58 PM')];
      expect(bubble.isButton, isTrue);
      expect(bubble.isSelected, isTrue);
      bubble.node.owner!.performAction(bubble.node.id, SemanticsAction.tap);
      expect(taps, 1);
      handle.dispose();
    });
  });
}
