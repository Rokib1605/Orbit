/// P01–P07 production-acceleration gated prep (base 93e80194).
///
/// One fail-closed evidence checklist per production area:
/// P01 emulator, P02 APK/signing, P03 Keystore, P04 MLS,
/// P05 attachments byte transport, P06 WebRTC media, P07 the
/// aggregate honest report. This module grants nothing and
/// flips no flag: an area reads ready only when every piece
/// of evidence is explicitly present, and the current-state
/// factory ([currentProductionPrep]) is blocked everywhere,
/// because none of that evidence exists yet. Compilation,
/// a debug/USB artifact, or a green unit suite is never
/// production readiness (see release.dart, MA31).
library;

import 'mls.dart';
import 'release.dart' show currentSigningPolicy, isValidSha256Digest;

enum PrepArea { emulator, apk, keystore, mls, attachments, webrtc }

extension PrepAreaLabel on PrepArea {
  String get labelEn => switch (this) {
    PrepArea.emulator => 'Emulator verification',
    PrepArea.apk => 'APK / signing',
    PrepArea.keystore => 'Keystore custody',
    PrepArea.mls => 'MLS end-to-end encryption (not active)',
    PrepArea.attachments => 'Attachment byte transport',
    PrepArea.webrtc => 'Call media (WebRTC)',
  };
  String get labelBn => switch (this) {
    PrepArea.emulator => 'এমুলেটর যাচাই',
    PrepArea.apk => 'APK / সাইনিং',
    PrepArea.keystore => 'Keystore হেফাজত',
    PrepArea.mls => 'MLS এন্ড-টু-এন্ড এনক্রিপশন (সক্রিয় নয়)',
    PrepArea.attachments => 'সংযুক্তির বাইট পরিবহন',
    PrepArea.webrtc => 'কল মিডিয়া (WebRTC)',
  };
}

/// One missing piece of evidence. [code] is stable for tests
/// and reports; labels are display-time EN/BN and never echo
/// raw server/platform text.
class PrepBlocker {
  const PrepBlocker(this.area, this.code, this.labelEn, this.labelBn);
  final PrepArea area;
  final String code;
  final String labelEn;
  final String labelBn;
}

class PrepAssessment {
  PrepAssessment(this.area, List<PrepBlocker> blockers)
    : _blockers = List.unmodifiable(blockers);
  final PrepArea area;
  final List<PrepBlocker> _blockers;

  /// Unmodifiable: blockers cannot be cleared after the fact
  /// to make an area read ready (MA114 pattern).
  List<PrepBlocker> get blockers => _blockers;
  bool get isReady => _blockers.isEmpty;
}

PrepBlocker _b(PrepArea a, String code, String en, String bn) =>
    PrepBlocker(a, code, en, bn);

// ---------------------------------------------------------------- P01

/// Evidence for a real emulator run. Defaults are all
/// absent: this workspace has no Android SDK/Java/emulator,
/// so nothing here can be claimed from local runs.
class EmulatorEvidence {
  const EmulatorEvidence({
    this.androidSdkPresent = false,
    this.javaPresent = false,
    this.emulatorImagePresent = false,
    this.apiLevel,
    this.abi,
    this.bootCompleted = false,
    this.instrumentationRunPassed = false,
  });
  final bool androidSdkPresent;
  final bool javaPresent;
  final bool emulatorImagePresent;

  /// API level of the image actually booted; null = unknown.
  final int? apiLevel;

  /// ABI of the image actually booted, e.g. `x86_64`.
  final String? abi;
  final bool bootCompleted;
  final bool instrumentationRunPassed;
}

/// Prep floor only: images below API 24 are not accepted as
/// production evidence. This does not set minSdk.
const int emulatorEvidenceMinApi = 24;
const Set<String> emulatorEvidenceAbis = {'x86_64', 'arm64-v8a'};

