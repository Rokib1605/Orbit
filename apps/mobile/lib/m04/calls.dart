import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../chrome_l10n.dart';
import '../core/l10n.dart';
import 'call_signalling.dart';
import 'voice.dart';

export 'call_signalling.dart';

/// MA09 — B03/B04 voice and video call experience (signalling).
///
/// Honesty boundary: there is NO WebRTC media transport in this
/// build. No audio or video flows, the camera is off by default
/// and can only be "enabled" (synthetic state) after explicit
/// consent plus camera permission, and calling must not be
/// described as fully functional until a reviewed WebRTC
/// dependency, Muse 1 signalling/TURN contracts and physical-
/// device tests land. See MA09_INTEGRATION.md.
// MA82: byte-identical to chrome_l10n callMediaHonestyLabel;
// encryption stays its own scaffold line below.
const callMediaLabel =
    'Signalling only — no audio/video media and no TURN in '
    'this build. Camera and microphone are off by default; '
    'camera needs your explicit consent.';
const callSyntheticLabel = 'Synthetic demo — no media is flowing';
const callEncryptionLabel = 'Call encryption is not active in this build';
// MA75: Bangla forms of the honest-boundary labels above; the
// synthetic call surfaces were English-only in Bangla chrome.
const callMediaLabelBn =
    'শুধু সিগন্যালিং — এই বিল্ডে অডিও/ভিডিও মিডিয়া ও TURN নেই। '
    'ক্যামেরা ও মাইক্রোফোন ডিফল্টভাবে বন্ধ; '
    'ক্যামেরার জন্য আপনার স্পষ্ট সম্মতি লাগবে।';
const callSyntheticLabelBn = 'কৃত্রিম ডেমো — কোনো মিডিয়া যাচ্ছে না';
const callEncryptionLabelBn = 'এই বিল্ডে কল এনক্রিপশন সক্রিয় নয়';

/// MA75: display-time Bangla for the controller's stored English
/// fallback/error notes (MA61 pattern: copy is chosen when the
/// widget builds, so a language switch re-renders). Covers every
/// note the controller currently assigns; an unknown note renders
/// generic honest Bangla rather than leaking English chrome.
String _callNoteBn(String en) => switch (en) {
  // MA82: "audio-only" implied audio was flowing; none is.
  'Camera stays off — explicit consent was not given. '
      'No audio/video media is flowing.' =>
    'ক্যামেরা বন্ধ থাকবে — স্পষ্ট সম্মতি দেওয়া হয়নি। '
        'কোনো অডিও/ভিডিও মিডিয়া যাচ্ছে না।',
  'Camera permission denied — camera stays off and no '
      'audio/video media is flowing. '
      'You can allow camera access in system settings.' =>
    'ক্যামেরার অনুমতি দেওয়া হয়নি — ক্যামেরা বন্ধ থাকবে এবং '
        'কোনো অডিও/ভিডিও মিডিয়া যাচ্ছে না। '
        'সিস্টেম সেটিংসে ক্যামেরার অনুমতি দিতে পারেন।',
  'Answered without video — your camera is off and no '
      'audio/video media is flowing.' =>
    'ভিডিও ছাড়া উত্তর দেওয়া হয়েছে — আপনার ক্যামেরা বন্ধ এবং '
        'কোনো অডিও/ভিডিও মিডিয়া যাচ্ছে না।',
  'Poor connection (synthetic stats) — camera turned '
      'off in this preview; no audio/video media is flowing.' =>
    'দুর্বল সংযোগ (কৃত্রিম পরিসংখ্যান) — এই প্রিভিউতে ক্যামেরা '
        'বন্ধ করা হয়েছে; কোনো অডিও/ভিডিও মিডিয়া যাচ্ছে না।',
  'Picture-in-picture is not available in this build.' =>
    'এই বিল্ডে পিকচার-ইন-পিকচার পাওয়া যাচ্ছে না।',
  'Reconnect was not confirmed by the server yet.' =>
    'সার্ভার এখনো পুনঃসংযোগ নিশ্চিত করেনি।',
  'Microphone permission denied — the call was not placed. '
      'Allow microphone access in system settings to call.' =>
    'মাইক্রোফোনের অনুমতি দেওয়া হয়নি — কল করা হয়নি। '
        'কল করতে সিস্টেম সেটিংসে মাইক্রোফোনের অনুমতি দিন।',
  'Microphone permission denied — the call was not answered.' =>
    'মাইক্রোফোনের অনুমতি দেওয়া হয়নি — কলের উত্তর দেওয়া হয়নি।',
  'Could not reach the signalling server — '
      'the call was not placed.' =>
    'সিগন্যালিং সার্ভারে পৌঁছানো যায়নি — কল করা হয়নি।',
  'No media transport is available in this '
      'build — signalling connected, but no audio/video can flow.' =>
    'এই বিল্ডে কোনো মিডিয়া পরিবহন নেই — সিগন্যালিং সংযুক্ত, '
        'কিন্তু কোনো অডিও/ভিডিও যেতে পারে না।',
  _ when en.startsWith('Connection lost — reconnecting failed after ') =>
    'সংযোগ বিচ্ছিন্ন — বারবার চেষ্টার পরও পুনঃসংযোগ ব্যর্থ হয়েছে।',
  _ => 'কলের অবস্থা হালনাগাদ হয়েছে। কোনো মিডিয়া যাচ্ছে না।',
};

/// Stored controller note rendered in the current chrome language.
String _callNote(BuildContext context, String en) =>
    chrome(context, en, _callNoteBn(en));

enum CallPhase {
  idle,
  outgoingRinging,
  incomingRinging,
  connecting,
  connected,
  reconnecting,
  ended,
  failed,
}

enum CallEndReason {
  completed,
  declined,
  busy,
  timeout,
  noAnswer,
  cancelled,
  failed,
  glare,
  remoteEnded,
  missed,
}

enum AudioRoute { earpiece, speaker, bluetooth, wired }

enum CallQuality { excellent, good, poor, unknown }

extension CallQualityLabel on CallQuality {
  String get label => labelFor(bangla: false);

  /// MA75: Bangla chip copy; stats stay labelled synthetic.
  String labelFor({required bool bangla}) => switch (this) {
    CallQuality.excellent => chromeFor(
      bangla,
      'Excellent connection (synthetic stats)',
      'চমৎকার সংযোগ (কৃত্রিম পরিসংখ্যান)',
    ),
    CallQuality.good => chromeFor(
      bangla,
      'Good connection (synthetic stats)',
      'ভালো সংযোগ (কৃত্রিম পরিসংখ্যান)',
    ),
    CallQuality.poor => chromeFor(
      bangla,
      'Poor connection (synthetic stats)',
      'দুর্বল সংযোগ (কৃত্রিম পরিসংখ্যান)',
    ),
    CallQuality.unknown => chromeFor(
      bangla,
      'Connection quality unknown (synthetic stats)',
      'সংযোগের মান অজানা (কৃত্রিম পরিসংখ্যান)',
    ),
  };
}

/// Synthetic network statistics abstraction. Real stats come from
/// the reviewed WebRTC transport later; nothing here measures a
/// real network.
class CallStats {
  final double packetLossPercent;
  final int jitterMs;
  final int roundTripMs;
  const CallStats({
    this.packetLossPercent = 0,
    this.jitterMs = 0,
    this.roundTripMs = 0,
  });

  CallQuality get quality {
    if (packetLossPercent >= 8 || jitterMs >= 120 || roundTripMs >= 600) {
      return CallQuality.poor;
    }
    if (packetLossPercent >= 3 || jitterMs >= 50 || roundTripMs >= 300) {
      return CallQuality.good;
    }
    return CallQuality.excellent;
  }
}

class CallParticipant {
  final String id;
  final String name;
  final bool isSelf;
  final bool isOrganizer;
  bool muted;
  bool speaking;
  bool cameraOn;
  CallParticipant({
    required this.id,
    required this.name,
    this.isSelf = false,
    this.isOrganizer = false,
    this.muted = false,
    this.speaking = false,
    this.cameraOn = false,
  });
}

/// Signalling boundary mirroring the network_dart calls ops
/// (call_invite / call_accept / call_decline / call_hangup /
/// call_state). ICE/SDP relay is a documented placeholder until
/// Muse 1 publishes the media signalling contract.
abstract interface class CallSignallingTransport {
  bool get isSynthetic;
  Future<void> invite(String callId, String peerId, {required bool video});
  Future<void> accept(String callId, {required bool cameraConsent});
  Future<void> decline(String callId);
  Future<void> cancel(String callId);
  Future<void> end(String callId, {required bool forAll});
  Future<void> sendIcePlaceholder(String callId, String candidate);
}

