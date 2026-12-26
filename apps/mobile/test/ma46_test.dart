import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/network.dart';
import 'package:orbit/m04/attachments.dart';
import 'package:orbit/m04/notifications.dart';
import 'package:orbit/m04/push_backend.dart';
import 'package:orbit/m04/settings.dart';

/// MA46 — deletion/export preview honesty + push lifecycle:
/// no deletion/export claim, raw token never retained after
/// backend registration, provider-change unregister, honest
/// failed unregister / re-register / rotate behaviour, and
/// sign-out/revoke/switch unregister hooks. Fake transport
/// only; flags stay off in the real build.
void main() {
  Future<void> pump(
    WidgetTester tester,
    Widget home, {
    double height = 900,
  }) async {
    tester.view.physicalSize = Size(360, height);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(MaterialApp(home: home));
    await tester.pump();
  }

  group('deletion/export preview (no contract)', () {
    test('audit reclassifies export as previewOnly, no claim', () {
      final export = auditEntry('export');
      expect(export.capability, SettingCapability.previewOnly);
      expect(export.honestLabel, contains('Preview only'));
      expect(export.honestLabel, contains('no file is created'));
      expect(export.honestLabel, contains('no server export'));
      expect(export.honestLabel, isNot(contains('Exports')));
      final delete = auditEntry('deleteAccount');
      expect(delete.capability, SettingCapability.unavailable);
      expect(delete.honestLabel, contains('not available yet'));
      expect(delete.honestLabel, contains('nothing is deleted'));
    });

    testWidgets('export summary (preview) dialog: counts, no file, '
        'no server export', (tester) async {
      await pump(
        tester,
        DataControlsScreen(localSummary: () => {'Conversations': 2}),
      );
      expect(find.text('Export summary (preview)'), findsOneWidget);
      expect(find.text('Export my data'), findsNothing);
      await tester.tap(find.text('Export summary (preview)'));
      await tester.pumpAndSettle();
      expect(find.textContaining('Preview counts'), findsOneWidget);
      expect(find.textContaining('Conversations: 2'), findsOneWidget);
      expect(find.textContaining('creates no file'), findsOneWidget);
      expect(
        find.textContaining('Server export is not available yet'),
        findsOneWidget,
      );
      expect(find.textContaining('no export contract'), findsOneWidget);
    });

    testWidgets('delete account deletes nothing', (tester) async {
      var localDeletes = 0;
      final summary = {'Conversations': 2};
      await pump(
        tester,
        DataControlsScreen(
          localSummary: () => summary,
          onDeleteLocalData: () async => localDeletes++,
        ),
      );
      await tester.tap(find.text('Delete account'));
      await tester.pumpAndSettle();
      expect(find.textContaining('not available yet'), findsWidgets);
      expect(find.textContaining('preview'), findsWidgets);
      expect(find.textContaining('deletes nothing'), findsOneWidget);
      await tester.tap(find.text('I understand'));
      await tester.pumpAndSettle();
      expect(find.textContaining('Nothing was deleted'), findsOneWidget);
      // Neither the local wipe nor the underlying data moved.
      expect(localDeletes, 0);
      expect(summary, {'Conversations': 2});
    });

    testWidgets('local-delete failure is honest, no success claim', (
      tester,
    ) async {
      await pump(
        tester,
        DataControlsScreen(
          localSummary: () => const {},
          onDeleteLocalData: () async => throw StateError('wipe failed'),
        ),
      );
      await tester.tap(find.text('Delete data on this device'));
      await tester.pumpAndSettle();
      expect(
        find.textContaining('not delete your account or erase'),
        findsOneWidget,
      );
      await tester.tap(find.text('Delete local data'));
      await tester.pumpAndSettle();
      expect(find.textContaining('Deleting local data failed'), findsOneWidget);
      expect(
        find.textContaining('may still be on this device'),
        findsOneWidget,
      );
      expect(
        find.textContaining('Local data deleted from this device'),
        findsNothing,
      );
    });

    testWidgets('local-delete success only after callback succeeds', (
      tester,
    ) async {
      var calls = 0;
      await pump(
        tester,
        DataControlsScreen(
          localSummary: () => const {},
          onDeleteLocalData: () async => calls++,
        ),
      );
      await tester.tap(find.text('Delete data on this device'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Delete local data'));
      await tester.pumpAndSettle();
      expect(calls, 1);
      expect(
        find.textContaining('Local data deleted from this device'),
        findsOneWidget,
      );
    });
  });

  group('push lifecycle (MA46)', () {
    PushRegistrationController controller(
      Future<dynamic> Function(String, Map<String, dynamic>) transport, {
      FakePushTokenRegistry? registry,
    }) => PushRegistrationController(
      registry ?? FakePushTokenRegistry(),
      backend: BackendPushRepository(
        AddaRpcGateway(transport, sleep: (_) async {}),
      ),
      pushFlags: const PushBackendFlags(backendPush: true),
    );

    Future<bool> registerBackend(
      PushRegistrationController c, {
      String account = 'me',
      PushProvider provider = PushProvider.fcm,
      String token = 'raw-provider-token-0123456789abcdef',
    }) => c.registerBackend(
      accountId: account,
      permission: NotificationPermissionState.granted,
      provider: provider,
      token: token,
      tokenIsSynthetic: false,
    );

    test('raw token not retained after backend register', () async {
      const raw = 'raw-provider-token-0123456789abcdef';
      final c = controller(
        (o, d) async => {'provider': d['provider'], 'registered': true},
      );
      expect(await registerBackend(c, token: raw), isTrue);
      expect(c.state, PushRegistrationState.registeredBackendNoDispatch);
      expect(c.backendProvider, PushProvider.fcm);
      expect(c.accountId, 'me');
      // Provider/state only: no raw token, no fragments.
      expect(c.maskedToken, 'Registered (token not stored)');
      expect(c.maskedToken, isNot(contains(raw)));
      expect(c.maskedToken, isNot(contains(raw.substring(0, 4))));
      expect(c.notice, contains('token not stored'));
      expect(c.notice, contains('notifications will not arrive'));
      expect(maskPushToken(raw), 'Registered (token not stored)');
    });

    test('provider change unregisters old provider', () async {
      final seen = <(String, Object?)>[];
      final c = controller((o, d) async {
        seen.add((o, d['provider']));
        return {'provider': d['provider'], 'registered': o == 'push_register'};
      });
      expect(await registerBackend(c), isTrue);
      expect(
        await registerBackend(
          c,
          provider: PushProvider.apns,
          token: 'another-raw-token-0123456789abcdef',
        ),
        isTrue,
      );
      expect(seen, [
        ('push_register', 'fcm'),
        ('push_register', 'apns'),
        ('push_unregister', 'fcm'),
      ]);
      expect(c.backendProvider, PushProvider.apns);
      expect(c.maskedToken, 'Registered (token not stored)');
    });

    test('failed unregister surfaces honest notice, local cleared', () async {
      var failUnregister = false;
      final c = controller((o, d) async {
        if (o == 'push_unregister' && failUnregister) {
          throw StateError('server down');
        }
        return {'provider': d['provider'], 'registered': o == 'push_register'};
      });
      expect(await registerBackend(c), isTrue);
      failUnregister = true;
      expect(await c.unregister(), isFalse);
      expect(c.notice, contains('could not confirm removal'));
      expect(c.notice, contains('may still exist on the server'));
      expect(c.notice, isNot(contains('will not be notified')));
      // Local token/provider/account deleted regardless.
      expect(c.state, PushRegistrationState.unregistered);
      expect(c.backendProvider, isNull);
      expect(c.accountId, isNull);
      expect(c.maskedToken, 'Not registered');
    });

    test('failed re-register retains prior handle', () async {
      var failRegister = false;
      final c = controller((o, d) async {
        if (o == 'push_register' && failRegister) {
          throw StateError('server down');
        }
        return {'provider': d['provider'], 'registered': o == 'push_register'};
      });
      expect(await registerBackend(c), isTrue);
      failRegister = true;
      expect(
        await registerBackend(c, token: 'replacement-raw-token-0123456789ab'),
        isFalse,
      );
      expect(c.state, PushRegistrationState.registeredBackendNoDispatch);
      expect(c.backendProvider, PushProvider.fcm);
      expect(c.accountId, 'me');
      expect(c.maskedToken, 'Registered (token not stored)');
      expect(c.notice, contains('Previous registration kept'));
      // Provider-change failure also keeps the old provider
      // (old provider is only unregistered after success).
      expect(
        await registerBackend(
          c,
          provider: PushProvider.apns,
          token: 'replacement-raw-token-0123456789ab',
        ),
        isFalse,
      );
      expect(c.backendProvider, PushProvider.fcm);
    });

    test(
      'account switch with failed unregister aborts, keeps handle',
      () async {
        final c = controller((o, d) async {
          if (o == 'push_unregister') throw StateError('server down');
          return {'provider': d['provider'], 'registered': true};
        });
        expect(await registerBackend(c), isTrue);
        expect(await registerBackend(c, account: 'other'), isFalse);
        expect(c.accountId, 'me');
        expect(c.backendProvider, PushProvider.fcm);
        expect(c.notice, contains('could not confirm removal'));
        expect(c.notice, isNot(contains('will not be notified')));
      },
    );

    test('rotate while backend-registered: no synthetic fallback', () async {
      final registry = FakePushTokenRegistry();
      final seen = <String>[];
      final c = controller((o, d) async {
        seen.add(o);
        return {'provider': d['provider'], 'registered': true};
      }, registry: registry);
      expect(await registerBackend(c), isTrue);
      // No fresh provider token: unavailable, handle kept,
      // synthetic registry never touched.
      expect(await c.rotate(), isFalse);
      expect(c.state, PushRegistrationState.registeredBackendNoDispatch);
      expect(c.backendProvider, PushProvider.fcm);
      expect(c.notice, contains('rotation is unavailable'));
      expect(c.notice, contains('synthetic rotation was not used'));
      expect(c.notice, contains('Previous backend registration kept'));
      expect(registry.tokenFor('me'), isNull);
      expect(seen, ['push_register']);
      // Synthetic token refused for backend rotation too.
      expect(
        await c.rotate(
          newToken: 'synthetic-token-me-1',
          tokenIsSynthetic: true,
        ),
        isFalse,
      );
      expect(seen, ['push_register']);
    });

    test(
      'rotate backend with fresh token re-registers, discards raw',
      () async {
        final seen = <(String, Object?)>[];
        var fail = false;
        final c = controller((o, d) async {
          seen.add((o, d['token']));
          if (fail) throw StateError('server down');
          return {'provider': d['provider'], 'registered': true};
        });
        expect(await registerBackend(c), isTrue);
        const fresh = 'fresh-raw-token-0123456789abcdef00';
        expect(await c.rotate(newToken: fresh), isTrue);
        expect(seen.last, ('push_register', fresh));
        expect(c.backendProvider, PushProvider.fcm);
        expect(c.maskedToken, 'Registered (token not stored)');
        expect(c.maskedToken, isNot(contains(fresh)));
        expect(c.notice, contains('re-registered'));
        // Failed rotation keeps the previous handle.
        fail = true;
        expect(
          await c.rotate(newToken: 'fresh-raw-token-0123456789abcdef11'),
          isFalse,
        );
        expect(c.state, PushRegistrationState.registeredBackendNoDispatch);
        expect(c.backendProvider, PushProvider.fcm);
        expect(c.notice, contains('Previous backend registration kept'));
      },
    );

    test('unregisterForSignOut clears token/provider (success)', () async {
      final seen = <String>[];
      final c = controller((o, d) async {
        seen.add(o);
        return {'provider': d['provider'], 'registered': o == 'push_register'};
      });
      expect(await registerBackend(c), isTrue);
      // Usable as an auth hook tear-off.
      final Future<void> Function() hook = c.unregisterForSignOut;
      await hook();
      expect(seen.last, 'push_unregister');
      expect(c.state, PushRegistrationState.unregistered);
      expect(c.backendProvider, isNull);
      expect(c.accountId, isNull);
      expect(c.maskedToken, 'Not registered');
      expect(c.notice, contains('no longer registered'));
    });

    test('unregisterForSignOut clears locally even when server fails; '
        'revoke/switch aliases behave the same', () async {
      for (final pick in <Future<bool> Function(PushRegistrationController)>[
        (c) => c.unregisterForSignOut(),
        (c) => c.unregisterForRevocation(),
        (c) => c.unregisterForAccountSwitch(),
      ]) {
        final c = controller((o, d) async {
          if (o == 'push_unregister') throw StateError('revoked');
          return {'provider': d['provider'], 'registered': true};
        });
        expect(await registerBackend(c), isTrue);
        expect(await pick(c), isFalse);
        expect(c.backendProvider, isNull);
        expect(c.accountId, isNull);
        expect(c.maskedToken, 'Not registered');
        expect(c.notice, contains('may still exist on the server'));
        expect(c.notice, isNot(contains('will not be notified')));
      }
    });

    test(
      'synthetic register discards token; sign-out clears registry',
      () async {
        final registry = FakePushTokenRegistry();
        final c = PushRegistrationController(registry);
        await c.register(
          accountId: 'a1',
          permission: NotificationPermissionState.granted,
        );
        expect(c.state, PushRegistrationState.registeredSynthetic);
        expect(c.maskedToken, 'Registered (token not stored)');
        expect(c.maskedToken, isNot(contains(registry.tokenFor('a1')!)));
        expect(await c.unregisterForSignOut(), isTrue);
        expect(registry.tokenFor('a1'), isNull);
        expect(c.accountId, isNull);
        expect(c.maskedToken, 'Not registered');
      },
    );

    testWidgets('notification settings unregister copy is honest '
        '(best-effort where wired / preview synthetic)', (tester) async {
      await pump(
        tester,
        Scaffold(body: NotificationSettingsScreen(prefs: NotificationPrefs())),
        height: 2400,
      );
      await tester.scrollUntilVisible(find.text('Register'), 200);
      await tester.tap(find.text('Register'));
      await tester.pumpAndSettle();
      expect(find.textContaining('token not stored'), findsOneWidget);
      expect(find.textContaining('synthetic-token'), findsNothing);
      await tester.scrollUntilVisible(find.text('Unregister'), 200);
      await tester.tap(find.text('Unregister'));
      await tester.pumpAndSettle();
      expect(find.textContaining('Logout also unregisters'), findsNothing);
      // Notice sits above the buttons in the lazy list.
      expect(
        find.textContaining('best-effort where wired', skipOffstage: false),
        findsOneWidget,
      );
      expect(
        find.textContaining('preview synthetic', skipOffstage: false),
        findsOneWidget,
      );
    });
  });

  test('PRIVACY_DRAFT states MA46 facts without overclaiming', () {
    final draft = File('PRIVACY_DRAFT.md').readAsStringSync();
    expect(draft, contains('purge-by-default'));
    expect(draft, contains('MA45 implementing'));
    expect(draft, contains('hash-only at rest'));
    expect(draft, contains('does **not persist the raw'));
    expect(draft, contains('flag `a07`, off by default'));
    expect(draft, contains('best-effort where wired'));
    expect(draft, contains('Muse 1 confirmation pending'));
    expect(draft, contains('no deletion contract'));
    expect(draft, contains('Export summary (preview)'));
    expect(draft, contains('creates no file'));
    expect(draft, contains('Local purge is not server erasure'));
    expect(draft, isNot(contains('Logout also unregisters')));
  });
}
