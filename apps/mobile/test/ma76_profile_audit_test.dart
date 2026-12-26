// MA76 — profile header / linked profile / friends audit.
//
// Pins: privacy (no verified-identity, E2EE or upload claims;
// blocked/hidden people never leak into the friends list;
// location/contact/id fields from the server payload are never
// rendered), friendship-first copy (no dating/couple/public
// score), EN/BN chrome via the existing chrome() helper, and
// 360x720 at 2.5x text with >=48dp targets and header/tooltip
// semantics. Flags off, fictional data only.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/alpha/friends_screen.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/main.dart';
import 'package:orbit/m03/profile/profile.dart';
import 'package:orbit/store.dart' hide Json;
import 'package:orbit_delivery/delivery.dart';
import 'package:orbit_delivery/phone.dart';

void _phone(WidgetTester t) {
  t.view.physicalSize = const Size(360, 720);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
}

Widget _app(Widget home, {AppLanguage language = AppLanguage.bangla}) =>
    MaterialApp(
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
          ).copyWith(textScaler: const TextScaler.linear(2.5)),
          child: page!,
        ),
      ),
      home: home,
    );

/// >=48dp for the button carrying [label] (icon-button
/// constructors create subclasses, so match by predicate).
void _expect48Label(WidgetTester t, String label, String reason) {
  final button = find
      .ancestor(
        of: find.text(label),
        matching: find.byWidgetPredicate((w) => w is ButtonStyleButton),
      )
      .first;
  expect(button, findsOneWidget, reason: reason);
  final size = t.getSize(button);
  expect(size.height, greaterThanOrEqualTo(48), reason: reason);
  expect(size.width, greaterThanOrEqualTo(48), reason: reason);
}

void _expect48(WidgetTester t, Finder finder, String reason) {
  expect(finder, findsWidgets, reason: reason);
  for (final e in finder.evaluate()) {
    final size = t.getSize(find.byWidget(e.widget));
    expect(size.height, greaterThanOrEqualTo(48), reason: reason);
    expect(size.width, greaterThanOrEqualTo(48), reason: reason);
  }
}

PhoneInbox _inbox(
  Future<Json> Function(Json request) rpc, {
  String alias = 'Rokib',
}) {
  final inbox = PhoneInbox(
    {'session': newRoomId(), 'uid': newRoomId(), 'alias': alias},
    rpc,
    (_) async {},
    () {},
  );
  inbox.pause(true);
  return inbox;
}

const _banned = [
  'dating',
  'couple',
  'leaderboard',
  'public score',
  'popularity',
  'ডেটিং',
  'স্কোর',
];