PrepAssessment assessEmulator(EmulatorEvidence e) {
  final out = <PrepBlocker>[];
  void add(bool ok, String code, String en, String bn) {
    if (!ok) out.add(_b(PrepArea.emulator, code, en, bn));
  }

  add(
    e.androidSdkPresent,
    'sdk_missing',
    'Android SDK not present where the run happens',
    'যেখানে রান হবে সেখানে Android SDK নেই',
  );
  add(
    e.javaPresent,
    'java_missing',
    'JDK not present where the run happens',
    'যেখানে রান হবে সেখানে JDK নেই',
  );
  add(
    e.emulatorImagePresent,
    'image_missing',
    'No emulator system image installed',
    'এমুলেটর সিস্টেম ইমেজ ইনস্টল করা নেই',
  );
  add(
    e.apiLevel != null && e.apiLevel! >= emulatorEvidenceMinApi,
    'api_unknown_or_low',
    'Emulator API level unknown or below the evidence floor',
    'এমুলেটর API লেভেল অজানা বা প্রমাণের সীমার নিচে',
  );
  add(
    e.abi != null && emulatorEvidenceAbis.contains(e.abi),
    'abi_unknown',
    'Emulator ABI unknown or not an accepted evidence ABI',
    'এমুলেটর ABI অজানা বা গ্রহণযোগ্য নয়',
  );
  add(
    e.bootCompleted,
    'boot_not_completed',
    'Emulator boot not observed to completion',
    'এমুলেটর বুট সম্পূর্ণ হতে দেখা যায়নি',
  );
  add(
    e.instrumentationRunPassed,
    'instrumentation_not_passed',
    'No passing on-emulator instrumentation run recorded',
    'এমুলেটরে পাস করা ইনস্ট্রুমেন্টেশন রান রেকর্ড নেই',
  );
  return PrepAssessment(PrepArea.emulator, out);
}

// ---------------------------------------------------------------- P02

enum ApkSigning { debugKey, releaseAuthorized, unknown }

/// Evidence for a production APK. A debug/USB alpha artifact
/// is useful for two-phone testing and is still a blocker
/// here: this assessment is production readiness only.
class ApkEvidence {
  const ApkEvidence({
    this.artifactSha256,
    this.builtFromCommit,
    this.signing = ApkSigning.unknown,
    this.applicationIdFinal = false,
    this.versionCodeMonotonic = false,
    this.allowBackupFalseVerified = false,
    this.twoPhoneAccepted = false,
  });

  /// SHA-256 of the exact artifact bytes (64 lowercase hex).
  final String? artifactSha256;

  /// Commit the artifact was built from (7–40 lowercase hex).
  final String? builtFromCommit;
  final ApkSigning signing;
  final bool applicationIdFinal;
  final bool versionCodeMonotonic;
  final bool allowBackupFalseVerified;
  final bool twoPhoneAccepted;
}