class FakeCallSignallingTransport implements CallSignallingTransport {
  final List<String> ops = [];
  @override
  bool get isSynthetic => true;
  @override
  Future<void> invite(
    String callId,
    String peerId, {
    required bool video,
  }) async => ops.add('invite:$callId:$peerId:video=$video');
  @override
  Future<void> accept(String callId, {required bool cameraConsent}) async =>
      ops.add('accept:$callId:cameraConsent=$cameraConsent');
  @override
  Future<void> decline(String callId) async => ops.add('decline:$callId');
  @override
  Future<void> cancel(String callId) async => ops.add('cancel:$callId');
  @override
  Future<void> end(String callId, {required bool forAll}) async =>
      ops.add('end:$callId:forAll=$forAll');
  @override
  Future<void> sendIcePlaceholder(String callId, String candidate) async =>
      ops.add('ice-placeholder:$callId');
}

/// Media transport boundary for the future reviewed WebRTC
/// dependency. The fake moves no audio or video.
abstract interface class CallMediaTransport {
  bool get isSynthetic;
  bool get isReleased;
  Future<void> start({required bool video});
  Future<void> setMuted(bool muted);
  Future<void> setCameraEnabled(bool enabled);
  Future<void> switchCamera();
  Future<void> release();
}

class FakeCallMediaTransport implements CallMediaTransport {
  int startCount = 0;
  int releaseCount = 0;
  // MA82: microphone off by default, like the camera; only an
  // explicit unmute flips synthetic state (no audio flows).
  bool muted = true;
  bool cameraEnabled = false;
  int cameraSwitches = 0;
  bool _released = false;
  @override
  bool get isSynthetic => true;
  @override
  bool get isReleased => _released;
  @override
  Future<void> start({required bool video}) async {
    startCount++;
    _released = false;
    // Even for video calls the synthetic camera starts off; only
    // an explicit consent path may flip cameraEnabled. The
    // microphone likewise starts muted/off.
    cameraEnabled = false;
    muted = true;
  }

  @override
  Future<void> setMuted(bool value) async => muted = value;
  @override
  Future<void> setCameraEnabled(bool enabled) async => cameraEnabled = enabled;
  @override
  Future<void> switchCamera() async => cameraSwitches++;
  @override
  Future<void> release() async {
    releaseCount++;
    _released = true;
    cameraEnabled = false;
    muted = true;
  }
}

class CallMediaUnavailable implements Exception {
  final String message;
  const CallMediaUnavailable(this.message);
  @override
  String toString() => message;
}

/// Honest platform placeholder: fails until a reviewed WebRTC
/// dependency is integrated. Never fakes connected media.
class UnavailableCallMediaTransport implements CallMediaTransport {
  const UnavailableCallMediaTransport();
  @override
  bool get isSynthetic => false;
  @override
  bool get isReleased => true;
  Never _fail() => throw const CallMediaUnavailable(
    'No reviewed WebRTC media transport is integrated yet',
  );
  @override
  Future<void> start({required bool video}) async => _fail();
  @override
  Future<void> setMuted(bool muted) async => _fail();
  @override
  Future<void> setCameraEnabled(bool enabled) async => _fail();
  @override
  Future<void> switchCamera() async => _fail();
  @override
  Future<void> release() async {}
}

enum CameraPermissionState { unknown, granted, denied, permanentlyDenied }

abstract interface class CameraPermissionGateway {
  Future<CameraPermissionState> state();
  Future<CameraPermissionState> request();
}

class FakeCameraPermissionGateway implements CameraPermissionGateway {
  CameraPermissionState current;
  CameraPermissionState onRequest;
  FakeCameraPermissionGateway({
    this.current = CameraPermissionState.unknown,
    this.onRequest = CameraPermissionState.granted,
  });
  @override
  Future<CameraPermissionState> state() async => current;
  @override
  Future<CameraPermissionState> request() async => current = onRequest;
}

class PlatformChannelCameraPermissionGateway
    implements CameraPermissionGateway {
  static const _channel = MethodChannel('adda/camera_permission');
  const PlatformChannelCameraPermissionGateway();
  Future<CameraPermissionState> _call(String method) async {
    try {
      final raw = await _channel.invokeMethod<String>(method);
      return switch (raw) {
        'granted' => CameraPermissionState.granted,
        'denied' => CameraPermissionState.denied,
        'permanentlyDenied' => CameraPermissionState.permanentlyDenied,
        _ => CameraPermissionState.unknown,
      };
    } on MissingPluginException {
      return CameraPermissionState.unknown;
    } on PlatformException {
      return CameraPermissionState.unknown;
    }
  }

  @override
  Future<CameraPermissionState> state() => _call('state');
  @override
  Future<CameraPermissionState> request() => _call('request');
}

/// Audio-focus abstraction (duck / interrupt / resume / abandon).
abstract interface class AudioFocusGateway {
  Future<bool> requestFocus();
  Future<void> abandonFocus();
}

class FakeAudioFocusGateway implements AudioFocusGateway {
  bool hasFocus = false;
  int abandonCount = 0;
  bool grant = true;
  @override
  Future<bool> requestFocus() async => hasFocus = grant;
  @override
  Future<void> abandonFocus() async {
    hasFocus = false;
    abandonCount++;
  }
}

class PlatformChannelAudioFocusGateway implements AudioFocusGateway {
  static const _channel = MethodChannel('adda/audio_focus');
  const PlatformChannelAudioFocusGateway();
  @override
  Future<bool> requestFocus() async {
    try {
      return await _channel.invokeMethod<bool>('request') ?? false;
    } on MissingPluginException {
      return false;
    } on PlatformException {
      return false;
    }
  }

  @override
  Future<void> abandonFocus() async {
    try {
      await _channel.invokeMethod<void>('abandon');
    } on MissingPluginException {
      // Native side not present yet; nothing was held.
    } on PlatformException {
      // Best effort release.
    }
  }
}

/// Picture-in-picture / minimise boundary. Platform side needs
/// the Android shell (supportsPictureInPicture + PiP params);
/// without it this fails honestly and the call stays full-screen.
abstract interface class PipGateway {
  Future<bool> enterPip();
}

class FakePipGateway implements PipGateway {
  bool supported;
  int enterCount = 0;
  FakePipGateway({this.supported = false});
  @override
  Future<bool> enterPip() async {
    enterCount++;
    return supported;
  }
}

class PlatformChannelPipGateway implements PipGateway {
  static const _channel = MethodChannel('adda/pip');
  const PlatformChannelPipGateway();
  @override
  Future<bool> enterPip() async {
    try {
      return await _channel.invokeMethod<bool>('enter') ?? false;
    } on MissingPluginException {
      return false;
    } on PlatformException {
      return false;
    }
  }
}

enum CallDirection { incoming, outgoing }

class CallHistoryEntry {
  final String id;
  final String peerName;
  final CallDirection direction;
  final bool video;
  final CallEndReason reason;
  final Duration duration;
  final DateTime at;
  const CallHistoryEntry({
    required this.id,
    required this.peerName,
    required this.direction,
    required this.video,
    required this.reason,
    required this.duration,
    required this.at,
  });
  bool get missed =>
      direction == CallDirection.incoming &&
      (reason == CallEndReason.missed || reason == CallEndReason.timeout);
  String get label => labelFor(bangla: false);

  /// MA75: Bangla history row; the raw enum name (e.g. `missed`)
  /// was shown verbatim in both languages.
  String labelFor({required bool bangla}) {
    String pick(String en, String bn) => chromeFor(bangla, en, bn);
    final kind = video ? pick('Video', 'ভিডিও') : pick('Voice', 'ভয়েস');
    final dir = direction == CallDirection.incoming
        ? pick('Incoming', 'ইনকামিং')
        : pick('Outgoing', 'বহির্গামী');
    final reasonLabel = switch (reason) {
      CallEndReason.completed => pick('completed', 'সম্পন্ন'),
      CallEndReason.declined => pick('declined', 'প্রত্যাখ্যাত'),
      CallEndReason.busy => pick('busy', 'ব্যস্ত'),
      CallEndReason.timeout => pick('timed out', 'সময় শেষ'),
      CallEndReason.noAnswer => pick('no answer', 'উত্তর নেই'),
      CallEndReason.cancelled => pick('cancelled', 'বাতিল'),
      CallEndReason.failed => pick('failed', 'ব্যর্থ'),
      CallEndReason.glare => pick('both called at once', 'একই সময়ে কল'),
      CallEndReason.remoteEnded => pick('ended by them', 'তিনি শেষ করেছেন'),
      CallEndReason.missed => pick('missed', 'মিসড'),
    };
    final mins = duration.inMinutes;
    final secs = duration.inSeconds % 60;
    var dur = duration == Duration.zero
        ? ''
        : ' · $mins:${secs.toString().padLeft(2, '0')}';
    if (bangla) dur = bnDigits(dur);
    return '$kind · $dir · $reasonLabel$dur';
  }
}

