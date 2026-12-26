import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../chrome_l10n.dart';
import '../core/l10n.dart';
import 'attachments.dart';
import 'design_tokens.dart';

/// MA08 — B02 voice messages (Android side).
///
/// HONESTY BOUNDARY: no reviewed audio plugin / native recorder
/// and no encrypted media transfer (CP02/A07) have landed, and
/// this snapshot has no `android/` shell. Recording and playback
/// therefore sit behind injectable interfaces: the default
/// implementations are clearly-labelled SYNTHETIC fakes (no
/// microphone is opened, no audio is captured or played, no
/// bytes move), and the platform-channel implementations fail
/// honestly until the native side exists (spec in
/// MA08_INTEGRATION.md). Uploads reuse the MA05 synthetic
/// attachment queue. The state machines, gestures, waveform,
/// permission and cleanup behaviour are real and tested so the
/// native recorder/player can drop in behind the same API.

const syntheticVoiceLabel = 'Synthetic voice note — no microphone recording';
const syntheticPlaybackLabel = 'Synthetic playback — no audio is played';
const voiceTransferLabel = 'Synthetic transfer — not uploaded';

/// MA79/MA104: recorder [notice] for display. Known notices
/// keep their English byte-identical and map to Bangla; an
/// interrupted-recording notice drops the internal reason;
/// an unknown (gateway) notice renders generic honest copy
/// in BOTH languages — raw exception text is never echoed.
String localizedVoiceNotice(String notice, {bool bangla = false}) {
  if (!bangla) {
    return switch (notice) {
      'Microphone permission is permanently denied. Enable '
          'it in system Settings to record voice notes.' ||
      'Microphone permission denied. Adda uses the '
          'microphone only while you record a voice note.' ||
      'Not enough free storage to record a voice note.' ||
      'Maximum voice note length reached (5:00).' ||
      'Too short — hold to record a voice note.' ||
      'Voice note cancelled.' => notice,
      _ when notice.startsWith('Recording interrupted') => notice,
      _ => 'Voice note unavailable — nothing was recorded or uploaded.',
    };
  }
  if (notice.startsWith('Recording interrupted')) {
    return notice.contains('Discarded')
        ? 'রেকর্ডিং বাধাগ্রস্ত হয়েছে। বাতিল করা হয়েছে।'
        : 'রেকর্ডিং বাধাগ্রস্ত হয়েছে। পাঠানোর আগে প্রিভিউ দেখুন।';
  }
  return switch (notice) {
    'Microphone permission is permanently denied. Enable '
        'it in system Settings to record voice notes.' =>
      'মাইক্রোফোনের অনুমতি স্থায়ীভাবে বন্ধ। ভয়েস নোট রেকর্ড '
          'করতে সিস্টেম সেটিংসে চালু করুন।',
    'Microphone permission denied. Adda uses the '
        'microphone only while you record a voice note.' =>
      'মাইক্রোফোনের অনুমতি দেওয়া হয়নি। ভয়েস নোট রেকর্ড '
          'করার সময়ই কেবল মাইক্রোফোন ব্যবহার হয়।',
    'Not enough free storage to record a voice note.' =>
      'ভয়েস নোট রেকর্ড করার মতো যথেষ্ট খালি জায়গা নেই।',
    'Maximum voice note length reached (5:00).' =>
      'ভয়েস নোটের সর্বোচ্চ দৈর্ঘ্য শেষ (৫:০০)।',
    'Too short — hold to record a voice note.' =>
      'অনেক ছোট — ভয়েস নোট রেকর্ড করতে চেপে ধরে রাখুন।',
    'Voice note cancelled.' => 'ভয়েস নোট বাতিল করা হয়েছে।',
    _ => 'ভয়েস নোট পাওয়া যাচ্ছে না — কিছু রেকর্ড বা আপলোড হয়নি।',
  };
}

/// MA79: recorder label in the chrome language. English is
/// the controller's own label, unchanged.
String localizedRecorderLabel(
  VoiceRecorderController controller, {
  bool bangla = false,
}) => !bangla
    ? controller.label
    : controller.isSynthetic
    ? syntheticVoiceLabelFor(bangla: true)
    : 'ডিভাইস মাইক্রোফোন (নেটিভ অংশ বাকি)';

/// Target recording format for the native implementation.
/// Opus in Ogg at 32 kbps mono is the primary spec (small,
/// good speech quality on inexpensive phones); AAC-LC in M4A
/// at 64 kbps is the documented fallback.
enum VoiceFormat {
  opusOgg(mimeType: 'audio/ogg', extension: 'ogg', bitrateKbps: 32),
  aacM4a(mimeType: 'audio/mp4', extension: 'm4a', bitrateKbps: 64);

  final String mimeType;
  final String extension;
  final int bitrateKbps;
  const VoiceFormat({
    required this.mimeType,
    required this.extension,
    required this.bitrateKbps,
  });

  /// Estimated encoded size for [duration] at this bitrate.
  int estimatedBytes(Duration duration) =>
      (bitrateKbps * 1000 ~/ 8) * duration.inSeconds +
      (bitrateKbps * 125 * (duration.inMilliseconds % 1000)) ~/ 1000;
}

String formatVoiceDuration(Duration d) {
  final total = d.inSeconds;
  final m = total ~/ 60;
  final s = total % 60;
  return '$m:${s.toString().padLeft(2, '0')}';
}

// ---------------------------------------------------------------------------
// Waveform (pure Dart)
// ---------------------------------------------------------------------------

/// Peak-downsample [samples] (0..1 amplitudes) to [bars] bars.
/// Empty input yields flat bars; values are clamped.
List<double> downsampleAmplitudes(List<double> samples, int bars) {
  if (bars <= 0) return const [];
  if (samples.isEmpty) return List.filled(bars, 0.05);
  final out = <double>[];
  for (var i = 0; i < bars; i++) {
    final start = (i * samples.length) ~/ bars;
    var end = ((i + 1) * samples.length) ~/ bars;
    if (end <= start) end = start + 1;
    var peak = 0.0;
    for (var j = start; j < end && j < samples.length; j++) {
      peak = math.max(peak, samples[j].clamp(0, 1));
    }
    out.add(peak.clamp(0.05, 1));
  }
  return out;
}

/// Deterministic synthetic waveform fixture (seeded LCG with a
/// speech-like envelope). Same seed → same bars, so screenshots
/// and tests are stable. This is NOT captured audio.
List<double> syntheticWaveform({required int seed, int bars = 36}) {
  var state = seed & 0x7fffffff;
  double next() {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state / 0x7fffffff;
  }

  return List.generate(bars, (i) {
    final envelope = 0.35 + 0.65 * math.sin(i / bars * math.pi);
    return (0.12 + next() * 0.88 * envelope).clamp(0.05, 1);
  });
}

String waveformDescription(List<double> bars, Duration duration) =>
    'Voice message waveform, ${formatVoiceDuration(duration)}, '
    '${bars.length} bars';

// ---------------------------------------------------------------------------
// Permissions + storage checks
// ---------------------------------------------------------------------------

enum MicPermissionState { unknown, granted, denied, permanentlyDenied }

abstract interface class MicPermissionGateway {
  String get label;
  bool get isSynthetic;
  Future<MicPermissionState> state();
  Future<MicPermissionState> request();
}

/// Scripted fake: never shows a system prompt.
class FakeMicPermissionGateway implements MicPermissionGateway {
  MicPermissionState current;
  MicPermissionState onRequest;
  FakeMicPermissionGateway({
    this.current = MicPermissionState.unknown,
    this.onRequest = MicPermissionState.granted,
  });
  @override
  String get label => 'Synthetic permission — no system prompt';
  @override
  bool get isSynthetic => true;
  @override
  Future<MicPermissionState> state() async => current;
  @override
  Future<MicPermissionState> request() async => current = onRequest;
}

