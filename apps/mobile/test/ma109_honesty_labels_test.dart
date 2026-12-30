import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/chrome_l10n.dart' show mediaSyntheticLabel;
import 'package:orbit/core/lifecycle.dart';
import 'package:orbit/m04/account.dart';
import 'package:orbit/m04/attachments.dart';
import 'package:orbit/m04/history_backend.dart';

/// MA109 — honesty lexical audit, label level. The string
/// scanner itself lives in ma65_privacy_copy_test.dart
/// (extended for verified/backup/sync/upload claims EN/BN);
/// these tests pin the user-visible labels the audit fixed
/// or relies on, so gated/preview qualifiers cannot drift.
void main() {
  group('MA109 sync labels never claim background sync', () {
    test('constrained and normal, EN and BN', () {
      const constrained = SyncConstraints(battery: ConstraintState.constrained);
      const normal = SyncConstraints();

      expect(constrained.label, contains('no background sync'));
      expect(constrained.label, contains('preview'));
      expect(constrained.label, contains('Sending still works'));
      expect(normal.label, contains('no background sync'));
      expect(normal.label, contains('preview'));

      expect(
        constrained.labelFor(bangla: true),
        contains('ব্যাকগ্রাউন্ড সিঙ্ক নেই'),
      );
      expect(
        normal.labelFor(bangla: true),
        contains('ব্যাকগ্রাউন্ড সিঙ্ক নেই'),
      );
      // English getter delegates to the EN label.
      expect(constrained.label, constrained.labelFor());
    });

    test('local history label does not claim synced history', () {
      expect(localHistoryLabel, isNot(contains('synced')));
      expect(localHistoryLabel, contains('synthetic/lab'));
      expect(localHistoryLabel, contains('off in this build'));
    });
  });

  group('MA109 verified identity stays gated/preview', () {
    test('preview identities say not verified, EN and BN', () {
      expect(identityLabel(IdentityKind.mockPreview), contains('not verified'));
      expect(
        identityLabel(IdentityKind.localPreview),
        contains('not verified'),
      );
      expect(
        identityLabel(IdentityKind.mockPreview, bangla: true),
        contains('যাচাইকৃত পরিচয় নয়'),
      );
      expect(
        identityLabel(IdentityKind.localPreview, bangla: true),
        contains('যাচাইকৃত নয়'),
      );
    });

    test('unconfigured verified provider says so', () async {
      const gateway = UnconfiguredVerifiedProvider();
      expect(gateway.isConfigured, isFalse);
      final result = await gateway.signIn();
      expect(result.ok, isFalse);
      expect(result.message, contains('not configured'));
      expect(result.message, contains('No verified sign-in'));
    });
  });

  group('MA109 transfer labels never claim uploaded/delivered', () {
    test('synthetic transfer label, EN and BN', () {
      expect(syntheticTransferLabel, contains('not uploaded'));
      expect(mediaSyntheticLabel(), syntheticTransferLabel);
      expect(mediaSyntheticLabel(bangla: true), contains('আপলোড হয়নি'));
    });

    test('push token label claims no delivery', () {
      final registry = FakePushTokenRegistry();
      expect(registry.isSynthetic, isTrue);
      expect(registry.label, contains('no delivery'));
      expect(maskPushToken(null), 'Not registered');
      expect(maskPushToken('x'), contains('not stored'));
      expect(maskPushToken('x', bangla: true), contains('সংরক্ষণ করা হয় না'));
    });
  });
}