PrepAssessment assessApk(ApkEvidence e) {
  final out = <PrepBlocker>[];
  void add(bool ok, String code, String en, String bn) {
    if (!ok) out.add(_b(PrepArea.apk, code, en, bn));
  }

  add(
    e.artifactSha256 != null && isValidSha256Digest(e.artifactSha256!),
    'artifact_digest_missing',
    'No verified SHA-256 digest for the exact APK bytes',
    'APK বাইটের যাচাই করা SHA-256 ডাইজেস্ট নেই',
  );
  add(
    e.builtFromCommit != null &&
        RegExp(r'^[0-9a-f]{7,40}$').hasMatch(e.builtFromCommit!),
    'built_from_commit_unknown',
    'Commit the APK was built from is not recorded',
    'APK কোন কমিট থেকে তৈরি তা রেকর্ড নেই',
  );
  add(
    e.signing == ApkSigning.releaseAuthorized &&
        currentSigningPolicy.releaseBuildAllowed,
    'release_signing_not_authorized',
    'Release signing not owner-authorized (debug key is not production)',
    'রিলিজ সাইনিং মালিকের অনুমোদিত নয় (ডিবাগ কী প্রোডাকশন নয়)',
  );
  add(
    e.applicationIdFinal,
    'application_id_not_final',
    'Final production applicationId not confirmed',
    'চূড়ান্ত প্রোডাকশন applicationId নিশ্চিত নয়',
  );
  add(
    e.versionCodeMonotonic,
    'version_code_not_monotonic',
    'Monotonic versionCode sequence not established',
    'ক্রমবর্ধমান versionCode ধারা প্রতিষ্ঠিত নয়',
  );
  add(
    e.allowBackupFalseVerified,
    'allow_backup_unverified',
    'allowBackup=false not verified in the built manifest',
    'তৈরি ম্যানিফেস্টে allowBackup=false যাচাই হয়নি',
  );
  add(
    e.twoPhoneAccepted,
    'two_phone_not_accepted',
    'Owner two-phone acceptance not done',
    'মালিকের দুই-ফোন গ্রহণযোগ্যতা হয়নি',
  );
  return PrepAssessment(PrepArea.apk, out);
}

// ---------------------------------------------------------------- P03

/// Evidence for native Keystore custody. Dart-side adapters
/// exist (secure_storage.dart, MA94) and honestly report
/// not-backed until a well-formed native wrap/unwrap
/// succeeds; that proof is what is missing.
class KeystoreEvidence {
  const KeystoreEvidence({
    this.nativeChannelPresent = false,
    this.wrapUnwrapProven = false,
    this.deleteKeyProven = false,
    this.aliasSchemeVersioned = false,
    this.biometricGateProven = false,
    this.attestationReviewed = false,
    this.backupExclusionVerified = false,
  });
  final bool nativeChannelPresent;
  final bool wrapUnwrapProven;
  final bool deleteKeyProven;
  final bool aliasSchemeVersioned;
  final bool biometricGateProven;
  final bool attestationReviewed;
  final bool backupExclusionVerified;
}

PrepAssessment assessKeystore(KeystoreEvidence e) {
  final out = <PrepBlocker>[];
  void add(bool ok, String code, String en, String bn) {
    if (!ok) out.add(_b(PrepArea.keystore, code, en, bn));
  }

  add(
    e.nativeChannelPresent,
    'native_channel_missing',
    'Native Keystore channel not present in the shell',
    'শেলে নেটিভ Keystore চ্যানেল নেই',
  );
  add(
    e.wrapUnwrapProven,
    'wrap_unwrap_unproven',
    'Native wrap/unwrap round-trip not proven on device',
    'ডিভাইসে নেটিভ wrap/unwrap রাউন্ড-ট্রিপ প্রমাণিত নয়',
  );
  add(
    e.deleteKeyProven,
    'delete_key_unproven',
    'Native deleteKey on wipe/purge not proven on device',
    'ওয়াইপ/পার্জে নেটিভ deleteKey ডিভাইসে প্রমাণিত নয়',
  );
  add(
    e.aliasSchemeVersioned,
    'alias_scheme_unversioned',
    'Key alias scheme not versioned for rotation',
    'রোটেশনের জন্য কী অ্যালিয়াস স্কিম সংস্করণযুক্ত নয়',
  );
  add(
    e.biometricGateProven,
    'biometric_gate_unproven',
    'Biometric gate not proven on device',
    'বায়োমেট্রিক গেট ডিভাইসে প্রমাণিত নয়',
  );
  add(
    e.attestationReviewed,
    'attestation_not_reviewed',
    'Key attestation policy not reviewed',
    'কী অ্যাটেস্টেশন নীতি পর্যালোচিত নয়',
  );
  add(
    e.backupExclusionVerified,
    'backup_exclusion_unverified',
    'Key material exclusion from backup not verified',
    'ব্যাকআপ থেকে কী উপাদান বাদ যাচাই হয়নি',
  );
  return PrepAssessment(PrepArea.keystore, out);
}

