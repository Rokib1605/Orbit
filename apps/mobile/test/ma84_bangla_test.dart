// MA84 — remaining Bangla strings: account enrollment /
// recovery (m04/account.dart) and the notifications section
// (m04/attachments.dart NotificationSettingsScreen).
//
// Pins: EN/BN copy is picked at display time (a language
// switch retranslates a shown enrollment error, recovery
// outcome and push notice — only codes/keys are retained);
// English stays byte-identical where it already existed;
// flags-off / preview / synthetic states stay honest in
// both languages (no verified identity, no restored
// account, no push delivery claimed); raw exception/server
// text is never echoed — unknown failures render generic
// copy only. Content-free notifications stay content-free
// in Bangla too.
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/m03/components/design.dart' show orbitTheme;
import 'package:orbit/m04/account.dart';
import 'package:orbit/m04/attachments.dart';

final _bengali = RegExp(r'[\u0980-\u09FF]');
const _sentinel = 'RAW-SERVER-SENTINEL-84';

Widget _app(
  Widget child, {
  AppLanguage language = AppLanguage.bangla,
  double textScale = 1,
}) => MaterialApp(
  theme: orbitTheme(Brightness.light),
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
      ).copyWith(textScaler: TextScaler.linear(textScale)),
      child: page!,
    ),
  ),
  home: Scaffold(body: SafeArea(child: child)),
);

void _phone(WidgetTester t) {
  t.view.physicalSize = const Size(360, 720);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
}

Future<void> _scrollTo(WidgetTester t, Finder f) async {
  await t.scrollUntilVisible(
    f,
    160,
    scrollable: find
        .descendant(
          of: find.byType(ListView).first,
          matching: find.byType(Scrollable),
        )
        .first,
  );
  await t.ensureVisible(f);
  await t.pumpAndSettle();
}

/// Device proof that fails with raw platform text.
class _ThrowingProof implements DeviceProofProvider {
  @override
  String get label => 'throwing';
  @override
  bool get isHardwareBacked => false;
  @override
  Future<String> publicKeySpki() async => throw Exception(_sentinel);
  @override
  Future<String> signChallenge(String challengeUtf8) async =>
      throw Exception(_sentinel);
}

class _UnusedTransport implements EnrollmentTransport {
  @override
  Future<EnrollmentBegin> begin(String spki, {String? sample}) async =>
      throw Exception(_sentinel);
  @override
  Future<EnrollmentRequest> requestApproval(
    String handle,
    String callback,
    String signature,
  ) async => throw Exception(_sentinel);
  @override
  Future<EnrollmentReview> review(
    String access,
    String id,
    String spki,
  ) async => throw Exception(_sentinel);
  @override
  Future<void> decide(
    String access,
    String id,
    String handle,
    bool approve,
    String signature,
  ) async => throw Exception(_sentinel);
  @override
  Future<Map<String, String>> claim(String id, String signature) async =>
      throw Exception(_sentinel);
}

class _ThrowingGateway implements NotificationPermissionGateway {
  @override
  String get label => _sentinel;
  @override
  Future<NotificationPermissionState> status() async =>
      throw Exception(_sentinel);
  @override
  Future<NotificationPermissionState> request() async =>
      throw Exception(_sentinel);
  @override
  Future<void> openSettings() async => throw Exception(_sentinel);
}

class _ThrowingTokens implements PushTokenRegistry {
  @override
  String get label => _sentinel;
  @override
  bool get isSynthetic => false;
  @override
  Future<String?> register(String accountId) async =>
      throw Exception(_sentinel);
  @override
  Future<String?> rotate(String accountId) async => throw Exception(_sentinel);
  @override
  Future<void> unregister(String accountId) async => throw Exception(_sentinel);
}

