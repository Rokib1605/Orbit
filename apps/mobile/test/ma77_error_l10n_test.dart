// MA77 — remaining capture-time error strings.
//
// Pins: scheduled/auth/phone errors are retained as codes/keys
// and rendered EN/BN at display time (a language switch after
// capture retranslates them), and raw server/exception text is
// never echoed — unknown failures render generic copy only.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/alpha/phone_screen.dart';
import 'package:orbit/chrome_l10n.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/m03/auth/auth.dart';
import 'package:orbit/m04/scheduled.dart';
import 'package:orbit/network_ui.dart';
import 'package:orbit_delivery/delivery.dart';
import 'package:orbit_network_contract/client.dart';

final _bengali = RegExp(r'[\u0980-\u09FF]');
const _sentinel = 'RAW-SERVER-SENTINEL-9f3';

Widget _scoped(AppLanguage language, Widget child) => MaterialApp(
  home: AddaStringsScope(language: language, child: child),
);

void main() {
  group('MA77 error-code copy', () {
    test('new codes: English unchanged, Bangla at display time', () {
      const en = {
        'scheduled_length': 'Scheduled message must be 1–4000 characters.',
        'schedule_past': 'Choose a future time for the scheduled message.',
        'schedule_too_soon':
            'Schedule at least 1 minute ahead so it can be registered in time.',
        'schedule_too_far': 'Scheduled messages can be at most 1 year ahead.',
        'schedule_queued_offline':
            'Could not reach the server. Queued on this phone '
            'only — not scheduled yet, and it will not send while '
            'offline.',
        'schedule_stale_dropped':
            'A queued scheduled message passed its time while '
            'offline and was not sent. Please schedule it again.',
        'schedule_server_no_edit':
            'Server scheduled messages cannot be edited in '
            'place (the server does not return the text). Cancel '
            'it and schedule a new one.',
        'auth_invalid_email': 'Enter a valid email address',
        'auth_invalid_bd_phone': 'Enter a valid Bangladesh number (+8801…)',
        'auth_invalid_username':
            '3–20 chars: lowercase letters, digits, underscore',
        'auth_invalid_password': 'At least 8 characters',
        'auth_invalid_otp': 'Enter the 6-digit code',
        'auth_enter_credentials': 'Enter your email/phone and password.',
        'auth_enter_identifier': 'Enter your email or phone.',
        'auth_enter_display_name': 'Enter a display name.',
        'phone_disconnect_browser':
            'Also disconnect this phone in the browser when back online.',
        'phone_new_chat_failed':
            'Cannot start this chat. Check your connection and friends.',
        'invalid_request':
            'That request could not be completed. Please try again.',
        'session_ended': 'Your session has ended. Sign in again to continue.',
      };
      for (final e in en.entries) {
        expect(errorCodeMessage(e.key), e.value, reason: e.key);
        expect(
          errorCodeMessage(e.key, bangla: true),
          contains(_bengali),
          reason: '${e.key} bn',
        );
        expect(
          errorCodeMessage(e.key, bangla: true),
          isNot(contains(e.key)),
          reason: '${e.key} raw code leaked',
        );
      }
    });

    test('scheduled_limit renders count; malformed suffix is generic', () {
      expect(
        errorCodeMessage('scheduled_limit:50'),
        'You already have 50 scheduled messages. Cancel one first.',
      );
      expect(
        errorCodeMessage('scheduled_limit:50', bangla: true),
        contains('৫০'),
      );
      for (final bad in [
        'scheduled_limit:$_sentinel',
        'scheduled_limit:',
        'scheduled_limit:1234567',
        _sentinel,
        'unknown',
        null,
      ]) {
        for (final bangla in [false, true]) {
          final copy = errorCodeMessage(bad, bangla: bangla);
          expect(copy, isNot(contains(_sentinel)), reason: '$bad');
          expect(copy, contains(bangla ? _bengali : 'Something went wrong'));
        }
      }
    });
  });

  group('MA77 network controller retains codes only', () {
    test('capture in English, switch to Bangla re-renders', () async {
      final ui = NetworkUiController();
      addTearDown(ui.dispose);
      // Length validation (local preview).
      expect(
        await ui.scheduleMessage(
          room: 'r1',
          text: '  ',
          sendAt: DateTime.now().add(const Duration(hours: 1)),
        ),
        isFalse,
      );
      expect(ui.errorCode, 'scheduled_length');
      expect(ui.error, contains('1–4000'));
      ui.configure(bangla: true);
      expect(ui.error, contains(_bengali));
      expect(ui.error, isNot(contains('Scheduled message must')));
      expect(ui.displayError(), contains('Scheduled message must'));

      // Past time.
      ui.configure(bangla: false);
      expect(
        await ui.scheduleMessage(
          room: 'r1',
          text: 'hello',
          sendAt: DateTime.now().subtract(const Duration(hours: 1)),
        ),
        isFalse,
      );
      expect(ui.errorCode, 'schedule_past');
      expect(ui.error, contains('future'));
      ui.configure(bangla: true);
      expect(ui.error, contains(_bengali));
      expect(ui.error, isNot(contains('future')));

      // Limit.
      ui.configure(bangla: false);
      ui.scheduledJobs = [
        for (var i = 0; i < maxPendingScheduled; i++)
          ScheduledJob(
            id: 'j$i',
            room: 'r1',
            sendAt: DateTime.now().add(const Duration(days: 1)),
            status: 'pending (local preview)',
            text: 'x',
          ),
      ];
      expect(
        await ui.scheduleMessage(
          room: 'r1',
          text: 'hello',
          sendAt: DateTime.now().add(const Duration(days: 1)),
        ),
        isFalse,
      );
      expect(ui.errorCode, 'scheduled_limit:$maxPendingScheduled');
      expect(ui.error, contains('Cancel one first'));
      ui.configure(bangla: true);
      expect(ui.error, contains('৫০'));
    });

    test('queued-offline, stale-dropped, server-no-edit codes', () async {
      Future<Map<String, dynamic>> offline(
        String access,
        Map<String, dynamic> request,
      ) async => {
        'version': 1,
        'error': {'code': 'offline'},
      };
      final ui = NetworkUiController(
        client: NetworkClient('synthetic', offline),
        room: 'r1',
        me: 'me',
      );
      addTearDown(ui.dispose);
      expect(
        await ui.scheduleMessage(
          room: 'r1',
          text: 'hello',
          sendAt: DateTime.now().add(const Duration(hours: 2)),
        ),
        isFalse,
      );
      expect(ui.errorCode, 'schedule_queued_offline');
      expect(ui.error, contains('not scheduled yet'));
      ui.configure(bangla: true);
      expect(ui.error, contains(_bengali));
      expect(ui.error, isNot(contains('not scheduled')));

      // Server jobs cannot be edited in place.
      ui.configure(bangla: false);
      expect(await ui.editScheduledJob('j1', text: 'new'), isFalse);
      expect(ui.errorCode, 'schedule_server_no_edit');
      ui.configure(bangla: true);
      expect(ui.error, contains(_bengali));

      // Stale queued intent dropped on retry.
      ui.configure(bangla: false);
      ui.scheduledIntents = [
        ScheduledIntent(
          clientId: 'c1',
          room: 'r1',
          text: 'late',
          sendAtUtc: DateTime.now().toUtc().subtract(const Duration(hours: 1)),
        ),
      ];
      await ui.retryScheduledIntents();
      expect(ui.errorCode, 'schedule_stale_dropped');
      expect(ui.error, contains('was not sent'));
      ui.configure(bangla: true);
      expect(ui.error, contains(_bengali));
      expect(ui.error, isNot(contains('was not sent')));
    });

    test('raw strings and non-coded exceptions are never echoed', () async {
      final ui = NetworkUiController(
        client: NetworkClient(
          'synthetic',
          (access, request) async => throw StateError(_sentinel),
        ),
        room: 'r1',
        me: 'me',
      );
      addTearDown(ui.dispose);
      await ui.inviteCall('nila');
      expect(ui.errorCode, 'unknown');
      expect(ui.error, isNot(contains(_sentinel)));
      ui.configure(bangla: true);
      expect(ui.error, contains(_bengali));
      expect(ui.error, isNot(contains(_sentinel)));

      // Plain assignment discards the raw string.
      ui.configure(bangla: false);
      ui.error = _sentinel;
      expect(ui.errorCode, 'unknown');
      expect(ui.error, 'Something went wrong. Your text is kept here.');
      expect(ui.displayError(bangla: true), contains(_bengali));
      ui.error = null;
      expect(ui.error, isNull);
      expect(ui.displayError(bangla: true), isNull);
    });

    testWidgets('scheduled banner retranslates on language switch', (
      tester,
    ) async {
      final ui = NetworkUiController();
      addTearDown(ui.dispose);
      await ui.scheduleMessage(
        room: 'r1',
        text: '',
        sendAt: DateTime.now().add(const Duration(hours: 1)),
      );
      await tester.pumpWidget(
        _scoped(AppLanguage.english, ScheduledListScreen(controller: ui)),
      );
      expect(find.textContaining('1–4000 characters'), findsOneWidget);
      ui.configure(bangla: true);
      await tester.pumpWidget(
        _scoped(AppLanguage.bangla, ScheduledListScreen(controller: ui)),
      );
      await tester.pump();
      expect(find.textContaining('1–4000 characters'), findsNothing);
      expect(find.textContaining('অক্ষরের মধ্যে'), findsOneWidget);
    });
  });

  group('MA77 auth errors', () {
    test('raw message never echoed; known local copy localized', () {
      const unknown = AuthResult.fail(AuthError.unknown, _sentinel);
      expect(unknown.display, 'Something went wrong. Retry.');
      expect(unknown.displayFor(bangla: true), contains(_bengali));
      expect(unknown.displayFor(bangla: true), isNot(contains(_sentinel)));

      const known = AuthResult.fail(AuthError.networkUnavailable, _sentinel);
      expect(known.display, 'Network unavailable. Check your connection.');
      expect(known.displayFor(bangla: true), contains('নেটওয়ার্ক'));

      // Exact known local honest-state strings (m04/account.dart)
      // keep English and gain Bangla instead of raw passthrough.
      const provider = AuthResult.fail(
        AuthError.cancelled,
        'Verified provider is not configured in this build. '
        'No verified sign-in was performed.',
      );
      expect(provider.display, contains('No verified sign-in'));
      expect(provider.displayFor(bangla: true), contains(_bengali));
      expect(provider.displayFor(bangla: true), isNot(contains('No verified')));

      expect(
        const AuthResult.fail(AuthError.providerNotConfigured).display,
        provider.display,
      );
      expect(
        const AuthResult.fail(
          AuthError.passkeyUnavailable,
        ).displayFor(bangla: true),
        contains(_bengali),
      );
    });

    test('validation codes; string API keeps English copy', () async {
      expect(AuthValidation.emailCode('nope'), 'auth_invalid_email');
      expect(AuthValidation.emailCode('a@b.co'), isNull);
      expect(AuthValidation.bdPhoneCode('123'), 'auth_invalid_bd_phone');
      expect(AuthValidation.usernameCode('Rokib'), 'auth_invalid_username');
      expect(AuthValidation.passwordCode('short'), 'auth_invalid_password');
      expect(AuthValidation.otpCode('12345'), 'auth_invalid_otp');
      expect(AuthValidation.email('nope'), 'Enter a valid email address');
      expect(AuthValidation.password('short'), 'At least 8 characters');
      expect(AuthValidation.otp('123456'), isNull);
      // Mock passkey is a code now, with no display string.
      final r = await const MockAuthAdapter(
        delay: Duration.zero,
      ).passkeySignIn();
      expect(r.error, AuthError.passkeyUnavailable);
      expect(r.message, isNull);
      expect(r.display, contains('no credential was used'));
      expect(r.displayFor(bangla: true), contains(_bengali));
    });

    testWidgets('validation error captured in EN retranslates to BN', (
      tester,
    ) async {
      Widget flow(AppLanguage language) => _scoped(
        language,
        AuthFlow(
          gateway: const MockAuthAdapter(delay: Duration.zero),
          onAuthenticated: () {},
          onSkipPreview: () {},
        ),
      );
      await tester.pumpWidget(flow(AppLanguage.english));
      await tester.tap(find.text('Create account'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Continue with preview code'));
      await tester.pumpAndSettle();
      expect(find.text('Enter a valid email address'), findsOneWidget);
      await tester.pumpWidget(flow(AppLanguage.bangla));
      await tester.pump();
      expect(find.text('Enter a valid email address'), findsNothing);
      expect(find.text('সঠিক ইমেইল ঠিকানা দিন'), findsOneWidget);
    });
  });

  group('MA77 phone pairing error', () {
    testWidgets('captured code retranslates on language switch', (
      tester,
    ) async {
      Widget screen(AppLanguage language) => _scoped(
        language,
        PhoneScreen(
          connect: (_, _) async => throw const DeliveryFailure('invalid_code'),
        ),
      );
      await tester.pumpWidget(screen(AppLanguage.english));
      await tester.enterText(find.byType(TextField), 'badcode');
      await tester.tap(find.text('Link phone'));
      await tester.pumpAndSettle();
      expect(find.textContaining('expired code'), findsOneWidget);
      await tester.pumpWidget(screen(AppLanguage.bangla));
      await tester.pump();
      expect(find.textContaining('expired code'), findsNothing);
      expect(find.textContaining('কোডটি ভুল'), findsOneWidget);
    });
  });
}
