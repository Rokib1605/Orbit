import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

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
const callMediaLabel =
    'Signalling only — no audio/video media in this build. '
    'Camera is off unless you explicitly allow it.';
const callSyntheticLabel = 'Synthetic demo — no media is flowing';
const callEncryptionLabel = 'Call encryption is not active in this build';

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
  String get label => switch (this) {
    CallQuality.excellent => 'Excellent connection (synthetic stats)',
    CallQuality.good => 'Good connection (synthetic stats)',
    CallQuality.poor => 'Poor connection (synthetic stats)',
    CallQuality.unknown => 'Connection quality unknown',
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
  bool muted = false;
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
    // an explicit consent path may flip cameraEnabled.
    cameraEnabled = false;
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
    muted = false;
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
  String get label {
    final kind = video ? 'Video' : 'Voice';
    final dir = direction == CallDirection.incoming ? 'Incoming' : 'Outgoing';
    final mins = duration.inMinutes;
    final secs = duration.inSeconds % 60;
    final dur = duration == Duration.zero
        ? ''
        : ' · $mins:${secs.toString().padLeft(2, '0')}';
    return '$kind · $dir · ${reason.name}$dur';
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
  bool muted = false;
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

  String get statusLabel => switch (phase) {
    CallPhase.idle => 'No call',
    CallPhase.outgoingRinging => 'Ringing…',
    CallPhase.incomingRinging =>
      'Incoming ${videoRequested ? 'video ' : ''}call',
    CallPhase.connecting => 'Connecting (signalling only)…',
    CallPhase.connected =>
      'Connected (signalling only — no audio or video is flowing)',
    CallPhase.reconnecting =>
      'Reconnecting… attempt $reconnectAttempts of $maxReconnectAttempts',
    CallPhase.ended => switch (endReason) {
      CallEndReason.declined => 'Call declined',
      CallEndReason.busy => 'Busy — they are on another call',
      CallEndReason.timeout || CallEndReason.noAnswer => 'No answer',
      CallEndReason.cancelled => 'Call cancelled',
      CallEndReason.missed => 'Missed call',
      CallEndReason.glare => 'Call ended (both sides called at once)',
      _ => 'Call ended',
    },
    CallPhase.failed => errorMessage ?? 'Call failed',
  };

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
          'Continuing audio-only.';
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
          'Camera permission denied — continuing audio-only. '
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
    participants
      ..clear()
      ..add(CallParticipant(id: 'self', name: 'You', isSelf: true))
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
    participants
      ..clear()
      ..add(CallParticipant(id: 'self', name: 'You', isSelf: true))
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
      fallbackNote = 'Answered audio-only — your camera is off.';
    }
    _connectedAt = _now();
    _set(CallPhase.connected);
  }

  Future<void> decline() async {
    if (phase != CallPhase.incomingRinging || callId == null) return;
    await signalling.decline(callId!);
    await _finish(CallEndReason.declined, CallDirection.incoming);
  }

  Future<void> cancel() async {
    if (phase != CallPhase.outgoingRinging || callId == null) return;
    await signalling.cancel(callId!);
    await _finish(CallEndReason.cancelled, CallDirection.outgoing);
  }

  Future<void> endCall({bool forAll = false}) async {
    if (!isActive || callId == null) return;
    final direction = _incomingFlag
        ? CallDirection.incoming
        : CallDirection.outgoing;
    await signalling.end(callId!, forAll: forAll && isGroup);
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
    await repo.sendSignal(callId!, kind, payload);
    return true;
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
    final signals = await repo.pollSignals(callId!, after: signalCursor);
    final processed = signals.length > maxSignalsPerPoll
        ? signals.sublist(0, maxSignalsPerPoll)
        : signals;
    if (processed.isNotEmpty && processed.last.seq > signalCursor) {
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
          'Poor connection — switched to audio-only to keep the call going.';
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
      try {
        await repo.reconnect(callId!);
      } catch (_) {
        signalNote = 'Reconnect was not confirmed by the server yet.';
        notifyListeners();
        return; // stay reconnecting; tick backoff continues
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
    cameraOn = false;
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
      ),
      onPressed: onPressed,
      child: Icon(icon, size: 26, semanticLabel: label),
    ),
    const SizedBox(height: 6),
    ExcludeSemantics(child: Text(label, style: const TextStyle(fontSize: 12))),
  ],
);