class CallHistoryStore extends ChangeNotifier {
  static const maxEntries = 100;
  final List<CallHistoryEntry> _entries = [];
  String? _accountId;
  List<CallHistoryEntry> get entries => List.unmodifiable(_entries);
  int get missedCount => _entries.where((e) => e.missed).length;

  /// History is account-scoped: switching accounts clears it so
  /// one account never sees another's call history.
  void setAccount(String? accountId) {
    if (_accountId == accountId) return;
    _accountId = accountId;
    _entries.clear();
    notifyListeners();
  }

  void add(CallHistoryEntry entry) {
    _entries.insert(0, entry);
    if (_entries.length > maxEntries) {
      _entries.removeRange(maxEntries, _entries.length);
    }
    notifyListeners();
  }

  void clear() {
    _entries.clear();
    notifyListeners();
  }
}

class CallController extends ChangeNotifier {
  static const ringTimeout = Duration(seconds: 45);
  static const maxReconnectAttempts = 5;
  static const maxGroupParticipants = 8;

  final CallSignallingTransport signalling;
  final CallMediaTransport media;
  final MicPermissionGateway micPermission;
  final CameraPermissionGateway cameraPermission;
  final AudioFocusGateway audioFocus;
  final CallHistoryStore history;
  final BackendCallSignallingRepository? signalRepository;
  final PipGateway pip;
  final DateTime Function() _now;

  CallController({
    CallSignallingTransport? signalling,
    CallMediaTransport? media,
    MicPermissionGateway? micPermission,
    CameraPermissionGateway? cameraPermission,
    AudioFocusGateway? audioFocus,
    CallHistoryStore? history,
    this.signalRepository,
    PipGateway? pip,
    DateTime Function()? now,
  }) : signalling = signalling ?? FakeCallSignallingTransport(),
       media = media ?? FakeCallMediaTransport(),
       micPermission = micPermission ?? FakeMicPermissionGateway(),
       cameraPermission = cameraPermission ?? FakeCameraPermissionGateway(),
       audioFocus = audioFocus ?? FakeAudioFocusGateway(),
       history = history ?? CallHistoryStore(),
       pip = pip ?? FakePipGateway(),
       _now = now ?? DateTime.now;

  CallPhase phase = CallPhase.idle;
  CallEndReason? endReason;
  String? callId;
  String peerName = '';
  bool videoRequested = false;
  bool isGroup = false;
  bool muted = true; // MA82: mic off by default
  bool onHold = false;
  bool cameraOn = false;
  bool cameraConsentGiven = false;
  bool audioOnlyFallback = false;
  String? fallbackNote;
  AudioRoute route = AudioRoute.earpiece;
  CallQuality quality = CallQuality.unknown;
  int reconnectAttempts = 0;
  String? errorMessage;
  bool resourcesReleased = false;
  bool minimised = false;
  int signalCursor = 0;
  String? signalNote;

  /// Routes actually present; bluetooth/wired only when the
  /// platform reports them — cycling never fakes a route.
  Set<AudioRoute> availableRoutes = {AudioRoute.earpiece, AudioRoute.speaker};
  final List<CallParticipant> participants = [];

  DateTime? _ringStartedAt;
  DateTime? _connectedAt;
  DateTime? _reconnectAt;
  bool _historyRecorded = false;
  bool _disposed = false;
  int _seq = 0;
  // MA53: bumped per call lifecycle so an in-flight op for a
  // superseded call (even reusing the same call id) is
  // discarded instead of applied to the new call.
  int _callGeneration = 0;

  bool get isActive =>
      phase == CallPhase.outgoingRinging ||
      phase == CallPhase.incomingRinging ||
      phase == CallPhase.connecting ||
      phase == CallPhase.connected ||
      phase == CallPhase.reconnecting;
  bool get isConnected =>
      phase == CallPhase.connected || phase == CallPhase.reconnecting;

  Duration get duration {
    final start = _connectedAt;
    if (start == null) return Duration.zero;
    final end = phase == CallPhase.ended || phase == CallPhase.failed
        ? _endedAt ?? _now()
        : _now();
    final d = end.difference(start);
    return d.isNegative ? Duration.zero : d;
  }

  DateTime? _endedAt;

  String get durationLabel {
    final d = duration;
    final h = d.inHours;
    final m = d.inMinutes % 60;
    final s = d.inSeconds % 60;
    final mm = h > 0 ? m.toString().padLeft(2, '0') : '$m';
    final ss = s.toString().padLeft(2, '0');
    return h > 0 ? '$h:$mm:$ss' : '$mm:$ss';
  }

  String get statusLabel => statusLabelFor(bangla: false);

  /// MA75: Bangla status copy chosen at display time; English is
  /// byte-identical to the previous [statusLabel]. A failed call's
  /// stored English error goes through [_callNoteBn], never raw.
  String statusLabelFor({required bool bangla}) {
    String pick(String en, String bn) => chromeFor(bangla, en, bn);
    return switch (phase) {
      CallPhase.idle => pick('No call', 'কোনো কল নেই'),
      CallPhase.outgoingRinging => pick('Ringing…', 'রিং হচ্ছে…'),
      CallPhase.incomingRinging => pick(
        'Incoming ${videoRequested ? 'video ' : ''}call',
        'আগত ${videoRequested ? 'ভিডিও ' : ''}কল',
      ),
      CallPhase.connecting => pick(
        'Connecting (signalling only)…',
        'সংযোগ হচ্ছে (শুধু সিগন্যালিং)…',
      ),
      CallPhase.connected => pick(
        'Connected (signalling only — no audio or video is flowing)',
        'সংযুক্ত (শুধু সিগন্যালিং — কোনো অডিও বা ভিডিও যাচ্ছে না)',
      ),
      CallPhase.reconnecting => pick(
        'Reconnecting… attempt $reconnectAttempts of '
            '$maxReconnectAttempts',
        'পুনঃসংযোগ হচ্ছে… চেষ্টা '
            '${bnDigits('$reconnectAttempts')} / '
            '${bnDigits('$maxReconnectAttempts')}',
      ),
      CallPhase.ended => switch (endReason) {
        CallEndReason.declined => pick(
          'Call declined',
          'কল প্রত্যাখ্যান করা হয়েছে',
        ),
        CallEndReason.busy => pick(
          'Busy — they are on another call',
          'ব্যস্ত — তিনি অন্য কলে আছেন',
        ),
        CallEndReason.timeout ||
        CallEndReason.noAnswer => pick('No answer', 'উত্তর নেই'),
        CallEndReason.cancelled => pick(
          'Call cancelled',
          'কল বাতিল করা হয়েছে',
        ),
        CallEndReason.missed => pick('Missed call', 'মিসড কল'),
        CallEndReason.glare => pick(
          'Call ended (both sides called at once)',
          'কল শেষ হয়েছে (দুই পক্ষই একই সময়ে কল করেছিল)',
        ),
        _ => pick('Call ended', 'কল শেষ হয়েছে'),
      },
      CallPhase.failed =>
        errorMessage == null
            ? pick('Call failed', 'কল ব্যর্থ হয়েছে')
            : bangla
            ? _callNoteBn(errorMessage!)
            : errorMessage!,
    };
  }

  void _set(CallPhase next) {
    phase = next;
    if (!_disposed) notifyListeners();
  }

  Future<bool> _ensureMic() async {
    var state = await micPermission.state();
    if (state == MicPermissionState.unknown) {
      state = await micPermission.request();
    }
    return state == MicPermissionState.granted;
  }

  /// Camera may only turn on with BOTH explicit consent and
  /// permission. Returns whether the camera is now on.
  Future<bool> enableCamera({required bool consent}) async {
    if (!consent) {
      cameraOn = false;
      fallbackNote =
          'Camera stays off — explicit consent was not given. '
          'No audio/video media is flowing.';
      audioOnlyFallback = videoRequested;
      notifyListeners();
      return false;
    }
    cameraConsentGiven = true;
    var state = await cameraPermission.state();
    if (state == CameraPermissionState.unknown) {
      state = await cameraPermission.request();
    }
    if (state != CameraPermissionState.granted) {
      cameraOn = false;
      audioOnlyFallback = true;
      fallbackNote =
          'Camera permission denied — camera stays off and no '
          'audio/video media is flowing. '
          'You can allow camera access in system settings.';
      notifyListeners();
      return false;
    }
    cameraOn = true;
    audioOnlyFallback = false;
    fallbackNote = null;
    await media.setCameraEnabled(true);
    for (final p in participants.where((p) => p.isSelf)) {
      p.cameraOn = true;
    }
    notifyListeners();
    return true;
  }

  Future<void> disableCamera() async {
    cameraOn = false;
    await media.setCameraEnabled(false);
    for (final p in participants.where((p) => p.isSelf)) {
      p.cameraOn = false;
    }
    notifyListeners();
  }