void main() {
  group('MA84 account copy helpers', () {
    test('identity labels: English exact, Bangla never verified', () {
      expect(
        identityLabel(IdentityKind.mockPreview),
        'Preview sign-in — not verified identity',
      );
      expect(
        identityLabel(IdentityKind.localPreview),
        'Local preview — no account, not verified',
      );
      expect(
        identityLabel(IdentityKind.verifiedProvider),
        'Verified provider sign-in',
      );
      for (final kind in IdentityKind.values) {
        final bn = identityLabel(kind, bangla: true);
        expect(bn, contains(_bengali), reason: '$kind');
        expect(bn, isNot(contains('verified')), reason: '$kind');
      }
      expect(
        identityLabel(IdentityKind.mockPreview, bangla: true),
        contains('যাচাইকৃত পরিচয় নয়'),
      );
    });

    test('enrollment errors: English exact, Bangla per code', () {
      const en = {
        'expired': 'This enrollment request expired. Start again.',
        'denied': 'The trusted device denied this request.',
        'replayed': 'This request was already used. Start a new ceremony.',
        'wrong_account': 'That request belongs to a different account.',
        'bad_signature': 'Signature check failed. Request rejected.',
        'spki_mismatch': 'Device key does not match the request.',
        'not_approved': 'Not approved yet by a trusted device.',
        'unknown_request': 'Unknown or already-finished request.',
      };
      for (final e in en.entries) {
        final ex = EnrollmentException(e.key);
        expect(ex.display, e.value, reason: e.key);
        final bn = ex.displayFor(bangla: true);
        expect(bn, contains(_bengali), reason: e.key);
        expect(bn, isNot(e.value), reason: e.key);
      }
      // Unknown/raw codes render generic copy, never the code.
      final unknown = EnrollmentException(_sentinel);
      expect(unknown.display, 'Enrollment failed.');
      expect(unknown.displayFor(bangla: true), 'এনরোলমেন্ট ব্যর্থ হয়েছে।');
      expect(unknown.display, isNot(contains(_sentinel)));
      expect(unknown.displayFor(bangla: true), isNot(contains(_sentinel)));
    });

    test('recovery validation + session cap EN/BN', () {
      expect(
        RecoveryCodeValidation.isWellFormed('ABCD-1234-EFGH-5678'),
        isTrue,
      );
      expect(RecoveryCodeValidation.validate('ABCD-1234-EFGH-5678'), isNull);
      expect(
        RecoveryCodeValidation.validate('nope'),
        'Enter the 16-character recovery code as XXXX-XXXX-XXXX-XXXX',
      );
      final bn = RecoveryCodeValidation.validate('nope', bangla: true)!;
      expect(bn, contains('১৬'));
      expect(bn, contains('XXXX-XXXX-XXXX-XXXX'));
      expect(sessionCapCopyFor(), sessionCapCopy);
      expect(sessionCapCopyFor(bangla: true), contains('৫টি'));
      expect(sessionCapCopyFor(bangla: true), isNot(contains('5 live')));
    });

    test('controller retains code only; raw throws become generic', () async {
      final c = EnrollmentController(
        transport: _UnusedTransport(),
        newDeviceProof: _ThrowingProof(),
        trustedProof: _ThrowingProof(),
        trustedAccess: 'access-1',
      );
      await c.startNewDevice();
      expect(c.status, 'error');
      expect(c.errorCode, 'unknown');
      expect(c.error, 'Enrollment failed.');
      expect(c.errorFor(bangla: true), contains(_bengali));
      expect(c.error, isNot(contains(_sentinel)));
      expect(c.errorFor(bangla: true), isNot(contains(_sentinel)));
      expect(c.statusLabelFor(), 'Failed');
      expect(c.statusLabelFor(bangla: true), 'ব্যর্থ');
      c.clear();
      expect(c.errorCode, isNull);
      expect(c.statusLabelFor(bangla: true), 'শুরু হয়নি');
    });
  });

  group('MA84 notification copy helpers', () {
    test('permission + gateway/token labels EN/BN, unknown generic', () {
      expect(
        notificationPermissionLabel(NotificationPermissionState.unknown),
        'Not requested yet',
      );
      expect(
        notificationPermissionLabel(NotificationPermissionState.granted),
        'Allowed (synthetic)',
      );
      for (final s in NotificationPermissionState.values) {
        expect(
          notificationPermissionLabel(s, bangla: true),
          contains(_bengali),
          reason: '$s',
        );
      }
      expect(
        notificationGatewayLabel(
          'Synthetic permission — no system prompt',
          bangla: true,
        ),
        contains('কৃত্রিম'),
      );
      expect(
        pushTokenRegistryLabel(
          'Synthetic push token — no delivery',
          bangla: true,
        ),
        contains('ডেলিভারি হয় না'),
      );
      // Unknown labels render generic honest copy in both
      // languages; raw label text is never echoed.
      expect(
        notificationGatewayLabel(_sentinel),
        'Notification permission (preview)',
      );
      expect(
        pushTokenRegistryLabel(_sentinel),
        'Push token (preview) — delivery not active',
      );
      expect(
        notificationGatewayLabel(_sentinel, bangla: true),
        isNot(contains(_sentinel)),
      );
      expect(
        pushTokenRegistryLabel(_sentinel, bangla: true),
        isNot(contains(_sentinel)),
      );
    });

    test('notification text stays content-free in Bangla', () {
      final prefs = NotificationPrefs();
      expect(
        prefs.notificationText(sender: 'Nila', text: 'secret', bangla: true),
        'Adda-তে নতুন বার্তা',
      );
      expect(
        prefs.notificationText(sender: 'Nila', text: 'secret'),
        'New message in Adda',
      );
      prefs.contentPreview = true;
      expect(
        prefs.notificationText(sender: 'Nila', bangla: true),
        'Nila একটি বার্তা পাঠিয়েছেন',
      );
      expect(
        prefs.notificationText(bangla: true),
        'কেউ একটি বার্তা পাঠিয়েছেন',
      );
      expect(
        prefs.notificationText(sender: 'Nila', text: 'hello', bangla: true),
        'Nila: hello',
      );
    });

    test('group summaries + mask + route errors EN/BN', () {
      final prefs = NotificationPrefs();
      final pending = [
        const PendingNotification('r1', 'Nila', 3),
        const PendingNotification('r2', 'Family', 1),
      ];
      expect(groupNotificationSummaries(pending, prefs), [
        '3 new messages in Adda',
        '1 new message in Adda',
      ]);
      final bn = groupNotificationSummaries(pending, prefs, bangla: true);
      expect(bn, ['Adda-তে ৩টি নতুন বার্তা', 'Adda-তে ১টি নতুন বার্তা']);
      expect(bn.join(), isNot(contains('Nila'))); // content-free
      prefs.contentPreview = true;
      expect(
        groupNotificationSummaries(pending, prefs, bangla: true).first,
        '৩টি নতুন বার্তা Nila-এ',
      );
      expect(maskPushToken(null), 'Not registered');
      expect(maskPushToken('tok'), 'Registered (token not stored)');
      expect(maskPushToken(null, bangla: true), 'নিবন্ধিত নয়');
      expect(
        maskPushToken('tok', bangla: true),
        'নিবন্ধিত (টোকেন সংরক্ষণ করা হয় না)',
      );
      expect(
        notificationRouteErrorLabel('Payload carries sensitive data'),
        'Payload carries sensitive data',
      );
      expect(
        notificationRouteErrorLabel(
          'Payload carries sensitive data',
          bangla: true,
        ),
        contains(_bengali),
      );
      for (final bangla in [false, true]) {
        expect(
          notificationRouteErrorLabel(_sentinel, bangla: bangla),
          isNot(contains(_sentinel)),
        );
      }
    });
  });

  group('MA84 widgets', () {
    testWidgets('account BN: flags off honest, recovery display-time', (
      t,
    ) async {
      _phone(t);
      await t.pumpWidget(_app(const AccountScreen()));
      await t.pumpAndSettle();
      expect(find.textContaining('যাচাইকৃত পরিচয় নয়'), findsOneWidget);
      expect(find.textContaining('কৃত্রিম অ্যাকাউন্ট ডেটা'), findsOneWidget);

      // Enrollment lab flagged off: button disabled + copy.
      await _scrollTo(t, find.textContaining('এনরোলমেন্ট শুরু করুন'));
      final start = t.widget<FilledButton>(
        find.ancestor(
          of: find.textContaining('এনরোলমেন্ট শুরু করুন'),
          matching: find.byWidgetPredicate((w) => w is FilledButton),
        ),
      );
      expect(start.onPressed, isNull);
      expect(find.textContaining('ফিচার-ফ্ল্যাগে বন্ধ'), findsWidgets);

      // Recovery: invalid then well-formed, both Bangla and
      // honest that nothing was restored.
      await _scrollTo(t, find.text('রিকভারি কোড যাচাই করুন'));
      await t.enterText(find.widgetWithText(TextField, 'রিকভারি কোড'), 'nope');
      await t.tap(find.text('রিকভারি কোড যাচাই করুন'));
      await t.pumpAndSettle();
      expect(find.textContaining('১৬ অক্ষরের রিকভারি কোড'), findsOneWidget);
      await t.enterText(
        find.widgetWithText(TextField, 'রিকভারি কোড'),
        'ABCD-1234-EFGH-5678',
      );
      await t.tap(find.text('রিকভারি কোড যাচাই করুন'));
      await t.pumpAndSettle();
      expect(
        find.textContaining('কোনো অ্যাকাউন্ট ফেরত আনা হয়নি'),
        findsOneWidget,
      );

      // Language switch retranslates the retained outcome.
      await t.pumpWidget(
        _app(const AccountScreen(), language: AppLanguage.english),
      );
      await t.pumpAndSettle();
      await _scrollTo(t, find.textContaining('no account was restored'));
      expect(find.textContaining('no account was restored'), findsOneWidget);
      expect(t.takeException(), isNull);
    });

    testWidgets('account BN: enrollment status + error re-render on switch', (
      t,
    ) async {
      _phone(t);
      final newDevice = FakeDeviceProofProvider('new-seed');
      final trusted = FakeDeviceProofProvider('trusted-seed');
      final transport = FakeEnrollmentTransport(
        accessAccounts: const {'access-1': 'acct-rahim'},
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
      final c = EnrollmentController(
        transport: transport,
        newDeviceProof: newDevice,
        trustedProof: trusted,
        trustedAccess: 'access-1',
      );
      Widget screen(AppLanguage lang) => _app(
        AccountScreen(
          enrollment: c,
          flags: const AccountFlags(deviceApprovalLab: true),
        ),
        language: lang,
      );
      await t.pumpWidget(screen(AppLanguage.bangla));
      await t.pumpAndSettle();
      await _scrollTo(t, find.textContaining('এনরোলমেন্ট শুরু করুন'));
      await t.tap(find.textContaining('এনরোলমেন্ট শুরু করুন'));
      await t.pumpAndSettle();
      expect(c.status, 'pending');
      await _scrollTo(t, find.textContaining('অনুমোদনের অপেক্ষায়'));
      expect(
        find.textContaining('অবস্থা: অনুমোদনের অপেক্ষায়'),
        findsOneWidget,
      );
      expect(find.textContaining('pending'), findsNothing);

      // Claim before approval: Bangla error, then English
      // after a switch (code retained, copy re-rendered).
      await _scrollTo(t, find.text('অনুমোদিত এনরোলমেন্ট দাবি করুন'));
      await t.tap(find.text('অনুমোদিত এনরোলমেন্ট দাবি করুন'));
      await t.pumpAndSettle();
      expect(c.errorCode, 'not_approved');
      await _scrollTo(t, find.textContaining('এখনো অনুমোদন করেনি'));
      expect(find.textContaining('এখনো অনুমোদন করেনি'), findsOneWidget);
      await t.pumpWidget(screen(AppLanguage.english));
      await t.pumpAndSettle();
      await _scrollTo(
        t,
        find.textContaining('Not approved yet by a trusted device.'),
      );
      expect(
        find.textContaining('Not approved yet by a trusted device.'),
        findsOneWidget,
      );
      expect(t.takeException(), isNull);
    });

    testWidgets('notifications BN: content-free, raw errors never echoed', (
      t,
    ) async {
      _phone(t);
      final prefs = NotificationPrefs();
      Widget screen(AppLanguage lang) => _app(
        NotificationSettingsScreen(
          gateway: _ThrowingGateway(),
          prefs: prefs,
          tokens: _ThrowingTokens(),
          accountId: 'me',
        ),
        language: lang,
      );
      await t.pumpWidget(screen(AppLanguage.bangla));
      await t.pumpAndSettle();
      expect(find.text('নোটিফিকেশন'), findsOneWidget);
      expect(find.textContaining('কন্টেন্ট-মুক্ত'), findsOneWidget);
      expect(
        find.textContaining('ব্যাকগ্রাউন্ড ডেলিভারি চালু নয়'),
        findsOneWidget,
      );
      // Throwing status() -> generic Bangla notice, no raw.
      await _scrollTo(t, find.textContaining('কিছু বদলানো হয়নি'));
      expect(find.textContaining('কিছু বদলানো হয়নি'), findsOneWidget);
      expect(find.textContaining(_sentinel), findsNothing);
      expect(prefs.contentPreview, isFalse);

      await t.scrollUntilVisible(
        find.text('অনুমতি চান'),
        -160,
        scrollable: find
            .descendant(
              of: find.byType(ListView).first,
              matching: find.byType(Scrollable),
            )
            .first,
      );
      await t.ensureVisible(find.text('অনুমতি চান'));
      await t.pumpAndSettle();
      await t.tap(find.text('অনুমতি চান'));
      await t.pumpAndSettle();
      expect(find.textContaining(_sentinel), findsNothing);
      expect(t.takeException(), isNull);

      // Register throws -> generic notice; switch retranslates.
      await _scrollTo(t, find.text('নিবন্ধন করুন'));
      await t.tap(find.text('নিবন্ধন করুন'));
      await t.pumpAndSettle();
      expect(find.textContaining('পুশ নিবন্ধন ব্যর্থ'), findsOneWidget);
      expect(find.textContaining(_sentinel), findsNothing);
      await t.pumpWidget(screen(AppLanguage.english));
      await t.pumpAndSettle();
      await _scrollTo(t, find.textContaining('Push registration failed.'));
      expect(find.textContaining('Push registration failed.'), findsOneWidget);
      expect(find.textContaining(_sentinel), findsNothing);
    });

    testWidgets('notifications BN synthetic register + 2x text no overflow', (
      t,
    ) async {
      _phone(t);
      final prefs = NotificationPrefs();
      await t.pumpWidget(
        _app(
          NotificationSettingsScreen(
            gateway: FakeNotificationPermissionGateway(),
            prefs: prefs,
            tokens: FakePushTokenRegistry(),
            accountId: 'me',
          ),
          textScale: 2,
        ),
      );
      await t.pumpAndSettle();
      await _scrollTo(t, find.textContaining('এখনো চাওয়া হয়নি'));
      expect(find.textContaining('এখনো চাওয়া হয়নি'), findsOneWidget);
      expect(find.textContaining('কৃত্রিম অনুমতি'), findsOneWidget);
      await _scrollTo(t, find.text('অনুমতি চান'));
      await t.tap(find.text('অনুমতি চান'));
      await t.pumpAndSettle();
      expect(find.textContaining('অনুমতি দেওয়া (কৃত্রিম)'), findsOneWidget);
      await _scrollTo(t, find.text('নিবন্ধন করুন'));
      await t.tap(find.text('নিবন্ধন করুন'));
      await t.pumpAndSettle();
      await _scrollTo(t, find.textContaining('কোনো পুশ ডেলিভারি হবে না'));
      expect(find.textContaining('কোনো পুশ ডেলিভারি হবে না'), findsOneWidget);
      expect(
        find.textContaining('নিবন্ধিত (টোকেন সংরক্ষণ করা হয় না)'),
        findsOneWidget,
      );
      expect(t.takeException(), isNull);
    });
  });
}
