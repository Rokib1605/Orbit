// P01–P08 production-acceleration gated prep tests.
// Flags off; every current-state area must stay blocked and
// no assessment may read ready on partial evidence.
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/mls.dart';
import 'package:orbit/core/production_prep.dart';

void main() {
  group('P01 emulator', () {
    test('default evidence is fully blocked', () {
      final a = assessEmulator(const EmulatorEvidence());
      expect(a.isReady, isFalse);
      expect(a.blockers.length, 7);
    });
    test('complete evidence is ready', () {
      final a = assessEmulator(
        const EmulatorEvidence(
          androidSdkPresent: true,
          javaPresent: true,
          emulatorImagePresent: true,
          apiLevel: 35,
          abi: 'x86_64',
          bootCompleted: true,
          instrumentationRunPassed: true,
        ),
      );
      expect(a.isReady, isTrue);
    });
    test('low API and unknown ABI fail closed', () {
      final a = assessEmulator(
        const EmulatorEvidence(
          androidSdkPresent: true,
          javaPresent: true,
          emulatorImagePresent: true,
          apiLevel: 23,
          abi: 'armeabi-v7a',
          bootCompleted: true,
          instrumentationRunPassed: true,
        ),
      );
      expect(
        a.blockers.map((b) => b.code),
        containsAll(['api_unknown_or_low', 'abi_unknown']),
      );
    });
    test('boot without instrumentation is not evidence', () {
      final a = assessEmulator(
        const EmulatorEvidence(
          androidSdkPresent: true,
          javaPresent: true,
          emulatorImagePresent: true,
          apiLevel: 35,
          abi: 'arm64-v8a',
          bootCompleted: true,
        ),
      );
      expect(a.blockers.single.code, 'instrumentation_not_passed');
    });
  });

  group('P02 apk', () {
    test('default evidence is fully blocked', () {
      final a = assessApk(const ApkEvidence());
      expect(a.isReady, isFalse);
      expect(a.blockers.length, 7);
    });
    test('debug-signed artifact stays blocked for production', () {
      final a = assessApk(
        ApkEvidence(
          artifactSha256: 'a' * 64,
          builtFromCommit: '93e80194',
          signing: ApkSigning.debugKey,
          applicationIdFinal: true,
          versionCodeMonotonic: true,
          allowBackupFalseVerified: true,
          twoPhoneAccepted: true,
        ),
      );
      expect(a.blockers.single.code, 'release_signing_not_authorized');
    });
    test('malformed digest and commit fail closed', () {
      final a = assessApk(
        const ApkEvidence(artifactSha256: 'XYZ', builtFromCommit: 'main'),
      );
      expect(
        a.blockers.map((b) => b.code),
        containsAll(['artifact_digest_missing', 'built_from_commit_unknown']),
      );
    });
    test('release signing still blocked while policy unauthorized', () {
      // currentSigningPolicy.releaseBuildAllowed is false; a
      // caller asserting releaseAuthorized cannot override it.
      final a = assessApk(
        ApkEvidence(
          artifactSha256: 'b' * 64,
          builtFromCommit: '93e80194',
          signing: ApkSigning.releaseAuthorized,
          applicationIdFinal: true,
          versionCodeMonotonic: true,
          allowBackupFalseVerified: true,
          twoPhoneAccepted: true,
        ),
      );
      expect(a.isReady, isFalse);
      expect(a.blockers.single.code, 'release_signing_not_authorized');
    });
  });

  group('P03 keystore', () {
    test('default evidence is fully blocked', () {
      final a = assessKeystore(const KeystoreEvidence());
      expect(a.blockers.length, 7);
      expect(a.isReady, isFalse);
    });
    test('channel present without proof stays blocked', () {
      final a = assessKeystore(
        const KeystoreEvidence(nativeChannelPresent: true),
      );
      expect(
        a.blockers.map((b) => b.code),
        containsAll(['wrap_unwrap_unproven', 'delete_key_unproven']),
      );
    });
    test('complete evidence is ready', () {
      final a = assessKeystore(
        const KeystoreEvidence(
          nativeChannelPresent: true,
          wrapUnwrapProven: true,
          deleteKeyProven: true,
          aliasSchemeVersioned: true,
          biometricGateProven: true,
          attestationReviewed: true,
          backupExclusionVerified: true,
        ),
      );
      expect(a.isReady, isTrue);
    });
  });

  group('P04 mls', () {
    test('current prep carries MA96 blockers plus production ones', () {
      final a = assessMlsProduction(
        MlsProductionEvidence(
          prep: MlsPrepReadiness.assess(
            engine: const UnavailableMlsEngine(),
            stateStore: FakeMlsStateStore(),
            gate: MlsFeatureGate.off,
            rosterAuthenticated: false,
          ),
        ),
      );
      expect(a.isReady, isFalse);
      expect(
        a.blockers.map((b) => b.code),
        containsAll([
          'ma96_reviewedEngineMissing',
          'ma96_keystoreStateNotProven',
          'interop_vectors_not_passed',
          'metadata_policy_unreviewed',
        ]),
      );
    });
    test('fake engine can never clear the reviewed blocker', () {
      final a = assessMlsProduction(
        MlsProductionEvidence(
          prep: MlsPrepReadiness.assess(
            engine: FakeMlsEngine(),
            stateStore: FakeMlsStateStore(),
            gate: MlsFeatureGate.lab,
            rosterAuthenticated: true,
          ),
          interopVectorsPassed: true,
          keyPackageExpiryPolicyReviewed: true,
          backupRestorePolicyReviewed: true,
          metadataPolicyReviewed: true,
        ),
      );
      expect(a.isReady, isFalse);
    });
  });

  group('P05 attachments', () {
    test('default evidence is fully blocked', () {
      final a = assessAttachments(const AttachmentEvidence());
      expect(a.blockers.length, 7);
      expect(a.isReady, isFalse);
    });
    test('size cap is 25 MiB inclusive, zero rejected', () {
      expect(attachmentSizeAllowed(1), isTrue);
      expect(attachmentSizeAllowed(attachmentMaxBytes), isTrue);
      expect(attachmentSizeAllowed(attachmentMaxBytes + 1), isFalse);
      expect(attachmentSizeAllowed(0), isFalse);
      expect(attachmentSizeAllowed(-5), isFalse);
    });
    test('canonical sha256 base64url shape', () {
      // 32 zero bytes -> 43 'A's; final char must be A/Q/g/w.
      expect(isCanonicalSha256Base64Url('A' * 43), isTrue);
      expect(isCanonicalSha256Base64Url('${'A' * 42}Q'), isTrue);
      expect(isCanonicalSha256Base64Url('${'A' * 42}B'), isFalse);
      expect(isCanonicalSha256Base64Url('A' * 42), isFalse);
      expect(isCanonicalSha256Base64Url('${'A' * 42}='), isFalse);
      expect(isCanonicalSha256Base64Url('${'A' * 41}+/A'), isFalse);
    });
    test('complete evidence is ready', () {
      final a = assessAttachments(
        const AttachmentEvidence(
          flagA07On: true,
          byteTransportAvailable: true,
          objectStoreConfigured: true,
          resumableUpload: true,
          malwareScanReviewed: true,
          digestVerifiedOnDownload: true,
          retentionPolicyReviewed: true,
        ),
      );
      expect(a.isReady, isTrue);
    });
  });

  group('P06 webrtc', () {
    test('default evidence is fully blocked', () {
      final a = assessWebRtc(const WebRtcEvidence());
      expect(a.blockers.length, 7);
      expect(a.isReady, isFalse);
    });
    test('ice url shape: credentials and junk rejected', () {
      expect(isAcceptableIceServerUrl('stun:stun.example.com:3478'), isTrue);
      expect(
        isAcceptableIceServerUrl('turns:turn.example.com:443?transport=tcp'),
        isTrue,
      );
      expect(
        isAcceptableIceServerUrl('turn:user:pass@turn.example.com'),
        isFalse,
      );
      expect(isAcceptableIceServerUrl('https://example.com'), isFalse);
      expect(isAcceptableIceServerUrl('turn:'), isFalse);
      expect(isAcceptableIceServerUrl('turn:host:99999'), isFalse);
      expect(isAcceptableIceServerUrl('turn:host:0'), isFalse);
    });
    test('plain turn without turns stays blocked', () {
      final a = assessWebRtc(
        const WebRtcEvidence(
          iceServerUrls: ['turn:turn.example.com:3478'],
          turnCredentialsShortLived: true,
          signallingDeviceBound: true,
          consentUxReviewed: true,
          codecPolicyReviewed: true,
          mediaEncryptionReviewed: true,
        ),
      );
      expect(a.blockers.single.code, 'turn_tls_missing');
    });
    test('complete evidence is ready', () {
      final a = assessWebRtc(
        const WebRtcEvidence(
          iceServerUrls: [
            'stun:stun.example.com:3478',
            'turns:turn.example.com:443?transport=tcp',
          ],
          turnCredentialsShortLived: true,
          signallingDeviceBound: true,
          consentUxReviewed: true,
          codecPolicyReviewed: true,
          mediaEncryptionReviewed: true,
        ),
      );
      expect(a.isReady, isTrue);
    });
  });

  group('P07 aggregate', () {
    test('current state: every area blocked, honest summary', () {
      final r = currentProductionPrep();
      expect(r.isProductionReady, isFalse);
      expect(r.areas.length, 6);
      expect(r.areas.every((a) => !a.isReady), isTrue);
      expect(r.blockerCount, greaterThan(30));
      expect(r.summaryEn, contains('Not production ready'));
      expect(r.summaryBn, contains('প্রস্তুত নয়'));
    });
    test('empty report is never ready', () {
      expect(ProductionPrepReport(const []).isProductionReady, isFalse);
    });
    test('blockers and areas are unmodifiable', () {
      final r = currentProductionPrep();
      expect(() => r.areas.clear(), throwsUnsupportedError);
      expect(() => r.areas.first.blockers.clear(), throwsUnsupportedError);
    });
    test('every blocker has EN and BN labels', () {
      for (final area in currentProductionPrep().areas) {
        expect(area.area.labelEn, isNotEmpty);
        expect(area.area.labelBn, isNotEmpty);
        for (final b in area.blockers) {
          expect(b.labelEn, isNotEmpty, reason: b.code);
          expect(b.labelBn, isNotEmpty, reason: b.code);
          expect(b.area, area.area);
        }
      }
    });
    test('blocker codes are unique within an area', () {
      for (final area in currentProductionPrep().areas) {
        final codes = area.blockers.map((b) => b.code).toList();
        expect(codes.toSet().length, codes.length, reason: '${area.area}');
      }
    });
  });
}