  Future<void> switchCamera() async {
    if (!cameraOn) return;
    await media.switchCamera();
    notifyListeners();
  }

  Future<void> startOutgoing({
    required String peerId,
    required String name,
    bool video = false,
    bool cameraConsent = false,
    bool group = false,
    List<CallParticipant> roster = const [],
  }) async {
    if (isActive) return;
    _incomingFlag = false;
    peerName = name;
    videoRequested = video;
    isGroup = group;
    cameraOn = false;
    muted = true;
    cameraConsentGiven = false;
    audioOnlyFallback = false;
    fallbackNote = null;
    errorMessage = null;
    endReason = null;
    _historyRecorded = false;
    _connectedAt = null;
    _endedAt = null;
    reconnectAttempts = 0;
    minimised = false;
    signalCursor = 0;
    signalNote = null;
    _callGeneration++;
    participants
      ..clear()
      ..add(CallParticipant(id: 'self', name: 'You', isSelf: true, muted: true))
      ..addAll(
        roster.isEmpty
            ? [CallParticipant(id: peerId, name: name)]
            : roster.take(maxGroupParticipants - 1),
      );
    if (!await _ensureMic()) {
      errorMessage =
          'Microphone permission denied — the call was not placed. '
          'Allow microphone access in system settings to call.';
      _set(CallPhase.failed);
      _recordHistory(CallDirection.outgoing, CallEndReason.failed);
      return;
    }
    callId = 'call-${++_seq}-${_now().millisecondsSinceEpoch}';
    _ringStartedAt = _now();
    _set(CallPhase.outgoingRinging);
    try {
      await signalling.invite(callId!, peerId, video: video);
    } catch (_) {
      errorMessage =
          'Could not reach the signalling server — '
          'the call was not placed.';
      await _finish(CallEndReason.failed, CallDirection.outgoing, failed: true);
      return;
    }
    if (video) {
      // Consent gate: without it the call proceeds audio-only and
      // the camera never turns on.
      await enableCamera(consent: cameraConsent);
    }
  }

  /// Returns false when the invite was ignored (duplicate id, or
  /// glare: we are already calling — outgoing wins, incoming is
  /// declined as glare).
  Future<bool> receiveIncoming({
    required String id,
    required String callerName,
    bool video = false,
    bool group = false,
    List<CallParticipant> roster = const [],
  }) async {
    if (callId == id && isActive) return false; // duplicate invite
    if (phase == CallPhase.outgoingRinging) {
      await signalling.decline(id);
      return false; // glare
    }
    if (isActive) {
      await signalling.decline(id); // busy
      return false;
    }
    callId = id;
    _incomingFlag = true;
    peerName = callerName;
    videoRequested = video;
    isGroup = group;
    cameraOn = false;
    muted = true;
    cameraConsentGiven = false;
    audioOnlyFallback = false;
    fallbackNote = null;
    endReason = null;
    _historyRecorded = false;
    _connectedAt = null;
    _endedAt = null;
    reconnectAttempts = 0;
    minimised = false;
    signalCursor = 0;
    signalNote = null;
    _callGeneration++;
    participants
      ..clear()
      ..add(CallParticipant(id: 'self', name: 'You', isSelf: true, muted: true))
      ..addAll(
        roster.isEmpty
            ? [CallParticipant(id: 'caller', name: callerName)]
            : roster.take(maxGroupParticipants - 1),
      );
    _ringStartedAt = _now();
    _set(CallPhase.incomingRinging);
    return true;
  }

  /// Signalling accepted ≠ media connected: only a started media
  /// transport may move the call to connected. With no reviewed
  /// WebRTC transport this fails honestly instead of pretending.
  Future<bool> _startMedia(CallDirection direction) async {
    try {
      await media.start(video: videoRequested);
      return true;
    } catch (_) {
      errorMessage =
          'No media transport is available in this '
          'build — signalling connected, but no audio/video can flow.';
      if (callId != null) {
        try {
          await signalling.end(callId!, forAll: false);
        } catch (_) {}
      }
      await _finish(CallEndReason.failed, direction, failed: true);
      return false;
    }
  }

  Future<void> answer({
    bool withVideo = false,
    bool cameraConsent = false,
  }) async {
    if (phase != CallPhase.incomingRinging || callId == null) return;
    if (!await _ensureMic()) {
      errorMessage =
          'Microphone permission denied — the call was not answered.';
      await signalling.decline(callId!);
      endReason = CallEndReason.failed;
      _endedAt = _now();
      _set(CallPhase.failed);
      _recordHistory(CallDirection.incoming, CallEndReason.failed);
      return;
    }
    _set(CallPhase.connecting);
    // Answering "with video" still requires explicit consent;
    // otherwise we answer audio-only and say so.
    final consent = withVideo && cameraConsent;
    await signalling.accept(callId!, cameraConsent: consent);
    await audioFocus.requestFocus();
    if (!await _startMedia(CallDirection.incoming)) return;
    if (withVideo) {
      await enableCamera(consent: cameraConsent);
    } else if (videoRequested) {
      audioOnlyFallback = true;
      fallbackNote =
          'Answered without video — your camera is off and no '
          'audio/video media is flowing.';
    }
    _connectedAt = _now();
    _set(CallPhase.connected);
  }

  Future<void> decline() async {
    if (phase != CallPhase.incomingRinging || callId == null) return;
    try {
      await signalling.decline(callId!);
    } catch (_) {
      // MA53: local end proceeds even if signalling fails;
      // the call must not stay ringing with media held.
    }
    await _finish(CallEndReason.declined, CallDirection.incoming);
  }

  Future<void> cancel() async {
    if (phase != CallPhase.outgoingRinging || callId == null) return;
    try {
      await signalling.cancel(callId!);
    } catch (_) {}
    await _finish(CallEndReason.cancelled, CallDirection.outgoing);
  }

  Future<void> endCall({bool forAll = false}) async {
    if (!isActive || callId == null) return;
    final direction = _incomingFlag
        ? CallDirection.incoming
        : CallDirection.outgoing;
    try {
      await signalling.end(callId!, forAll: forAll && isGroup);
    } catch (_) {}
    await _finish(CallEndReason.completed, direction);
  }

  bool _incomingFlag = false;

  // Remote signalling events (from polling / push later).
  Future<void> remoteAccepted() async {
    if (phase != CallPhase.outgoingRinging) return;
    _set(CallPhase.connecting);
    await audioFocus.requestFocus();
    if (!await _startMedia(CallDirection.outgoing)) return;
    _connectedAt = _now();
    _set(CallPhase.connected);
  }

  Future<void> remoteDeclined() async {
    if (!isActive) return;
    await _finish(CallEndReason.declined, CallDirection.outgoing);
  }

  Future<void> remoteBusy() async {
    if (!isActive) return;
    await _finish(CallEndReason.busy, CallDirection.outgoing);
  }

  Future<void> remoteEnded() async {
    if (!isActive) return;
    await _finish(
      CallEndReason.remoteEnded,
      _incomingFlag ? CallDirection.incoming : CallDirection.outgoing,
    );
  }

  Future<void> setMuted(bool value) async {
    muted = value;
    await media.setMuted(value);
    for (final p in participants.where((p) => p.isSelf)) {
      p.muted = value;
    }
    notifyListeners();
  }

  void setRoute(AudioRoute next) {
    if (!availableRoutes.contains(next)) return;
    route = next;
    notifyListeners();
  }

  /// Next actually-available route (earpiece/speaker by default).
  void cycleRoute() {
    final routes = AudioRoute.values.where(availableRoutes.contains).toList();
    if (routes.length < 2) return;
    setRoute(routes[(routes.indexOf(route) + 1) % routes.length]);
  }

  /// Minimise to PiP where the platform supports it; honest
  /// false (stays full-screen) otherwise.
  Future<bool> minimise() async {
    if (!isActive) return false;
    minimised = await pip.enterPip();
    if (!minimised) {
      signalNote = 'Picture-in-picture is not available in this build.';
    }
    notifyListeners();
    return minimised;
  }

  bool get _signalPhaseAllowed =>
      phase == CallPhase.connecting ||
      phase == CallPhase.connected ||
      phase == CallPhase.reconnecting;

  /// MB19 role/phase rules enforced client-side too: offer from
  /// caller, answer from callee, ICE from either, only while
  /// accepted/connecting/connected/reconnecting.
  Future<bool> sendSignal(CallSignalKind kind, List<int> payload) async {
    final repo = signalRepository;
    if (repo == null || callId == null || !_signalPhaseAllowed) return false;
    if (kind == CallSignalKind.offer && _incomingFlag) return false;
    if (kind == CallSignalKind.answer && !_incomingFlag) return false;
    final generation = _callGeneration;
    final sentCallId = callId!;
    await repo.sendSignal(sentCallId, kind, payload);
    return generation == _callGeneration &&
        callId == sentCallId &&
        _signalPhaseAllowed;
  }

