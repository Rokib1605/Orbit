// MA104 — remaining settings rows + capture-time strings
// EN/BN honesty. Audit labels render display-time (EN
// byte-identical, BN same claim, unknown generic); Blocked /
// HelpAbout rows, backend sessions panel, voice notice and
// MLS badge/panel no longer capture English sentences or
// echo raw exception/reason/id text. No fake claims:
// backup/export/delete/encryption/push stay unavailable or
// preview-only in both languages.
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/auth_session.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/core/mls.dart';
import 'package:orbit/core/network.dart';
import 'package:orbit/m04/settings.dart';
import 'package:orbit/m04/voice.dart';

final _bengali = RegExp(r'[\u0980-\u09FF]');
const _sentinel = 'RAW-SENTINEL-104';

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
      home: Scaffold(body: child),
    );

void _phone(WidgetTester t) {
  t.view.physicalSize = const Size(360, 720);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
}

void main() {
  group('MA104 settings audit labels', () {
    test('every row EN identical, BN real, honesty kept', () {
      for (final e in settingsAudit) {
        expect(settingAuditLabel(e.id), e.honestLabel, reason: e.id);
        final bn = settingAuditLabel(e.id, bangla: true);
        expect(bn, contains(_bengali), reason: e.id);
        expect(bn, isNot(e.honestLabel), reason: e.id);
      }
      expect(
        settingAuditLabel('encryption', bangla: true),
        contains('এখনো চালু হয়নি'),
      );
      expect(
        settingAuditLabel('backup', bangla: true),
        contains('কোনো ব্যাকআপ ফাইল বা'),
      );
      expect(
        settingAuditLabel('deleteAccount', bangla: true),
        contains('কিছু মোছা হয় না'),
      );
      expect(
        settingAuditLabel('notifications', bangla: true),
        contains('পুশ ডেলিভারি এখনো চালু হয়নি'),
      );
      for (final bangla in [false, true]) {
        expect(
          settingAuditLabel(_sentinel, bangla: bangla),
          isNot(contains(_sentinel)),
        );
      }
    });

    testWidgets('BN blocked empty + help/about rows', (t) async {
      _phone(t);
      await t.pumpWidget(
        _app(
          BlockedUsersScreen(blockedNames: () => const {}, onUnblock: (_) {}),
        ),
      );
      await t.pump();
      expect(find.text('কেউ ব্লক করা নেই'), findsOneWidget);
      expect(find.textContaining('সার্ভার ব্লক তালিকা'), findsOneWidget);
      expect(find.text('No one is blocked'), findsNothing);
      expect(t.takeException(), isNull);

      await t.pumpWidget(_app(const HelpAboutScreen()));
      await t.pump();
      expect(find.text('পরিচয়'), findsOneWidget);
      expect(find.textContaining('যাচাই করা পরিচয় নয়'), findsOneWidget);
      await t.drag(find.byType(ListView).first, const Offset(0, -3000));
      await t.pumpAndSettle();
      expect(find.text('সাহায্য নিন', skipOffstage: false), findsOneWidget);
      expect(
        find.textContaining('কোনো রিপোর্ট পাঠানো হয় না', skipOffstage: false),
        findsOneWidget,
      );
      expect(find.text('Get help'), findsNothing);
      expect(t.takeException(), isNull);
    });
  });

  group('MA104 capture-time strings', () {
    test('voice notice code display-time, raw never echoed', () async {
      final c = VoiceRecorderController();
      addTearDown(c.dispose);
      await c.cancel(noticeKey: _sentinel);
      expect(c.notice, isNot(contains(_sentinel)));
      expect(c.noticeFor(bangla: true), contains('কিছু রেকর্ড বা আপলোড হয়নি'));
      expect(
        localizedVoiceNotice('Native recorder $_sentinel'),
        isNot(contains(_sentinel)),
      );
      expect(
        localizedVoiceNotice('Voice note cancelled.'),
        'Voice note cancelled.',
      );
      // Interruption reason is internal only.
      final r = VoiceRecorderController();
      addTearDown(r.dispose);
      expect(await r.requestAndStart(), isTrue);
      await r.tick(const Duration(seconds: 2));
      await r.interrupt(_sentinel);
      expect(r.notice, isNot(contains(_sentinel)));
      expect(r.notice, contains('Recovered 0:02'));
      expect(r.noticeFor(bangla: true), contains('০:০২'));
    });

    test('auth phase label display-time, EN identical', () {
      final c = AuthSessionController();
      addTearDown(c.dispose);
      c.markPreviewOnly();
      expect(c.label, 'Preview sign-in — not verified identity');
      expect(c.labelFor(bangla: true), contains('যাচাই করা পরিচয় নয়'));
    });

    testWidgets('BN backend sessions panel, raw ids hidden', (t) async {
      _phone(t);
      final c = AuthSessionController(
        repository: BackendAuthRepository(
          AddaRpcGateway((op, data) async {
            if (op == 'sessions_list') {
              return [
                {
                  'id': _sentinel,
                  'deviceId': 'dev-$_sentinel',
                  'createdAt': '2026-12-22T10:00:00Z',
                  'accessUntil': '2026-12-22T10:10:00Z',
                  'expiresAt': '2026-12-23T10:00:00Z',
                  'current': true,
                },
              ];
            }
            if (op == 'logout_all') return {'ended': 2};
            return null;
          }, sleep: (_) async {}),
        ),
        credentials: InMemoryCredentialProvider('tok'),
        now: () => DateTime.utc(2026, 12, 22, 10, 5),
      );
      addTearDown(c.dispose);
      await c.restore();
      await t.pumpWidget(
        _app(SingleChildScrollView(child: BackendSessionsPanel(controller: c))),
      );
      await t.pump();
      expect(find.textContaining('যাচাই করা পরিচয় নয়'), findsOneWidget);
      expect(find.textContaining(_sentinel), findsNothing);
      await t.scrollUntilVisible(find.text('সব জায়গা থেকে লগ আউট করুন'), 200);
      await t.tap(find.text('সব জায়গা থেকে লগ আউট করুন'));
      await t.pump();
      await t.pump();
      await t.pump();
      expect(find.textContaining('২টি ডিভাইস'), findsOneWidget);
      expect(t.takeException(), isNull);
    });

    testWidgets('BN MLS badge + off panel honesty', (t) async {
      _phone(t);
      await t.pumpWidget(
        _app(
          const Column(
            children: [
              MlsEncryptionBadge(indicator: EncryptionIndicator.syntheticOnly),
              MlsEncryptionBadge(indicator: EncryptionIndicator.notEstablished),
            ],
          ),
        ),
      );
      await t.pump();
      expect(find.text('কৃত্রিম — এনক্রিপ্ট করা নয়'), findsOneWidget);
      expect(find.text('এনক্রিপশন প্রতিষ্ঠিত হয়নি'), findsOneWidget);
      expect(find.textContaining('End-to-end encrypted'), findsNothing);

      final coordinator = MlsCoordinator(
        engine: FakeMlsEngine(),
        stateStore: FakeMlsStateStore(),
        rpc: (op, data) async => throw StateError(_sentinel),
        accountId: 'a1',
        deviceId: 'd1',
        credentialThumbprint: 'a' * 43,
        gate: MlsFeatureGate.off,
      );
      await t.pumpWidget(
        _app(MlsMemberRemovalPanel(coordinator: coordinator, room: 'r1')),
      );
      await t.pump();
      expect(find.textContaining('MLS বন্ধ'), findsOneWidget);
      expect(find.textContaining('কিছু বদলানো হয়নি'), findsOneWidget);
      expect(find.textContaining(_sentinel), findsNothing);
      expect(t.takeException(), isNull);
    });

    test('MLS removal notice structured EN/BN', () async {
      Future<dynamic> rpc(String op, Map<String, dynamic> data) async =>
          switch (op) {
            'mls_group_create' => {
              'room': 'r1',
              'epoch': 0,
              'rosterHash': 'h0',
              'suspended': false,
            },
            'mls_state' => {
              'room': 'r1',
              'epoch': 0,
              'rosterHash': 'h0',
              'suspended': false,
              'members': [
                {'accountId': 'a1', 'deviceId': 'd1'},
                {'accountId': 'a2', 'deviceId': 'd2'},
              ],
              'pendingRekeys': 0,
            },
            'mls_commit' => {
              'room': 'r1',
              'epoch': 1,
              'rosterHash': 'h1',
              'suspended': false,
            },
            _ => throw StateError(op),
          };
      final c = MlsCoordinator(
        engine: FakeMlsEngine(),
        stateStore: FakeMlsStateStore(),
        rpc: rpc,
        accountId: 'a1',
        deviceId: 'd1',
        credentialThumbprint: base64Url
            .encode(List.filled(32, 1))
            .replaceAll('=', ''),
        gate: MlsFeatureGate.lab,
      );
      await c.createGroup('r1');
      await c.refreshState('r1');
      await c.removeMembers('r1', ['d2']);
      expect(c.lastRemovalNotice, contains('Removed 1 device(s)'));
      expect(c.lastRemovalNoticeFor(bangla: true), contains('১টি ডিভাইস'));
      expect(
        c.lastRemovalNoticeFor(bangla: true),
        contains('নতুন বার্তা পড়তে পারবে না'),
      );
    });
  });
}
