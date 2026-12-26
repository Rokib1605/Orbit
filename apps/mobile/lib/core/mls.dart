import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../m04/storage.dart' show StorageBackend;
import 'network.dart'
    show AddaEnvironment, EnvironmentConfig, RpcTransport, hasControlChars;

/// MA16 — MLS (RFC 9420) client-side encryption adapter boundary.
///
/// Contract: `docs/ADDA_MLS_CONTRACT.md` +
/// `docs/ADDA_MLS_COORDINATION.md` on `muse/adda-backend-next`
/// (fetched at f1b3a2b65b). Coordination boundary only: no
/// cryptography is implemented server-side, real messaging stays
/// disabled behind flag `a05` (default off, lab only) until a
/// reviewed MLS library, authenticated roster, secure local
/// storage and independent review pass (CP02).
///
/// This file invents NO cryptography. It defines the engine,
/// state-custody and coordination boundaries a reviewed library
/// (OpenMLS primary candidate; see MA16_MLS_EVALUATION.md) will
/// plug into, plus an explicitly synthetic fake for tests.
/// Private keys / epoch secrets / ratchet state never leave the
/// device and are never stored in ordinary plaintext storage.
/// There is no unencrypted fallback anywhere in this layer.

/// Pinned MTI ciphersuite (contract): the only suite a client
/// may advertise or register until a reviewed negotiation policy
/// exists. Experimental/PQ suites are rejected.
const int mlsCiphersuiteMti = 0x0001;
const String mlsCiphersuiteName =
    'MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519';

/// Contract blob limits: base64url, 1–65536 chars, opaque.
const int mlsBlobMaxChars = 65536;

bool isValidMlsBlob(String blob) =>
    blob.isNotEmpty &&
    blob.length <= mlsBlobMaxChars &&
    RegExp(r'^[A-Za-z0-9_-]+$').hasMatch(blob);

class MlsUnavailable implements Exception {
  final String message;
  const MlsUnavailable(this.message);
  @override
  String toString() => 'MlsUnavailable: $message';
}

/// Decryption failure. [userMessage] is deliberately limited;
/// [diagnosticCode] is non-sensitive. The ciphertext is never
/// surfaced as plaintext and there is no fallback decode.
class MlsDecryptFailure implements Exception {
  final String diagnosticCode;
  const MlsDecryptFailure(this.diagnosticCode);
  String get userMessage =>
      'This message could not be decrypted on this device.';
  @override
  String toString() => 'MlsDecryptFailure($diagnosticCode)';
}

/// Feature gate mirroring backend flag `a05`: default OFF,
/// synthetic lab only. Production private messaging additionally
/// requires a reviewed engine (see [MlsCoordinator]).
class MlsFeatureGate {
  final bool enabled;
  final bool labSynthetic;
  final AddaEnvironment environment;
  const MlsFeatureGate({
    this.enabled = false,
    this.labSynthetic = false,
    this.environment = AddaEnvironment.lab,
  });
  static const off = MlsFeatureGate();
  static const lab = MlsFeatureGate(enabled: true, labSynthetic: true);

  factory MlsFeatureGate.forEnvironment(
    EnvironmentConfig config, {
    bool requested = false,
    bool labSynthetic = false,
  }) => MlsFeatureGate(
    enabled: requested,
    labSynthetic: labSynthetic,
    environment: config.environment,
  );

  /// MA36: production forces MLS off regardless of constructor.
  /// MA63: `a05` is lab only (header + `FlagMirror`); staging
  /// requested-on previously leaked through the generic
  /// prototype resolver,
  /// which only forces production off.
  bool get effectiveEnabled => enabled && environment == AddaEnvironment.lab;
  bool get effectiveLabSynthetic => effectiveEnabled && labSynthetic;

  void assertEnabled() {
    if (!effectiveEnabled) {
      throw const MlsUnavailable(
        'MLS is disabled (flag a05 off); private messaging is '
        'not available in this build',
      );
    }
  }
}

/// Opaque MLS artefacts produced/consumed by the engine.
/// Blobs are base64url and opaque to server and UI alike.
class MlsKeyPackage {
  final String blob;
  final bool lastResort;
  const MlsKeyPackage(this.blob, {this.lastResort = false});
}

class MlsCommitResult {
  final String commitBlob;
  final Map<String, String> welcomesByDevice;
  const MlsCommitResult(this.commitBlob, {this.welcomesByDevice = const {}});
}

class MlsGroupState {
  final String room;
  final int epoch;
  final String rosterHash;
  final bool suspended;
  final List<String> memberDeviceIds;
  final int pendingRekeys;

  /// REV-04 roster hiding: `mls_state` returns the full roster
  /// only to a current roster device. A non-roster device gets
  /// empty members + zero pending rekeys. [rosterVisible] is
  /// false for that hidden form (and for any roster that does
  /// not contain this device, whose members are discarded, not
  /// retained): such a state is never sendable/established.
  final bool rosterVisible;

  /// REV-04: DM epoch-0 reset (`reset:true`). Local group
  /// state/secrets are wiped and sending fails closed until a
  /// fresh group/welcome establishes a new epoch.
  final bool reset;
  const MlsGroupState({
    required this.room,
    required this.epoch,
    required this.rosterHash,
    required this.suspended,
    required this.memberDeviceIds,
    required this.pendingRekeys,
    this.rosterVisible = true,
    this.reset = false,
  });
}