void main() {
  group('MA76 source audit', () {
    test('no dating/score/E2EE/upload/trusted claims in owned files', () {
      for (final path in [
        'lib/m03/profile/profile.dart',
        'lib/alpha/linked_widgets.dart',
        'lib/alpha/friends_screen.dart',
      ]) {
        final src = File(path).readAsStringSync().toLowerCase();
        for (final word in _banned) {
          expect(src, isNot(contains(word)), reason: '$path/$word');
        }
        expect(src, isNot(contains('end-to-end encrypted')), reason: path);
        expect(src, isNot(contains('e2ee')), reason: path);
        // "verified identity" may only appear negated.
        for (final m in RegExp('verified identity').allMatches(src)) {
          expect(
            src.substring(m.start - 4, m.start),
            'not ',
            reason: '$path verified-identity claim',
          );
        }
      }
      final linked = File('lib/alpha/linked_widgets.dart').readAsStringSync();
      final profile = linked.substring(
        linked.indexOf('List<Widget> linkedProfile'),
        linked.indexOf('List<Widget> linkedSpaces'),
      );
      expect(profile, isNot(contains('trusted devices')));
      expect(profile, contains('not verified identity'));
      expect(profile, contains('unencrypted'));
      expect(profile, contains('chrome('));
    });
  });

  group('MA76 profile header + friend code 360x720 2.5x', () {
    testWidgets('BN: header semantics once, edit >=48dp, preview honest', (
      t,
    ) async {
      final handle = t.ensureSemantics();
      _phone(t);
      await t.pumpWidget(
        _app(
          Scaffold(
            body: ListView(
              padding: const EdgeInsets.all(16),
              children: [
                ProfileHeader(
                  avatar: const CircleAvatar(radius: 36),
                  displayName: 'Rokib Ikbal Chowdhury',
                  username: 'rokib',
                  bio: 'লোকাল প্রিভিউ প্রোফাইল',
                  onEdit: () {},
                ),
                const SizedBox(height: 14),
                const FriendCodeCard(username: 'rokib'),
              ],
            ),
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
      final header = t.getSemantics(
        find.bySemanticsLabel(
          'Rokib Ikbal Chowdhury, @rokib, লোকাল প্রিভিউ প্রোফাইল',
        ),
      );
      expect(header.flagsCollection.isHeader, isTrue);
      _expect48(t, find.byType(IconButton), 'edit profile');
      expect(find.byTooltip('প্রোফাইল সম্পাদনা করুন'), findsOneWidget);
      // Friend code is a labelled preview pattern: not scannable,
      // nothing uploaded or shared.
      await t.scrollUntilVisible(
        find.textContaining('স্ক্যান করা যায় না'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.textContaining('আপলোড'), findsOneWidget);
      expect(
        find.bySemanticsLabel('@rokib-এর বন্ধু কোড (প্রিভিউ)'),
        findsOneWidget,
      );
      expect(t.takeException(), isNull);
      handle.dispose();
    });

    testWidgets('EN: preview copy says not a scannable code', (t) async {
      _phone(t);
      await t.pumpWidget(
        _app(
          const Scaffold(
            body: SingleChildScrollView(
              padding: EdgeInsets.all(16),
              child: FriendCodeCard(username: 'rokib'),
            ),
          ),
          language: AppLanguage.english,
        ),
      );
      await t.pumpAndSettle();
      expect(find.textContaining('not a scannable code'), findsOneWidget);
      expect(find.textContaining('nothing is uploaded'), findsOneWidget);
      expect(t.takeException(), isNull);
    });
  });

  group('MA76 linked profile 360x720 2.5x', () {
    testWidgets('BN chrome, raw status never echoed, targets >=48dp', (
      t,
    ) async {
      final handle = t.ensureSemantics();
      _phone(t);
      final inbox = _inbox((_) async => {});
      // Unknown/internal status text must not reach the UI.
      inbox.status = 'secret-host:1234';
      final store = OrbitStore.linked(inbox);
      addTearDown(store.dispose);
      addTearDown(inbox.suspend);
      await t.pumpWidget(
        _app(
          Scaffold(
            body: Builder(
              builder: (context) => ListView(
                padding: const EdgeInsets.all(16),
                children: linkedProfile(context, store, () {}, () {}),
              ),
            ),
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
      expect(find.text('Rokib'), findsOneWidget);
      expect(find.textContaining('secret-host'), findsNothing);
      expect(find.textContaining('যাচাই করা পরিচয় নয়'), findsOneWidget);
      expect(find.text('Manage friends'), findsNothing);
      await t.scrollUntilVisible(
        find.text('বন্ধুদের পরিচালনা করুন'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.text('বন্ধুদের পরিচালনা করুন'), findsWidgets);
      _expect48Label(t, 'বন্ধুদের সঙ্গে চ্যাট করুন', 'chat with friends');
      await t.scrollUntilVisible(
        find.text('ফোনের সংযোগ বিচ্ছিন্ন করুন'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.textContaining('এনক্রিপ্ট করা নয়'), findsOneWidget);
      _expect48Label(t, 'ফোনের সংযোগ বিচ্ছিন্ন করুন', 'disconnect');
      expect(t.takeException(), isNull);
      // Dispose in-test: the linked store's periodic timer
      // must not outlive the test body.
      store.dispose();
      inbox.suspend();
      handle.dispose();
    });
  });

  group('MA76 friends 360x720 2.5x', () {
    testWidgets('BN: blocked/hidden never in friends, no contact/id leakage', (
      t,
    ) async {
      final handle = t.ensureSemantics();
      _phone(t);
      final token = List.filled(43, 'a').join();
      final inbox = _inbox((request) async {
        return {
          'friends': [
            {
              'id': 'friend-nila-id',
              'alias': 'Nila',
              'location': 'Dhaka, Bangladesh',
              'phone': '+8801000000000',
              'email': 'nila@example.com',
            },
            {'id': 'blocked-id', 'alias': 'Blocked Person'},
            {'id': 'hidden-id', 'alias': 'Hidden Person', 'hidden': true},
            {'id': 'friend-maya-id', 'alias': 'Maya'},
            {'id': 'friend-maya-id', 'alias': 'Maya Again'},
            {'id': 'no-alias-id'},
          ],
          'blocked': [
            {'id': 'blocked-id', 'alias': 'Blocked Person'},
          ],
          if (request['op'] == 'invite') 'token': token,
        };
      });
      addTearDown(inbox.suspend);
      await t.pumpWidget(_app(FriendsScreen(inbox: inbox)));
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);

      // BN chrome, no English action copy.
      expect(find.text('বন্ধুরা'), findsWidgets);
      expect(find.text('Create friend invite'), findsNothing);
      expect(find.text('বন্ধুর আমন্ত্রণ তৈরি করুন'), findsOneWidget);
      expect(find.textContaining('কাল্পনিক বন্ধু'), findsOneWidget);
      _expect48Label(t, 'বন্ধুর আমন্ত্রণ তৈরি করুন', 'create invite');
      _expect48(t, find.byType(IconButton), 'refresh');

      // Invite: code shown for copying but announced as a
      // private invite, not read out raw.
      final create = find.text('বন্ধুর আমন্ত্রণ তৈরি করুন');
      await t.ensureVisible(create);
      await t.pumpAndSettle();
      await t.tap(create);
      await t.pumpAndSettle();
      expect(find.text(token), findsOneWidget);
      expect(find.textContaining('শুধু সেই বন্ধুকেই'), findsOneWidget);
      expect(find.bySemanticsLabel(token), findsNothing);
      await t.scrollUntilVisible(
        find.text('আমন্ত্রণ কপি করুন'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      _expect48Label(t, 'আমন্ত্রণ কপি করুন', 'copy invite');

      await t.scrollUntilVisible(
        find.text('Nila'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      // Only aliases render: no location/contact/id fields.
      expect(find.textContaining('Dhaka'), findsNothing);
      expect(find.textContaining('+880'), findsNothing);
      expect(find.textContaining('example.com'), findsNothing);
      expect(find.textContaining('friend-nila-id'), findsNothing);
      expect(find.textContaining('no-alias-id'), findsNothing);
      // Hidden person nowhere; blocked person only in Blocked;
      // duplicate friend row collapsed; missing alias falls
      // back without exposing the id.
      expect(find.text('Hidden Person'), findsNothing);
      expect(find.text('Maya'), findsOneWidget);
      expect(find.text('Maya Again'), findsNothing);
      await t.scrollUntilVisible(
        find.text('ব্লক করা'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.text('Blocked Person'), findsOneWidget);
      expect(find.text('বন্ধু'), findsOneWidget); // no-alias fallback
      // Section headers are TalkBack headings; block/unblock
      // tooltips name the person.
      expect(
        t.getSemantics(find.text('ব্লক করা')).flagsCollection.isHeader,
        isTrue,
      );
      expect(find.byTooltip('Blocked Person-এর ব্লক তুলুন'), findsOneWidget);
      _expect48Label(t, 'ব্লক তুলুন', 'unblock');
      expect(t.takeException(), isNull);
      handle.dispose();
    });

    testWidgets('EN: block dialog + notice stay friendship-first', (t) async {
      _phone(t);
      var blocked = false;
      final inbox = _inbox((request) async {
        if (request['op'] == 'block') blocked = true;
        return {
          'friends': [
            if (!blocked) {'id': 'nila-id', 'alias': 'Nila'},
          ],
          'blocked': [
            if (blocked) {'id': 'nila-id', 'alias': 'Nila'},
          ],
        };
      });
      addTearDown(inbox.suspend);
      await t.pumpWidget(
        _app(FriendsScreen(inbox: inbox), language: AppLanguage.english),
      );
      await t.pumpAndSettle();
      expect(find.textContaining('Fictional friends only'), findsOneWidget);
      await t.scrollUntilVisible(
        find.text('Block'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.byTooltip('Block Nila'), findsOneWidget);
      _expect48Label(t, 'Block', 'block');
      await t.ensureVisible(find.text('Block'));
      await t.pumpAndSettle();
      await t.tap(find.text('Block'));
      await t.pumpAndSettle();
      expect(find.text('Block Nila?'), findsOneWidget);
      expect(
        find.textContaining('Existing shared groups stay visible'),
        findsOneWidget,
      );
      _expect48Label(t, 'Cancel', 'cancel');
      _expect48(t, find.widgetWithText(FilledButton, 'Block'), 'confirm');
      await t.tap(find.widgetWithText(FilledButton, 'Block'));
      await t.pumpAndSettle();
      // Notice sits at the top; scroll back up to it.
      await t.scrollUntilVisible(
        find.text('Direct chat closed. Shared groups remain.'),
        -200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(
        find.text('Direct chat closed. Shared groups remain.'),
        findsOneWidget,
      );
      expect(t.takeException(), isNull);
    });
  });
}