class _CallScaffold extends StatelessWidget {
  final CallController controller;
  final Widget child;
  const _CallScaffold({required this.controller, required this.child});
  @override
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(20, 24, 20, 24),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              controller.peerName,
              textAlign: TextAlign.center,
              style: const TextStyle(fontSize: 28, fontWeight: FontWeight.bold),
            ),
            const SizedBox(height: 6),
            Text(controller.statusLabel, textAlign: TextAlign.center),
            if (controller.isConnected) ...[
              const SizedBox(height: 4),
              Text(
                controller.durationLabel,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  fontFeatures: [FontFeature.tabularFigures()],
                ),
              ),
            ],
            const SizedBox(height: 16),
            child,
            const SizedBox(height: 20),
            const Text(callSyntheticLabel, textAlign: TextAlign.center),
            const Text(callMediaLabel, textAlign: TextAlign.center),
            const Text(callEncryptionLabel, textAlign: TextAlign.center),
          ],
        ),
      ),
    ),
  );
}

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
          CircleAvatar(
            radius: 48,
            child: Text(
              c.peerName.isEmpty ? '?' : c.peerName.characters.first,
              style: const TextStyle(fontSize: 36),
            ),
          ),
          if (c.videoRequested && ringing) ...[
            const SizedBox(height: 16),
            CheckboxListTile(
              value: _consent,
              onChanged: (v) => setState(() => _consent = v ?? false),
              title: const Text('Allow my camera for this video call'),
              subtitle: const Text(
                'Camera is off by default. Answering with video '
                'requires this explicit consent.',
              ),
              controlAffinity: ListTileControlAffinity.leading,
            ),
          ],
          if (c.fallbackNote != null) ...[
            const SizedBox(height: 8),
            Text(c.fallbackNote!, textAlign: TextAlign.center),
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
                  label: 'Decline',
                  background: const Color(0xffc62828),
                  onPressed: () => c.decline(),
                ),
                _roundCallAction(
                  icon: Icons.call,
                  label: 'Answer audio',
                  background: const Color(0xff2e7d32),
                  onPressed: () => c.answer(),
                ),
                if (c.videoRequested)
                  _roundCallAction(
                    icon: Icons.videocam_outlined,
                    label: 'Answer video',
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
              label: 'End call',
              background: const Color(0xffc62828),
              onPressed: () => c.endCall(),
            )
          else
            FilledButton(
              onPressed: () => Navigator.pop(context),
              child: const Text('Close'),
            ),
          const SizedBox(height: 16),
          Wrap(
            alignment: WrapAlignment.center,
            spacing: 8,
            children: [
              TextButton.icon(
                onPressed: () => ScaffoldMessenger.of(context).showSnackBar(
                  const SnackBar(
                    content: Text('Block is available from the chat profile'),
                  ),
                ),
                icon: const Icon(Icons.block_outlined),
                label: const Text('Block'),
              ),
              TextButton.icon(
                onPressed: () => ScaffoldMessenger.of(context).showSnackBar(
                  const SnackBar(
                    content: Text('Report (prototype — nothing was sent)'),
                  ),
                ),
                icon: const Icon(Icons.flag_outlined),
                label: const Text('Report (prototype)'),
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
            title: const Text('Turn on your camera?'),
            content: const Text(
              'Your camera is off by default. In this build no '
              'video is sent — this only changes synthetic state.',
            ),
            actions: [
              TextButton(
                autofocus: true,
                onPressed: () => Navigator.pop(d, false),
                child: const Text('No'),
              ),
              FilledButton(
                onPressed: () => Navigator.pop(d, true),
                child: const Text('Yes, allow camera'),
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
    return _CallScaffold(
      controller: c,
      child: Column(
        children: [
          if (c.phase == CallPhase.reconnecting)
            Card(
              color: colors.errorContainer,
              child: ListTile(
                leading: const Icon(Icons.signal_wifi_off_outlined),
                title: Text(c.statusLabel),
                subtitle: const Text(
                  'Your place in the call is kept while we retry.',
                ),
              ),
            ),
          if (c.videoRequested || c.isGroup)
            _VideoLayout(controller: c)
          else
            CircleAvatar(
              radius: 48,
              child: Text(
                c.peerName.isEmpty ? '?' : c.peerName.characters.first,
                style: const TextStyle(fontSize: 36),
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
                label: Text(c.quality.label),
              ),
              Chip(
                avatar: Icon(
                  c.cameraOn
                      ? Icons.videocam_outlined
                      : Icons.videocam_off_outlined,
                  size: 18,
                ),
                label: Text(
                  c.cameraOn ? 'Camera on (synthetic)' : 'Camera off',
                ),
              ),
              if (c.audioOnlyFallback)
                const Chip(
                  avatar: Icon(Icons.headset_mic_outlined, size: 18),
                  label: Text('Audio-only'),
                ),
              if (c.onHold)
                const Chip(
                  avatar: Icon(Icons.pause_circle_outline, size: 18),
                  label: Text('On hold'),
                ),
            ],
          ),
          if (c.fallbackNote != null) ...[
            const SizedBox(height: 8),
            Text(c.fallbackNote!, textAlign: TextAlign.center),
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
                  label: c.muted ? 'Unmute' : 'Mute',
                  background: colors.primary,
                  onPressed: () => c.setMuted(!c.muted),
                ),
                _roundCallAction(
                  icon: c.route == AudioRoute.speaker
                      ? Icons.volume_up_outlined
                      : Icons.hearing_outlined,
                  label: switch (c.route) {
                    AudioRoute.earpiece => 'Earpiece',
                    AudioRoute.speaker => 'Speaker',
                    AudioRoute.bluetooth => 'Bluetooth',
                    AudioRoute.wired => 'Wired',
                  },
                  background: colors.primary,
                  onPressed: c.cycleRoute,
                ),
                _roundCallAction(
                  icon: c.cameraOn
                      ? Icons.videocam_off_outlined
                      : Icons.videocam_outlined,
                  label: c.cameraOn ? 'Camera off' : 'Camera on',
                  background: colors.primary,
                  onPressed: _toggleCamera,
                ),
                _roundCallAction(
                  icon: Icons.cameraswitch_outlined,
                  label: 'Switch camera',
                  background: colors.primary,
                  onPressed: c.cameraOn ? () => c.switchCamera() : null,
                ),
                _roundCallAction(
                  icon: c.onHold
                      ? Icons.play_arrow_outlined
                      : Icons.pause_outlined,
                  label: c.onHold ? 'Resume' : 'Hold',
                  background: colors.primary,
                  onPressed: () => c.setHold(!c.onHold),
                ),
                _roundCallAction(
                  icon: Icons.picture_in_picture_alt_outlined,
                  label: 'Minimise',
                  background: colors.primary,
                  onPressed: () async {
                    final ok = await c.minimise();
                    if (!ok && context.mounted) {
                      ScaffoldMessenger.of(context).showSnackBar(
                        const SnackBar(
                          content: Text(
                            'Picture-in-picture is not available '
                            'in this build',
                          ),
                        ),
                      );
                    }
                  },
                ),
                _roundCallAction(
                  icon: Icons.dialpad_outlined,
                  label: 'Keypad (prototype)',
                  background: colors.primary,
                  onPressed: () => ScaffoldMessenger.of(context).showSnackBar(
                    const SnackBar(
                      content: Text('Keypad is a prototype in this build'),
                    ),
                  ),
                ),
                _roundCallAction(
                  icon: Icons.person_add_outlined,
                  label: 'Add (prototype)',
                  background: colors.primary,
                  onPressed: () {
                    c.addParticipantPrototype();
                    ScaffoldMessenger.of(context).showSnackBar(
                      const SnackBar(
                        content: Text(
                          'Adding people mid-call is a prototype — '
                          'nobody was added',
                        ),
                      ),
                    );
                  },
                ),
                _roundCallAction(
                  icon: Icons.call_end,
                  label: c.isGroup ? 'Leave call' : 'End call',
                  background: const Color(0xffc62828),
                  onPressed: () => c.endCall(),
                ),
                if (c.isGroup)
                  _roundCallAction(
                    icon: Icons.call_end_outlined,
                    label: 'End for all',
                    background: const Color(0xff6a1b1b),
                    onPressed: () => c.endCall(forAll: true),
                  ),
              ],
            )
          else
            FilledButton(
              onPressed: () => Navigator.pop(context),
              child: const Text('Close'),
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
    final others = controller.participants.where((p) => !p.isSelf).toList();
    return Column(
      children: [
        Stack(
          children: [
            Container(
              height: 220,
              width: double.infinity,
              decoration: BoxDecoration(
                color: colors.surfaceContainerHighest,
                borderRadius: BorderRadius.circular(16),
                border: Border.all(color: colors.outlineVariant),
              ),
              child: Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(
                      Icons.videocam_off_outlined,
                      size: 40,
                      color: colors.onSurfaceVariant,
                    ),
                    const SizedBox(height: 8),
                    const Text('No video feed'),
                    Text(
                      controller.peerName,
                      style: const TextStyle(fontWeight: FontWeight.bold),
                    ),
                  ],
                ),
              ),
            ),
            Positioned(
              right: 12,
              bottom: 12,
              child: Container(
                width: 84,
                height: 112,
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
                        controller.cameraOn ? 'You (synthetic)' : 'You · off',
                        style: const TextStyle(fontSize: 11),
                        textAlign: TextAlign.center,
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ],
        ),
        if (controller.isGroup) ...[
          const SizedBox(height: 12),
          Text(
            'Participants (${controller.participants.length} of '
            '${CallController.maxGroupParticipants} max)',
            style: const TextStyle(fontWeight: FontWeight.bold),
          ),
          const SizedBox(height: 8),
          GridView.count(
            crossAxisCount: 3,
            shrinkWrap: true,
            physics: const NeverScrollableScrollPhysics(),
            mainAxisSpacing: 8,
            crossAxisSpacing: 8,
            childAspectRatio: 0.95,
            children: [
              for (final p in controller.participants)
                Container(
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
                        p.isSelf ? 'You' : p.name,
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
                        const Text('Speaking', style: TextStyle(fontSize: 10)),
                    ],
                  ),
                ),
            ],
          ),
          if (others.isEmpty)
            const Text('Waiting for others to join (signalling only)'),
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
      title: const Text('Call history'),
      actions: [
        IconButton(
          icon: const Icon(Icons.delete_outline),
          tooltip: 'Clear history',
          onPressed: store.entries.isEmpty ? null : store.clear,
        ),
      ],
    ),
    body: AnimatedBuilder(
      animation: store,
      builder: (context, _) {
        if (store.entries.isEmpty) {
          return const Center(
            child: Padding(
              padding: EdgeInsets.all(24),
              child: Text(
                'No calls yet. Call history stays on this device '
                'in this build.',
                textAlign: TextAlign.center,
              ),
            ),
          );
        }
        return ListView.builder(
          itemCount: store.entries.length,
          itemBuilder: (context, i) {
            final e = store.entries[i];
            return ListTile(
              leading: Icon(
                e.missed
                    ? Icons.call_missed_outlined
                    : e.direction == CallDirection.incoming
                    ? Icons.call_received_outlined
                    : Icons.call_made_outlined,
                color: e.missed ? Theme.of(context).colorScheme.error : null,
              ),
              title: Text(e.peerName),
              subtitle: Text(e.label),
              trailing: IconButton(
                icon: const Icon(Icons.call_outlined),
                tooltip: 'Call back ${e.peerName}',
                onPressed: onCallback == null ? null : () => onCallback!(e),
              ),
            );
          },
        );
      },
    ),
  );
}