/// The reviewed-library boundary. A real implementation wraps
/// OpenMLS (or fallback) via FFI built from pinned source in
/// Adda CI. [isReviewed] must be true only for that build;
/// UI encryption indicators key off it.
abstract interface class MlsEngine {
  bool get isReviewed;
  String get label;
  int get ciphersuite;

  /// Generate/load this device's MLS credential, bound to the
  /// enrolled P-256 device-key [credentialThumbprint].
  Future<void> ensureCredential({
    required String accountId,
    required String deviceId,
    required String credentialThumbprint,
  });

  Future<MlsKeyPackage> createKeyPackage({bool lastResort = false});
  Future<void> createGroup(String room);
  Future<MlsCommitResult> addMembers(
    String room,
    List<({String accountId, String deviceId, String keyPackage})> members,
  );
  Future<MlsCommitResult> removeMembers(String room, List<String> deviceIds);
  Future<void> processWelcome(String room, String welcomeBlob, int epoch);
  Future<void> processCommit(String room, String commitBlob, int epochFrom);
  Future<String> encrypt(String room, String plaintext);
  Future<String> decrypt(String room, String envelope);
  Future<void> wipeGroup(String room);
}

/// Default engine: no library integrated yet. Fails honestly;
/// never fabricates keys, packages or ciphertext.
class UnavailableMlsEngine implements MlsEngine {
  const UnavailableMlsEngine();
  Never _fail() => throw const MlsUnavailable(
    'No reviewed MLS library is integrated in this build; '
    'encryption is not available',
  );
  @override
  bool get isReviewed => false;
  @override
  String get label => 'MLS library not integrated';
  @override
  int get ciphersuite => mlsCiphersuiteMti;
  @override
  Future<void> ensureCredential({
    required String accountId,
    required String deviceId,
    required String credentialThumbprint,
  }) async => _fail();
  @override
  Future<MlsKeyPackage> createKeyPackage({bool lastResort = false}) async =>
      _fail();
  @override
  Future<void> createGroup(String room) async => _fail();
  @override
  Future<MlsCommitResult> addMembers(
    String room,
    List<({String accountId, String deviceId, String keyPackage})> members,
  ) async => _fail();
  @override
  Future<MlsCommitResult> removeMembers(
    String room,
    List<String> deviceIds,
  ) async => _fail();
  @override
  Future<void> processWelcome(String room, String w, int epoch) async =>
      _fail();
  @override
  Future<void> processCommit(String room, String c, int epochFrom) async =>
      _fail();
  @override
  Future<String> encrypt(String room, String plaintext) async => _fail();
  @override
  Future<String> decrypt(String room, String envelope) async => _fail();
  @override
  Future<void> wipeGroup(String room) async {}
}

/// SYNTHETIC fake for tests/lab only. Deterministic base64
/// artefacts — this is NOT encryption and must never be
/// presented as such ([isReviewed] is false, so indicators and
/// production sends stay off).
class FakeMlsEngine implements MlsEngine {
  int _counter = 0;
  final Set<String> groups = {};
  final Map<String, int> epochs = {};
  bool credentialReady = false;

  @override
  bool get isReviewed => false;
  @override
  String get label => 'Synthetic MLS fake — not encryption';
  @override
  int get ciphersuite => mlsCiphersuiteMti;

  String _blob(String kind, String seed) => base64Url
      .encode(utf8.encode('synthetic-mls:$kind:$seed:${_counter++}'))
      .replaceAll('=', '');

  @override
  Future<void> ensureCredential({
    required String accountId,
    required String deviceId,
    required String credentialThumbprint,
  }) async {
    if (credentialThumbprint.length != 43) {
      throw const MlsUnavailable('credential thumbprint must be 43 chars');
    }
    credentialReady = true;
  }

  @override
  Future<MlsKeyPackage> createKeyPackage({bool lastResort = false}) async =>
      MlsKeyPackage(_blob('kp', '$lastResort'), lastResort: lastResort);

  @override
  Future<void> createGroup(String room) async {
    groups.add(room);
    epochs[room] = 0;
  }

  @override
  Future<MlsCommitResult> addMembers(
    String room,
    List<({String accountId, String deviceId, String keyPackage})> members,
  ) async {
    for (final m in members) {
      if (!isValidMlsBlob(m.keyPackage)) {
        throw const MlsDecryptFailure('invalid_key_package');
      }
    }
    epochs[room] = (epochs[room] ?? 0) + 1;
    return MlsCommitResult(
      _blob('commit', room),
      welcomesByDevice: {
        for (final m in members) m.deviceId: _blob('welcome', m.deviceId),
      },
    );
  }

  @override
  Future<MlsCommitResult> removeMembers(
    String room,
    List<String> deviceIds,
  ) async {
    epochs[room] = (epochs[room] ?? 0) + 1;
    return MlsCommitResult(_blob('commit', room));
  }

  @override
  Future<void> processWelcome(String room, String w, int epoch) async {
    if (!isValidMlsBlob(w)) {
      throw const MlsDecryptFailure('invalid_welcome');
    }
    groups.add(room);
    epochs[room] = epoch;
  }

  @override
  Future<void> processCommit(String room, String c, int epochFrom) async {
    if (!isValidMlsBlob(c)) {
      throw const MlsDecryptFailure('invalid_commit');
    }
    epochs[room] = epochFrom + 1;
  }