  /// Max signals processed from one poll (MA36 defensive cap).
  static const maxSignalsPerPoll = 50;

  /// Poll MB19 signals after the cursor. The cursor advances
  /// through the last returned signal (MA36: seqs are server
  /// assigned and a gap means those seqs belong to signals not
  /// addressed to this device / already expired — waiting for
  /// contiguity would stall polling forever). If a poll returns
  /// more than [maxSignalsPerPoll], only the first 50 (lowest
  /// seqs) are processed and the cursor stops there, so the
  /// remainder is re-polled next time instead of being dropped
  /// or processed unboundedly.
  Future<List<CallSignal>> pollSignals() async {
    final repo = signalRepository;
    if (repo == null || callId == null || !_signalPhaseAllowed) return [];
    final polledCallId = callId!;
    final generation = _callGeneration;
    final page = await repo.pollSignalsPage(polledCallId, after: signalCursor);
    final signals = page.signals;
    // REV-04: signal queues are deleted at call end and bound to the
    // accepting device; a poll completing after end (or for a
    // superseded call) is discarded, never surfaced.
    if (generation != _callGeneration ||
        callId != polledCallId ||
        !_signalPhaseAllowed) {
      return [];
    }
    final processed = signals.length > maxSignalsPerPoll
        ? signals.sublist(0, maxSignalsPerPoll)
        : signals;
    if (processed.length == signals.length) {
      // MA62: server cursor authoritative (filtered seqs
      // included) once every returned signal was processed.
      if (page.nextCursor > signalCursor) signalCursor = page.nextCursor;
    } else if (processed.isNotEmpty && processed.last.seq > signalCursor) {
      signalCursor = processed.last.seq;
    }
    return processed;
  }

  void setHold(bool value) {
    onHold = value;
    notifyListeners();
  }

  /// Add-participant is a labelled prototype until group media
  /// signalling exists; it never pretends someone joined.
  bool addParticipantPrototype() => false;

  void updateRoster(List<CallParticipant> roster) {
    final self = participants.where((p) => p.isSelf).toList();
    participants
      ..clear()
      ..addAll(self)
      ..addAll(roster.take(maxGroupParticipants - self.length));
    notifyListeners();
  }

  void setSpeaking(String participantId, bool speaking) {
    for (final p in participants) {
      if (p.id == participantId) p.speaking = speaking;
    }
    notifyListeners();
  }

  /// Feed synthetic stats; poor quality drops video to audio-only
  /// (labelled) instead of pretending video continues.
  Future<void> applyStats(CallStats stats) async {
    quality = stats.quality;
    if (quality == CallQuality.poor && cameraOn) {
      await disableCamera();
      audioOnlyFallback = true;
      fallbackNote =
          'Poor connection (synthetic stats) — camera turned '
          'off in this preview; no audio/video media is flowing.';
    }
    notifyListeners();
  }

  void networkLost() {
    if (phase != CallPhase.connected) return;
    reconnectAttempts = 0;
    _reconnectAt = _now();
    _set(CallPhase.reconnecting);
  }

  Future<void> networkRestored() async {
    if (phase != CallPhase.reconnecting) return;
    final repo = signalRepository;
    if (repo != null && callId != null) {
      final generation = _callGeneration;
      try {
        await repo.reconnect(callId!);
      } catch (_) {
        if (generation != _callGeneration || phase != CallPhase.reconnecting) {
          return;
        }
        signalNote = 'Reconnect was not confirmed by the server yet.';
        notifyListeners();
        return; // stay reconnecting; tick backoff continues
      }
      // MA53: ended/superseded while reconnecting — never
      // resurrect an ended call to connected.
      if (generation != _callGeneration || phase != CallPhase.reconnecting) {
        return;
      }
    }
    reconnectAttempts = 0;
    signalNote = null;
    _set(CallPhase.connected);
  }

  /// GSM interruption simulation states.
  void interruptionBegan() {
    if (isConnected) setHold(true);
  }

  void interruptionEnded() {
    if (isConnected) setHold(false);
  }

  /// Advance timers. UI calls this once per second; tests drive
  /// it with a fake clock.
  Future<void> tick() async {
    final now = _now();
    if ((phase == CallPhase.outgoingRinging ||
            phase == CallPhase.incomingRinging) &&
        _ringStartedAt != null &&
        now.difference(_ringStartedAt!) >= ringTimeout) {
      final incoming = phase == CallPhase.incomingRinging;
      if (callId != null) {
        if (incoming) {
          await signalling.decline(callId!);
        } else {
          await signalling.cancel(callId!);
        }
      }
      await _finish(
        incoming ? CallEndReason.missed : CallEndReason.noAnswer,
        incoming ? CallDirection.incoming : CallDirection.outgoing,
      );
      return;
    }
    if (phase == CallPhase.reconnecting && _reconnectAt != null) {
      final backoff = Duration(seconds: 2 << reconnectAttempts);
      if (now.difference(_reconnectAt!) >= backoff) {
        reconnectAttempts++;
        _reconnectAt = now;
        if (reconnectAttempts > maxReconnectAttempts) {
          errorMessage =
              'Connection lost — reconnecting failed after '
              '$maxReconnectAttempts attempts.';
          await _finish(
            CallEndReason.failed,
            _incomingFlag ? CallDirection.incoming : CallDirection.outgoing,
            failed: true,
          );
          return;
        }
        notifyListeners();
      }
    }
    if (isConnected) notifyListeners(); // duration refresh
  }

  Future<void> _finish(
    CallEndReason reason,
    CallDirection direction, {
    bool failed = false,
  }) async {
    endReason = reason;
    _endedAt = _now();
    _callGeneration++;
    // REV-04: clear local signal cursor/state at call end.
    signalCursor = 0;
    signalNote = null;
    cameraOn = false;
    muted = true;
    onHold = false;
    await media.release();
    await audioFocus.abandonFocus();
    resourcesReleased = media.isReleased;
    _set(failed ? CallPhase.failed : CallPhase.ended);
    _recordHistory(direction, reason);
  }

  void _recordHistory(CallDirection direction, CallEndReason reason) {
    if (_historyRecorded) return;
    _historyRecorded = true;
    history.add(
      CallHistoryEntry(
        id: callId ?? 'call-${++_seq}',
        peerName: peerName.isEmpty ? 'Unknown' : peerName,
        direction: direction,
        video: videoRequested,
        reason: reason,
        duration: _connectedAt == null ? Duration.zero : duration,
        at: _now(),
      ),
    );
  }

  @override
  void dispose() {
    _disposed = true;
    if (!media.isReleased) unawaited(media.release());
    unawaited(audioFocus.abandonFocus());
    resourcesReleased = true;
    super.dispose();
  }
}

/// Synthetic demo controllers for the Live tab. No media flows.
Future<CallController> syntheticIncomingCall({bool video = true}) async {
  final c = CallController();
  c._incomingFlag = true;
  await c.receiveIncoming(
    id: 'synthetic-incoming-1',
    callerName: 'Nila',
    video: video,
  );
  return c;
}

Future<CallController> syntheticGroupCall() async {
  final c = CallController();
  await c.startOutgoing(
    peerId: 'friday-adda',
    name: 'Friday Adda',
    group: true,
    roster: [
      CallParticipant(id: 'rahim', name: 'Rahim', isOrganizer: true),
      CallParticipant(id: 'fatima', name: 'Fatima', muted: true),
      CallParticipant(id: 'karim', name: 'Karim'),
      CallParticipant(id: 'nusrat', name: 'Nusrat', cameraOn: false),
    ],
  );
  await c.remoteAccepted();
  c.setSpeaking('rahim', true);
  return c;
}

Widget _roundCallAction({
  required IconData icon,
  required String label,
  required Color background,
  required VoidCallback? onPressed,
}) => Column(
  mainAxisSize: MainAxisSize.min,
  children: [
    FilledButton(
      style: FilledButton.styleFrom(
        backgroundColor: background,
        foregroundColor: Colors.white,
        shape: const CircleBorder(),
        padding: const EdgeInsets.all(18),
        // 26dp icon + 36dp padding = 62dp target (>= 48dp).
        minimumSize: const Size.square(62),
      ),
      onPressed: onPressed,
      child: Icon(icon, size: 26, semanticLabel: label),
    ),
    const SizedBox(height: 6),
    // MA75: long Bangla labels at 2.5x must wrap inside the Wrap
    // item (as in call_screen MA53), not overflow the screen.
    ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 140),
      child: ExcludeSemantics(
        child: Text(
          label,
          textAlign: TextAlign.center,
          style: const TextStyle(fontSize: 12),
        ),
      ),
    ),
  ],
);

