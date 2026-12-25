import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:orbit/core/secure_storage.dart';
import 'package:orbit/m04/attachments.dart';
import 'package:orbit/m04/notifications.dart';
import 'package:orbit/m04/spaces.dart';

NotificationPrefs prefs({bool enabled = true, bool preview = false}) =>
    NotificationPrefs()
      ..enabled = enabled
      ..contentPreview = preview;

NotificationDecision decide(
  NotificationKind kind, {
  NotificationPrefs? p,
  NotificationPermissionState permission = NotificationPermissionState.granted,
  bool previews = false,
  QuietHours? quiet,
  bool muted = false,
  bool archived = false,
  DateTime? now,
}) => decideNotification(
  kind: kind,
  prefs: p ?? prefs(),
  permission: permission,
  previewsAllowed: previews,
  quietHours: quiet,
  muted: muted,
  archived: archived,
  sender: 'Ayesha',
  preview: 'secret text',
  now: now ?? DateTime(2026, 12, 22, 12),
);

void main() {
  group('decision engine', () {
    test('content-free by default for every kind', () {
      for (final kind in NotificationKind.values) {
        final d = decide(kind);
        expect(d.show, isTrue, reason: '$kind');
        expect(d.text, isNot(contains('Ayesha')));
        expect(d.text, isNot(contains('secret')));
      }
      expect(decide(NotificationKind.message).text, 'New message in Adda');
      expect(decide(NotificationKind.call).text, 'Incoming Adda call');
    });

    test('preview text only when both opt-ins allow', () {
      expect(
        notificationPreviewsAllowed(
          prefs(preview: true),
          chatListPreviews: false,
        ),
        isFalse,
      );
      expect(
        notificationPreviewsAllowed(
          prefs(preview: false),
          chatListPreviews: true,
        ),
        isFalse,
      );
      expect(
        notificationPreviewsAllowed(
          prefs(preview: true),
          chatListPreviews: true,
        ),
        isTrue,
      );
      final d = decide(NotificationKind.message, previews: true);
      expect(d.text, 'Ayesha: secret text');
    });

    test('disabled, permission, mute and archived suppress', () {
      expect(
        decide(NotificationKind.message, p: prefs(enabled: false)).suppression,
        NotificationSuppression.disabled,
      );
      for (final state in [
        NotificationPermissionState.unknown,
        NotificationPermissionState.denied,
        NotificationPermissionState.permanentlyDenied,
      ]) {
        expect(
          decide(NotificationKind.message, permission: state).show,
          isFalse,
        );
        expect(decide(NotificationKind.call, permission: state).show, isFalse);
      }
      expect(
        decide(NotificationKind.message, muted: true).suppression,
        NotificationSuppression.muted,
      );
      expect(decide(NotificationKind.call, muted: true).show, isFalse);
      expect(
        decide(NotificationKind.message, archived: true).suppression,
        NotificationSuppression.archived,
      );
    });

    test('quiet hours suppress message/reminder, calls ring, '
        'meetup exception honoured', () {
      final quiet = QuietHours(enabled: true); // 22:00–07:00
      final night = DateTime(2026, 12, 22, 23, 30);
      expect(
        decide(NotificationKind.message, quiet: quiet, now: night).suppression,
        NotificationSuppression.quietHours,
      );
      expect(
        decide(NotificationKind.reminder, quiet: quiet, now: night).show,
        isFalse,
      );
      expect(
        decide(NotificationKind.call, quiet: quiet, now: night).show,
        isTrue,
      );
      expect(
        decide(NotificationKind.meetup, quiet: quiet, now: night).show,
        isFalse,
      );
      quiet.meetupException = true;
      expect(
        decide(NotificationKind.meetup, quiet: quiet, now: night).show,
        isTrue,
      );
      // Daytime is not quiet.
      expect(decide(NotificationKind.message, quiet: quiet).show, isTrue);
    });
  });

  group('deep links', () {
    test('valid chat/meetup/call/settings links parse', () {
      expect(
        parseDeepLink('adda://chat/room_1').route,
        const AddaRoute(AddaRouteKind.chat, id: 'room_1'),
      );
      expect(
        parseDeepLink('adda://meetup/m-2').route?.kind,
        AddaRouteKind.meetup,
      );
      expect(parseDeepLink('adda://call/c3').route?.kind, AddaRouteKind.call);
      expect(
        parseDeepLink('adda://settings').route,
        const AddaRoute(AddaRouteKind.settings),
      );
      expect(
        parseDeepLink('adda://settings/notifications').route?.section,
        'notifications',
      );
    });

    test('foreign schemes, sensitive keys and malformed ids rejected', () {
      for (final bad in [
        'https://adda.example/chat/room1', // App Links domain unverified
        'adda://chat/room1?token=abc',
        'adda://chat/room1?text=hello',
        'adda://chat/',
        'adda://chat/a/b',
        'adda://chat/bad id!',
        'adda://unknown/x',
        'adda://settings/admin',
        'adda://user@chat/room1',
        'not a link',
        'adda://chat/${'x' * 600}',
      ]) {
        final r = parseDeepLink(bad);
        expect(r.route, isNull, reason: bad);
        expect(r.error, isNotNull, reason: bad);
      }
    });

    test('notification payloads parse per kind, sensitive rejected', () {
      expect(
        parseNotificationPayload({'type': 'message', 'room': 'r1'}).route,
        const AddaRoute(AddaRouteKind.chat, id: 'r1'),
      );
      expect(
        parseNotificationPayload({'type': 'call', 'id': 'c1'}).route?.kind,
        AddaRouteKind.call,
      );
      expect(
        parseNotificationPayload({'type': 'meetup', 'id': 'm1'}).route?.kind,
        AddaRouteKind.meetup,
      );
      expect(
        parseNotificationPayload({'type': 'reminder'}).route?.section,
        'notifications',
      );
      for (final bad in [
        {'type': 'message', 'room': 'r1', 'text': 'hi'},
        {'type': 'message', 'room': 'r1', 'token': 't'},
        {'type': 'message'},
        {'type': 'promo', 'id': 'x'},
        'junk',
        null,
      ]) {
        expect(parseNotificationPayload(bad).route, isNull, reason: '$bad');
      }
    });
  });

  group('lock-safe routing', () {
    test('route held while locked, executes after unlock', () async {
      final gate = FakeBiometricGate();
      final lock = AppLockController(gate: gate, enabled: true)..lockNow();
      final routed = <AddaRoute>[];
      final router = LockSafeRouter(
        lock: lock,
        isSignedIn: () => true,
        currentAccountId: () => 'a1',
        onRoute: routed.add,
      );
      const route = AddaRoute(AddaRouteKind.chat, id: 'r1');
      expect(router.route(route), isFalse);
      expect(routed, isEmpty);
      expect(router.hasPending, isTrue);
      await lock.unlock();
      expect(routed, [route]);
      expect(router.hasPending, isFalse);
      router.dispose();
    });

    test('route held while signed out; wrong account dropped; '
        'expired dropped; logout clears', () {
      var signedIn = false;
      String? account;
      var now = DateTime(2026, 12, 22, 12);
      final routed = <AddaRoute>[];
      final router = LockSafeRouter(
        isSignedIn: () => signedIn,
        currentAccountId: () => account,
        onRoute: routed.add,
        now: () => now,
      );
      const route = AddaRoute(AddaRouteKind.chat, id: 'r1');
      expect(router.route(route, forAccountId: 'a1'), isFalse);
      // Signs in as a different account: never opened.
      signedIn = true;
      account = 'a2';
      router.onAuthChanged();
      expect(routed, isEmpty);
      expect(router.hasPending, isFalse);
      // Expired pending route is dropped.
      signedIn = false;
      router.route(route, forAccountId: 'a2');
      now = now.add(const Duration(minutes: 6));
      signedIn = true;
      router.onAuthChanged();
      expect(routed, isEmpty);
      // Logout clears pending.
      signedIn = false;
      router.route(route, forAccountId: 'a2');
      router.clearPending();
      signedIn = true;
      router.onAuthChanged();
      expect(routed, isEmpty);
      // Immediate when unlocked + signed in as same account.
      expect(router.route(route, forAccountId: 'a2'), isTrue);
      expect(routed, [route]);
      router.dispose();
    });
  });

  group('push registration lifecycle', () {
    test('requires sign-in and permission; synthetic labelled; '
        'token masked', () async {
      final registry = FakePushTokenRegistry();
      final c = PushRegistrationController(registry);
      await c.register(
        accountId: null,
        permission: NotificationPermissionState.granted,
      );
      expect(c.state, PushRegistrationState.unavailable);
      await c.register(
        accountId: 'a1',
        permission: NotificationPermissionState.denied,
      );
      expect(c.state, PushRegistrationState.unavailable);
      expect(registry.tokenFor('a1'), isNull);
      await c.register(
        accountId: 'a1',
        permission: NotificationPermissionState.granted,
      );
      expect(c.state, PushRegistrationState.registeredSynthetic);
      expect(c.notice, contains('synthetic'));
      expect(c.maskedToken, isNot(contains(registry.tokenFor('a1')!)));
      // MA46: no token fragments are ever shown.
      expect(
        maskPushToken('abcdefghijklmnop'),
        'Registered (token not stored)',
      );
      expect(maskPushToken(null), 'Not registered');
    });

    test('account switch unregisters previous; logout unregisters', () async {
      final registry = FakePushTokenRegistry();
      final c = PushRegistrationController(registry);
      await c.register(
        accountId: 'a1',
        permission: NotificationPermissionState.granted,
      );
      final first = registry.tokenFor('a1');
      await c.rotate();
      expect(registry.tokenFor('a1'), isNot(first));
      await c.register(
        accountId: 'a2',
        permission: NotificationPermissionState.granted,
      );
      expect(registry.tokenFor('a1'), isNull);
      expect(registry.tokenFor('a2'), isNotNull);
      await c.unregister();
      expect(registry.tokenFor('a2'), isNull);
      expect(c.state, PushRegistrationState.unregistered);
      expect(c.maskedToken, 'Not registered');
    });

    test('platform registry failure is honest, nothing faked', () async {
      final c = PushRegistrationController(
        const PlatformChannelPushTokenRegistry(),
      );
      await c.register(
        accountId: 'a1',
        permission: NotificationPermissionState.granted,
      );
      expect(c.state, PushRegistrationState.failed);
      expect(c.maskedToken, 'Not registered');
    });
  });

  testWidgets('settings screen masks token and labels synthetic', (
    tester,
  ) async {
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: NotificationSettingsScreen(prefs: NotificationPrefs()),
        ),
      ),
    );
    await tester.scrollUntilVisible(find.text('Register'), 200);
    await tester.tap(find.text('Register'));
    await tester.pumpAndSettle();
    expect(find.textContaining('synthetic-token'), findsNothing);
    expect(find.textContaining('token not stored'), findsOneWidget);
    expect(find.textContaining('No push will be delivered'), findsWidgets);
  });
}