/// Platform-channel gateway (`adda/mic_permission`). Fails
/// honestly until the native side exists.
class PlatformChannelMicPermissionGateway implements MicPermissionGateway {
  static const _channel = MethodChannel('adda/mic_permission');
  const PlatformChannelMicPermissionGateway();
  @override
  String get label => 'System microphone permission (native side pending)';
  @override
  bool get isSynthetic => false;

  MicPermissionState _parse(String? raw) => switch (raw) {
    'granted' => MicPermissionState.granted,
    'denied' => MicPermissionState.denied,
    'permanentlyDenied' => MicPermissionState.permanentlyDenied,
    _ => MicPermissionState.unknown,
  };

  Future<MicPermissionState> _call(String method) async {
    try {
      return _parse(await _channel.invokeMethod<String>(method));
    } on MissingPluginException {
      throw const AttachmentUnavailable(
        'Native microphone permission is not implemented in this build',
      );
    }
  }

  @override
  Future<MicPermissionState> state() => _call('state');
  @override
  Future<MicPermissionState> request() => _call('request');
}

/// Free-space check before recording (native: StatFs on the
/// app-private cache dir). Fake can simulate low storage.
abstract interface class StorageSpaceCheck {
  Future<int> freeBytes();
}

class FakeStorageSpaceCheck implements StorageSpaceCheck {
  int free;
  FakeStorageSpaceCheck({this.free = 1 << 30});
  @override
  Future<int> freeBytes() async => free;
}

// ---------------------------------------------------------------------------
// Recorder abstraction
// ---------------------------------------------------------------------------

class VoiceClip {
  final String id;
  final Duration duration;
  final List<double> waveform;
  final VoiceFormat format;
  final int sizeBytes;
  final String? tempRef;

  /// True while the clip is a synthetic fixture (current build).
  final bool synthetic;
  const VoiceClip({
    required this.id,
    required this.duration,
    required this.waveform,
    this.format = VoiceFormat.opusOgg,
    required this.sizeBytes,
    this.tempRef,
    this.synthetic = true,
  });

  AttachmentManifest get manifest => AttachmentManifest(
    kind: AttachmentKind.voice,
    name: 'adda-voice-$id.${format.extension}',
    mimeType: format.mimeType,
    sizeBytes: sizeBytes <= 0 ? 1 : sizeBytes,
    duration: duration,
  );
}

abstract interface class VoiceRecorder {
  String get label;
  bool get isSynthetic;
  Stream<double> get amplitudes;
  Future<void> start();
  Future<void> pause();
  Future<void> resume();

  /// Finalize and return the clip (temp file custody passes to
  /// the caller until send/cancel cleanup).
  Future<VoiceClip> stop(String id, Duration duration, String? tempRef);

  /// Discard any in-progress capture.
  Future<void> cancel();
}

/// Deterministic fake recorder: generates a synthetic waveform,
/// opens no microphone, writes no audio file.
class FakeVoiceRecorder implements VoiceRecorder {
  final int seed;
  final List<double> _samples = [];
  final _amplitudes = StreamController<double>.broadcast();
  bool recording = false;
  FakeVoiceRecorder({this.seed = 42});

  @override
  String get label => syntheticVoiceLabel;
  @override
  bool get isSynthetic => true;
  @override
  Stream<double> get amplitudes => _amplitudes.stream;
  List<double> get samples => List.unmodifiable(_samples);

  /// Advance the fake capture (controller tick / tests).
  void emitAmplitude(double value) {
    if (!recording) return;
    final v = value.clamp(0, 1).toDouble();
    _samples.add(v);
    _amplitudes.add(v);
  }

  @override
  Future<void> start() async {
    recording = true;
    _samples.clear();
  }

  @override
  Future<void> pause() async => recording = false;
  @override
  Future<void> resume() async => recording = true;

  @override
  Future<VoiceClip> stop(String id, Duration duration, String? tempRef) async {
    recording = false;
    final bars = _samples.isEmpty
        ? syntheticWaveform(seed: seed)
        : downsampleAmplitudes(_samples, 36);
    return VoiceClip(
      id: id,
      duration: duration,
      waveform: bars,
      sizeBytes: VoiceFormat.opusOgg.estimatedBytes(duration),
      tempRef: tempRef,
      synthetic: true,
    );
  }

  @override
  Future<void> cancel() async {
    recording = false;
    _samples.clear();
  }
}

/// Platform-channel recorder (`adda/voice_recorder`). Every
/// operation fails honestly until the native MediaRecorder /
/// AudioRecord side exists; it never fabricates a clip.
class PlatformChannelVoiceRecorder implements VoiceRecorder {
  static const _channel = MethodChannel('adda/voice_recorder');
  const PlatformChannelVoiceRecorder();
  @override
  String get label => 'Device microphone (native side pending)';
  @override
  bool get isSynthetic => false;
  @override
  Stream<double> get amplitudes => const Stream.empty();

  Future<T?> _call<T>(String method, [Map<String, dynamic>? args]) async {
    try {
      return await _channel.invokeMethod<T>(method, args);
    } on MissingPluginException {
      throw const AttachmentUnavailable(
        'Native voice recorder is not implemented in this build',
      );
    }
  }

  @override
  Future<void> start() => _call<void>('start', {
    'format': VoiceFormat.opusOgg.name,
    'bitrateKbps': VoiceFormat.opusOgg.bitrateKbps,
  });
  @override
  Future<void> pause() => _call<void>('pause');
  @override
  Future<void> resume() => _call<void>('resume');
  @override
  Future<VoiceClip> stop(String id, Duration duration, String? tempRef) async {
    final raw = await _call<Map<dynamic, dynamic>>('stop');
    if (raw == null) {
      throw const AttachmentUnavailable('Recorder returned no clip');
    }
    final bars = (raw['waveform'] as List?)
        ?.map((e) => (e as num).toDouble())
        .toList();
    return VoiceClip(
      id: id,
      duration: Duration(
        milliseconds:
            (raw['durationMs'] as num?)?.toInt() ?? duration.inMilliseconds,
      ),
      waveform: bars ?? syntheticWaveform(seed: id.hashCode),
      sizeBytes: (raw['sizeBytes'] as num?)?.toInt() ?? 0,
      tempRef: raw['tempRef'] as String? ?? tempRef,
      synthetic: false,
    );
  }

  @override
  Future<void> cancel() => _call<void>('cancel');
}

// ---------------------------------------------------------------------------
// Recorder controller (state machine + gestures + cleanup)
// ---------------------------------------------------------------------------

enum VoiceRecorderState {
  idle,
  recording, // press-and-hold
  locked, // hands-free
  paused,
  preview,
  failed,
}

enum VoiceGestureDecision { none, cancel, lock }

/// Pure gesture thresholds for hold-to-record: slide left past
/// 72dp cancels, slide up past 64dp locks. Cancel wins ties so
/// an ambiguous diagonal never locks a recording the user meant
/// to discard.
VoiceGestureDecision voiceGestureDecision(Offset drag) {
  if (drag.dx <= -72) return VoiceGestureDecision.cancel;
  if (drag.dy <= -64) return VoiceGestureDecision.lock;
  return VoiceGestureDecision.none;
}

class VoiceRecorderController extends ChangeNotifier {
  static const maxDuration = Duration(minutes: 5);
  static const minDuration = Duration(seconds: 1);
  static const warnRemaining = Duration(seconds: 30);

  /// Minimum free space to start (max clip ≈ 1.2 MB at spec).
  static const minFreeBytes = 8 * 1024 * 1024;

