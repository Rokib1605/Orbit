import 'dart:convert';

import 'package:flutter/services.dart';

import '../m04/storage.dart' show StorageBackend;

/// P17-P20 actual implementation (priority 3-5), fail-closed.
/// No reviewed MLS library, no SQLCipher, no media bytes and no
/// FCM dispatch exist yet; nothing here claims otherwise.

typedef WrapFn = Future<String> Function(String alias, String plaintext);
typedef UnwrapFn = Future<String> Function(String alias, String blob);

class SecureDbUnavailable implements Exception {
  final String code;
  const SecureDbUnavailable(this.code);
  @override
  String toString() => 'SecureDbUnavailable($code)';
}

/// P17: secure local record store. Every record is wrapped by
/// the native Keystore channel (`adda/secure_vault`, alias
/// `adda-vault-db-<account>`) before touching ordinary storage;
/// ordinary storage only ever holds the opaque wrapped blob.
/// If wrapping fails/absent, write throws — never plaintext.
/// This is envelope wrapping of records, not a reviewed
/// encrypted database engine; label says so honestly.
class SecureRecordStore {
  final StorageBackend blobs;
  final String accountId;
  final WrapFn _wrap;
  final UnwrapFn _unwrap;
  bool _proven = false;
  SecureRecordStore(
    this.blobs,
    this.accountId, {
    WrapFn? wrap,
    UnwrapFn? unwrap,
  }) : _wrap = wrap ?? _channelWrap,
       _unwrap = unwrap ?? _channelUnwrap {
    if (!RegExp(r'^[A-Za-z0-9_-]{1,64}$').hasMatch(accountId)) {
      throw const SecureDbUnavailable('bad_account');
    }
  }
  static const _channel = MethodChannel('adda/secure_vault');
  static Future<String> _channelWrap(String alias, String pt) async {
    final r = await _channel.invokeMethod<String>('wrap', {
      'alias': alias,
      'plaintext': pt,
    });
    if (r == null || r.isEmpty) throw const SecureDbUnavailable('wrap');
    return r;
  }

  static Future<String> _channelUnwrap(String alias, String blob) async {
    final r = await _channel.invokeMethod<String>('unwrap', {
      'alias': alias,
      'blob': blob,
    });
    if (r == null) throw const SecureDbUnavailable('unwrap');
    return r;
  }

  String get _alias => 'adda-vault-db-$accountId';
  String _key(String table, String id) {
    if (!RegExp(r'^[a-z][a-z0-9_]{0,31}$').hasMatch(table) ||
        !RegExp(r'^[A-Za-z0-9_-]{1,128}$').hasMatch(id)) {
      throw const SecureDbUnavailable('bad_key');
    }
    return 'sdb1.$accountId.$table.$id';
  }

  bool get isKeystoreBacked => _proven;
  String label({bool bn = false}) => _proven
      ? (bn
            ? 'রেকর্ড Keystore-মোড়ানো; পর্যালোচিত ডেটাবেস ইঞ্জিন সক্রিয় নয়'
            : 'Records Keystore-wrapped; reviewed database engine not active yet')
      : (bn ? 'নিরাপদ ডেটাবেস সক্রিয় নয়' : 'Secure database not active yet');

  Future<void> put(String table, String id, Map<String, Object?> rec) async {
    final pt = jsonEncode({'v': 1, 'rec': rec});
    if (pt.length > 262144) throw const SecureDbUnavailable('too_large');
    final blob = await _wrap(_alias, pt);
    if (blob.contains(pt) || blob.isEmpty) {
      throw const SecureDbUnavailable('wrap');
    }
    _proven = true;
    await blobs.write(_key(table, id), blob);
  }

  Future<Map<String, Object?>?> get(String table, String id) async {
    final blob = await blobs.read(_key(table, id));
    if (blob == null) return null;
    final pt = await _unwrap(_alias, blob);
    _proven = true;
    final decoded = jsonDecode(pt);
    if (decoded is! Map || decoded['v'] != 1 || decoded['rec'] is! Map) {
      throw const SecureDbUnavailable('corrupt');
    }
    return Map<String, Object?>.from(decoded['rec'] as Map);
  }

  Future<void> delete(String table, String id) => blobs.delete(_key(table, id));

  /// Purge this account's wrapped records only.
  Future<int> purgeAccount() async {
    final prefix = 'sdb1.$accountId.';
    var n = 0;
    for (final k in await blobs.keys()) {
      if (k.startsWith(prefix)) {
        await blobs.delete(k);
        n++;
      }
    }
    return n;
  }
}

