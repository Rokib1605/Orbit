// MA103 — GroupMembers / banners / linkedSpaces EN/BN
// display-time. EN byte-identical where the old copy was
// fixed text; raw phone status / room error / unknown keys
// render generic copy and are never echoed. Preview/lab
// honesty (fictional members/friends, synthetic connected,
// in-app-only reminders) stays in both languages.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/chrome_l10n.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/m04/connected_conversation.dart';
import 'package:orbit/main.dart';
import 'package:orbit/store.dart';

final _bengali = RegExp(r'[\u0980-\u09FF]');
const _sentinel = 'RAW-SENTINEL-103';

Widget _app(Widget child, {AppLanguage language = AppLanguage.bangla}) =>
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
          ).copyWith(textScaler: const TextScaler.linear(2)),
          child: page!,
        ),
      ),
      home: child,
    );

void _phone(WidgetTester t) {
  t.view.physicalSize = const Size(360, 720);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
}

void main() {
  group('MA103 helpers', () {
    test('phone status known EN identical, unknown generic', () {
      expect(phoneLinkStatusLabel('Live'), 'Live');
      expect(phoneLinkStatusLabel('Rate limited'), 'Rate limited');
      expect(phoneLinkStatusLabel('Live', bangla: true), 'লাইভ');
      for (final bangla in [false, true]) {
        final label = phoneLinkStatusLabel(_sentinel, bangla: bangla);
        expect(label, isNot(contains(_sentinel)));
        expect(label, phoneLinkStatusLabel(null, bangla: bangla));
      }
    });

    test('group/friends/linked labels EN identical, BN real', () {
      const en = {
        'title': 'Group members',
        'onlyOwnerManage':
            'Only the group owner can add, remove or transfer ownership.',
        'previewFictional': 'Local preview · fictional members',
        'labSynthetic': 'Network Lab · connected (synthetic)',
        'addById': 'Add member by account ID',
        'leaveGroup': 'Leave group',
      };
      for (final e in en.entries) {
        expect(groupMembersLabel(e.key), e.value, reason: e.key);
        expect(
          groupMembersLabel(e.key, bangla: true),
          contains(_bengali),
          reason: e.key,
        );
      }
      expect(
        connectedFriendsLabel('labSynthetic'),
        contains('does not restore the old chat'),
      );
      expect(
        connectedFriendsLabel('labSynthetic', bangla: true),
        contains('পুরনো চ্যাট ফিরে আসে না'),
      );
      expect(
        linkedSpacesLabel('dhakaReminders'),
        'Times use Dhaka local time. Reminders appear in the app only.',
      );
      expect(
        linkedSpacesLabel('dhakaReminders', bangla: true),
        contains('শুধু অ্যাপেই'),
      );
      expect(groupRemoveTitle('Nila'), 'Remove Nila?');
      expect(groupRemoveTitle('Nila', bangla: true), contains('Nila'));
      for (final bangla in [false, true]) {
        for (final label in [
          groupMembersLabel(_sentinel, bangla: bangla),
          connectedFriendsLabel(_sentinel, bangla: bangla),
          linkedSpacesLabel(_sentinel, bangla: bangla),
          groupMembersNotice(_sentinel, bangla: bangla),
        ]) {
          expect(label, isNot(contains(_sentinel)));
        }
      }
      // Failure keeps state-unchanged, never echoes a code.
      expect(groupMembersNotice('failed'), 'Action failed. State unchanged.');
      expect(
        groupMembersNotice('failed', bangla: true),
        contains('অবস্থা বদলায়নি'),
      );
    });
  });

  group('MA103 screens 360x720 2x', () {
    testWidgets('BN GroupMembers preview + friends', (t) async {
      _phone(t);
      final preview = previewConnectedController();
      addTearDown(preview.dispose);
      await preview.loadInbox(refresh: true);
      await t.pumpWidget(
        _app(
          GroupMembersScreen(
            controller: preview,
            room: 'preview-group',
            preview: true,
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('গ্রুপের সদস্যরা'), findsOneWidget);
      expect(find.textContaining('কাল্পনিক সদস্যরা'), findsOneWidget);
      expect(find.text('Group members'), findsNothing);
      expect(find.text('Add member'), findsNothing);
      expect(t.takeException(), isNull);

      await t.pumpWidget(
        _app(ConnectedFriendsScreen(controller: preview, preview: true)),
      );
      await t.pumpAndSettle();
      expect(find.textContaining('শুধু কাল্পনিক বন্ধুরা'), findsOneWidget);
      expect(find.text('Create friend invite'), findsNothing);
      expect(t.takeException(), isNull);
    });

    testWidgets('EN GroupMembers unchanged', (t) async {
      _phone(t);
      final preview = previewConnectedController();
      addTearDown(preview.dispose);
      await preview.loadInbox(refresh: true);
      await t.pumpWidget(
        _app(
          GroupMembersScreen(
            controller: preview,
            room: 'preview-group',
            preview: true,
          ),
          language: AppLanguage.english,
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('Group members'), findsOneWidget);
      expect(find.textContaining('Local preview'), findsOneWidget);
      expect(find.text('Add member'), findsOneWidget);
      await t.drag(find.byType(ListView).first, const Offset(0, -800));
      await t.pumpAndSettle();
      expect(find.text('Leave group'), findsOneWidget);
      expect(t.takeException(), isNull);
    });

    testWidgets('BN linkedSpaces empty + Dhaka footer', (t) async {
      _phone(t);
      final s = OrbitStore(File('assets/pilot.json').readAsStringSync());
      s.plans.clear();
      await t.pumpWidget(
        _app(
          Scaffold(
            body: Builder(
              builder: (context) =>
                  ListView(children: linkedSpaces(context, s)),
            ),
          ),
        ),
      );
      await t.pump();
      expect(find.textContaining('আসন্ন কোনো মিটআপ নেই'), findsOneWidget);
      expect(find.textContaining('শুধু অ্যাপেই'), findsOneWidget);
      expect(find.textContaining('No upcoming meetups'), findsNothing);
      expect(t.takeException(), isNull);
    });

    test('source: banner/group surfaces no raw status or error echo', () {
      final main = File('lib/main.dart').readAsStringSync();
      expect(main, isNot(contains(r"'USB · ${s.phone!.status}")));
      expect(main, contains('phoneLinkStatusLabel(s.phone!.status'));
      final conv = File(
        'lib/m04/connected_conversation.dart',
      ).readAsStringSync();
      expect(conv, isNot(contains('Action failed (\${c.roomError')));
      final linked = File('lib/alpha/linked_widgets.dart').readAsStringSync();
      expect(linked, isNot(contains("'Group members'")));
      expect(linked, isNot(contains("'No upcoming meetups")));
    });
  });
}