  final VoiceRecorder recorder;
  final MicPermissionGateway permission;
  final TempFileStore tempFiles;
  final StorageSpaceCheck storage;
  final String Function() _idFactory;

  VoiceRecorderState _state = VoiceRecorderState.idle;
  // MA71: a second start while one is in flight (double
  // long-press / tap+hold) used to race permission/temp/recorder
  // setup and leak the first temp ref.
  bool _starting = false;
  Duration _elapsed = Duration.zero;
  VoiceClip? _clip;
  String? _tempRef;
  // MA104: retained notice key (+ recovered duration), never
  // a finished sentence or raw exception/reason text. The
  // [notice] getter keeps the English sentence for existing
  // callers/tests; UI renders [noticeFor] at display time.
  String? _noticeKey;
  Duration? _noticeRecovered;
  MicPermissionState _permission = MicPermissionState.unknown;
  bool _recovered = false;
  int _counter = 0;

  VoiceRecorderController({
    VoiceRecorder? recorder,
    MicPermissionGateway? permission,
    TempFileStore? tempFiles,
    StorageSpaceCheck? storage,
    String Function()? idFactory,
  }) : recorder = recorder ?? FakeVoiceRecorder(),
       permission = permission ?? FakeMicPermissionGateway(),
       tempFiles = tempFiles ?? InMemoryTempFileStore(),
       storage = storage ?? FakeStorageSpaceCheck(),
       _idFactory = idFactory ?? (() => 'voice-${++_counterStatic}');

  static int _counterStatic = 0;

  VoiceRecorderState get state => _state;
  Duration get elapsed => _elapsed;
  VoiceClip? get clip => _clip;
  String? get notice => _noticeKey == null ? null : noticeFor();
  String? get noticeKey => _noticeKey;

  /// Display-time notice copy. Unknown keys render generic
  /// honest copy; nothing raw is echoed. English matches the
  /// sentences this controller previously stored, except an
  /// unrecognised interruption reason is generic instead of
  /// interpolated raw text.
  String noticeFor({bool bangla = false}) => switch (_noticeKey) {
    'micPermanentlyDenied' => chromeFor(
      bangla,
      'Microphone permission is permanently denied. Enable '
          'it in system Settings to record voice notes.',
      'মাইক্রোফোনের অনুমতি স্থায়ীভাবে বন্ধ। ভয়েস নোট রেকর্ড '
          'করতে সিস্টেম সেটিংসে চালু করুন।',
    ),
    'micDenied' => chromeFor(
      bangla,
      'Microphone permission denied. Adda uses the '
          'microphone only while you record a voice note.',
      'মাইক্রোফোনের অনুমতি দেওয়া হয়নি। ভয়েস নোট রেকর্ড '
          'করার সময়ই কেবল মাইক্রোফোন ব্যবহার হয়।',
    ),
    'storage' => chromeFor(
      bangla,
      'Not enough free storage to record a voice note.',
      'ভয়েস নোট রেকর্ড করার মতো যথেষ্ট খালি জায়গা নেই।',
    ),
    'maxLength' => chromeFor(
      bangla,
      'Maximum voice note length reached (5:00).',
      'ভয়েস নোটের সর্বোচ্চ দৈর্ঘ্য শেষ (৫:০০)।',
    ),
    'tooShort' => chromeFor(
      bangla,
      'Too short — hold to record a voice note.',
      'অনেক ছোট — ভয়েস নোট রেকর্ড করতে চেপে ধরে রাখুন।',
    ),
    'cancelled' => chromeFor(
      bangla,
      'Voice note cancelled.',
      'ভয়েস নোট বাতিল করা হয়েছে।',
    ),
    'interruptedRecovered' => chromeFor(
      bangla,
      'Recording interrupted. Recovered '
          '${formatVoiceDuration(_noticeRecovered ?? Duration.zero)} — '
          'preview before sending.',
      'রেকর্ডিং বাধাগ্রস্ত হয়েছে। '
          '${bnDigits(formatVoiceDuration(_noticeRecovered ?? Duration.zero))} '
          'পুনরুদ্ধার হয়েছে — পাঠানোর আগে প্রিভিউ দেখুন।',
    ),
    'interruptedDiscarded' => chromeFor(
      bangla,
      'Recording interrupted. Discarded.',
      'রেকর্ডিং বাধাগ্রস্ত হয়েছে। বাতিল করা হয়েছে।',
    ),
    _ => chromeFor(
      bangla,
      'Voice note unavailable — nothing was recorded or uploaded.',
      'ভয়েস নোট পাওয়া যাচ্ছে না — কিছু রেকর্ড বা আপলোড হয়নি।',
    ),
  };

  void _setNotice(String? key, {Duration? recovered}) {
    _noticeKey = key;
    _noticeRecovered = recovered;
  }

  MicPermissionState get permissionState => _permission;
  bool get isSynthetic => recorder.isSynthetic;
  String get label => recorder.label;
  bool get nearMax =>
      _elapsed >= maxDuration - warnRemaining &&
      (_state == VoiceRecorderState.recording ||
          _state == VoiceRecorderState.locked ||
          _state == VoiceRecorderState.paused);
  Duration get remaining => maxDuration - _elapsed;

  List<double> get liveWaveform {
    final r = recorder;
    if (r is FakeVoiceRecorder && r.samples.isNotEmpty) {
      return downsampleAmplitudes(r.samples, 36);
    }
    return syntheticWaveform(
      seed: 7 + _elapsed.inSeconds,
      bars: 36,
    ).map((v) => _state == VoiceRecorderState.paused ? v * 0.3 : v).toList();
  }

  /// Permission + storage gate, then start hold recording.
  /// Returns false (with [notice]) when blocked; never records
  /// without granted permission.
  Future<bool> requestAndStart({bool locked = false}) async {
    if (_starting ||
        _state == VoiceRecorderState.recording ||
        _state == VoiceRecorderState.locked ||
        _state == VoiceRecorderState.paused ||
        _state == VoiceRecorderState.preview) {
      return false;
    }
    _starting = true;
    try {
      return await _requestAndStart(locked: locked);
    } finally {
      _starting = false;
    }
  }

  Future<bool> _requestAndStart({bool locked = false}) async {
    _setNotice(null);
    _recovered = false;
    try {
      _permission = await permission.state();
      if (_permission != MicPermissionState.granted) {
        _permission = await permission.request();
      }
    } on AttachmentUnavailable catch (_) {
      // MA104: gateway message is raw text — generic only.
      _setNotice('unavailable');
      _state = VoiceRecorderState.failed;
      notifyListeners();
      return false;
    }
    if (_permission != MicPermissionState.granted) {
      _setNotice(
        _permission == MicPermissionState.permanentlyDenied
            ? 'micPermanentlyDenied'
            : 'micDenied',
      );
      notifyListeners();
      return false;
    }
    if (await storage.freeBytes() < minFreeBytes) {
      _setNotice('storage');
      _state = VoiceRecorderState.failed;
      notifyListeners();
      return false;
    }
    final id = _idFactory();
    _counter++;
    try {
      _tempRef = await tempFiles.create(id, 'voice.$_counter.tmp');
      await recorder.start();
    } on AttachmentUnavailable catch (_) {
      await _deleteTemp();
      _setNotice('unavailable');
      _state = VoiceRecorderState.failed;
      notifyListeners();
      return false;
    }
    _clip = null;
    _elapsed = Duration.zero;
    _state = locked ? VoiceRecorderState.locked : VoiceRecorderState.recording;
    notifyListeners();
    return true;
  }