// ---------------------------------------------------------------- P04

/// Production MLS evidence on top of the MA96 checklist.
/// The MA96 blockers are carried through verbatim (codes
/// preserved); production adds interop/policy evidence.
/// Even a ready result here is a checklist outcome, not an
/// E2EE claim for any room.
class MlsProductionEvidence {
  const MlsProductionEvidence({
    required this.prep,
    this.interopVectorsPassed = false,
    this.keyPackageExpiryPolicyReviewed = false,
    this.backupRestorePolicyReviewed = false,
    this.metadataPolicyReviewed = false,
  });
  final MlsPrepReadiness prep;
  final bool interopVectorsPassed;
  final bool keyPackageExpiryPolicyReviewed;
  final bool backupRestorePolicyReviewed;
  final bool metadataPolicyReviewed;
}

PrepAssessment assessMlsProduction(MlsProductionEvidence e) {
  final out = <PrepBlocker>[
    for (final b in e.prep.blockers)
      _b(PrepArea.mls, 'ma96_${b.name}', b.labelEn, b.labelBn),
  ];
  void add(bool ok, String code, String en, String bn) {
    if (!ok) out.add(_b(PrepArea.mls, code, en, bn));
  }

  add(
    e.interopVectorsPassed,
    'interop_vectors_not_passed',
    'MLS interop test vectors not passed with a second implementation',
    'দ্বিতীয় বাস্তবায়নের সঙ্গে MLS ইন্টারঅপ টেস্ট ভেক্টর পাস হয়নি',
  );
  add(
    e.keyPackageExpiryPolicyReviewed,
    'key_package_expiry_unreviewed',
    'Key-package expiry/rotation policy not reviewed',
    'কী-প্যাকেজ মেয়াদ/রোটেশন নীতি পর্যালোচিত নয়',
  );
  add(
    e.backupRestorePolicyReviewed,
    'backup_restore_unreviewed',
    'Encrypted backup/restore policy not reviewed',
    'এনক্রিপ্টেড ব্যাকআপ/রিস্টোর নীতি পর্যালোচিত নয়',
  );
  add(
    e.metadataPolicyReviewed,
    'metadata_policy_unreviewed',
    'Metadata exposure policy not reviewed',
    'মেটাডেটা প্রকাশ নীতি পর্যালোচিত নয়',
  );
  return PrepAssessment(PrepArea.mls, out);
}

// ---------------------------------------------------------------- P05

/// Contract cap for one attachment (REV-04/05R): 25 MiB.
const int attachmentMaxBytes = 25 * 1024 * 1024;

bool attachmentSizeAllowed(int bytes) =>
    bytes > 0 && bytes <= attachmentMaxBytes;

/// Canonical unpadded base64url SHA-256: exactly 43 chars,
/// base64url alphabet, and the final char encodes only the
/// last 2 bits so it must be one of A/Q/g/w. Anything else
/// is not a digest this client may trust for byte transport.
bool isCanonicalSha256Base64Url(String s) {
  if (s.length != 43) return false;
  if (!RegExp(r'^[A-Za-z0-9_-]{43}$').hasMatch(s)) return false;
  return 'AQgw'.contains(s[42]);
}

class AttachmentEvidence {
  const AttachmentEvidence({
    this.flagA07On = false,
    this.byteTransportAvailable = false,
    this.objectStoreConfigured = false,
    this.resumableUpload = false,
    this.malwareScanReviewed = false,
    this.digestVerifiedOnDownload = false,
    this.retentionPolicyReviewed = false,
  });
  final bool flagA07On;
  final bool byteTransportAvailable;
  final bool objectStoreConfigured;
  final bool resumableUpload;
  final bool malwareScanReviewed;
  final bool digestVerifiedOnDownload;
  final bool retentionPolicyReviewed;
}

