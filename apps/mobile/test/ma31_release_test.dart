import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/release.dart';
import 'package:orbit/m04/settings.dart';

void main() {
  group('MA31 version single source', () {
    test('addaAppVersion matches pubspec.yaml version', () {
      final pubspec = File('pubspec.yaml').readAsStringSync();
      final match = RegExp(
        r'^version:\s*(\S+)',
        multiLine: true,
      ).firstMatch(pubspec);
      expect(match, isNotNull);
      expect(match!.group(1), addaAppVersion);
      // versionName+versionCode shape, monotonic code.
      final parts = addaAppVersion.split('+');
      expect(parts, hasLength(2));
      expect(int.parse(parts[1]), greaterThan(0));
    });

    test('help/about defaults to the single-source version', () {
      expect(const HelpAboutScreen().version, addaAppVersion);
    });
  });

  group('MA31 debug APK artifact naming + digest', () {
    test('canonical name', () {
      expect(
        debugApkArtifactName(milestone: 'MA31', shortCommit: '330954e'),
        'Adda-Android-MA31-debug-330954e.apk',
      );
    });

    test('vague milestone or commit is rejected', () {
      expect(
        () => debugApkArtifactName(milestone: 'latest', shortCommit: '330954e'),
        throwsArgumentError,
      );
      expect(
        () => debugApkArtifactName(milestone: 'MA31', shortCommit: 'HEAD'),
        throwsArgumentError,
      );
      expect(
        () => debugApkArtifactName(milestone: 'MA31', shortCommit: 'abc'),
        throwsArgumentError,
      );
    });

    test('digest validation is strict SHA-256 hex', () {
      expect(isValidSha256Digest('a' * 64), isTrue);
      expect(isValidSha256Digest('A' * 64), isFalse);
      expect(isValidSha256Digest('a' * 63), isFalse);
      expect(isValidSha256Digest(''), isFalse);
      expect(isValidSha256Digest('not-a-digest'), isFalse);
    });
  });

  group('MA31 signing + readiness honesty', () {
    test('release signing is not authorized, no keystore in repo', () {
      expect(currentSigningPolicy.releaseSigningAuthorized, isFalse);
      expect(currentSigningPolicy.keystoreInRepository, isFalse);
      expect(currentSigningPolicy.releaseBuildAllowed, isFalse);
    });

    test('compilation is not Play readiness', () {
      expect(isPlayReady, isFalse);
      final blocked = releaseGates
          .where((g) => g.status == ReleaseGateStatus.blocked)
          .map((g) => g.name);
      expect(
        blocked,
        containsAll(<String>[
          'debug APK artifact',
          'release signing',
          'production environment',
          'verified identity / IdP',
          'reviewed E2EE (MLS)',
          'push delivery',
          'call media / TURN',
          'physical-phone acceptance',
          'Play Store readiness',
        ]),
      );
      // Every gate carries an evidence/blocker explanation.
      for (final gate in releaseGates) {
        expect(gate.detail, isNotEmpty, reason: gate.name);
      }
    });
  });

  group('MA31 permission audit spec', () {
    test('every entry justified; none pre-declared in manifest', () {
      for (final entry in permissionAudit) {
        expect(entry.justification, isNotEmpty, reason: entry.permission);
        expect(
          entry.inManifestToday,
          isFalse,
          reason:
              '${entry.permission} must be added with its feature, '
              'runtime request and denial path, not pre-emptively',
        );
      }
    });

    test('dangerous permissions are flagged as dangerous', () {
      final dangerous = permissionAudit
          .where((e) => e.dangerous)
          .map((e) => e.permission);
      expect(
        dangerous,
        containsAll(<String>[
          'POST_NOTIFICATIONS',
          'RECORD_AUDIO',
          'CAMERA',
          'SCHEDULE_EXACT_ALARM',
        ]),
      );
    });

    test('audit channels are real expected native channels', () {
      for (final entry in permissionAudit) {
        if (entry.channel.isEmpty) continue;
        expect(
          expectedNativeChannels,
          contains(entry.channel),
          reason: entry.permission,
        );
      }
      // No duplicate channels in the expected list.
      expect(
        expectedNativeChannels.toSet(),
        hasLength(expectedNativeChannels.length),
      );
    });
  });
}