  /// Advance recording time (UI timer / tests). Auto-stops to
  /// preview at [maxDuration]; paused time does not accumulate.
  Future<void> tick(Duration step) async {
    if (_state != VoiceRecorderState.recording &&
        _state != VoiceRecorderState.locked) {
      return;
    }
    _elapsed += step;
    final r = recorder;
    if (r is FakeVoiceRecorder) {
      // Deterministic synthetic amplitude envelope.
      final t = _elapsed.inMilliseconds / 1000;
      r.emitAmplitude(0.35 + 0.55 * (0.5 + 0.5 * math.sin(t * 5.3)));
    }
    if (_elapsed >= maxDuration) {
      _elapsed = maxDuration;
      _setNotice('maxLength');
      await stopToPreview();
      return;
    }
    notifyListeners();
  }

  Future<void> lock() async {
    if (_state != VoiceRecorderState.recording) return;
    _state = VoiceRecorderState.locked;
    notifyListeners();
  }

  Future<void> pause() async {
    if (_state != VoiceRecorderState.locked &&
        _state != VoiceRecorderState.recording) {
      return;
    }
    await recorder.pause();
    _state = VoiceRecorderState.paused;
    notifyListeners();
  }

  Future<void> resume() async {
    if (_state != VoiceRecorderState.paused) return;
    await recorder.resume();
    _state = VoiceRecorderState.locked;
    notifyListeners();
  }

  /// Release-hold / stop: too-short clips are discarded (temp
  /// cleaned), otherwise preview before send.
  Future<bool> stopToPreview() async {
    if (_state != VoiceRecorderState.recording &&
        _state != VoiceRecorderState.locked &&
        _state != VoiceRecorderState.paused) {
      return false;
    }
    if (_elapsed < minDuration) {
      await cancel(noticeKey: 'tooShort');
      return false;
    }
    _clip = await recorder.stop(_idFactory(), _elapsed, _tempRef);
    _state = VoiceRecorderState.preview;
    notifyListeners();
    return true;
  }

  /// Slide-to-cancel / delete: discard clip + temp file.
  /// [noticeKey] is a stable key for [noticeFor]; free text
  /// is not accepted, so raw strings cannot be captured for
  /// later display. Unknown keys render generic copy.
  Future<void> cancel({String? noticeKey}) async {
    await recorder.cancel();
    await _deleteTemp();
    _clip = null;
    _elapsed = Duration.zero;
    _state = VoiceRecorderState.idle;
    _setNotice(noticeKey);
    notifyListeners();
  }

  /// Interruption (incoming call, backgrounding, audio focus
  /// loss): a usable clip is recovered to preview with a clear
  /// notice; a too-short one is discarded and cleaned up.
  /// [reason] is an internal diagnostic label only; it is
  /// never interpolated into user copy (MA104).
  Future<void> interrupt(String reason) async {
    if (_state != VoiceRecorderState.recording &&
        _state != VoiceRecorderState.locked &&
        _state != VoiceRecorderState.paused) {
      return;
    }
    if (_elapsed >= minDuration) {
      _recovered = true;
      final recovered = _elapsed;
      _setNotice('interruptedRecovered', recovered: recovered);
      await stopToPreview();
      // stopToPreview may overwrite notice at max duration only.
      if (_state == VoiceRecorderState.preview && _recovered) {
        _setNotice('interruptedRecovered', recovered: recovered);
        notifyListeners();
      }
    } else {
      await cancel(noticeKey: 'interruptedDiscarded');
    }
  }

  bool get recoveredFromInterruption => _recovered;

  /// After a successful enqueue/send the temp custody moves to
  /// the queue; reset without deleting the queued temp ref.
  void markSent() {
    _clip = null;
    _tempRef = null;
    _elapsed = Duration.zero;
    _state = VoiceRecorderState.idle;
    _setNotice(null);
    notifyListeners();
  }

  /// Logout/revocation: discard everything, delete temp files.
  Future<void> wipe() async {
    await recorder.cancel();
    await _deleteTemp();
    await tempFiles.deleteAll();
    _clip = null;
    _elapsed = Duration.zero;
    _state = VoiceRecorderState.idle;
    _setNotice(null);
    notifyListeners();
  }

  Future<void> _deleteTemp() async {
    final ref = _tempRef ?? _clip?.tempRef;
    if (ref != null) await tempFiles.delete(ref);
    _tempRef = null;
  }
}

/// Shared preview controller (fictional/synthetic) for UI.
final previewVoiceRecorder = VoiceRecorderController();

// ---------------------------------------------------------------------------
// Playback
// ---------------------------------------------------------------------------

enum VoiceAudioRoute { speaker, earpiece }

extension VoiceAudioRouteLabel on VoiceAudioRoute {
  String get label => switch (this) {
    VoiceAudioRoute.speaker => 'Speaker',
    VoiceAudioRoute.earpiece => 'Earpiece',
  };
}

/// Single-playback-at-a-time player. Synthetic in this build:
/// position advances by [tick], no audio is emitted. The
/// native player (MediaPlayer/ExoPlayer + audio focus +
/// proximity earpiece routing) drops in behind this API —
/// spec in MA08_INTEGRATION.md.
class VoicePlayerController extends ChangeNotifier {
  String? _activeId;
  Duration _duration = Duration.zero;
  Duration _position = Duration.zero;
  bool _playing = false;
  double _speed = 1;
  VoiceAudioRoute _route = VoiceAudioRoute.speaker;
  final Set<String> _played = {};

  String? get activeId => _activeId;
  bool get playing => _playing;
  Duration get position => _position;
  Duration get duration => _duration;
  double get speed => _speed;
  VoiceAudioRoute get route => _route;
  String get label => syntheticPlaybackLabel;
  bool isPlayed(String id) => _played.contains(id);
  bool isActive(String id) => _activeId == id;
  double get progress => _duration.inMilliseconds == 0
      ? 0
      : (_position.inMilliseconds / _duration.inMilliseconds).clamp(0, 1);

  /// Play [id]; starting another clip stops the previous one
  /// (single playback). Replaying a finished clip restarts it.
  void play(String id, Duration duration) {
    if (_activeId != id) {
      _activeId = id;
      _duration = duration;
      _position = Duration.zero;
    } else if (_position >= _duration) {
      _position = Duration.zero;
    }
    _playing = true;
    notifyListeners();
  }

  void pause() {
    if (!_playing) return;
    _playing = false;
    notifyListeners();
  }

  void toggle(String id, Duration duration) {
    if (_activeId == id && _playing) {
      pause();
    } else {
      play(id, duration);
    }
  }

  void seek(Duration to) {
    if (_activeId == null) return;
    _position = to < Duration.zero
        ? Duration.zero
        : (to > _duration ? _duration : to);
    notifyListeners();
  }

  void seekFraction(double fraction) {
    if (_activeId == null) return;
    seek(
      Duration(
        milliseconds: (_duration.inMilliseconds * fraction.clamp(0, 1)).round(),
      ),
    );
  }

  /// Cycle 1x → 1.5x → 2x → 1x.
  double cycleSpeed() {
    _speed = switch (_speed) {
      1 => 1.5,
      1.5 => 2,
      _ => 1,
    };
    notifyListeners();
    return _speed;
  }

  VoiceAudioRoute toggleRoute() {
    _route = _route == VoiceAudioRoute.speaker
        ? VoiceAudioRoute.earpiece
        : VoiceAudioRoute.speaker;
    notifyListeners();
    return _route;
  }

  /// Advance playback (UI timer / tests), scaled by speed.
  /// Reaching the end marks the clip played and stops.
  void tick(Duration step) {
    if (!_playing || _activeId == null) return;
    _position += Duration(milliseconds: (step.inMilliseconds * _speed).round());
    if (_position >= _duration) {
      _position = _duration;
      _playing = false;
      _played.add(_activeId!);
    }
    notifyListeners();
  }