  @override
  Future<String> encrypt(String room, String plaintext) async => base64Url
      .encode(utf8.encode('synthetic-mls:msg:$room:$plaintext'))
      .replaceAll('=', '');

  @override
  Future<String> decrypt(String room, String envelope) async {
    try {
      final text = utf8.decode(base64Url.decode(base64Url.normalize(envelope)));
      final prefix = 'synthetic-mls:msg:$room:';
      if (!text.startsWith(prefix)) {
        throw const MlsDecryptFailure('wrong_room_or_corrupt');
      }
      return text.substring(prefix.length);
    } on MlsDecryptFailure {
      rethrow;
    } catch (_) {
      throw const MlsDecryptFailure('malformed_envelope');
    }
  }

  @override
  Future<void> wipeGroup(String room) async {
    groups.remove(room);
    epochs.remove(room);
  }
}

/// Custody for MLS private state (keys/epoch secrets/ratchet).
/// Implementations must keep it Keystore-wrapped; ordinary
/// storage may hold only wrapped blobs. Never plaintext.
abstract interface class MlsStateStore {
  bool get isKeystoreBacked;
  String get label;
  Future<void> save(String accountId, String room, String state);
  Future<String?> load(String accountId, String room);
  Future<void> wipeRoom(String accountId, String room);
  Future<void> wipeAccount(String accountId);
}

/// Test/lab fake: in-memory, explicitly not secure.
class FakeMlsStateStore implements MlsStateStore {
  final Map<String, String> _states = {};
  @override
  bool get isKeystoreBacked => false;
  @override
  String get label => 'Fake MLS state store — not secure storage';
  String _key(String a, String r) => '$a\u0000$r';
  @override
  Future<void> save(String a, String r, String s) async {
    // MA68: state custody is bounded even in the fake, so a
    // corrupt oversized state cannot be stored/resurrected.
    if (s.isEmpty || s.length > 262144) {
      throw const MlsUnavailable('MLS state exceeds size bound');
    }
    if (_states.length >= 1000 && !_states.containsKey(_key(a, r))) {
      throw const MlsUnavailable('MLS state store is full');
    }
    _states[_key(a, r)] = s;
  }

  @override
  Future<String?> load(String a, String r) async {
    final state = _states[_key(a, r)];
    if (state != null && (state.isEmpty || state.length > 262144)) {
      _states.remove(_key(a, r));
      return null;
    }
    return state;
  }

  @override
  Future<void> wipeRoom(String a, String r) async => _states.remove(_key(a, r));
  @override
  Future<void> wipeAccount(String a) async =>
      _states.removeWhere((k, _) => k.startsWith('$a\u0000'));
}

/// Keystore-wrapped state store over the MA15 native channel
/// (`adda/secure_vault`). Throws honestly when the native side
/// is absent; never falls back to plaintext.
class KeystoreMlsStateStore implements MlsStateStore {
  final StorageBackend blobs;
  static const _channel = MethodChannel('adda/secure_vault');
  const KeystoreMlsStateStore(this.blobs);
  @override
  bool get isKeystoreBacked => true;
  @override
  String get label => 'Android Keystore-wrapped MLS state (native pending)';

  static String _enc(String s) =>
      base64Url.encode(utf8.encode(s)).replaceAll('=', '');
  static String blobKey(String a, String r) =>
      'adda.ma16.mls.${_enc(a)}.${_enc(r)}';
  static String keyAlias(String a) => 'adda-mls-$a';

  Future<String> _native(String method, Map<String, String> args) async {
    try {
      final result = await _channel.invokeMethod<String>(method, args);
      if (result == null) {
        throw const MlsUnavailable('native vault returned nothing');
      }
      return result;
    } on MissingPluginException {
      throw const MlsUnavailable(
        'Native Keystore vault is not implemented in this build; '
        'MLS state was NOT stored',
      );
    } on PlatformException catch (e) {
      // MA53: never surface a native message verbatim — it
      // could echo wrapped state; the code alone is enough.
      throw MlsUnavailable('native vault error (${e.code})');
    }
  }

  @override
  Future<void> save(String a, String r, String state) async {
    if (state.isEmpty || state.length > 262144) {
      throw const MlsUnavailable('MLS state exceeds size bound');
    }
    final wrapped = await _native('wrap', {
      'alias': keyAlias(a),
      'plaintext': state,
    });
    await blobs.write(blobKey(a, r), wrapped);
  }

  @override
  Future<String?> load(String a, String r) async {
    final wrapped = await blobs.read(blobKey(a, r));
    if (wrapped == null) return null;
    if (wrapped.isEmpty ||
        wrapped.length > 262144 ||
        hasControlChars(wrapped)) {
      // MA68: corrupt wrapped residue is cleared and reads
      // as no state — never handed to the unwrapper or
      // resurrected as group secrets on every launch.
      try {
        await blobs.delete(blobKey(a, r));
      } catch (_) {}
      return null;
    }
    return _native('unwrap', {'alias': keyAlias(a), 'wrapped': wrapped});
  }

  @override
  Future<void> wipeRoom(String a, String r) => blobs.delete(blobKey(a, r));

  @override
  Future<void> wipeAccount(String a) async {
    final prefix = 'adda.ma16.mls.${_enc(a)}.';
    for (final key in await blobs.keys()) {
      if (key.startsWith(prefix)) await blobs.delete(key);
    }
  }
}