class _CallScaffold extends StatelessWidget {
  final CallController controller;
  final Widget child;
  const _CallScaffold({required this.controller, required this.child});
  @override
  Widget build(BuildContext context) {
    final bangla = context.appLanguage.usesBanglaChrome;
    return Scaffold(
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(20, 24, 20, 24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                controller.peerName.isEmpty
                    ? chrome(context, 'Unknown caller', 'অজানা কলার')
                    : controller.peerName,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  fontSize: 28,
                  fontWeight: FontWeight.bold,
                ),
              ),
              const SizedBox(height: 6),
              // MA75: status changes (ringing -> connected/ended/
              // failed) are announced without moving focus. The
              // per-second duration below is deliberately NOT a
              // live region.
              Semantics(
                container: true,
                liveRegion: true,
                label: controller.statusLabelFor(bangla: bangla),
                child: ExcludeSemantics(
                  child: Text(
                    controller.statusLabelFor(bangla: bangla),
                    textAlign: TextAlign.center,
                  ),
                ),
              ),
              if (controller.isConnected) ...[
                const SizedBox(height: 4),
                Semantics(
                  container: true,
                  label: chrome(
                    context,
                    'Call duration ${controller.durationLabel}',
                    'কলের সময়কাল ${bnDigits(controller.durationLabel)}',
                  ),
                  child: ExcludeSemantics(
                    child: Text(
                      bangla
                          ? bnDigits(controller.durationLabel)
                          : controller.durationLabel,
                      textAlign: TextAlign.center,
                      style: const TextStyle(
                        fontFeatures: [FontFeature.tabularFigures()],
                      ),
                    ),
                  ),
                ),
              ],
              const SizedBox(height: 16),
              child,
              const SizedBox(height: 20),
              Text(
                chrome(context, callSyntheticLabel, callSyntheticLabelBn),
                textAlign: TextAlign.center,
              ),
              Text(
                callMediaHonestyLabel(bangla: bangla),
                textAlign: TextAlign.center,
              ),
              Text(
                chrome(context, callEncryptionLabel, callEncryptionLabelBn),
                textAlign: TextAlign.center,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// MA75: fallback/error note as a live region so a camera/mic
/// permission outcome is announced when it appears.
Widget _fallbackNote(BuildContext context, String note) => Semantics(
  container: true,
  liveRegion: true,
  label: _callNote(context, note),
  child: ExcludeSemantics(
    child: Text(_callNote(context, note), textAlign: TextAlign.center),
  ),
);

class IncomingCallExperience extends StatefulWidget {
  final CallController controller;
  const IncomingCallExperience({super.key, required this.controller});
  @override
  State<IncomingCallExperience> createState() => _IncomingCallExperienceState();
}

class _IncomingCallExperienceState extends State<IncomingCallExperience> {
  bool _consent = false;
  Timer? _timer;
  CallController get c => widget.controller;
  @override
  void initState() {
    super.initState();
    c.addListener(_refresh);
    _timer = Timer.periodic(const Duration(seconds: 1), (_) => c.tick());
  }

  void _refresh() {
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    _timer?.cancel();
    c.removeListener(_refresh);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final ringing = c.phase == CallPhase.incomingRinging;
    return _CallScaffold(
      controller: c,
      child: Column(
        children: [
          // Decorative initial; the name above is the announcement.
          ExcludeSemantics(
            child: CircleAvatar(
              radius: 48,
              child: Text(
                c.peerName.isEmpty ? '?' : c.peerName.characters.first,
                style: const TextStyle(fontSize: 36),
              ),
            ),
          ),
          if (c.videoRequested && ringing) ...[
            const SizedBox(height: 16),
            CheckboxListTile(
              value: _consent,
              onChanged: (v) => setState(() => _consent = v ?? false),
              title: Text(
                chrome(
                  context,
                  'Allow my camera for this video call',
                  'এই ভিডিও কলের জন্য আমার ক্যামেরা অনুমোদন করুন',
                ),
              ),
              subtitle: Text(
                chrome(
                  context,
                  'Camera and microphone are off by default. '
                      'Answering with video requires this explicit '
                      'consent. No audio is sent and no video is '
                      'sent in this build.',
                  'ক্যামেরা ও মাইক্রোফোন ডিফল্টভাবে বন্ধ। ভিডিওতে '
                      'উত্তর দিতে এই স্পষ্ট সম্মতি লাগবে। এই বিল্ডে '
                      'কোনো অডিও পাঠানো হয় না, কোনো ভিডিও পাঠানো হয় না।',
                ),
              ),
              controlAffinity: ListTileControlAffinity.leading,
            ),
          ],
          if (c.fallbackNote != null) ...[
            const SizedBox(height: 8),
            _fallbackNote(context, c.fallbackNote!),
          ],
          const SizedBox(height: 24),
          if (ringing)
            Wrap(
              alignment: WrapAlignment.center,
              spacing: 16,
              runSpacing: 12,
              children: [
                _roundCallAction(
                  icon: Icons.call_end,
                  label: chrome(context, 'Decline', 'প্রত্যাখ্যান করুন'),
                  background: const Color(0xffc62828),
                  onPressed: () => c.decline(),
                ),
                _roundCallAction(
                  icon: Icons.call,
                  label: chrome(context, 'Answer audio', 'অডিওতে উত্তর দিন'),
                  background: const Color(0xff2e7d32),
                  onPressed: () => c.answer(),
                ),
                if (c.videoRequested)
                  _roundCallAction(
                    icon: Icons.videocam_outlined,
                    label: chrome(context, 'Answer video', 'ভিডিওতে উত্তর দিন'),
                    background: const Color(0xff1565c0),
                    onPressed: _consent
                        ? () => c.answer(withVideo: true, cameraConsent: true)
                        : null,
                  ),
              ],
            )
          else if (c.isConnected)
            _roundCallAction(
              icon: Icons.call_end,
              label: chrome(context, 'End call', 'কল শেষ করুন'),
              background: const Color(0xffc62828),
              onPressed: () => c.endCall(),
            )
          else
            FilledButton(
              style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
              onPressed: () => Navigator.pop(context),
              child: Text(chrome(context, 'Close', 'বন্ধ করুন')),
            ),
          const SizedBox(height: 16),
          Wrap(
            alignment: WrapAlignment.center,
            spacing: 8,
            runSpacing: 8,
            children: [
              TextButton.icon(
                style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
                onPressed: () => ScaffoldMessenger.of(context).showSnackBar(
                  SnackBar(
                    content: Text(
                      chrome(
                        context,
                        'Block is available from the chat profile',
                        'চ্যাট প্রোফাইল থেকে ব্লক করা যাবে',
                      ),
                    ),
                  ),
                ),
                icon: const Icon(Icons.block_outlined),
                label: Text(chrome(context, 'Block', 'ব্লক করুন')),
              ),
              TextButton.icon(
                style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
                onPressed: () => ScaffoldMessenger.of(context).showSnackBar(
                  SnackBar(
                    content: Text(
                      chrome(
                        context,
                        'Report (prototype — nothing was sent)',
                        'রিপোর্ট (প্রোটোটাইপ — কিছু পাঠানো হয়নি)',
                      ),
                    ),
                  ),
                ),
                icon: const Icon(Icons.flag_outlined),
                label: Text(
                  chrome(context, 'Report (prototype)', 'রিপোর্ট (প্রোটোটাইপ)'),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class InCallExperience extends StatefulWidget {
  final CallController controller;
  const InCallExperience({super.key, required this.controller});
  @override
  State<InCallExperience> createState() => _InCallExperienceState();
}

class _InCallExperienceState extends State<InCallExperience> {
  Timer? _timer;
  CallController get c => widget.controller;
  @override
  void initState() {
    super.initState();
    c.addListener(_refresh);
    _timer = Timer.periodic(const Duration(seconds: 1), (_) => c.tick());
  }

  void _refresh() {
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    _timer?.cancel();
    c.removeListener(_refresh);
    super.dispose();
  }

  Future<void> _toggleCamera() async {
    if (c.cameraOn) {
      await c.disableCamera();
      return;
    }
    final consent =
        await showDialog<bool>(
          context: context,
          builder: (d) => AlertDialog(
            scrollable: true,
            title: Text(
              chrome(context, 'Turn on your camera?', 'ক্যামেরা চালু করবেন?'),
            ),
            content: Text(
              chrome(
                context,
                'Your camera and microphone are off by default. In '
                    'this build no audio/video is sent — this only '
                    'changes synthetic state.',
                'আপনার ক্যামেরা ও মাইক্রোফোন ডিফল্টভাবে বন্ধ। এই '
                    'বিল্ডে কোনো অডিও/ভিডিও পাঠানো হয় না — এটি শুধু '
                    'কৃত্রিম অবস্থা বদলায়।',
              ),
            ),
            actions: [
              TextButton(
                style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
                autofocus: true,
                onPressed: () => Navigator.pop(d, false),
                child: Text(chrome(context, 'No', 'না')),
              ),
              FilledButton(
                style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
                onPressed: () => Navigator.pop(d, true),
                child: Text(
                  chrome(
                    context,
                    'Yes, allow camera',
                    'হ্যাঁ, ক্যামেরা অনুমোদন করুন',
                  ),
                ),
              ),
            ],
          ),
        ) ??
        false;
    await c.enableCamera(consent: consent);
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final bangla = context.appLanguage.usesBanglaChrome;
    return _CallScaffold(
      controller: c,
      child: Column(
        children: [
          if (c.phase == CallPhase.reconnecting)
            Card(
              color: colors.errorContainer,
              child: ListTile(
                leading: const ExcludeSemantics(
                  child: Icon(Icons.signal_wifi_off_outlined),
                ),
                title: Text(c.statusLabelFor(bangla: bangla)),
                subtitle: Text(
                  chrome(
                    context,
                    'Retrying signalling — reconnect is not '
                        'confirmed yet and no audio/video media '
                        'is flowing.',
                    'সিগন্যালিং আবার চেষ্টা হচ্ছে — পুনঃসংযোগ এখনো '
                        'নিশ্চিত নয় এবং কোনো অডিও/ভিডিও মিডিয়া '
                        'যাচ্ছে না।',
                  ),
                ),
              ),
            ),
          if (c.videoRequested || c.isGroup)
            _VideoLayout(controller: c)
          else
            ExcludeSemantics(
              child: CircleAvatar(
                radius: 48,
                child: Text(
                  c.peerName.isEmpty ? '?' : c.peerName.characters.first,
                  style: const TextStyle(fontSize: 36),
                ),
              ),
            ),
          const SizedBox(height: 12),
          Wrap(
            alignment: WrapAlignment.center,
            spacing: 8,
            runSpacing: 8,
            children: [
              Chip(
                avatar: const Icon(Icons.network_check_outlined, size: 18),
                label: Text(c.quality.labelFor(bangla: bangla)),
              ),
              Chip(
                avatar: Icon(
                  c.cameraOn
                      ? Icons.videocam_outlined
                      : Icons.videocam_off_outlined,
                  size: 18,
                ),
                label: Text(
                  c.cameraOn
                      ? chrome(
                          context,
                          'Camera on (synthetic)',
                          'ক্যামেরা চালু (কৃত্রিম)',
                        )
                      : chrome(context, 'Camera off', 'ক্যামেরা বন্ধ'),
                ),
              ),
              Chip(
                avatar: Icon(
                  c.muted ? Icons.mic_off_outlined : Icons.mic_outlined,
                  size: 18,
                ),
                label: Text(
                  c.muted
                      ? chrome(context, 'Microphone off', 'মাইক্রোফোন বন্ধ')
                      : chrome(
                          context,
                          'Microphone on (synthetic)',
                          'মাইক্রোফোন চালু (কৃত্রিম)',
                        ),
                ),
              ),
              if (c.audioOnlyFallback)
                Chip(
                  avatar: const Icon(Icons.headset_mic_outlined, size: 18),
                  // MA82: not "audio-only" — no audio flows either.
                  label: Text(
                    chrome(
                      context,
                      'Video off (signalling only)',
                      'ভিডিও বন্ধ (শুধু সিগন্যালিং)',
                    ),
                  ),
                ),
              if (c.onHold)
                Chip(
                  avatar: const Icon(Icons.pause_circle_outline, size: 18),
                  label: Text(chrome(context, 'On hold', 'হোল্ডে আছে')),
                ),
            ],
          ),
          if (c.fallbackNote != null) ...[
            const SizedBox(height: 8),
            _fallbackNote(context, c.fallbackNote!),
          ],
          const SizedBox(height: 20),
          if (c.isActive)
            Wrap(
              alignment: WrapAlignment.center,
              spacing: 14,
              runSpacing: 12,
              children: [
                _roundCallAction(
                  icon: c.muted ? Icons.mic_off_outlined : Icons.mic_outlined,
                  label: c.muted
                      ? chrome(context, 'Unmute', 'নীরবতা তুলুন')
                      : chrome(context, 'Mute', 'নীরব করুন'),
                  background: colors.primary,
                  onPressed: () => c.setMuted(!c.muted),
                ),
                _roundCallAction(
                  icon: c.route == AudioRoute.speaker
                      ? Icons.volume_up_outlined
                      : Icons.hearing_outlined,
                  label: switch (c.route) {
                    AudioRoute.earpiece => chrome(
                      context,
                      'Earpiece',
                      'ইয়ারপিস',
                    ),
                    AudioRoute.speaker => chrome(context, 'Speaker', 'স্পিকার'),
                    AudioRoute.bluetooth => chrome(
                      context,
                      'Bluetooth',
                      'ব্লুটুথ',
                    ),
                    AudioRoute.wired => chrome(context, 'Wired', 'তারযুক্ত'),
                  },
                  background: colors.primary,
                  onPressed: c.cycleRoute,
                ),
                _roundCallAction(
                  icon: c.cameraOn
                      ? Icons.videocam_off_outlined
                      : Icons.videocam_outlined,
                  label: c.cameraOn
                      ? chrome(context, 'Camera off', 'ক্যামেরা বন্ধ করুন')
                      : chrome(context, 'Camera on', 'ক্যামেরা চালু করুন'),
                  background: colors.primary,
                  onPressed: _toggleCamera,
                ),
                _roundCallAction(
                  icon: Icons.cameraswitch_outlined,
                  label: chrome(context, 'Switch camera', 'ক্যামেরা বদলান'),
                  background: colors.primary,
                  onPressed: c.cameraOn ? () => c.switchCamera() : null,
                ),
                _roundCallAction(
                  icon: c.onHold
                      ? Icons.play_arrow_outlined
                      : Icons.pause_outlined,
                  label: c.onHold
                      ? chrome(context, 'Resume', 'আবার শুরু করুন')
                      : chrome(context, 'Hold', 'হোল্ড করুন'),
                  background: colors.primary,
                  onPressed: () => c.setHold(!c.onHold),
                ),
                _roundCallAction(
                  icon: Icons.picture_in_picture_alt_outlined,
                  label: chrome(context, 'Minimise', 'ছোট করুন'),
                  background: colors.primary,
                  onPressed: () async {
                    final ok = await c.minimise();
                    if (!ok && context.mounted) {
                      ScaffoldMessenger.of(context).showSnackBar(
                        SnackBar(
                          content: Text(
                            chrome(
                              context,
                              'Picture-in-picture is not available '
                                  'in this build',
                              'এই বিল্ডে পিকচার-ইন-পিকচার পাওয়া '
                                  'যাচ্ছে না',
                            ),
                          ),
                        ),
                      );
                    }
                  },
                ),
                _roundCallAction(
                  icon: Icons.dialpad_outlined,
                  label: chrome(
                    context,
                    'Keypad (prototype)',
                    'কিপ্যাড (প্রোটোটাইপ)',
                  ),
                  background: colors.primary,
                  onPressed: () => ScaffoldMessenger.of(context).showSnackBar(
                    SnackBar(
                      content: Text(
                        chrome(
                          context,
                          'Keypad is a prototype in this build',
                          'এই বিল্ডে কিপ্যাড একটি প্রোটোটাইপ',
                        ),
                      ),
                    ),
                  ),
                ),
                _roundCallAction(
                  icon: Icons.person_add_outlined,
                  label: chrome(
                    context,
                    'Add (prototype)',
                    'যোগ করুন (প্রোটোটাইপ)',
                  ),
                  background: colors.primary,
                  onPressed: () {
                    c.addParticipantPrototype();
                    ScaffoldMessenger.of(context).showSnackBar(
                      SnackBar(
                        content: Text(
                          chrome(
                            context,
                            'Adding people mid-call is a prototype — '
                                'nobody was added',
                            'কলের মাঝে লোক যোগ করা একটি প্রোটোটাইপ — '
                                'কাউকে যোগ করা হয়নি',
                          ),
                        ),
                      ),
                    );
                  },
                ),
                _roundCallAction(
                  icon: Icons.call_end,
                  label: c.isGroup
                      ? chrome(context, 'Leave call', 'কল ছেড়ে যান')
                      : chrome(context, 'End call', 'কল শেষ করুন'),
                  background: const Color(0xffc62828),
                  onPressed: () => c.endCall(),
                ),
                if (c.isGroup)
                  _roundCallAction(
                    icon: Icons.call_end_outlined,
                    label: chrome(context, 'End for all', 'সবার জন্য শেষ করুন'),
                    background: const Color(0xff6a1b1b),
                    onPressed: () => c.endCall(forAll: true),
                  ),
              ],
            )
          else
            FilledButton(
              style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
              onPressed: () => Navigator.pop(context),
              child: Text(chrome(context, 'Close', 'বন্ধ করুন')),
            ),
        ],
      ),
    );
  }
}

class _VideoLayout extends StatelessWidget {
  final CallController controller;
  const _VideoLayout({required this.controller});
  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final largeText = MediaQuery.textScalerOf(context).scale(1) > 1.6;
    final others = controller.participants.where((p) => !p.isSelf).toList();
    return Column(
      children: [
        Stack(
          children: [
            Container(
              // MA75: min-height, not fixed — at 2.5x the stage
              // copy grows instead of overflowing a 220dp box.
              constraints: const BoxConstraints(minHeight: 220),
              width: double.infinity,
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 128),
              decoration: BoxDecoration(
                color: colors.surfaceContainerHighest,
                borderRadius: BorderRadius.circular(16),
                border: Border.all(color: colors.outlineVariant),
              ),
              child: Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    ExcludeSemantics(
                      child: Icon(
                        Icons.videocam_off_outlined,
                        size: 40,
                        color: colors.onSurfaceVariant,
                      ),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      chrome(context, 'No video feed', 'কোনো ভিডিও ফিড নেই'),
                    ),
                    Text(
                      controller.peerName.isEmpty
                          ? chrome(context, 'Unknown caller', 'অজানা কলার')
                          : controller.peerName,
                      textAlign: TextAlign.center,
                      style: const TextStyle(fontWeight: FontWeight.bold),
                    ),
                  ],
                ),
              ),
            ),
            Positioned(
              right: 12,
              bottom: 12,
              child: Semantics(
                container: true,
                label: controller.cameraOn
                    ? chrome(
                        context,
                        'Your preview (synthetic, no video sent)',
                        'আপনার প্রিভিউ (কৃত্রিম, কোনো ভিডিও পাঠানো হয় না)',
                      )
                    : chrome(
                        context,
                        'Your preview, camera off',
                        'আপনার প্রিভিউ, ক্যামেরা বন্ধ',
                      ),
                child: ExcludeSemantics(
                  child: Container(
                    width: largeText ? 112 : 84,
                    constraints: const BoxConstraints(minHeight: 112),
                    padding: const EdgeInsets.all(8),
                    decoration: BoxDecoration(
                      color: colors.surface,
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(color: colors.outline),
                    ),
                    child: Center(
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(
                            controller.cameraOn
                                ? Icons.videocam_outlined
                                : Icons.videocam_off_outlined,
                            size: 24,
                          ),
                          Text(
                            controller.cameraOn
                                ? chrome(
                                    context,
                                    'You (synthetic)',
                                    'আপনি (কৃত্রিম)',
                                  )
                                : chrome(context, 'You · off', 'আপনি · বন্ধ'),
                            style: const TextStyle(fontSize: 11),
                            textAlign: TextAlign.center,
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ),
          ],
        ),
        if (controller.isGroup) ...[
          const SizedBox(height: 12),
          Text(
            chrome(
              context,
              'Participants (${controller.participants.length} of '
                  '${CallController.maxGroupParticipants} max)',
              'অংশগ্রহণকারী (${bnDigits('${controller.participants.length}')} / '
                  'সর্বোচ্চ ${bnDigits('${CallController.maxGroupParticipants}')})',
            ),
            textAlign: TextAlign.center,
            style: const TextStyle(fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 8),
          GridView.count(
            // MA75: 2 columns at large text so names/state fit
            // their tiles at 360dp / 2.5x instead of overflowing.
            crossAxisCount: largeText ? 2 : 3,
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            mainAxisSpacing: 8,
            crossAxisSpacing: 8,
            childAspectRatio: largeText ? 0.78 : 0.95,
            children: [
              for (final p in controller.participants)
                Semantics(
                  container: true,
                  // MA75: one stop per friend; muted/speaking/
                  // organizer were icon-only (star/mic) before.
                  label: [
                    p.isSelf
                        ? chrome(context, 'You', 'আপনি')
                        : p.name.isEmpty
                        ? chrome(context, 'Unknown', 'অজানা')
                        : p.name,
                    if (p.isOrganizer) chrome(context, 'organizer', 'আয়োজক'),
                    if (p.muted) chrome(context, 'muted', 'নীরব'),
                    if (p.speaking) chrome(context, 'speaking', 'কথা বলছেন'),
                    if (!p.cameraOn)
                      chrome(context, 'camera off', 'ক্যামেরা বন্ধ'),
                  ].join(', '),
                  child: ExcludeSemantics(
                    child: Container(
                      padding: const EdgeInsets.all(4),
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(12),
                        border: Border.all(
                          color: p.speaking
                              ? colors.primary
                              : colors.outlineVariant,
                          width: p.speaking ? 2.5 : 1,
                        ),
                      ),
                      child: Column(
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          CircleAvatar(
                            child: Text(
                              p.name.isEmpty ? '?' : p.name.characters.first,
                            ),
                          ),
                          const SizedBox(height: 4),
                          Text(
                            p.isSelf ? chrome(context, 'You', 'আপনি') : p.name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(fontSize: 12),
                          ),
                          Row(
                            mainAxisAlignment: MainAxisAlignment.center,
                            children: [
                              if (p.muted)
                                const Icon(Icons.mic_off_outlined, size: 14),
                              if (p.speaking)
                                const Icon(Icons.graphic_eq_outlined, size: 14),
                              if (p.isOrganizer)
                                const Icon(Icons.star_outline, size: 14),
                            ],
                          ),
                          if (p.speaking)
                            Text(
                              chrome(context, 'Speaking', 'কথা বলছেন'),
                              textAlign: TextAlign.center,
                              style: const TextStyle(fontSize: 10),
                            ),
                        ],
                      ),
                    ),
                  ),
                ),
            ],
          ),
          if (others.isEmpty)
            Text(
              chrome(
                context,
                'Waiting for others to join (signalling only)',
                'অন্যরা যোগ দেওয়ার অপেক্ষায় (শুধু সিগন্যালিং)',
              ),
              textAlign: TextAlign.center,
            ),
        ],
      ],
    );
  }
}

class CallHistoryScreen extends StatelessWidget {
  final CallHistoryStore store;
  final void Function(CallHistoryEntry entry)? onCallback;
  const CallHistoryScreen({super.key, required this.store, this.onCallback});
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(chrome(context, 'Call history', 'কলের ইতিহাস')),
      actions: [
        IconButton(
          icon: const Icon(Icons.delete_outline),
          tooltip: chrome(context, 'Clear history', 'ইতিহাস মুছুন'),
          onPressed: store.entries.isEmpty ? null : store.clear,
        ),
      ],
    ),
    body: AnimatedBuilder(
      animation: store,
      builder: (context, _) {
        final bangla = context.appLanguage.usesBanglaChrome;
        if (store.entries.isEmpty) {
          return Center(
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  ExcludeSemantics(
                    child: Icon(
                      Icons.call_outlined,
                      size: 40,
                      color: Theme.of(context).colorScheme.onSurfaceVariant,
                    ),
                  ),
                  const SizedBox(height: 12),
                  Text(
                    chrome(
                      context,
                      'No calls yet. Call history stays on this device '
                          'in this build.',
                      'এখনো কোনো কল নেই। এই বিল্ডে কলের ইতিহাস এই '
                          'ডিভাইসেই থাকে।',
                    ),
                    textAlign: TextAlign.center,
                  ),
                ],
              ),
            ),
          );
        }
        return ListView.builder(
          itemCount: store.entries.length,
          itemBuilder: (context, i) {
            final e = store.entries[i];
            // MA82: a recorded empty peer is stored as 'Unknown';
            // never leak that English chrome in Bangla.
            final peerLabel = e.peerName.isEmpty || e.peerName == 'Unknown'
                ? chrome(context, 'Unknown', 'অজানা')
                : e.peerName;
            return ListTile(
              leading: ExcludeSemantics(
                child: Icon(
                  e.missed
                      ? Icons.call_missed_outlined
                      : e.direction == CallDirection.incoming
                      ? Icons.call_received_outlined
                      : Icons.call_made_outlined,
                  color: e.missed ? Theme.of(context).colorScheme.error : null,
                ),
              ),
              title: Text(peerLabel),
              subtitle: Text(e.labelFor(bangla: bangla)),
              trailing: IconButton(
                icon: const Icon(Icons.call_outlined),
                tooltip: chrome(
                  context,
                  'Call back $peerLabel',
                  '$peerLabel-কে আবার কল করুন',
                ),
                onPressed: onCallback == null ? null : () => onCallback!(e),
              ),
            );
          },
        );
      },
    ),
  );
}