  void stop() {
    _playing = false;
    _activeId = null;
    _position = Duration.zero;
    notifyListeners();
  }
}

final previewVoicePlayer = VoicePlayerController();

// ---------------------------------------------------------------------------
// Queue integration (MA05 synthetic attachment queue)
// ---------------------------------------------------------------------------

/// Enqueue a recorded clip as a voice attachment transfer.
/// Stable [clientId] dedupes retries; transfer is synthetic
/// and labelled until encrypted media lands.
AttachmentTransfer enqueueVoiceNote(
  AttachmentQueue queue, {
  required String room,
  required VoiceClip clip,
  String caption = '',
  String? clientId,
  DateTime? now,
}) {
  return queue.enqueue(
    AttachmentTransfer(
      clientId: clientId ?? 'voice-${clip.id}',
      room: room,
      direction: TransferDirection.upload,
      manifest: clip.manifest,
      caption: caption,
      tempRef: clip.tempRef,
      createdAt: now ?? DateTime.now(),
    ),
  );
}

/// Incoming voice note download state (synthetic): enqueues a
/// download transfer; completion creates a temp ref via the
/// queue's temp store, cleaned on cancel/logout wipe.
AttachmentTransfer enqueueVoiceDownload(
  AttachmentQueue queue, {
  required String room,
  required String clientId,
  required Duration duration,
  DateTime? now,
}) {
  final clip = VoiceClip(
    id: clientId,
    duration: duration,
    waveform: syntheticWaveform(seed: clientId.hashCode),
    sizeBytes: VoiceFormat.opusOgg.estimatedBytes(duration),
  );
  return queue.enqueue(
    AttachmentTransfer(
      clientId: clientId,
      room: room,
      direction: TransferDirection.download,
      manifest: clip.manifest,
      createdAt: now ?? DateTime.now(),
    ),
  );
}

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------

class VoiceWaveform extends StatelessWidget {
  final List<double> bars;
  final double progress; // 0..1 played fraction
  final ValueChanged<double>? onSeekFraction;
  final String semanticsLabel;
  const VoiceWaveform({
    super.key,
    required this.bars,
    this.progress = 0,
    this.onSeekFraction,
    required this.semanticsLabel,
  });

  @override
  Widget build(BuildContext context) {
    final tokens = AddaTokens.of(context);
    final played = Theme.of(context).colorScheme.primary;
    final unplayed = tokens.bubbleMeta.withValues(alpha: .55);
    return Semantics(
      label: semanticsLabel,
      slider: onSeekFraction != null,
      value: '${(progress * 100).round()}%',
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTapDown: onSeekFraction == null
            ? null
            : (d) {
                final box = context.findRenderObject() as RenderBox?;
                if (box == null || box.size.width == 0) return;
                onSeekFraction!(
                  (d.localPosition.dx / box.size.width).clamp(0, 1),
                );
              },
        // MA79: seek target is >=48dp tall.
        child: SizedBox(
          height: 48,
          child: CustomPaint(
            painter: _WaveformPainter(
              bars: bars,
              progress: progress,
              playedColor: played,
              unplayedColor: unplayed,
            ),
            size: Size.infinite,
          ),
        ),
      ),
    );
  }
}

class _WaveformPainter extends CustomPainter {
  final List<double> bars;
  final double progress;
  final Color playedColor;
  final Color unplayedColor;
  const _WaveformPainter({
    required this.bars,
    required this.progress,
    required this.playedColor,
    required this.unplayedColor,
  });

  @override
  void paint(Canvas canvas, Size size) {
    if (bars.isEmpty) return;
    final slot = size.width / bars.length;
    final barWidth = math.max(2.0, slot * 0.55);
    final paint = Paint()..strokeCap = StrokeCap.round;
    for (var i = 0; i < bars.length; i++) {
      final x = slot * i + slot / 2;
      final h = math.max(3.0, bars[i].clamp(0.05, 1) * size.height);
      paint
        ..color = (i + 0.5) / bars.length <= progress
            ? playedColor
            : unplayedColor
        ..strokeWidth = barWidth;
      canvas.drawLine(
        Offset(x, (size.height - h) / 2),
        Offset(x, (size.height + h) / 2),
        paint,
      );
    }
  }

  @override
  bool shouldRepaint(_WaveformPainter old) =>
      old.bars != bars ||
      old.progress != progress ||
      old.playedColor != playedColor ||
      old.unplayedColor != unplayedColor;
}

