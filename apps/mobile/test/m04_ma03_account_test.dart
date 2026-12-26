// MA03 — account & device experience tests.
// Synthetic data only; mock identity must never read as verified.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m03/auth/auth.dart';
import 'package:orbit/m03/components/design.dart';
import 'package:orbit/m04/account.dart';
import 'package:orbit/m04/connected.dart' show DraftVault;

Future<({EnrollmentController c, FakeEnrollmentTransport t})> makeEnrollment({
  DateTime Function()? now,
  String account = 'acct-rahim',
}) async {
  final newDevice = FakeDeviceProofProvider('new-device-seed');
  final trusted = FakeDeviceProofProvider('trusted-seed');
  final transport = FakeEnrollmentTransport(
    now: now,
    accessAccounts: {'access-1': account},
    accessSpkis: {'access-1': await trusted.publicKeySpki()},
    verify: (spki, challenge, signature) async {
      for (final p in [newDevice, trusted]) {
        if (await p.publicKeySpki() == spki) {
          return FakeDeviceProofProvider.verify(p, challenge, signature);
        }
      }
      return false;
    },
  );
  return (
    c: EnrollmentController(
      transport: transport,
      newDeviceProof: newDevice,
      trustedProof: trusted,
      trustedAccess: 'access-1',
    ),
    t: transport,
  );
}

Widget app(Widget child, {Brightness brightness = Brightness.dark}) =>
    MaterialApp(
      theme: orbitTheme(brightness),
      home: Scaffold(body: child),
    );

Future<void> scrollTo(WidgetTester t, Finder f, double delta) =>
    t.scrollUntilVisible(
      f,
      delta,
      scrollable: find
          .descendant(
            of: find.byType(ListView).first,
            matching: find.byType(Scrollable),
          )
          .first,
    );

void phone(WidgetTester t) {
  t.view.physicalSize = const Size(720, 1440);
  t.view.devicePixelRatio = 2;
  addTearDown(t.view.reset);
}