enum EncryptionIndicator { notEstablished, syntheticOnly, established }

/// Coordinates engine + backend coordination ops per contract.
/// All server blobs are opaque; the server never sees private
/// keys, epoch secrets or plaintext.
class MlsCoordinator {
  final MlsEngine engine;
  final MlsStateStore stateStore;
  final RpcTransport rpc;
  final MlsFeatureGate gate;
  final String accountId;
  final String deviceId;
  final String credentialThumbprint;
  final void Function(String room)? onSyncNeeded;

  final Map<String, MlsGroupState> _groups = {};

  /// MA62: seen-id replay caches are bounded FIFO (insertion
  /// order): at capacity the oldest id is evicted, never a
  /// clear-all (which would reopen replay for every recent id).
  final int seenIdCap;
  final Set<String> _seenMessageIds = {};
  final Set<String> _seenWelcomeKeys = {};

  void _rememberSeen(Set<String> seen, String id) {
    if (seen.contains(id)) return;
    while (seen.length >= seenIdCap && seen.isNotEmpty) {
      seen.remove(seen.first);
    }
    seen.add(id);
  }

  final Set<String> _tombstones = {};
  bool lastResortRotationNeeded = false;

  MlsCoordinator({
    required this.engine,
    required this.stateStore,
    required this.rpc,
    required this.accountId,
    required this.deviceId,
    required this.credentialThumbprint,
    this.gate = MlsFeatureGate.off,
    this.onSyncNeeded,
    this.seenIdCap = 10000,
  }) : assert(seenIdCap > 0);

  MlsGroupState? groupState(String room) => _groups[room];
  bool isTombstoned(String room) => _tombstones.contains(room);

  /// Indicator is `established` ONLY with a reviewed engine, an
  /// established non-suspended group epoch and gate on. Synthetic
  /// paths can never show a lock/E2EE claim.
  EncryptionIndicator indicatorFor(String room) {
    final group = _groups[room];
    if (!gate.effectiveEnabled ||
        group == null ||
        group.suspended ||
        group.reset ||
        !group.rosterVisible) {
      return EncryptionIndicator.notEstablished;
    }
    if (!engine.isReviewed) return EncryptionIndicator.syntheticOnly;
    return EncryptionIndicator.established;
  }

  Future<void> ensureCredential() async {
    gate.assertEnabled();
    await engine.ensureCredential(
      accountId: accountId,
      deviceId: deviceId,
      credentialThumbprint: credentialThumbprint,
    );
  }

  /// Keep ≥5 unexpired non-last-resort packages stocked
  /// (contract `replenish` when stock < 5).
  Future<int> replenishKeyPackages({int targetStock = 5}) async {
    gate.assertEnabled();
    // MA53: a nonsensical target or a server that never
    // reports progress must not loop minting key packages.
    if (targetStock < 0 || targetStock > 100) {
      throw const MlsUnavailable('Invalid key package target stock');
    }
    int parseStock(Object? raw, int fallback) {
      if (raw == null) return fallback;
      if (raw is! int || raw < 0 || raw > 100000) {
        throw const MlsUnavailable('Malformed key package stock');
      }
      return raw;
    }

    final status = await rpc('mls_key_package_status', {});
    if (status is! Map) {
      throw const MlsUnavailable('Malformed key package status');
    }
    var stock = parseStock(status['stock'], 0);
    final replenishRaw = status['replenish'];
    if (replenishRaw != null && replenishRaw is! bool) {
      throw const MlsUnavailable('Malformed key package status');
    }
    final replenish = replenishRaw == true;
    if (!replenish && stock >= targetStock) return stock;
    var attempts = 0;
    while (stock < targetStock) {
      if (++attempts > targetStock + 5) {
        throw const MlsUnavailable(
          'Key package stock did not increase; stopping',
        );
      }
      final pkg = await engine.createKeyPackage();
      if (!isValidMlsBlob(pkg.blob)) {
        throw const MlsUnavailable('engine produced invalid key package');
      }
      final result = await rpc('mls_key_package_register', {
        'package': pkg.blob,
        'ttlMinutes': 43200,
        'ciphersuite': mlsCiphersuiteMti,
        'credentialThumbprint': credentialThumbprint,
      });
      if (result is! Map) {
        throw const MlsUnavailable('Malformed key package register');
      }
      stock = parseStock(result['stock'], stock + 1);
    }
    return stock;
  }

  Future<({String package, bool lastResort})> claimKeyPackage(
    String targetDeviceId,
  ) async {
    gate.assertEnabled();
    final result = await rpc('mls_key_package_claim', {
      'deviceId': targetDeviceId,
    });
    if (result is! Map ||
        result['package'] is! String ||
        !isValidMlsBlob(result['package'] as String) ||
        (result['lastResort'] != null && result['lastResort'] is! bool)) {
      throw const MlsUnavailable('Malformed key package claim');
    }
    final lastResort = result['lastResort'] == true;
    if (lastResort && targetDeviceId == deviceId) {
      // Own last-resort package was handed out unconsumed;
      // rotate as soon as possible (contract).
      lastResortRotationNeeded = true;
    }
    return (package: result['package'] as String, lastResort: lastResort);
  }

  Future<MlsGroupState> createGroup(String room) async {
    gate.assertEnabled();
    await engine.createGroup(room);
    final result = await rpc('mls_group_create', {'room': room});
    return _record(room, result, [deviceId], expectedEpoch: 0);
  }

