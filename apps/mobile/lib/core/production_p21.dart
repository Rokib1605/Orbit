/// P21–P24 actual media/push/call implementation support
/// (priority 6–8). Native sides live in
/// tool/android_native/AddaNativeChannels.kt:
/// `adda/attachment_picker` (system document/photo picker +
/// camera capture intent, no broad storage permission),
/// `adda/temp_files` (app-private cache), `adda/notifications`
/// (permission + content-free channels), `adda/push_token`
/// (fail-closed until a real FCM project exists),
/// `adda/camera_permission` / `adda/mic_permission`,
/// `adda/audio_focus`, `adda/pip`, `adda/call_audio`.
///
/// Nothing here claims encrypted transfer, push delivery, or
/// call media: picked bytes stay on device, FCM has no
/// provider configured, and WebRTC media needs a reviewed
/// library + TURN evidence before [WebRtcGate] can open.
library;

/// Mirror of the native picker caps (AttachmentManifest in
/// m04/attachments.dart is the enforcing Dart contract; the
/// native side caps the copy at the same byte limits so an
/// oversized pick never lands in cache whole).
class MediaPickPolicy {
  const MediaPickPolicy();

  static const caps = <String, int>{
    'photo': 25 * 1024 * 1024,
    'video': 200 * 1024 * 1024,
    'file': 100 * 1024 * 1024,
    'voice': 25 * 1024 * 1024,
  };

  static const mimes = <String, List<String>>{
    'photo': ['image/jpeg', 'image/png', 'image/webp'],
    'video': ['video/mp4', 'video/webm'],
    'file': ['application/pdf', 'text/plain', 'application/zip'],
    'voice': ['audio/ogg', 'audio/mp4', 'audio/mpeg'],
  };

  bool kindKnown(String kind) => caps.containsKey(kind);

  /// A native pick result is accepted only inside cap and
  /// mime allowlist; anything else is rejected whole, never
  /// truncated into a partial attachment.
  bool accepts(String kind, String mime, int sizeBytes) =>
      kindKnown(kind) &&
      sizeBytes > 0 &&
      sizeBytes <= caps[kind]! &&
      mimes[kind]!.contains(mime);

  String label({bool bn = false}) => bn
      ? 'ফাইল এই ডিভাইসেই আছে — পাঠানো এখনো চালু নয়'
      : 'File stays on this device — sending is not active yet';
}

/// FCM gate: notification permission/channels are real, but
/// provider delivery needs a Firebase project, google-services
/// config, backend dispatch and token lifecycle evidence.
/// Until all exist the native push_token channel errors
/// `provider_unconfigured` and no delivery is claimed.
class FcmGate {
  const FcmGate({
    this.firebaseProject = false,
    this.googleServicesConfig = false,
    this.backendDispatch = false,
    this.tokenLifecycleProven = false,
  });

  final bool firebaseProject;
  final bool googleServicesConfig;
  final bool backendDispatch;
  final bool tokenLifecycleProven;

  List<String> get blockers => [
    if (!firebaseProject) 'firebase_project',
    if (!googleServicesConfig) 'google_services_config',
    if (!backendDispatch) 'backend_dispatch',
    if (!tokenLifecycleProven) 'token_lifecycle',
  ];

  bool get canDeliver => blockers.isEmpty;

  String label({bool bn = false}) => canDeliver
      ? (bn ? 'পুশ বিজ্ঞপ্তি চালু' : 'Push notifications active')
      : (bn ? 'পুশ ডেলিভারি এখনো চালু নয়' : 'Push delivery is not active yet');
}

/// WebRTC gate: signalling + native audio routing exist;
/// media needs a reviewed WebRTC library, TURN with
/// short-lived credentials, and device evidence. DTLS-SRTP
/// is transport encryption, never labelled end-to-end here.
class WebRtcGate {
  const WebRtcGate({
    this.reviewedLibrary = false,
    this.turnShortLivedCreds = false,
    this.deviceMediaProven = false,
    this.synthetic = false,
  });

  final bool reviewedLibrary;
  final bool turnShortLivedCreds;
  final bool deviceMediaProven;
  final bool synthetic;

  List<String> get blockers => [
    if (!reviewedLibrary) 'reviewed_webrtc_library',
    if (!turnShortLivedCreds) 'turn_credentials',
    if (!deviceMediaProven) 'device_media_evidence',
    if (synthetic) 'synthetic_engine',
  ];

  bool get canStartMedia => blockers.isEmpty;

  String label({bool bn = false}) => canStartMedia
      ? (bn ? 'কল মিডিয়া চালু' : 'Call media active')
      : (bn
            ? 'কল মিডিয়া এখনো চালু নয় — শুধু সিগন্যালিং'
            : 'Call media is not active yet — signalling only');
}

/// Call audio route policy for `adda/call_audio`. Bluetooth
/// is offered only when a device is actually connected;
/// speaker/earpiece always available during a call.
enum CallAudioRoute { earpiece, speaker, bluetooth }

class CallAudioPolicy {
  const CallAudioPolicy({this.bluetoothConnected = false});

  final bool bluetoothConnected;

  List<CallAudioRoute> get available => [
    CallAudioRoute.earpiece,
    CallAudioRoute.speaker,
    if (bluetoothConnected) CallAudioRoute.bluetooth,
  ];

  bool canSelect(CallAudioRoute route) => available.contains(route);
}
