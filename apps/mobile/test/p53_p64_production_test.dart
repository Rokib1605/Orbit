import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/production_p53.dart';
import 'package:orbit/core/production_p57.dart';
import 'package:orbit/core/production_p61.dart';

void main() {
  test('P53 forward bounds and disappearing refusal', () {
    final p = ForwardPolicy();
    expect(p.mayForward(disappearing: false, destinationCount: 5), isTrue);
    expect(p.mayForward(disappearing: false, destinationCount: 6), isFalse);
    expect(p.mayForward(disappearing: true, destinationCount: 1), isFalse);
  });
  test('P54 timer choices only', () {
    final t = DisappearingTimer();
    final sent = DateTime.utc(2026, 1, 1);
    expect(t.expiry(const Duration(days: 7), sent), DateTime.utc(2026, 1, 8));
    expect(t.expiry(const Duration(days: 3), sent), isNull);
    expect(t.isValid(null), isTrue);
  });
  test('P55 speed and resume bounds', () {
    final v = VoicePlaybackPolicy();
    expect(v.speed(1.5), 1.5);
    expect(v.speed(3), 1.0);
    expect(
      v.resume(const Duration(seconds: 59), const Duration(seconds: 60)),
      Duration.zero,
    );
    expect(
      v.resume(const Duration(seconds: 30), const Duration(seconds: 60)),
      const Duration(seconds: 30),
    );
  });
  test('P56 caption cleaning and bounds', () {
    final c = CaptionPolicy();
    expect(c.caption('  hi\x01 there '), 'hi there');
    expect(c.caption('   '), isNull);
    expect(c.altText('a' * 300)!.length, 256);
  });
  test('P57 profile text bounds', () {
    final p = ProfileTextPolicy();
    expect(p.validName('Rokib'), isTrue);
    expect(p.validName(''), isFalse);
    expect(p.validName('a' * 65), isFalse);
    expect(p.validBio('a' * 161), isFalse);
  });
  test('P58 username rules and reserved', () {
    final u = UsernamePolicy();
    expect(u.valid('rokib_1'), isTrue);
    expect(u.valid('Rokib'), isFalse);
    expect(u.valid('admin'), isFalse);
    expect(u.valid('ab'), isFalse);
  });
  test('P59 avatar crop never upscales', () {
    expect(AvatarCropPlan.plan(1000, 600)!.side, 600);
    expect(AvatarCropPlan.plan(1000, 600)!.outputs, [512, 256, 128]);
    expect(AvatarCropPlan.plan(32, 32), isNull);
    expect(AvatarCropPlan.plan(100, 100)!.outputs, [100]);
  });
  test('P60 contact discovery needs consent and contract', () {
    final c = ContactDiscoveryPolicy();
    expect(c.mayStart(optedIn: true, contractReviewed: false), isFalse);
    expect(c.mayStart(optedIn: true, contractReviewed: true), isTrue);
  });
  test('P61 call quality thresholds and unknown', () {
    final q = CallQualityPolicy();
    expect(q.rate(rttMs: 100, jitterMs: 10, lossPercent: 0), CallQuality.good);
    expect(q.rate(rttMs: 900, jitterMs: 10, lossPercent: 0), CallQuality.poor);
    expect(
      q.rate(rttMs: null, jitterMs: 10, lossPercent: 0),
      CallQuality.unknown,
    );
  });
  test('P62 screen share gate', () {
    final g = ScreenShareGate();
    expect(g.mayStart(consented: true, mediaReviewed: false), isFalse);
    expect(g.mayStart(consented: true, mediaReviewed: true), isTrue);
  });
  test('P63 location duration and coarse grid', () {
    final l = LocationSharePolicy();
    expect(
      l.mayShare(consented: true, duration: const Duration(hours: 9)),
      isFalse,
    );
    expect(l.coarse(23.810331), 23.81);
  });
  test('P64 device order and stale flag', () {
    final now = DateTime.utc(2026, 6, 1);
    final old = DeviceEntry(id: 'old', lastSeenAt: DateTime.utc(2026, 1, 1));
    final cur = DeviceEntry(
      id: 'cur',
      lastSeenAt: DateTime.utc(2026, 1, 2),
      current: true,
    );
    final policy = DeviceListPolicy();
    expect(policy.order([old, cur]).first.id, 'cur');
    expect(policy.isStale(old, now), isTrue);
    expect(policy.isStale(cur, now), isFalse);
  });
}