PrepAssessment assessAttachments(AttachmentEvidence e) {
  final out = <PrepBlocker>[];
  void add(bool ok, String code, String en, String bn) {
    if (!ok) out.add(_b(PrepArea.attachments, code, en, bn));
  }

  add(
    e.flagA07On,
    'flag_a07_off',
    'Flag a07 is off; attachment ops stay unavailable',
    'a07 ফ্ল্যাগ বন্ধ; সংযুক্তি অপারেশন অনুপলব্ধ থাকে',
  );
  add(
    e.byteTransportAvailable,
    'byte_transport_missing',
    'No attachment byte transport (manifest only today)',
    'সংযুক্তির বাইট পরিবহন নেই (আজ শুধু ম্যানিফেস্ট)',
  );
  add(
    e.objectStoreConfigured,
    'object_store_missing',
    'Object store not configured',
    'অবজেক্ট স্টোর কনফিগার করা নেই',
  );
  add(
    e.resumableUpload,
    'resumable_upload_missing',
    'Resumable/chunked upload not implemented',
    'পুনরায় শুরুযোগ্য/খণ্ডিত আপলোড বাস্তবায়িত নয়',
  );
  add(
    e.malwareScanReviewed,
    'malware_scan_unreviewed',
    'Malware/content scanning policy not reviewed',
    'ম্যালওয়্যার/কনটেন্ট স্ক্যান নীতি পর্যালোচিত নয়',
  );
  add(
    e.digestVerifiedOnDownload,
    'download_digest_unverified',
    'Download digest verification not wired end to end',
    'ডাউনলোড ডাইজেস্ট যাচাই শেষ পর্যন্ত যুক্ত নয়',
  );
  add(
    e.retentionPolicyReviewed,
    'retention_unreviewed',
    'Attachment retention/deletion policy not reviewed',
    'সংযুক্তি সংরক্ষণ/মুছে ফেলার নীতি পর্যালোচিত নয়',
  );
  return PrepAssessment(PrepArea.attachments, out);
}

// ---------------------------------------------------------------- P06

/// ICE server URL shape check for prep config. Accepts
/// `stun:`, `turn:`, `turns:` with a host and optional port;
/// rejects embedded credentials (`user:pass@host`) — TURN
/// credentials must be short-lived and fetched, never baked
/// into config or source.
bool isAcceptableIceServerUrl(String url) {
  final m = RegExp(
    r'^(stun|turn|turns):([A-Za-z0-9.-]+)(?::(\d{1,5}))?(?:\?transport=(udp|tcp))?$',
  ).firstMatch(url);
  if (m == null) return false;
  final port = m.group(3);
  if (port != null) {
    final p = int.parse(port);
    if (p < 1 || p > 65535) return false;
  }
  return true;
}

class WebRtcEvidence {
  const WebRtcEvidence({
    this.iceServerUrls = const [],
    this.turnCredentialsShortLived = false,
    this.signallingDeviceBound = false,
    this.consentUxReviewed = false,
    this.codecPolicyReviewed = false,
    this.mediaEncryptionReviewed = false,
  });

  /// Configured ICE servers; empty = no media path at all.
  final List<String> iceServerUrls;
  final bool turnCredentialsShortLived;
  final bool signallingDeviceBound;
  final bool consentUxReviewed;
  final bool codecPolicyReviewed;

  /// Insertable-streams / SFrame style media E2EE review.
  /// DTLS-SRTP transport encryption alone must never be
  /// labelled end-to-end encrypted.
  final bool mediaEncryptionReviewed;
}

