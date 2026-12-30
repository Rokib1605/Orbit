import 'package:orbit/core/production_p25.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('tokens clamp, motion, layout', () {
    expect(DesignTokens.clampTextScale(9), 2.5);
    expect(DesignTokens.clampTextScale(double.nan), 1);
    expect(DesignTokens.motion(true), Duration.zero);
    expect(DesignTokens.columns(360), 1);
    expect(DesignTokens.columns(900), 3);
    expect(DesignTokens.touchMin, greaterThanOrEqualTo(48));
  });
  test('contrast mint on night meets AA', () {
    expect(meetsAA(0xffa1f7d2, 0xff0e151d), isTrue);
    expect(meetsAA(0xff1d2732, 0xff0e151d), isFalse);
  });
  test('feature gate never ready without all evidence', () {
    expect(
      const FeatureGate(tests: true, privacy: true).state,
      FeatureState.preview,
    );
    expect(
      const FeatureGate(
        backend: true,
        tests: true,
        privacy: true,
        offline: true,
        bangla: true,
      ).state,
      FeatureState.ready,
    );
    expect(const FeatureGate().label(false), contains('Not active'));
  });
  test('inbox order pinned, dedupe, archived out, quiet hours wrap', () {
    expect(
      InboxOrganiser.order([
        (id: 'a', pinned: false, archived: false),
        (id: 'b', pinned: true, archived: false),
        (id: 'a', pinned: true, archived: false),
        (id: 'c', pinned: true, archived: true),
      ]),
      ['b', 'a'],
    );
    expect(InboxOrganiser.quietHours(23, 22, 7), isTrue);
    expect(InboxOrganiser.quietHours(12, 22, 7), isFalse);
  });
}