  static bool _validId(Object? v) =>
      v is String &&
      v.isNotEmpty &&
      v.length <= 128 &&
      v.trim() == v &&
      !hasControlChars(v);

  /// Strict create/commit result {room, epoch, rosterHash,
  /// suspended}: wrong types/room fail closed instead of
  /// defaulting to epoch 0 / empty hash (which read as an
  /// established group).
  MlsGroupState _record(
    String room,
    Map<dynamic, dynamic> result,
    List<String> members, {
    required int expectedEpoch,
  }) {
    final epoch = result['epoch'];
    final rosterHash = result['rosterHash'];
    final suspended = result['suspended'];
    // MA62 (Muse 1): unknown fields fail closed, and the epoch
    // is exactly the expected one — create/reset at 0 only, a
    // commit at prior+1 only. A skipped/replayed epoch is not
    // adopted as the group state.
    if (result.length != 4 ||
        !result.keys.every(
          {'room', 'epoch', 'rosterHash', 'suspended'}.contains,
        ) ||
        epoch != expectedEpoch ||
        result['room'] != room ||
        epoch is! int ||
        epoch < 0 ||
        rosterHash is! String ||
        rosterHash.isEmpty ||
        rosterHash.length > 256 ||
        hasControlChars(rosterHash) ||
        suspended is! bool) {
      throw const MlsUnavailable('Malformed MLS group response');
    }
    final prior = _groups[room];
    final state = MlsGroupState(
      room: room,
      epoch: epoch,
      rosterHash: rosterHash,
      suspended: suspended,
      memberDeviceIds: members,
      pendingRekeys: prior?.pendingRekeys ?? 0,
      rosterVisible: members.contains(deviceId),
    );
    _groups[room] = state;
    return state;
  }

  /// REV-04 `mls_state` exact parse. Full roster only for a
  /// current roster device; the hidden form is empty members +
  /// zero pending rekeys. A roster not containing this device
  /// is discarded (privacy) and marked not visible. `reset:
  /// true` is valid only at epoch 0 and wipes local group
  /// state. Unknown fields / wrong types fail closed.
  /// (`pendingRekeys` absent is tolerated as 0 for pre-REV-04
  /// lab fakes; when present it must be an exact int.)
  Future<MlsGroupState> refreshState(String room) async {
    gate.assertEnabled();
    final result = await rpc('mls_state', {'room': room});
    Never bad() => throw const MlsUnavailable('Malformed MLS state response');
    if (result is! Map) bad();
    const fields = {
      'room',
      'epoch',
      'rosterHash',
      'suspended',
      'members',
      'pendingRekeys',
      'reset',
    };
    if (!result.keys.every(fields.contains)) bad();
    final epoch = result['epoch'];
    final rosterHash = result['rosterHash'];
    final suspended = result['suspended'];
    final pending = result['pendingRekeys'] ?? 0;
    final reset = result['reset'] ?? false;
    if (result['room'] != room ||
        epoch is! int ||
        epoch < 0 ||
        epoch > 1000000000 ||
        rosterHash is! String ||
        rosterHash.isEmpty ||
        rosterHash.length > 256 ||
        hasControlChars(rosterHash) ||
        suspended is! bool ||
        pending is! int ||
        pending < 0 ||
        reset is! bool ||
        (reset && epoch != 0)) {
      bad();
    }
    final rawMembers = result['members'];
    if (rawMembers is! List || rawMembers.length > 1000) bad();
    final members = <String>[];
    for (final m in rawMembers) {
      if (m is! Map ||
          m.length != 2 ||
          !_validId(m['accountId']) ||
          !_validId(m['deviceId']) ||
          members.contains(m['deviceId'])) {
        bad();
      }
      // MA53: this device id bound to another account is not
      // our roster membership, however it is labelled.
      if (m['deviceId'] == deviceId && m['accountId'] != accountId) {
        bad();
      }
      members.add(m['deviceId'] as String);
    }
    // MA53: epochs never roll back outside an explicit
    // epoch-0 reset; a lower epoch is a replay/downgrade.
    final prior = _groups[room];
    if (!reset && prior != null && epoch < prior.epoch) bad();
    if (pending > 100000) bad();
    final visible = members.contains(deviceId);
    if (!visible && pending != 0) {
      // Hidden form is defined as zero pending; anything else
      // is a contract violation, not a roster to trust.
      bad();
    }
    final state = MlsGroupState(
      room: room,
      epoch: epoch,
      rosterHash: rosterHash,
      suspended: reset ? true : suspended,
      // Discard a roster we are not on: do not retain other
      // devices' ids from a response that should have hidden
      // them. A reset retains no roster at all.
      memberDeviceIds: visible && !reset ? members : const [],
      pendingRekeys: reset ? 0 : pending,
      rosterVisible: visible && !reset,
      reset: reset,
    );
    if (reset) {
      // Epoch-0 reset: prior secrets/epoch are gone. MA53:
      // fail closed locally BEFORE wiping, so a wipe failure
      // cannot leave the old group sendable.
      _groups.remove(room);
      _joinEpochs.remove(room);
      _tombstones.add(room);
      await engine.wipeGroup(room);
      await stateStore.wipeRoom(accountId, room);
      return state;
    }
    _groups[room] = state;
    return state;
  }