/// P18: reviewed-MLS binding gate. A binding may activate only
/// with all evidence; fake/synthetic engines never qualify.
class MlsBindingGate {
  final bool reviewedLibrary;
  final bool interopVectorsPass;
  final bool keystoreCustodyProven;
  final bool independentReview;
  final bool synthetic;
  const MlsBindingGate({
    this.reviewedLibrary = false,
    this.interopVectorsPass = false,
    this.keystoreCustodyProven = false,
    this.independentReview = false,
    this.synthetic = false,
  });
  List<String> get blockers => [
    if (synthetic) 'synthetic_engine',
    if (!reviewedLibrary) 'no_reviewed_library',
    if (!interopVectorsPass) 'no_interop_vectors',
    if (!keystoreCustodyProven) 'no_keystore_custody',
    if (!independentReview) 'no_independent_review',
  ];
  bool get canActivate => blockers.isEmpty;
  String label({bool bn = false}) => canActivate
      ? (bn ? 'MLS বাইন্ডিং প্রস্তুত' : 'MLS binding ready')
      : (bn ? 'পর্যালোচিত MLS সক্রিয় নয়' : 'Reviewed MLS not active yet');
}

/// P19: connected-messaging offline sync planner. Pure logic:
/// given local outbox + server rev, decide ordered actions.
/// Queued is never labelled delivered; gaps trigger refetch,
/// never cursor advance over missing seq.
class SyncAction {
  final String kind; // send|refetch|wait
  final String? clientId;
  final int? fromSeq;
  const SyncAction(this.kind, {this.clientId, this.fromSeq});
}

class OfflineSyncPlanner {
  static List<SyncAction> plan({
    required List<({String clientId, int queuedAtMs, bool sending})> outbox,
    required bool online,
    required int localRev,
    required int? serverRev,
    required List<int> seenSeqs,
  }) {
    if (!online) return const [SyncAction('wait')];
    final actions = <SyncAction>[];
    // Gap detection: missing seq below max seen -> refetch first.
    if (seenSeqs.isNotEmpty) {
      final seen = seenSeqs.toSet();
      final maxSeq = seen.reduce((a, b) => a > b ? a : b);
      for (var s = 1; s <= maxSeq; s++) {
        if (!seen.contains(s)) {
          actions.add(SyncAction('refetch', fromSeq: s));
          break;
        }
      }
    }
    if (serverRev != null && serverRev > localRev && actions.isEmpty) {
      actions.add(SyncAction('refetch', fromSeq: localRev + 1));
    }
    final sorted = [...outbox]
      ..sort((a, b) {
        final c = a.queuedAtMs.compareTo(b.queuedAtMs);
        return c != 0 ? c : a.clientId.compareTo(b.clientId);
      });
    final dedup = <String>{};
    for (final m in sorted) {
      if (dedup.add(m.clientId)) {
        actions.add(SyncAction('send', clientId: m.clientId));
      }
    }
    return actions;
  }
}

/// P20: voice-note native controller. Real Kotlin MediaRecorder
/// channel `adda/voice`; Dart enforces consent + bounds and
/// never claims upload/encryption (bytes stay on device until
/// attachment transport lands).
enum VoiceState { idle, recording, recorded, playing, denied, unavailable }

class VoiceNoteController {
  static const _channel = MethodChannel('adda/voice');
  VoiceState state = VoiceState.idle;
  int durationMs = 0;
  static const maxDurationMs = 120000;

  String label({bool bn = false}) => switch (state) {
    VoiceState.recording => bn ? 'রেকর্ড হচ্ছে' : 'Recording',
    VoiceState.recorded =>
      bn ? 'ডিভাইসে আছে; পাঠানো হয়নি' : 'On this device; not sent yet',
    VoiceState.denied =>
      bn ? 'মাইক্রোফোন অনুমতি নেই' : 'Microphone permission denied',
    VoiceState.unavailable =>
      bn ? 'ভয়েস রেকর্ডিং সক্রিয় নয়' : 'Voice recording not active yet',
    _ => bn ? 'ভয়েস বার্তা' : 'Voice message',
  };

  Future<bool> start({required bool micConsented}) async {
    if (!micConsented || state == VoiceState.recording) {
      state = VoiceState.denied;
      return false;
    }
    try {
      final ok = await _channel.invokeMethod<bool>('start', {
        'maxDurationMs': maxDurationMs,
      });
      state = ok == true ? VoiceState.recording : VoiceState.unavailable;
    } on PlatformException catch (e) {
      state = e.code == 'permission_denied'
          ? VoiceState.denied
          : VoiceState.unavailable;
    } on MissingPluginException {
      state = VoiceState.unavailable;
    }
    return state == VoiceState.recording;
  }

  Future<bool> stop() async {
    if (state != VoiceState.recording) return false;
    try {
      final ms = await _channel.invokeMethod<int>('stop');
      durationMs = (ms ?? 0).clamp(0, maxDurationMs);
      state = durationMs > 0 ? VoiceState.recorded : VoiceState.idle;
    } catch (_) {
      state = VoiceState.unavailable;
    }
    return state == VoiceState.recorded;
  }

  Future<void> discard() async {
    try {
      await _channel.invokeMethod<void>('discard');
    } catch (_) {}
    state = VoiceState.idle;
    durationMs = 0;
  }
}