void main() {
  setUpAll(() async {
    // Load real fonts so screenshots are readable (harness only).
    final flutterRoot = Platform.environment['FLUTTER_ROOT'];
    if (flutterRoot != null) {
      final roboto = FontLoader('Roboto');
      for (final name in ['Regular', 'Bold']) {
        final file = File(
          '$flutterRoot/bin/cache/artifacts/material_fonts/'
          'Roboto-$name.ttf',
        );
        if (file.existsSync()) {
          roboto.addFont(
            Future.value(ByteData.sublistView(file.readAsBytesSync())),
          );
        }
      }
      await roboto.load();
      final icons = File(
        '$flutterRoot/bin/cache/artifacts/material_fonts/'
        'MaterialIcons-Regular.otf',
      );
      if (icons.existsSync()) {
        final loader = FontLoader(
          'MaterialIcons',
        )..addFont(Future.value(ByteData.sublistView(icons.readAsBytesSync())));
        await loader.load();
      }
    }
  });

  group('identity honesty', () {
    test('mock label is exact and never verified', () {
      expect(
        identityLabel(IdentityKind.mockPreview),
        'Preview sign-in — not verified identity',
      );
      expect(identityLabel(IdentityKind.localPreview), contains('no account'));
    });

    test('verified provider unconfigured fails honestly', () async {
      const p = UnconfiguredVerifiedProvider();
      expect(p.isConfigured, isFalse);
      final r = await p.signIn();
      expect(r.ok, isFalse);
      expect(r.display, contains('No verified sign-in'));
    });

    test('passkey gateway never fakes success', () async {
      const p = UnavailablePasskeyGateway();
      expect(p.isAvailable, isFalse);
      final r = await p.signIn();
      expect(r.ok, isFalse);
      expect(r.display, contains('not verified'));
    });

    test('fake device proof is labelled not Keystore/hardware', () async {
      const fake = FakeDeviceProofProvider('seed');
      expect(fake.isHardwareBacked, isFalse);
      expect(fake.label, contains('not Keystore'));
      final spki = await fake.publicKeySpki();
      final sig = await fake.signChallenge('challenge');
      expect(
        await FakeDeviceProofProvider.verify(fake, 'challenge', sig),
        isTrue,
      );
      expect(await FakeDeviceProofProvider.verify(fake, 'other', sig), isFalse);
      expect(spki, isNotEmpty);
    });

    test(
      'platform proof provider fails honestly without native side',
      () async {
        final p = PlatformChannelDeviceProofProvider();
        await expectLater(
          p.publicKeySpki(),
          throwsA(isA<DeviceProofUnavailable>()),
        );
        expect(p.isHardwareBacked, isFalse);
      },
    );
  });

  group('deep links', () {
    final now = DateTime.utc(2026, 12, 22);
    test('valid invite and enrollment links route correctly', () {
      final invite = AddaDeepLink.parse('https://adda.app/invite/abc123XYZ');
      expect(invite.isValid, isTrue);
      expect(invite.destinationAt(now), DeepLinkDestination.invite);
      final enroll = AddaDeepLink.parse('adda://enroll/enr_abc123');
      expect(enroll.destinationAt(now), DeepLinkDestination.enrollmentReview);
      expect(enroll.code, 'enr_abc123');
    });

    test('expired link routes to expired', () {
      final exp = now.subtract(const Duration(minutes: 1));
      final link = AddaDeepLink.parse(
        'https://adda.app/enroll/enr_abc123'
        '?exp=${exp.millisecondsSinceEpoch ~/ 1000}',
      );
      expect(link.destinationAt(now), DeepLinkDestination.expired);
    });

    test('malformed, foreign and sensitive links are rejected', () {
      for (final raw in [
        'not a link',
        'https://evil.example/invite/abc123XYZ',
        'https://adda.app/invite/x',
        'https://adda.app/unknown/abc123XYZ',
        'https://adda.app/enroll/enr_abc123?claimChallenge=secret',
        'https://adda.app/enroll/enr_abc123?token=abc',
        'https://adda.app/enroll/enr_abc123?exp=soon',
      ]) {
        final link = AddaDeepLink.parse(raw);
        expect(link.isValid, isFalse, reason: raw);
        expect(link.destinationAt(now), DeepLinkDestination.invalid);
      }
    });
  });

  group('fingerprints', () {
    test('format is grouped hex and mismatch is detectable', () {
      final fp = formatFingerprint('some-spki-value');
      expect(fp, matches(RegExp(r'^([0-9A-F]{4} ){7}[0-9A-F]{4}$')));
      expect(fingerprintsMatch('some-spki-value', 'some-spki-value'), isTrue);
      expect(fingerprintsMatch('some-spki-value', 'other-spki'), isFalse);
    });
  });

  group('signed enrollment contract', () {
    test('happy path: begin -> approve -> claim exactly once', () async {
      final (:c, :t) = await makeEnrollment();
      await c.startNewDevice(sample: 'rahim');
      expect(c.status, 'pending');
      expect(c.requestId, startsWith('enr_'));
      // Claim before approval fails closed.
      await c.claim();
      expect(c.status, 'error');
      expect(c.error, contains('Not approved'));
      await c.reviewRequest(c.requestId!, t.candidateSpkiFor(c.requestId!)!);
      expect(c.reviewState, isNotNull);
      expect(
        fingerprintsMatch(c.reviewState!.fingerprint, c.newDeviceFingerprint),
        isTrue,
      );
      expect(
        c.reviewState!.approveChallenge,
        isNot(c.reviewState!.denyChallenge),
      );
      await c.decide(true);
      expect(c.status, 'approved');
      await c.claim();
      expect(c.status, 'claimed');
      expect(c.claimedSession?['synthetic'], 'true');
      expect(c.claimedSession?['accountId'], 'acct-rahim');
      // Replay fails.
      await c.claim();
      expect(c.status, 'error');
      expect(c.error, contains('already used'));
    });

    test('denial blocks claim', () async {
      final (:c, :t) = await makeEnrollment();
      await c.startNewDevice(sample: 'rahim');
      await c.reviewRequest(c.requestId!, t.candidateSpkiFor(c.requestId!)!);
      await c.decide(false);
      expect(c.status, 'denied');
      await c.claim();
      expect(c.error, contains('denied'));
    });

    test('expiry after five minutes fails closed', () async {
      var now = DateTime.utc(2026, 12, 22, 10);
      final (:c, :t) = await makeEnrollment(now: () => now);
      await c.startNewDevice(sample: 'rahim');
      now = now.add(const Duration(minutes: 5, seconds: 1));
      await c.reviewRequest(c.requestId!, t.candidateSpkiFor(c.requestId!)!);
      expect(c.status, 'error');
      expect(c.error, contains('expired'));
    });

    test('wrong account and wrong key are rejected', () async {
      final (:c, :t) = await makeEnrollment(account: 'acct-other');
      await c.startNewDevice(sample: 'rahim');
      await c.reviewRequest(c.requestId!, t.candidateSpkiFor(c.requestId!)!);
      expect(c.error, contains('different account'));

      final other = await makeEnrollment();
      await other.c.startNewDevice(sample: 'rahim');
      await other.c.reviewRequest(other.c.requestId!, 'not-the-candidate-key');
      expect(other.c.error, contains('does not match'));
    });

    test(
      're-review invalidates previous handle; bad signature fails',
      () async {
        final (:c, :t) = await makeEnrollment();
        await c.startNewDevice(sample: 'rahim');
        final spki = t.candidateSpkiFor(c.requestId!)!;
        final first = await t.review('access-1', c.requestId!, spki);
        final second = await t.review('access-1', c.requestId!, spki);
        await expectLater(
          t.decide('access-1', c.requestId!, first.handle, true, 'bad'),
          throwsA(
            isA<EnrollmentException>().having(
              (e) => e.code,
              'code',
              'replayed',
            ),
          ),
        );
        await expectLater(
          t.decide('access-1', c.requestId!, second.handle, true, 'bad'),
          throwsA(
            isA<EnrollmentException>().having(
              (e) => e.code,
              'code',
              'bad_signature',
            ),
          ),
        );
      },
    );

    test('single-use begin handle cannot be replayed', () async {
      final (:c, :t) = await makeEnrollment();
      final spki = await c.newDeviceProof.publicKeySpki();
      final begin = await t.begin(spki, sample: 'rahim');
      final callback = Uri.parse(begin.url).queryParameters['callback']!;
      final sig = await c.newDeviceProof.signChallenge(begin.challenge);
      await t.requestApproval(begin.handle, callback, sig);
      await expectLater(
        t.requestApproval(begin.handle, callback, sig),
        throwsA(
          isA<EnrollmentException>().having((e) => e.code, 'code', 'replayed'),
        ),
      );
    });
  });

  group('sessions, revocation, isolation', () {
    test('revoke other session keeps current signed in', () {
      final s = SessionController.synthetic();
      expect(s.sessions.length, 3);
      s.revokeSession('sess-rahim-tablet');
      expect(s.sessions.length, 2);
      expect(s.state, AccountSessionState.signedIn);
    });

    test('revoking current device clears sensitive state', () {
      DraftVault.set('acct-rahim', 'room1', 'draft text');
      String? cleared;
      final s = SessionController.synthetic();
      final controller = SessionController(
        seed: {'acct-rahim': s.sessions},
        accountId: 'acct-rahim',
        onSensitiveStateCleared: (a) => cleared = a,
      );
      controller.revokeSession('sess-rahim-phone');
      expect(controller.state, AccountSessionState.revoked);
      expect(controller.sessions, isEmpty);
      expect(DraftVault.get('acct-rahim', 'room1'), '');
      expect(cleared, 'acct-rahim');
    });

    test('logout and account switch purge-by-default (MA45)', () {
      final s = SessionController.synthetic();
      s.switchAccount('acct-fatima');
      expect(s.sessions.single.deviceName, contains('Fatima'));
      expect(s.sessions.any((x) => x.deviceName.contains('Rahim')), isFalse);
      // MA45: Rahim was purged on switch-away; switch-back is
      // empty, not retained in isolation.
      s.switchAccount('acct-rahim');
      expect(s.sessions, isEmpty);
      s.logout();
      expect(s.state, AccountSessionState.signedOut);
      expect(s.sessions, isEmpty);
      // MA45: logout purges ALL accounts, including Fatima.
      s.switchAccount('acct-fatima');
      expect(s.sessions, isEmpty);
    });

    test('recovery code validation states', () {
      expect(RecoveryCodeValidation.validate('ABCD-1234-EFGH-5678'), isNull);
      expect(RecoveryCodeValidation.validate('nope'), isNotNull);
      expect(RecoveryCodeValidation.validate(''), isNotNull);
    });
  });

  group('widgets', () {
    testWidgets('auth welcome labels mock and disables verified provider', (
      t,
    ) async {
      phone(t);
      await t.pumpWidget(
        app(
          AuthFlow(
            gateway: const MockAuthAdapter(delay: Duration.zero),
            onAuthenticated: () {},
            onSkipPreview: () {},
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(
        find.textContaining('Preview sign-in — not verified identity'),
        findsWidgets,
      );
      expect(
        find.text('Verified provider — not configured in this build'),
        findsOneWidget,
      );
      final verified = t.widget<OutlinedButton>(
        find.ancestor(
          of: find.text('Verified provider — not configured in this build'),
          matching: find.byType(OutlinedButton),
        ),
      );
      expect(verified.onPressed, isNull);
      expect(
        find.text('Use a passkey (prototype — not verified)'),
        findsOneWidget,
      );
    });

    testWidgets('registration validation and OTP errors surface', (t) async {
      phone(t);
      await t.pumpWidget(
        app(
          AuthFlow(
            gateway: const MockAuthAdapter(delay: Duration.zero),
            onAuthenticated: () {},
            onSkipPreview: () {},
          ),
        ),
      );
      await t.pumpAndSettle();
      await t.tap(find.text('Create account'));
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextField).at(0), 'not-an-email');
      await t.tap(find.text('Continue with preview code'));
      await t.pumpAndSettle();
      expect(find.text('Enter a valid email address'), findsOneWidget);
      await t.enterText(find.byType(TextField).at(0), 'rahim@example.com');
      await t.enterText(find.byType(TextField).at(1), '1712345678');
      await t.enterText(find.byType(TextField).at(2), 'longenough');
      await t.tap(find.text('Continue with preview code'));
      await t.pumpAndSettle();
      expect(find.text('Enter preview code'), findsOneWidget);
      await t.enterText(find.byType(TextField).first, '000000');
      await t.tap(find.text('Check preview code'));
      await t.pumpAndSettle();
      expect(find.textContaining('expired'), findsWidgets);
      await t.enterText(find.byType(TextField).first, '123456');
      await t.tap(find.text('Check preview code'));
      await t.pumpAndSettle();
      expect(find.text('Choose your username'), findsOneWidget);
      await t.enterText(find.byType(TextField).first, 'rokib');
      await t.tap(find.text('Continue'));
      await t.pumpAndSettle();
      expect(find.text('That username is taken.'), findsOneWidget);
    });

    testWidgets('account screen: sessions, approval consent gate, revoke', (
      t,
    ) async {
      phone(t);
      final (:c, t: t2) = await makeEnrollment();
      // MA36: device-approval lab is opt-in (default off).
      await t.pumpWidget(
        app(
          AccountScreen(
            enrollment: c,
            flags: const AccountFlags(deviceApprovalLab: true),
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(
        find.text('Preview sign-in — not verified identity'),
        findsOneWidget,
      );
      expect(find.textContaining('Rahim phone'), findsOneWidget);
      await scrollTo(t, find.text('Start enrollment (synthetic lab)'), 200);
      await t.ensureVisible(find.text('Start enrollment (synthetic lab)'));
      await t.pumpAndSettle();
      await t.tap(find.text('Start enrollment (synthetic lab)'));
      await t.pumpAndSettle();
      expect(c.status, 'pending', reason: 'error=${c.error}');
      expect(find.byType(QrPlaceholder), findsOneWidget);
      expect(find.textContaining('Manual code'), findsOneWidget);
      await scrollTo(t, find.text('Review request'), 200);
      await t.ensureVisible(find.text('Review request'));
      await t.pumpAndSettle();
      await t.tap(find.text('Review request'));
      await t.pumpAndSettle();
      expect(find.textContaining('Candidate fingerprint:'), findsOneWidget);
      // Approve is gated on explicit fingerprint comparison.
      final approve = t.widget<FilledButton>(
        find.ancestor(
          of: find.text('Approve device'),
          matching: find.byType(FilledButton),
        ),
      );
      expect(approve.onPressed, isNull);
      await t.tap(find.text('Fingerprints match on both devices'));
      await t.pumpAndSettle();
      await t.ensureVisible(find.text('Approve device'));
      await t.pumpAndSettle();
      await t.tap(find.text('Approve device'));
      await t.pumpAndSettle();
      expect(c.status, 'approved');
      expect(t2.statusFor(c.requestId!), 'approved');
    });

    testWidgets('account screen light theme, recovery + passkey labels', (
      t,
    ) async {
      phone(t);
      await t.pumpWidget(
        app(const AccountScreen(), brightness: Brightness.light),
      );
      await t.pumpAndSettle();
      expect(find.textContaining('not verified'), findsWidgets);
      await scrollTo(t, find.text('Check recovery code'), 200);
      await t.enterText(
        find.widgetWithText(TextField, 'Recovery code'),
        'ABCD-1234-EFGH-5678',
      );
      await t.tap(find.text('Check recovery code'));
      await t.pumpAndSettle();
      expect(find.textContaining('no account was restored'), findsOneWidget);
      await scrollTo(t, find.text('Try'), -100);
      await t.pumpAndSettle();
      await t.tap(find.text('Try'));
      await t.pumpAndSettle();
      expect(find.textContaining('No credential was used'), findsOneWidget);
    });

    testWidgets('revoked banner and sign-in-again state', (t) async {
      phone(t);
      final sessions = SessionController.synthetic()..handleRevoked();
      await t.pumpWidget(app(AccountScreen(sessions: sessions)));
      await t.pumpAndSettle();
      expect(find.textContaining('Session revoked'), findsOneWidget);
      expect(
        find.textContaining('Local data for all accounts was purged'),
        findsOneWidget,
      );
    });
  });

  group('screenshots', () {
    final goldensPresent = File('test/goldens/ma03_signin.png').existsSync();
    testWidgets('screenshot: sign-in mock labelled', skip: !goldensPresent, (
      t,
    ) async {
      phone(t);
      await t.pumpWidget(
        app(
          AuthFlow(
            gateway: const MockAuthAdapter(delay: Duration.zero),
            onAuthenticated: () {},
            onSkipPreview: () {},
          ),
        ),
      );
      await t.pumpAndSettle();
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('goldens/ma03_signin.png'),
      );
    });
    testWidgets('screenshot: sessions and devices', skip: !goldensPresent, (
      t,
    ) async {
      phone(t);
      await t.pumpWidget(
        app(
          Scaffold(
            appBar: AppBar(title: const Text('Account & devices')),
            body: const AccountScreen(),
          ),
        ),
      );
      await t.pumpAndSettle();
      await expectLater(
        find.byType(MaterialApp),
        matchesGoldenFile('goldens/ma03_sessions.png'),
      );
    });
    testWidgets(
      'screenshot: device approval fingerprint',
      skip: !goldensPresent,
      (t) async {
        phone(t);
        final (:c, t: _) = await makeEnrollment();
        await c.startNewDevice(sample: 'rahim');
        await t.pumpWidget(
          app(
            Scaffold(
              appBar: AppBar(title: const Text('Account & devices')),
              body: AccountScreen(enrollment: c),
            ),
          ),
        );
        await t.pumpAndSettle();
        await scrollTo(t, find.text('Review request'), 200);
        // Prefill happens on start in UI; here set code via field.
        await t.enterText(
          find.widgetWithText(TextField, 'Enrollment code'),
          c.requestId!,
        );
        await t.ensureVisible(find.text('Review request'));
        await t.pumpAndSettle();
        await t.tap(find.text('Review request'));
        await t.pumpAndSettle();
        await expectLater(
          find.byType(MaterialApp),
          matchesGoldenFile('goldens/ma03_approval.png'),
        );
      },
    );
  });
}