  /// Fail closed while suspended or on epoch mismatch
  /// (contract `assertSendAllowed`).
  void assertSendAllowed(String room, int epoch) {
    gate.assertEnabled();
    final group = _groups[room];
    if (group == null) {
      throw const MlsUnavailable('MLS group not established for this room');
    }
    if (group.reset || !group.rosterVisible) {
      // REV-04: hidden-roster / reset state is not membership;
      // never send on the strength of it.
      throw const MlsUnavailable(
        'This device is not on the group roster; sending is '
        'disabled until it is added and welcomed',
      );
    }
    if (group.suspended) {
      throw const MlsUnavailable(
        'Group suspended pending rekey; sending is disabled',
      );
    }
    if (group.epoch != epoch) {
      throw MlsUnavailable(
        'Epoch mismatch (local $epoch, group ${group.epoch}); sync required',
      );
    }
  }

  Future<MlsGroupState> addMembers(
    String room,
    List<({String accountId, String deviceId})> targets,
  ) async {
    gate.assertEnabled();
    final group = _groups[room] ?? await refreshState(room);
    if (!group.rosterVisible || group.reset) {
      throw const MlsUnavailable(
        'This device is not on the group roster; it cannot '
        'add members',
      );
    }
    final claimed =
        <({String accountId, String deviceId, String keyPackage})>[];
    for (final t in targets) {
      final claim = await claimKeyPackage(t.deviceId);
      claimed.add((
        accountId: t.accountId,
        deviceId: t.deviceId,
        keyPackage: claim.package,
      ));
    }
    final commit = await engine.addMembers(room, claimed);
    final result = await rpc('mls_commit', {
      'room': room,
      'commitId': 'commit-$room-${group.epoch}-$deviceId',
      'epoch': group.epoch,
      'commit': commit.commitBlob,
      'add': [
        for (final t in targets)
          {'accountId': t.accountId, 'deviceId': t.deviceId},
      ],
    });
    final next = _record(room, result, [
      ...group.memberDeviceIds,
      for (final t in targets) t.deviceId,
    ], expectedEpoch: group.epoch + 1);
    // Only the committing device queues welcomes, for devices
    // admitted in this epoch (contract).
    for (final entry in commit.welcomesByDevice.entries) {
      await rpc('mls_welcome_queue', {
        'room': room,
        'deviceId': entry.key,
        'epoch': next.epoch,
        'welcome': entry.value,
      });
    }
    return next;
  }

  /// REV-02 removal state for UI surfacing: devices removed
  /// per room in this session, plus the last honest notice.
  /// Flag-off/lab only like the rest of MLS; a removal is
  /// recorded only after the server accepts the commit.
  final Map<String, List<String>> removedDevicesByRoom = {};
  String? lastRemovalNotice;

  Future<MlsGroupState> removeMembers(
    String room,
    List<String> deviceIds,
  ) async {
    gate.assertEnabled();
    final group = _groups[room] ?? await refreshState(room);
    if (!group.rosterVisible || group.reset) {
      throw const MlsUnavailable(
        'This device is not on the group roster; it cannot '
        'remove members',
      );
    }
    final commit = await engine.removeMembers(room, deviceIds);
    final result = await rpc('mls_commit', {
      'room': room,
      'commitId': 'commit-$room-${group.epoch}-$deviceId',
      'epoch': group.epoch,
      'commit': commit.commitBlob,
      'remove': deviceIds,
    });
    final next = _record(room, result, [
      for (final d in group.memberDeviceIds)
        if (!deviceIds.contains(d)) d,
    ], expectedEpoch: group.epoch + 1);
    removedDevicesByRoom[room] = [...?removedDevicesByRoom[room], ...deviceIds];
    lastRemovalNotice =
        'Removed ${deviceIds.length} device(s) from this '
        'group (epoch ${next.epoch}). Removed devices cannot '
        'read new messages.';
    return next;
  }

  /// Claim + process welcomes addressed to this device.
  /// Recovery/new devices join at the current epoch only and
  /// cannot read prior messages (contract).
  Future<int> claimWelcomes() async {
    gate.assertEnabled();
    final result = await rpc('mls_welcome_claim', {});
    // REV-03 contract: result is a BARE ARRAY
    // [{id, room, epoch, welcome}], not {welcomes:[...]}.
    // Exact fields only; anything else fails closed.
    if (result is! List || result.length > 100) {
      throw const MlsUnavailable('Malformed welcome claim response');
    }
    // MA41: validate the WHOLE batch before processing any
    // entry — previously a malformed tail entry threw after
    // earlier welcomes had already joined groups (partial
    // state), negative epochs / empty room / empty welcome
    // were accepted, and an id was marked seen BEFORE
    // processWelcome, so a processing failure lost that
    // welcome forever (retry claims skipped it).
    final entries = <({String id, String room, int epoch, String welcome})>[];
    for (final w in result) {
      if (w is! Map ||
          w.length != 4 ||
          w['id'] is! String ||
          (w['id'] as String).isEmpty ||
          (w['id'] as String).length > 128 ||
          hasControlChars(w['id'] as String) ||
          w['room'] is! String ||
          (w['room'] as String).isEmpty ||
          (w['room'] as String).length > 128 ||
          hasControlChars(w['room'] as String) ||
          w['epoch'] is! int ||
          (w['epoch'] as int) < 0 ||
          w['welcome'] is! String ||
          (w['welcome'] as String).isEmpty ||
          (w['welcome'] as String).length > 262144 ||
          !RegExp(r'^[A-Za-z0-9_-]+={0,2}$').hasMatch(w['welcome'] as String)) {
        throw const MlsUnavailable('Malformed welcome entry');
      }
      entries.add((
        id: w['id'] as String,
        room: w['room'] as String,
        epoch: w['epoch'] as int,
        welcome: w['welcome'] as String,
      ));
    }
    var processed = 0;
    final batchSeen = <String>{};
    for (final entry in entries) {
      // Dedupe by welcome id (contract), in one batch or
      // across claims: processed exactly once. The id is
      // marked seen only AFTER successful processing, so a
      // failure leaves it claimable on retry.
      if (_seenWelcomeKeys.contains(entry.id) || !batchSeen.add(entry.id)) {
        continue;
      }
      await engine.processWelcome(entry.room, entry.welcome, entry.epoch);
      _rememberSeen(_seenWelcomeKeys, entry.id);
      _tombstones.remove(entry.room);
      await refreshState(entry.room);
      processed++;
    }
    return processed;
  }

