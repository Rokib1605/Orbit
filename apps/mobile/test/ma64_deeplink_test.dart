// MA64 — deep-link routing account-safety.
//
// Covers AddaDeepLink parsing, notifications parseDeepLink /
// parseNotificationPayload, LockSafeRouter and
// LockSafeAccountLinkRouter account binding, code residue in
// toString/diagnostics, and AccountScreen purge residue.
// Synthetic codes only.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/diagnostics.dart' show redactText;
import 'package:orbit/core/secure_storage.dart'
    show AppLockController, FakeBiometricGate;
import 'package:orbit/m04/account.dart';
import 'package:orbit/m04/notifications.dart';

void main() {
  final now = DateTime.utc(2026, 12, 26, 12);
  int exp(DateTime t) => t.millisecondsSinceEpoch ~/ 1000;

  group('MA64 AddaDeepLink.parse hardening', () {
    test('canonical invite/enroll links still parse', () {
      expect(
        AddaDeepLink.parse('https://adda.app/invite/abc123XYZ').isValid,
        isTrue,
      );
      expect(AddaDeepLink.parse('adda://enroll/enr_abc123').code, 'enr_abc123');
      final withExp = AddaDeepLink.parse(
        'adda://invite/abc123XYZ?exp=${exp(now.add(const Duration(days: 1)))}',
      );
      expect(withExp.destinationAt(now), DeepLinkDestination.invite);
      expect(withExp.usableCodeAt(now), 'abc123XYZ');
    });

    test('userinfo, port, fragment and non-canonical shapes rejected', () {
      for (final raw in [
        'https://user:pass@adda.app/invite/abc123XYZ',
        'https://adda.app:8443/invite/abc123XYZ',
        'https://adda.app/invite/abc123XYZ#token=secretvalue',
        'adda://invite/abc123XYZ#frag',
        'adda:invite/abc123XYZ',
        'adda:///invite/abc123XYZ',
        'https://adda.app//invite//abc123XYZ',
        'https://adda.app/invite/abc123XYZ/',
        'adda://invite/abc123XYZ/extra',
        'https://adda.app/invite/%61bc123XYZ',
        r'https://adda.app\invite\abc123XYZ',
        'https://adda.app/invite/abc 123XYZ',
        'https://adda.app/invite/------',
        'https://adda.app/invite/${'a' * 600}',
      ]) {
        final link = AddaDeepLink.parse(raw);
        expect(link.isValid, isFalse, reason: raw);
        expect(link.code, isNull, reason: raw);
        expect(link.usableCodeAt(now), isNull, reason: raw);
      }
    });

    test(
      'query allowlist: only a single exp, sensitive spellings rejected',
      () {
        for (final q in [
          'access_token=secretvalue',
          'refresh_token=secretvalue',
          'id-token=secretvalue',
          'auth=secretvalue',
          'otp=123456',
          'code=other123',
          'claim-challenge=secretvalue',
          'account=acct-other',
          'redirect=https://evil.example',
          'exp=${exp(now)}&exp=${exp(now.add(const Duration(days: 30)))}',
          'exp=+${exp(now)}',
          'exp=0001',
          'exp=',
        ]) {
          final link = AddaDeepLink.parse(
            'https://adda.app/enroll/enr_abc123?$q',
          );
          expect(link.isValid, isFalse, reason: q);
          expect(link.code, isNull, reason: q);
        }
      },
    );

    test('expired link exposes no usable code; toString redacts code', () {
      final link = AddaDeepLink.parse(
        'adda://enroll/enr_secretcode?exp=${exp(now.subtract(const Duration(minutes: 1)))}',
      );
      expect(link.destinationAt(now), DeepLinkDestination.expired);
      expect(link.usableCodeAt(now), isNull);
      expect(link.toString(), isNot(contains('enr_secretcode')));
      final valid = AddaDeepLink.parse('adda://invite/inv_secretcode');
      expect(valid.toString(), isNot(contains('inv_secretcode')));
    });
  });

  group('MA64 parseDeepLink / payload hardening', () {
    test('canonical routes still parse', () {
      expect(parseDeepLink('adda://chat/room_1').route?.id, 'room_1');
      expect(
        parseDeepLink('adda://settings/privacy').route?.section,
        'privacy',
      );
    });

    test('query, fragment, encoding and slash variants rejected', () {
      for (final raw in [
        'adda://chat/room1?access_token=secretvalue',
        'adda://chat/room1?account=acct-other',
        'adda://chat/room1?redirect=settings',
        'adda://chat/room1#token=secretvalue',
        'adda://chat/%72oom1',
        'adda://chat//room1',
        'adda://chat/room1/',
        'adda://settings/',
        'adda://settings//privacy',
        'adda://chat/---',
        r'adda://chat\room1',
      ]) {
        expect(parseDeepLink(raw).route, isNull, reason: raw);
      }
    });

    test('payload key allowlist rejects extras of every spelling', () {
      for (final bad in [
        {'type': 'message', 'room': 'r1', 'body': 'hi'},
        {'type': 'message', 'room': 'r1', 'account_id': 'acct-other'},
        {'type': 'call', 'id': 'c1', 'access_token': 'secretvalue'},
        {'type': 'meetup', 'id': 'm1', 'preview': 'meet here'},
        {'type': 'reminder', 'id': 'r1'},
        {'type': 'message', 'room': 'r1', 7: 'x'},
      ]) {
        expect(parseNotificationPayload(bad).route, isNull, reason: '$bad');
      }
      expect(
        parseNotificationPayload({'type': 'message', 'room': 'r1'}).route?.id,
        'r1',
      );
    });

    test('route toString redacts the id', () {
      const route = AddaRoute(AddaRouteKind.chat, id: 'room_secret1');
      expect(route.toString(), isNot(contains('room_secret1')));
    });
  });

  group('MA64 LockSafeRouter account binding', () {
    LockSafeRouter make({
      required List<AddaRoute> routed,
      required bool Function() signedIn,
      required String? Function() account,
      AppLockController? lock,
      DateTime Function()? clock,
    }) => LockSafeRouter(
      lock: lock,
      isSignedIn: signedIn,
      currentAccountId: account,
      onRoute: routed.add,
      now: clock,
    );

    test('unbound arrival is dropped, never held for next sign-in', () {
      var signedIn = false;
      String? account;
      final routed = <AddaRoute>[];
      final router = make(
        routed: routed,
        signedIn: () => signedIn,
        account: () => account,
      );
      const route = AddaRoute(AddaRouteKind.chat, id: 'r1');
      // Signed out, no account named: previously pended
      // unbound and executed under whoever signed in next.
      expect(router.route(route), isFalse);
      expect(router.hasPending, isFalse);
      signedIn = true;
      account = 'acct-a';
      router.onAuthChanged();
      expect(routed, isEmpty);
      router.dispose();
    });

    test('wrong-account arrival while signed in is dropped, not queued', () {
      var account = 'acct-a';
      final routed = <AddaRoute>[];
      final router = make(
        routed: routed,
        signedIn: () => true,
        account: () => account,
      );
      const route = AddaRoute(AddaRouteKind.chat, id: 'r1');
      expect(router.route(route, forAccountId: 'acct-b'), isFalse);
      expect(router.hasPending, isFalse);
      // Switching to that account within the TTL must not
      // resurrect a route that arrived under acct-a.
      account = 'acct-b';
      router.onAuthChanged();
      expect(routed, isEmpty);
      router.dispose();
    });

    test('signed-in state with no account id fails closed', () {
      final routed = <AddaRoute>[];
      final router = make(
        routed: routed,
        signedIn: () => true,
        account: () => null,
      );
      expect(
        router.route(const AddaRoute(AddaRouteKind.chat, id: 'r1')),
        isFalse,
      );
      expect(routed, isEmpty);
      expect(router.hasPending, isFalse);
      router.dispose();
    });

    test('malformed constructed routes are dropped', () {
      final routed = <AddaRoute>[];
      final router = make(
        routed: routed,
        signedIn: () => true,
        account: () => 'acct-a',
      );
      for (final bad in [
        const AddaRoute(AddaRouteKind.chat),
        const AddaRoute(AddaRouteKind.chat, id: 'bad id!'),
        const AddaRoute(AddaRouteKind.settings, id: 'r1'),
        const AddaRoute(AddaRouteKind.settings, section: 'admin'),
        const AddaRoute(AddaRouteKind.call, id: 'c1', section: 'privacy'),
      ]) {
        expect(router.route(bad), isFalse, reason: '$bad');
      }
      expect(routed, isEmpty);
      expect(router.hasPending, isFalse);
      router.dispose();
    });

    test('locked pending flushes only for same account; clearPending '
        'on switch prevents away-and-back resurrection', () async {
      final lock = AppLockController(gate: FakeBiometricGate(), enabled: true)
        ..lockNow();
      final routed = <AddaRoute>[];
      final router = make(
        routed: routed,
        signedIn: () => true,
        account: () => 'acct-a',
        lock: lock,
      );
      const route = AddaRoute(AddaRouteKind.chat, id: 'r1');
      expect(router.route(route), isFalse);
      expect(router.hasPending, isTrue);
      expect(routed, isEmpty); // app lock not bypassed
      router.clearPending(); // account switch / purge hook
      await lock.unlock();
      expect(routed, isEmpty);
      // Same-account locked route still works end to end.
      lock.lockNow();
      expect(router.route(route), isFalse);
      await lock.unlock();
      expect(routed, [route]);
      router.dispose();
    });

    test('pending expires at TTL and on backwards clock', () {
      var signedIn = false;
      var clock = now;
      final routed = <AddaRoute>[];
      final router = make(
        routed: routed,
        signedIn: () => signedIn,
        account: () => 'acct-a',
        clock: () => clock,
      );
      const route = AddaRoute(AddaRouteKind.chat, id: 'r1');
      router.route(route, forAccountId: 'acct-a');
      clock = now.add(const Duration(minutes: 5));
      signedIn = true;
      router.onAuthChanged();
      expect(routed, isEmpty);
      signedIn = false;
      clock = now;
      router.route(route, forAccountId: 'acct-a');
      clock = now.subtract(const Duration(hours: 1));
      signedIn = true;
      router.onAuthChanged();
      expect(routed, isEmpty);
      expect(router.hasPending, isFalse);
      router.dispose();
    });
  });

  group('MA64 LockSafeAccountLinkRouter', () {
    test('invite/enroll held while locked, executed after unlock '
        'for the bound account only', () async {
      final lock = AppLockController(gate: FakeBiometricGate(), enabled: true)
        ..lockNow();
      var account = 'acct-a';
      final opened = <AddaDeepLink>[];
      final router = LockSafeAccountLinkRouter(
        lock: lock,
        isSignedIn: () => true,
        currentAccountId: () => account,
        onLink: opened.add,
        now: () => now,
      );
      final link = AddaDeepLink.parse('adda://enroll/enr_abc123');
      expect(router.route(link), isFalse);
      expect(opened, isEmpty); // app lock not bypassed
      account = 'acct-b'; // switch before unlock
      await lock.unlock();
      expect(opened, isEmpty); // never under the wrong account
      expect(router.hasPending, isFalse);
      router.dispose();
    });

    test('invalid/expired/unbound links are dropped, code not retained', () {
      var signedIn = false;
      String? account;
      final opened = <AddaDeepLink>[];
      final router = LockSafeAccountLinkRouter(
        isSignedIn: () => signedIn,
        currentAccountId: () => account,
        onLink: opened.add,
        now: () => now,
      );
      expect(
        router.route(AddaDeepLink.parse('adda://enroll/enr_abc123')),
        isFalse,
      );
      expect(router.hasPending, isFalse);
      signedIn = true;
      account = 'acct-a';
      router.onAuthChanged();
      expect(opened, isEmpty);
      final expired = AddaDeepLink.parse(
        'adda://invite/abc123XYZ?exp=${exp(now.subtract(const Duration(minutes: 1)))}',
      );
      expect(router.route(expired), isFalse);
      expect(router.hasPending, isFalse);
      expect(
        router.route(AddaDeepLink.parse('https://evil.example/invite/abc123')),
        isFalse,
      );
      expect(opened, isEmpty);
      router.dispose();
    });

    test('link expiring while pending is dropped at flush', () {
      var signedIn = false;
      var clock = now;
      final opened = <AddaDeepLink>[];
      final router = LockSafeAccountLinkRouter(
        isSignedIn: () => signedIn,
        currentAccountId: () => 'acct-a',
        onLink: opened.add,
        now: () => clock,
      );
      final link = AddaDeepLink.parse(
        'adda://enroll/enr_abc123?exp=${exp(now.add(const Duration(minutes: 2)))}',
      );
      expect(router.route(link, forAccountId: 'acct-a'), isFalse);
      expect(router.hasPending, isTrue);
      clock = now.add(const Duration(minutes: 3));
      signedIn = true;
      router.onAuthChanged();
      expect(opened, isEmpty);
      expect(router.hasPending, isFalse);
      router.dispose();
    });
  });

  group('MA64 code residue in diagnostics', () {
    test('redactText scrubs deep-link codes and enrollment codes', () {
      final out = redactText(
        'opened https://adda.app/invite/inv_secretcode and '
        'adda://enroll/enr_secretcode and adda://chat/room_secret1 '
        'code enr_barecode123 end',
      );
      for (final secret in [
        'inv_secretcode',
        'enr_secretcode',
        'room_secret1',
        'enr_barecode123',
      ]) {
        expect(out, isNot(contains(secret)), reason: secret);
      }
      expect(out, contains('https://adda.app/invite/[redacted]'));
    });
  });

  group('MA64 AccountScreen purge residue', () {
    testWidgets('external revocation clears typed enrollment/recovery codes', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(900, 5000);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final sessions = SessionController.synthetic();
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(body: AccountScreen(sessions: sessions)),
        ),
      );
      await tester.pump();
      // Enrollment review code + recovery code fields.
      final fields = find.byType(TextField);
      expect(fields, findsNWidgets(2));
      await tester.enterText(fields.first, 'enr_typedsecret');
      await tester.enterText(fields.last, 'ABCD-EFGH-IJKL-MNOP');
      await tester.pump();
      expect(find.text('enr_typedsecret'), findsOneWidget);
      // Revocation arriving outside the screen's own buttons
      // previously left both codes on screen.
      sessions.handleRevoked();
      await tester.pump();
      expect(find.text('enr_typedsecret'), findsNothing);
      expect(find.text('ABCD-EFGH-IJKL-MNOP'), findsNothing);
    });

    testWidgets('external account switch clears typed codes', (tester) async {
      tester.view.physicalSize = const Size(900, 5000);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final sessions = SessionController.synthetic();
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(body: AccountScreen(sessions: sessions)),
        ),
      );
      await tester.pump();
      final fields = find.byType(TextField);
      await tester.enterText(fields.first, 'enr_typedsecret');
      await tester.pump();
      sessions.switchAccount('acct-fatima');
      await tester.pump();
      expect(find.text('enr_typedsecret'), findsNothing);
    });
  });
}