/// Voice message bubble: play/pause, waveform seek, duration,
/// speed, audio route, played state, synthetic labelling.
class VoiceBubble extends StatelessWidget {
  final VoiceClip clip;
  final VoicePlayerController player;
  final bool outgoing;
  final String? senderName;
  const VoiceBubble({
    super.key,
    required this.clip,
    required this.player,
    this.outgoing = false,
    this.senderName,
  });

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: player,
      builder: (context, _) {
        final tokens = AddaTokens.of(context);
        final active = player.isActive(clip.id);
        final playing = active && player.playing;
        final position = active ? player.position : Duration.zero;
        final played = player.isPlayed(clip.id);
        // MA79: bubble announcement/tooltips/labels follow
        // the chrome language; English is unchanged.
        final bangla = context.appLanguage.usesBanglaChrome;
        final who = senderName ?? (outgoing ? 'you' : 'contact');
        return Semantics(
          container: true,
          label: chrome(
            context,
            'Voice message from $who, '
                '${formatVoiceDuration(clip.duration)}'
                '${played ? ', played' : ''}. $syntheticVoiceLabel',
            '${senderName ?? (outgoing ? 'আপনার' : 'যোগাযোগের')} '
                'ভয়েস বার্তা, ${formatVoiceDuration(clip.duration)}'
                '${played ? ', চালানো হয়েছে' : ''}। '
                '${syntheticVoiceLabelFor(bangla: true)}',
          ),
          child: Container(
            margin: const EdgeInsets.symmetric(vertical: 4),
            padding: const EdgeInsets.fromLTRB(8, 8, 12, 8),
            decoration: BoxDecoration(
              color: outgoing ? tokens.bubbleMine : tokens.bubbleOther,
              borderRadius: BorderRadius.circular(AddaRadius.lg),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Row(
                  children: [
                    IconButton.filled(
                      tooltip: playing
                          ? chrome(
                              context,
                              'Pause voice note',
                              'ভয়েস নোট থামান',
                            )
                          : chrome(
                              context,
                              'Play voice note',
                              'ভয়েস নোট চালান',
                            ),
                      constraints: const BoxConstraints.tightFor(
                        width: AddaSpace.touchTarget,
                        height: AddaSpace.touchTarget,
                      ),
                      onPressed: () => player.toggle(clip.id, clip.duration),
                      icon: Icon(playing ? Icons.pause : Icons.play_arrow),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: VoiceWaveform(
                        bars: clip.waveform,
                        progress: active ? player.progress : 0,
                        semanticsLabel: chrome(
                          context,
                          waveformDescription(clip.waveform, clip.duration),
                          'ভয়েস বার্তার ওয়েভফর্ম, '
                          '${formatVoiceDuration(clip.duration)}',
                        ),
                        onSeekFraction: (f) {
                          if (!player.isActive(clip.id)) {
                            player.play(clip.id, clip.duration);
                            player.pause();
                          }
                          player.seekFraction(f);
                        },
                      ),
                    ),
                    const SizedBox(width: 8),
                    Text(
                      active && position > Duration.zero
                          ? '${formatVoiceDuration(position)} / '
                                '${formatVoiceDuration(clip.duration)}'
                          : formatVoiceDuration(clip.duration),
                      style: const TextStyle(
                        fontSize: 12.5,
                        fontFeatures: [FontFeature.tabularFigures()],
                      ),
                    ),
                  ],
                ),
                Row(
                  children: [
                    const SizedBox(width: 56),
                    if (played)
                      Padding(
                        padding: const EdgeInsets.only(right: 8),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            const ExcludeSemantics(
                              child: Icon(Icons.done_all, size: 15),
                            ),
                            const SizedBox(width: 3),
                            Text(
                              chrome(context, 'Played', 'চালানো হয়েছে'),
                              style: const TextStyle(fontSize: 11.5),
                            ),
                          ],
                        ),
                      ),
                    // MA79: speed control names itself (it
                    // announced only "1×") and keeps a 48dp
                    // target outside the app theme too.
                    Semantics(
                      button: true,
                      label: chrome(
                        context,
                        'Playback speed '
                            '${player.speed == player.speed.roundToDouble() ? player.speed.toInt() : player.speed}× (synthetic)',
                        'প্লেব্যাকের গতি '
                            '${localizedDigits(context, player.speed == player.speed.roundToDouble() ? player.speed.toInt() : player.speed)}× (কৃত্রিম)',
                      ),
                      onTap: player.cycleSpeed,
                      child: ExcludeSemantics(
                        child: TextButton(
                          style: TextButton.styleFrom(
                            minimumSize: const Size(48, 48),
                          ),
                          onPressed: player.cycleSpeed,
                          child: Text(
                            '${player.speed == player.speed.roundToDouble() ? player.speed.toInt() : player.speed}×',
                          ),
                        ),
                      ),
                    ),
                    IconButton(
                      constraints: const BoxConstraints(
                        minWidth: 48,
                        minHeight: 48,
                      ),
                      tooltip: chrome(
                        context,
                        'Audio route: ${player.route.label} '
                            '(synthetic)',
                        'অডিও রুট: '
                            '${player.route == VoiceAudioRoute.speaker ? 'স্পিকার' : 'ইয়ারপিস'} '
                            '(কৃত্রিম)',
                      ),
                      onPressed: player.toggleRoute,
                      icon: Icon(
                        player.route == VoiceAudioRoute.speaker
                            ? Icons.volume_up_outlined
                            : Icons.hearing_outlined,
                        size: 20,
                      ),
                    ),
                    Expanded(
                      child: Text(
                        syntheticPlaybackLabelFor(bangla: bangla),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(
                          fontSize: 11,
                          color: tokens.bubbleMeta,
                        ),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        );
      },
    );
  }
}

/// Recording bar shown while holding / locked / paused.
class VoiceRecordingBar extends StatelessWidget {
  final VoiceRecorderController controller;
  final VoidCallback? onSend;
  const VoiceRecordingBar({super.key, required this.controller, this.onSend});

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: controller,
      builder: (context, _) {
        final tokens = AddaTokens.of(context);
        final state = controller.state;
        final locked = state == VoiceRecorderState.locked;
        final paused = state == VoiceRecorderState.paused;
        final bangla = context.appLanguage.usesBanglaChrome;
        final recorderLabel = localizedRecorderLabel(
          controller,
          bangla: bangla,
        );
        return Semantics(
          container: true,
          liveRegion: true,
          label: chrome(
            context,
            'Recording voice note, '
                '${formatVoiceDuration(controller.elapsed)}'
                '${paused ? ', paused' : ''}'
                '${locked ? ', locked hands-free' : ''}. '
                '${controller.label}',
            'ভয়েস নোট রেকর্ড হচ্ছে, '
                '${formatVoiceDuration(controller.elapsed)}'
                '${paused ? ', থামানো আছে' : ''}'
                '${locked ? ', হাতে না ধরে রেকর্ডের জন্য লক করা' : ''}। '
                '$recorderLabel',
          ),
          child: Container(
            padding: const EdgeInsets.fromLTRB(12, 8, 8, 8),
            decoration: BoxDecoration(
              color: tokens.quoteSurface,
              borderRadius: BorderRadius.circular(AddaRadius.lg),
              border: Border.all(
                color: Theme.of(
                  context,
                ).colorScheme.outlineVariant.withValues(alpha: .4),
              ),
            ),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    ExcludeSemantics(
                      child: Icon(
                        paused ? Icons.pause_circle_outline : Icons.mic,
                        color: paused
                            ? tokens.bubbleMeta
                            : const Color(0xffe5484d),
                      ),
                    ),
                    const SizedBox(width: 8),
                    Text(
                      formatVoiceDuration(controller.elapsed),
                      style: const TextStyle(
                        fontWeight: FontWeight.w700,
                        fontFeatures: [FontFeature.tabularFigures()],
                      ),
                    ),
                    if (controller.nearMax)
                      Padding(
                        padding: const EdgeInsets.only(left: 8),
                        child: Text(
                          chrome(
                            context,
                            '${formatVoiceDuration(controller.remaining)} left',
                            '${formatVoiceDuration(controller.remaining)} বাকি',
                          ),
                          style: const TextStyle(
                            fontSize: 12,
                            color: Color(0xffe5484d),
                          ),
                        ),
                      ),
                    const SizedBox(width: 12),
                    Expanded(
                      child: VoiceWaveform(
                        bars: controller.liveWaveform,
                        progress: 1,
                        semanticsLabel: chrome(
                          context,
                          'Live recording waveform',
                          'লাইভ রেকর্ডিং ওয়েভফর্ম',
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 4),
                Text(
                  state == VoiceRecorderState.recording
                      ? chrome(
                          context,
                          'Release to preview · slide left to cancel · '
                              'slide up to lock',
                          'প্রিভিউ দেখতে ছেড়ে দিন · বাতিল করতে বামে · '
                              'লক করতে উপরে সরান',
                        )
                      : locked
                      ? chrome(
                          context,
                          'Locked — recording hands-free',
                          'লক করা — হাতে না ধরে রেকর্ড হচ্ছে',
                        )
                      : chrome(context, 'Paused', 'থামানো আছে'),
                  style: TextStyle(fontSize: 12, color: tokens.bubbleMeta),
                ),
                Text(
                  recorderLabel,
                  style: TextStyle(fontSize: 11.5, color: tokens.bubbleMeta),
                ),
                if (locked || paused)
                  // MA79: actions wrap instead of overflowing
                  // at large text on a 360dp screen.
                  Wrap(
                    alignment: WrapAlignment.spaceBetween,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      IconButton(
                        constraints: const BoxConstraints(
                          minWidth: 48,
                          minHeight: 48,
                        ),
                        tooltip: chrome(
                          context,
                          'Delete recording',
                          'রেকর্ডিং মুছুন',
                        ),
                        onPressed: () => controller.cancel(),
                        icon: const Icon(Icons.delete_outline),
                      ),
                      IconButton(
                        constraints: const BoxConstraints(
                          minWidth: 48,
                          minHeight: 48,
                        ),
                        tooltip: paused
                            ? chrome(
                                context,
                                'Resume recording',
                                'রেকর্ডিং আবার শুরু করুন',
                              )
                            : chrome(
                                context,
                                'Pause recording',
                                'রেকর্ডিং থামান',
                              ),
                        onPressed: paused
                            ? controller.resume
                            : controller.pause,
                        icon: Icon(paused ? Icons.mic : Icons.pause),
                      ),
                      FilledButton.icon(
                        style: FilledButton.styleFrom(
                          minimumSize: const Size(48, 48),
                        ),
                        onPressed: onSend,
                        icon: const Icon(Icons.send, size: 18),
                        label: Text(chrome(context, 'Preview', 'প্রিভিউ')),
                      ),
                    ],
                  ),
              ],
            ),
          ),
        );
      },
    );
  }
}