  /// Offline catch-up: process commits in epoch order, fail
  /// closed on gaps (contract).
  Future<int> catchUpCommits(String room) async {
    gate.assertEnabled();
    final group = _groups[room] ?? await refreshState(room);
    if (!group.rosterVisible || group.reset) {
      throw const MlsUnavailable(
        'This device is not on the group roster; commit '
        'catch-up is unavailable',
      );
    }
    var cursor = group.epoch - 1;
    var processed = 0;
    while (true) {
      final result = await rpc('mls_commit_fetch', {
        'room': room,
        'afterEpoch': cursor,
        'limit': 50,
      });
      // MA44: bound + type-check before processing any commit.
      // The requested limit is 50; a longer/non-list page, a
      // non-map entry, a non-int epoch or a non-string/oversized
      // commit blob fails closed instead of crashing on a cast
      // or processing an unbounded batch.
      final rawCommits = result is Map ? result['commits'] : null;
      if (rawCommits is! List || rawCommits.length > 50) {
        throw const MlsUnavailable('Malformed commit fetch response');
      }
      final commits = rawCommits;
      if (commits.isEmpty) break;
      // Validate the WHOLE page (shape + epoch contiguity)
      // before processing any commit: a malformed/gapped tail
      // must not leave a partially-applied page behind.
      final entries = <({int epochFrom, String commit})>[];
      var expected = cursor + 1;
      for (final c in commits) {
        if (c is! Map ||
            c['epochFrom'] is! int ||
            c['commit'] is! String ||
            !isValidMlsBlob(c['commit'] as String)) {
          throw const MlsUnavailable('Malformed commit entry');
        }
        final epochFrom = c['epochFrom'] as int;
        if (epochFrom != expected) {
          onSyncNeeded?.call(room);
          throw MlsUnavailable(
            'Commit gap: expected epoch $expected, got $epochFrom; '
            'failing closed',
          );
        }
        expected++;
        entries.add((epochFrom: epochFrom, commit: c['commit'] as String));
      }
      for (final entry in entries) {
        await engine.processCommit(room, entry.commit, entry.epochFrom);
        cursor = entry.epochFrom;
        processed++;
      }
      if (commits.length < 50) break;
    }
    if (processed > 0) await refreshState(room);
    return processed;
  }

  /// Encrypt for sending. Production requires a reviewed
  /// engine; synthetic lab envelopes are labelled by the
  /// indicator and never claim encryption.
  Future<String> encryptMessage(String room, String plaintext) async {
    final group = _groups[room];
    if (group == null) {
      throw const MlsUnavailable('MLS group not established for this room');
    }
    assertSendAllowed(room, group.epoch);
    if (!engine.isReviewed && !gate.effectiveLabSynthetic) {
      throw const MlsUnavailable(
        'Private messaging is disabled until a reviewed MLS '
        'library is integrated and independently tested',
      );
    }
    if (plaintext.length > 65536) {
      throw const MlsUnavailable('message exceeds size bound');
    }
    return engine.encrypt(room, plaintext);
  }

  /// Decrypt with duplicate/replay protection. Failures throw
  /// [MlsDecryptFailure], trigger sync/recovery, and never
  /// return ciphertext or a plaintext fallback.
  Future<String> decryptMessage(
    String room,
    String messageId,
    String envelope, {
    required int epoch,
  }) async {
    gate.assertEnabled();
    final group = _groups[room];
    if (messageId.isEmpty ||
        messageId.length > 128 ||
        hasControlChars(messageId) ||
        envelope.isEmpty ||
        envelope.length > mlsBlobMaxChars) {
      throw const MlsDecryptFailure('malformed_envelope');
    }
    if (group == null ||
        _tombstones.contains(room) ||
        group.reset ||
        !group.rosterVisible) {
      onSyncNeeded?.call(room);
      throw const MlsDecryptFailure('group_not_established');
    }
    if (epoch < group.epoch && _joinedAtEpoch(room) > epoch) {
      // Joined after this epoch (recovery/new device): prior
      // history keys are never restored.
      throw const MlsDecryptFailure('prior_epoch_not_available');
    }
    if (_seenMessageIds.contains(messageId)) {
      throw const MlsDecryptFailure('duplicate_or_replay');
    }
    try {
      final plaintext = await engine.decrypt(room, envelope);
      if (plaintext.length > 262144) {
        // MA68: a corrupt engine/state returning unbounded
        // plaintext fails closed; the id is not marked seen.
        throw const MlsDecryptFailure('oversized_plaintext');
      }
      _rememberSeen(_seenMessageIds, messageId);
      return plaintext;
    } on MlsDecryptFailure {
      onSyncNeeded?.call(room);
      rethrow;
    }
  }

