import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/production_p41.dart';
import 'package:orbit/core/production_p45.dart';
import 'package:orbit/core/production_p61.dart';

void main() {
  test('P43 requires canonical public web host syntax', () {
    for (final host in [
      'chat.localhost',
      'device.local.',
      '127.1',
      '127.0.0.1.',
      '100.64.0.1',
      '224.0.0.1',
      'example..org',
      'example.org:65536',
    ]) {
      expect(LinkSafety.validate('https://$host/'), isNull, reason: host);
    }
    expect(LinkSafety.validate('https://a.example.org:8443/ok'), isNotNull);
  });

  test('P46 zero lifetime and excessive redemption caps refused', () {
    final now = DateTime.utc(2026);
    expect(
      InvitePolicy.validSpec(createdAt: now, expiresAt: now, maxUses: 1),
      isFalse,
    );
    bool redeem(int cap) => InvitePolicy.canRedeem(
      expiresAt: now.add(const Duration(hours: 1)),
      maxUses: cap,
      usedCount: 0,
      now: now,
      revoked: false,
    );
    expect(redeem(InvitePolicy.maxUsesCap), isTrue);
    expect(redeem(InvitePolicy.maxUsesCap + 1), isFalse);
  });

  test('P47 manifest entries require canonical relative paths', () {
    bool valid(String name) => BackupManifestValidator.valid(
      version: 1,
      entries: [(name: name, sha256Hex: 'a' * 64, bytes: 10)],
    );
    for (final path in ['.', 'x/./y', 'x//y', 'x/', 'C:/x', 'x\x00y']) {
      expect(valid(path), isFalse, reason: path);
    }
    expect(valid('archive/messages.db'), isTrue);
  });

  test('P61 non-finite loss is unknown', () {
    final p = CallQualityPolicy();
    expect(
      p.rate(rttMs: 1, jitterMs: 1, lossPercent: double.nan),
      CallQuality.unknown,
    );
  });

  test('P63 no non-finite or impossible rounded values', () {
    final policy = LocationSharePolicy();
    for (final value in [double.nan, double.infinity, -181.0, 181.0]) {
      expect(() => policy.coarse(value), throwsArgumentError);
    }
    expect(policy.coarse(-180), -180);
  });

  test('P64 ties keep deterministic order before truncation', () {
    final seen = DateTime.utc(2026);
    final devices = [
      DeviceEntry(id: 'z', lastSeenAt: seen),
      DeviceEntry(id: 'a', lastSeenAt: seen),
    ];
    final ordered = DeviceListPolicy().order(devices);
    expect(ordered.map((d) => d.id), ['a', 'z']);
    expect(devices.first.id, 'z');
  });
}