/// Preview-before-send panel: playback, caption, delete,
/// re-record, synthetic send.
class VoicePreviewPanel extends StatefulWidget {
  final VoiceRecorderController controller;
  final VoicePlayerController player;
  final ValueChanged<String> onSendSynthetic;
  final VoidCallback onReRecord;
  const VoicePreviewPanel({
    super.key,
    required this.controller,
    required this.player,
    required this.onSendSynthetic,
    required this.onReRecord,
  });

  @override
  State<VoicePreviewPanel> createState() => _VoicePreviewPanelState();
}

class _VoicePreviewPanelState extends State<VoicePreviewPanel> {
  final _caption = TextEditingController();
  Timer? _timer;
  // MA71: one synthetic send per preview (double-tap guard).
  bool _sent = false;

  @override
  void dispose() {
    _timer?.cancel();
    _caption.dispose();
    super.dispose();
  }

  void _togglePlay(VoiceClip clip) {
    widget.player.toggle(clip.id, clip.duration);
    _timer?.cancel();
    if (widget.player.playing) {
      _timer = Timer.periodic(const Duration(milliseconds: 200), (_) {
        widget.player.tick(const Duration(milliseconds: 200));
        if (!widget.player.playing) _timer?.cancel();
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final clip = widget.controller.clip;
    if (clip == null) return const SizedBox.shrink();
    final bangla = context.appLanguage.usesBanglaChrome;
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Semantics(
          container: true,
          header: true,
          child: Text(
            chrome(context, 'Preview voice note', 'ভয়েস নোটের প্রিভিউ'),
            style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
          ),
        ),
        if (widget.controller.notice != null)
          Padding(
            padding: const EdgeInsets.only(top: 6),
            child: Text(widget.controller.noticeFor(bangla: bangla)),
          ),
        const SizedBox(height: 8),
        AnimatedBuilder(
          animation: widget.player,
          builder: (context, _) => VoiceBubble(
            clip: clip,
            player: _PreviewPlayer(widget.player, () => _togglePlay(clip)),
            outgoing: true,
            senderName: 'you',
          ),
        ),
        TextField(
          controller: _caption,
          onChanged: (_) => setState(() {}),
          decoration: InputDecoration(
            hintText: chrome(context, 'Caption (optional)', 'ক্যাপশন (ঐচ্ছিক)'),
            border: const OutlineInputBorder(),
          ),
        ),
        if (_caption.text.trim().runes.length > 4000)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Semantics(
              container: true,
              liveRegion: true,
              child: Text(
                chrome(
                  context,
                  'Caption is too long (4000 characters max).',
                  'ক্যাপশন বেশি লম্বা (সর্বোচ্চ ৪,০০০ অক্ষর)।',
                ),
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
            ),
          ),
        const SizedBox(height: 8),
        // MA79: flat Wrap — the old inner Row overflowed at
        // large Bangla text on a 360dp screen.
        Wrap(
          spacing: 8,
          runSpacing: 8,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            IconButton(
              constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
              tooltip: chrome(context, 'Delete voice note', 'ভয়েস নোট মুছুন'),
              onPressed: () => widget.controller.cancel(),
              icon: const Icon(Icons.delete_outline),
            ),
            TextButton.icon(
              style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
              onPressed: widget.onReRecord,
              icon: const Icon(Icons.replay, size: 18),
              label: Text(chrome(context, 'Re-record', 'আবার রেকর্ড করুন')),
            ),
            FilledButton.icon(
              style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
              onPressed: _sent || _caption.text.trim().runes.length > 4000
                  ? null
                  : () {
                      if (_sent) return;
                      setState(() => _sent = true);
                      widget.onSendSynthetic(_caption.text.trim());
                    },
              icon: const Icon(Icons.send, size: 18),
              label: Text(
                chrome(context, 'Send (synthetic)', 'পাঠান (কৃত্রিম)'),
              ),
            ),
          ],
        ),
        Text(
          '${mediaSyntheticLabel(bangla: bangla)} · '
          '${clip.manifest.encryptionState.labelFor(bangla: bangla)}',
          style: TextStyle(
            fontSize: 11.5,
            color: AddaTokens.of(context).bubbleMeta,
          ),
        ),
      ],
    );
  }
}

/// Lets the preview panel drive the shared player timer while
/// reusing [VoiceBubble] rendering.
class _PreviewPlayer extends VoicePlayerController {
  final VoicePlayerController inner;
  final VoidCallback onToggle;
  _PreviewPlayer(this.inner, this.onToggle) {
    inner.addListener(notifyListeners);
  }
  @override
  String? get activeId => inner.activeId;
  @override
  bool get playing => inner.playing;
  @override
  Duration get position => inner.position;
  @override
  Duration get duration => inner.duration;
  @override
  double get speed => inner.speed;
  @override
  VoiceAudioRoute get route => inner.route;
  @override
  bool isPlayed(String id) => inner.isPlayed(id);
  @override
  bool isActive(String id) => inner.isActive(id);
  @override
  double get progress => inner.progress;
  @override
  void toggle(String id, Duration duration) => onToggle();
  @override
  void seekFraction(double fraction) => inner.seekFraction(fraction);
  @override
  double cycleSpeed() => inner.cycleSpeed();
  @override
  VoiceAudioRoute toggleRoute() => inner.toggleRoute();
}

/// Full voice-note panel (tap-to-record accessible alternative
/// to hold-to-record): record → lock/pause → preview → send.
class VoiceNotePanel extends StatefulWidget {
  final String room;
  final VoiceRecorderController controller;
  final VoicePlayerController player;
  final AttachmentQueue queue;
  final VoidCallback? onDone;
  const VoiceNotePanel({
    super.key,
    required this.room,
    required this.controller,
    required this.player,
    required this.queue,
    this.onDone,
  });

  @override
  State<VoiceNotePanel> createState() => _VoiceNotePanelState();
}

class _VoiceNotePanelState extends State<VoiceNotePanel> {
  Timer? _timer;

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  void _startTimer() {
    _timer?.cancel();
    _timer = Timer.periodic(const Duration(milliseconds: 250), (_) {
      widget.controller.tick(const Duration(milliseconds: 250));
      if (widget.controller.state == VoiceRecorderState.preview ||
          widget.controller.state == VoiceRecorderState.idle) {
        _timer?.cancel();
      }
    });
  }

  Future<void> _start({bool locked = true}) async {
    final ok = await widget.controller.requestAndStart(locked: locked);
    if (ok) _startTimer();
    if (mounted) setState(() {});
  }

