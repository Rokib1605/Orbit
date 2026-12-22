import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/release.dart';

void main() {
  group('MA32 final handover honesty guards', () {
    final report = File('MUSE2_NEXT_REPORT.md').readAsStringSync();

    test('phone acceptance is pending owner verification, not claimed', () {
      expect(report, contains('PENDING OWNER VERIFICATION'));
      expect(report, contains('No physical phone was available'));
      expect(report, contains('nothing\n  below is PHYSICAL DEVICE VERIFIED'));
    });

    test('no APK is claimed and release gates stay blocked', () {
      expect(report, contains('Latest APK: **none**'));
      expect(isPlayReady, isFalse);
      expect(currentSigningPolicy.releaseSigningAuthorized, isFalse);
      final blocked = releaseGates.where((g) => !g.isReady).length;
      expect(blocked, greaterThan(0));
    });

    test('handover distinguishes working vs prototype and lists API gaps', () {
      expect(report, contains('Genuinely working vs prototype'));
      for (final gap in [
        'device_revoke',
        'push_register',
        'object-store',
        'delivered signal',
        'room aliases',
      ]) {
        expect(report, contains(gap), reason: gap);
      }
    });
  });
}
