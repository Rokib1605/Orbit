import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/production_p21.dart';

void main() {
  test('P21 pick policy caps and mime allowlist fail closed', () {
    const p = MediaPickPolicy();
    expect(p.accepts('photo', 'image/jpeg', 1024), isTrue);
    expect(p.accepts('photo', 'image/gif', 1024), isFalse);
    expect(p.accepts('photo', 'image/jpeg', 26 * 1024 * 1024), isFalse);
    expect(p.accepts('file', 'application/pdf', 0), isFalse);
    expect(p.accepts('unknown', 'image/jpeg', 10), isFalse);
    expect(p.label(), contains('not active yet'));
    expect(p.label(bn: true), contains('চালু নয়'));
  });

  test('P22 FCM gate closed without provider evidence', () {
    const g = FcmGate();
    expect(g.canDeliver, isFalse);
    expect(g.blockers.length, 4);
    expect(g.label(), contains('not active yet'));
    const full = FcmGate(
      firebaseProject: true,
      googleServicesConfig: true,
      backendDispatch: true,
      tokenLifecycleProven: true,
    );
    expect(full.canDeliver, isTrue);
  });

  test('P24 WebRTC synthetic never starts media', () {
    const g = WebRtcGate(
      reviewedLibrary: true,
      turnShortLivedCreds: true,
      deviceMediaProven: true,
      synthetic: true,
    );
    expect(g.canStartMedia, isFalse);
    expect(const WebRtcGate().label(), contains('signalling only'));
  });

  test('P24 bluetooth route only when connected', () {
    const off = CallAudioPolicy();
    expect(off.canSelect(CallAudioRoute.bluetooth), isFalse);
    expect(off.canSelect(CallAudioRoute.speaker), isTrue);
    const on = CallAudioPolicy(bluetoothConnected: true);
    expect(on.canSelect(CallAudioRoute.bluetooth), isTrue);
  });

  test('P21-P24 native channels and permissions wired', () {
    final kt = File(
      'tool/android_native/AddaNativeChannels.kt',
    ).readAsStringSync();
    for (final ch in [
      'adda/attachment_picker',
      'adda/temp_files',
      'adda/notifications',
      'adda/push_token',
      'adda/camera_permission',
      'adda/mic_permission',
      'adda/audio_focus',
      'adda/pip',
      'adda/call_audio',
    ]) {
      expect(kt, contains(ch), reason: ch);
    }
    // FCM fail-closed, picker caps, content-free channels.
    expect(kt, contains('provider_unconfigured'));
    expect(kt, contains('ACTION_OPEN_DOCUMENT'));
    expect(kt, contains('adda_messages'));
    final main = File('tool/android_native/MainActivity.kt').readAsStringSync();
    expect(main, contains('onActivityResult'));
    expect(main, contains('onRequestPermissionsResult'));
    final prep = File('tool/prepare.sh').readAsStringSync();
    expect(prep, contains('android.permission.CAMERA'));
    expect(prep, contains('POST_NOTIFICATIONS'));
  });
}