  void _send(String caption) {
    final clip = widget.controller.clip;
    if (clip == null) return;
    try {
      enqueueVoiceNote(
        widget.queue,
        room: widget.room,
        clip: clip,
        caption: caption,
      );
    } on ArgumentError {
      // MA71: rejected (e.g. oversized caption) — keep the
      // clip in preview, never crash or fake a send.
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              chrome(
                context,
                'Not queued — caption is too long (4000 max) '
                    'or the transfer queue is full.',
                'সারিতে রাখা হয়নি — ক্যাপশন বেশি লম্বা '
                    '(সর্বোচ্চ ৪,০০০) বা স্থানান্তরের সারি পূর্ণ।',
              ),
            ),
          ),
        );
      }
      return;
    }
    widget.controller.markSent();
    widget.onDone?.call();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: widget.controller,
      builder: (context, _) {
        final c = widget.controller;
        // MA108: scroll at large text (2.5x overflowed the
        // 360x720 sheet by ~250-300px in every language).
        return SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              switch (c.state) {
                VoiceRecorderState.idle || VoiceRecorderState.failed => Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Semantics(
                      container: true,
                      header: true,
                      child: Text(
                        chrome(context, 'Voice note', 'ভয়েস নোট'),
                        style: const TextStyle(
                          fontSize: 16,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ),
                    const SizedBox(height: 6),
                    Text(
                      chrome(
                        context,
                        '${c.label}. Tap record, or press and hold '
                            'the microphone in the composer.',
                        '${localizedRecorderLabel(c, bangla: true)}। '
                            'রেকর্ড চাপুন, বা কম্পোজারে মাইক্রোফোন '
                            'চেপে ধরে রাখুন।',
                      ),
                    ),
                    if (c.notice != null)
                      Padding(
                        padding: const EdgeInsets.only(top: 8),
                        child: Semantics(
                          container: true,
                          liveRegion: true,
                          child: Text(
                            c.noticeFor(
                              bangla: context.appLanguage.usesBanglaChrome,
                            ),
                            style: const TextStyle(color: Color(0xffe5484d)),
                          ),
                        ),
                      ),
                    const SizedBox(height: 12),
                    FilledButton.icon(
                      style: FilledButton.styleFrom(
                        minimumSize: const Size(48, 48),
                      ),
                      onPressed: () => _start(),
                      icon: const Icon(Icons.mic),
                      label: Text(
                        chrome(
                          context,
                          'Record (synthetic)',
                          'রেকর্ড করুন (কৃত্রিম)',
                        ),
                      ),
                    ),
                  ],
                ),
                VoiceRecorderState.recording ||
                VoiceRecorderState.locked ||
                VoiceRecorderState.paused => VoiceRecordingBar(
                  controller: c,
                  onSend: () async {
                    _timer?.cancel();
                    await c.stopToPreview();
                  },
                ),
                VoiceRecorderState.preview => VoicePreviewPanel(
                  controller: c,
                  player: widget.player,
                  onSendSynthetic: _send,
                  onReRecord: () async {
                    await c.cancel();
                    await _start();
                  },
                ),
              },
            ],
          ),
        );
      },
    );
  }
}

/// Open the voice-note sheet (tap-to-record path).
Future<void> showVoiceNoteSheet(
  BuildContext context, {
  required String room,
  VoiceRecorderController? controller,
  VoicePlayerController? player,
  AttachmentQueue? queue,
}) async {
  final c = controller ?? previewVoiceRecorder;
  final q = queue ?? previewAttachmentQueue;
  await showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    builder: (sheet) => SafeArea(
      child: VoiceNotePanel(
        room: room,
        controller: c,
        player: player ?? previewVoicePlayer,
        queue: q,
        onDone: () {
          Navigator.pop(sheet);
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text(
                chrome(
                  context,
                  'Queued. $voiceTransferLabel.',
                  'সারিতে আছে। কৃত্রিম স্থানান্তর — আপলোড হয়নি।',
                ),
              ),
            ),
          );
        },
      ),
    ),
  );
}

/// Composer microphone: press-and-hold to record (slide left
/// cancel, slide up lock, release preview), tap for the
/// accessible tap-to-record sheet. No hold-only functionality.
class VoiceComposerButton extends StatefulWidget {
  final String room;
  final VoiceRecorderController controller;
  final VoicePlayerController player;
  final AttachmentQueue queue;
  const VoiceComposerButton({
    super.key,
    required this.room,
    required this.controller,
    required this.player,
    required this.queue,
  });

  @override
  State<VoiceComposerButton> createState() => _VoiceComposerButtonState();
}

class _VoiceComposerButtonState extends State<VoiceComposerButton> {
  Offset _drag = Offset.zero;
  Timer? _timer;
  bool _holding = false;
  // MA71: hold released (or widget disposed) while the async
  // permission/start was still in flight. Previously _holdEnd
  // saw _holding==false and returned, then start completed
  // and recording ran stuck with no finger down.
  bool _startPending = false;
  bool _releasedWhileStarting = false;

  @override
  void dispose() {
    _timer?.cancel();
    if (_holding || _startPending) {
      _releasedWhileStarting = true;
      _holding = false;
      widget.controller.cancel();
    }
    super.dispose();
  }

  Future<void> _holdStart() async {
    if (_holding || _startPending) return;
    _drag = Offset.zero;
    _startPending = true;
    _releasedWhileStarting = false;
    final ok = await widget.controller.requestAndStart();
    _startPending = false;
    if (_releasedWhileStarting) {
      _releasedWhileStarting = false;
      if (ok) await widget.controller.cancel();
      return;
    }
    if (!ok) {
      if (mounted) {
        showVoiceNoteSheet(
          context,
          room: widget.room,
          controller: widget.controller,
          player: widget.player,
          queue: widget.queue,
        );
      }
      return;
    }
    _holding = true;
    HapticFeedback.mediumImpact();
    _timer?.cancel();
    _timer = Timer.periodic(const Duration(milliseconds: 250), (_) {
      widget.controller.tick(const Duration(milliseconds: 250));
    });
    if (mounted) setState(() {});
  }

  Future<void> _holdEnd() async {
    if (_startPending) {
      _releasedWhileStarting = true;
      return;
    }
    if (!_holding) return;
    _holding = false;
    _timer?.cancel();
    final decision = voiceGestureDecision(_drag);
    final c = widget.controller;
    switch (decision) {
      case VoiceGestureDecision.cancel:
        await c.cancel(noticeKey: 'cancelled');
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text(
                chrome(
                  context,
                  'Voice note cancelled.',
                  'ভয়েস নোট বাতিল করা হয়েছে।',
                ),
              ),
            ),
          );
        }
      case VoiceGestureDecision.lock:
        await c.lock();
        if (mounted) {
          showVoiceNoteSheet(
            context,
            room: widget.room,
            controller: c,
            player: widget.player,
            queue: widget.queue,
          );
        }
      case VoiceGestureDecision.none:
        if (c.state == VoiceRecorderState.locked ||
            c.state == VoiceRecorderState.paused) {
          return;
        }
        final ok = await c.stopToPreview();
        if (mounted) {
          if (ok) {
            showVoiceNoteSheet(
              context,
              room: widget.room,
              controller: c,
              player: widget.player,
              queue: widget.queue,
            );
          } else if (c.notice != null) {
            ScaffoldMessenger.of(context).showSnackBar(
              SnackBar(
                content: Text(
                  c.noticeFor(bangla: context.appLanguage.usesBanglaChrome),
                ),
              ),
            );
          }
        }
    }
    if (mounted) setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: widget.controller,
      builder: (context, _) {
        final recording =
            widget.controller.state == VoiceRecorderState.recording;
        return Semantics(
          button: true,
          label: chrome(
            context,
            'Voice note. Tap to record, or press and hold; '
                'slide left to cancel, slide up to lock. '
                '${widget.controller.label}',
            'ভয়েস নোট। রেকর্ড করতে ট্যাপ করুন, বা চেপে ধরে রাখুন; '
                'বাতিল করতে বামে, লক করতে উপরে সরান। '
                '${localizedRecorderLabel(widget.controller, bangla: true)}',
          ),
          child: GestureDetector(
            onTap: () => showVoiceNoteSheet(
              context,
              room: widget.room,
              controller: widget.controller,
              player: widget.player,
              queue: widget.queue,
            ),
            onLongPressStart: (_) => _holdStart(),
            onLongPressMoveUpdate: (d) => _drag = d.offsetFromOrigin,
            onLongPressEnd: (_) => _holdEnd(),
            child: Container(
              width: AddaSpace.touchTarget,
              height: AddaSpace.touchTarget,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: recording ? const Color(0xffe5484d) : Colors.transparent,
              ),
              child: Icon(Icons.mic, color: recording ? Colors.white : null),
            ),
          ),
        );
      },
    );
  }
}