  final Map<String, int> _joinEpochs = {};
  int _joinedAtEpoch(String room) => _joinEpochs[room] ?? 0;

  /// Record join epoch after welcome processing/recovery.
  void noteJoinedAtEpoch(String room, int epoch) {
    if (epoch < 0 || epoch > 1000000000) return;
    _joinEpochs[room] = epoch;
  }

  /// Device revocation/removal: wipe group secrets, keep only
  /// tombstone metadata (coordination contract).
  Future<void> handleRevoked(String room) async {
    // MA53: tombstone first — a wipe failure must not leave
    // the group sendable/decryptable.
    _groups.remove(room);
    _joinEpochs.remove(room);
    _tombstones.add(room);
    await engine.wipeGroup(room);
    await stateStore.wipeRoom(accountId, room);
  }

  /// Human-comparable device trust fingerprint from the
  /// enrolled credential thumbprint (grouped, no secrets).
  static String trustFingerprint(String credentialThumbprint) {
    final clean = credentialThumbprint.replaceAll(RegExp(r'[^A-Za-z0-9]'), '');
    final groups = <String>[];
    for (var i = 0; i < clean.length; i += 4) {
      groups.add(clean.substring(i, (i + 4).clamp(0, clean.length)));
    }
    return groups.join(' ');
  }

  static bool fingerprintsMatch(String a, String b) {
    final x = a.replaceAll(' ', '');
    final y = b.replaceAll(' ', '');
    return x.isNotEmpty && x == y;
  }
}

/// Encryption badge: a lock + "End-to-end encrypted" appears
/// ONLY in the established (reviewed) state.
class MlsEncryptionBadge extends StatelessWidget {
  final EncryptionIndicator indicator;
  const MlsEncryptionBadge({super.key, required this.indicator});

  @override
  Widget build(BuildContext context) {
    return switch (indicator) {
      EncryptionIndicator.established => const Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(Icons.lock, size: 14),
          SizedBox(width: 4),
          Text('End-to-end encrypted'),
        ],
      ),
      EncryptionIndicator.syntheticOnly => const Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(Icons.science_outlined, size: 14),
          SizedBox(width: 4),
          Text('Synthetic — not encrypted'),
        ],
      ),
      EncryptionIndicator.notEstablished => const Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(Icons.lock_open_outlined, size: 14),
          SizedBox(width: 4),
          Text('Encryption not established'),
        ],
      ),
    };
  }
}

/// REV-02 MLS member-removal UI (flag-off/lab): surfaces group
/// members, removed devices and the last removal notice.
/// Removal actions exist only when the MLS gate is effectively
/// on; otherwise the panel is an honest disabled label and no
/// removal is simulated.
class MlsMemberRemovalPanel extends StatefulWidget {
  final MlsCoordinator coordinator;
  final String room;
  const MlsMemberRemovalPanel({
    super.key,
    required this.coordinator,
    required this.room,
  });

  @override
  State<MlsMemberRemovalPanel> createState() => _MlsMemberRemovalPanelState();
}

class _MlsMemberRemovalPanelState extends State<MlsMemberRemovalPanel> {
  String? _error;
  bool _busy = false;

  @override
  Widget build(BuildContext context) {
    final c = widget.coordinator;
    final group = c.groupState(widget.room);
    final removed = c.removedDevicesByRoom[widget.room] ?? const <String>[];
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              // MA65: never title the panel "Encrypted" while
              // the gate is off / no group is established.
              c.gate.effectiveEnabled && group != null
                  ? 'Encrypted group members'
                  : 'Encryption group members',
              style: const TextStyle(fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 4),
            if (!c.gate.effectiveEnabled)
              const Text(
                'MLS is off in this build — member removal is '
                'not available and nothing was changed.',
                key: Key('ma36-mls-removal-off'),
              )
            else if (group == null)
              const Text('Encryption group not established for this room.')
            else ...[
              Text(
                'Epoch ${group.epoch}'
                '${group.suspended ? ' · suspended pending rekey' : ''}',
              ),
              for (final d in group.memberDeviceIds)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text(d == c.deviceId ? '$d (this device)' : d),
                  trailing: d == c.deviceId
                      ? null
                      : OutlinedButton(
                          key: Key('ma36-mls-remove-$d'),
                          onPressed: _busy
                              ? null
                              : () async {
                                  setState(() {
                                    _busy = true;
                                    _error = null;
                                  });
                                  try {
                                    await c.removeMembers(widget.room, [d]);
                                  } catch (e) {
                                    _error =
                                        'Removal failed — member was '
                                        'not removed. ($e)';
                                  } finally {
                                    if (mounted) {
                                      setState(() => _busy = false);
                                    }
                                  }
                                },
                          child: const Text('Remove'),
                        ),
                ),
            ],
            if (removed.isNotEmpty)
              Text(
                'Removed: ${removed.join(', ')}',
                key: const Key('ma36-mls-removed'),
              ),
            if (c.lastRemovalNotice != null) Text(c.lastRemovalNotice!),
            if (_error != null) Text(_error!),
          ],
        ),
      ),
    );
  }
}