PrepAssessment assessWebRtc(WebRtcEvidence e) {
  final out = <PrepBlocker>[];
  void add(bool ok, String code, String en, String bn) {
    if (!ok) out.add(_b(PrepArea.webrtc, code, en, bn));
  }

  final urls = e.iceServerUrls;
  add(
    urls.isNotEmpty && urls.every(isAcceptableIceServerUrl),
    'ice_config_missing_or_invalid',
    'No valid ICE server configuration (signalling only today)',
    'বৈধ ICE সার্ভার কনফিগারেশন নেই (আজ শুধু সিগন্যালিং)',
  );
  add(
    urls.any((u) => u.startsWith('turns:')),
    'turn_tls_missing',
    'No TURN over TLS (turns:) server configured',
    'TLS-এর ওপর TURN (turns:) সার্ভার কনফিগার করা নেই',
  );
  add(
    e.turnCredentialsShortLived,
    'turn_credentials_not_short_lived',
    'Short-lived TURN credentials not in place',
    'স্বল্পমেয়াদি TURN শংসাপত্র চালু নেই',
  );
  add(
    e.signallingDeviceBound,
    'signalling_not_device_bound',
    'Call signalling not bound to the enrolled device',
    'কল সিগন্যালিং নথিভুক্ত ডিভাইসে আবদ্ধ নয়',
  );
  add(
    e.consentUxReviewed,
    'consent_ux_unreviewed',
    'Camera/microphone consent UX not reviewed (both off by default)',
    'ক্যামেরা/মাইক্রোফোন সম্মতি UX পর্যালোচিত নয় (দুটোই ডিফল্টে বন্ধ)',
  );
  add(
    e.codecPolicyReviewed,
    'codec_policy_unreviewed',
    'Codec/bandwidth policy not reviewed',
    'কোডেক/ব্যান্ডউইথ নীতি পর্যালোচিত নয়',
  );
  add(
    e.mediaEncryptionReviewed,
    'media_encryption_unreviewed',
    'Media encryption not reviewed; no E2EE call claim',
    'মিডিয়া এনক্রিপশন পর্যালোচিত নয়; E2EE কলের দাবি নেই',
  );
  return PrepAssessment(PrepArea.webrtc, out);
}

// ---------------------------------------------------------------- P07

/// Aggregate honest report. Ready only when every area is
/// ready; the summary always names the blocker count so a
/// partial state can never be read as production ready.
class ProductionPrepReport {
  ProductionPrepReport(List<PrepAssessment> areas)
    : _areas = List.unmodifiable(areas);
  final List<PrepAssessment> _areas;
  List<PrepAssessment> get areas => _areas;

  int get blockerCount => _areas.fold(0, (sum, a) => sum + a.blockers.length);
  bool get isProductionReady =>
      _areas.isNotEmpty && _areas.every((a) => a.isReady);

  String get summaryEn => isProductionReady
      ? 'Production prep: all areas have their evidence'
      : 'Not production ready: $blockerCount blockers across '
            '${_areas.where((a) => !a.isReady).length} areas';
  String get summaryBn => isProductionReady
      ? 'প্রোডাকশন প্রস্তুতি: সব ক্ষেত্রে প্রমাণ আছে'
      : 'প্রোডাকশনের জন্য প্রস্তুত নয়: '
            '${_areas.where((a) => !a.isReady).length}টি ক্ষেত্রে '
            '$blockerCountটি বাধা';
}

/// Honest current state at P01–P08: every area blocked.
/// Flags stay off; nothing here is wired to a live claim.
ProductionPrepReport currentProductionPrep() {
  return ProductionPrepReport([
    assessEmulator(const EmulatorEvidence()),
    assessApk(const ApkEvidence()),
    assessKeystore(const KeystoreEvidence()),
    assessMlsProduction(
      MlsProductionEvidence(
        prep: MlsPrepReadiness.assess(
          engine: const UnavailableMlsEngine(),
          stateStore: FakeMlsStateStore(),
          gate: MlsFeatureGate.off,
          rosterAuthenticated: false,
        ),
      ),
    ),
    assessAttachments(const AttachmentEvidence()),
    assessWebRtc(const WebRtcEvidence()),
  ]);
}
