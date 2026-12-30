import 'package:orbit/core/production_p37.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('P37 image decode plan', () {
    test('downscale to display, never upscale', () {
      final plan = ImageDecodePlan.plan(
        sourceWidth: 4000,
        sourceHeight: 3000,
        displayWidthDp: 360,
        devicePixelRatio: 2,
      )!;
      expect(plan.decodeWidth, 720);
      expect(plan.decodeHeight, 540);
      expect(plan.estimatedBytes, 720 * 540 * 4);
      final small = ImageDecodePlan.plan(
        sourceWidth: 100,
        sourceHeight: 50,
        displayWidthDp: 360,
        devicePixelRatio: 3,
      )!;
      expect(small.decodeWidth, 100);
      expect(small.decodeHeight, 50);
    });
    test('pixel cap and invalid input', () {
      final plan = ImageDecodePlan.plan(
        sourceWidth: 8000,
        sourceHeight: 8000,
        displayWidthDp: 4000,
        devicePixelRatio: 2,
      )!;
      expect(plan.pixels, lessThanOrEqualTo(ImageDecodePlan.maxPixels));
      expect(
        ImageDecodePlan.plan(
          sourceWidth: 0,
          sourceHeight: 10,
          displayWidthDp: 100,
          devicePixelRatio: 1,
        ),
        isNull,
      );
      expect(
        ImageDecodePlan.plan(
          sourceWidth: 10,
          sourceHeight: 10,
          displayWidthDp: double.nan,
          devicePixelRatio: 1,
        ),
        isNull,
      );
    });
  });

  group('P38 list window', () {
    test('window with overscan clamped', () {
      final w = ListWindow.compute(
        scrollOffset: 1000,
        viewportHeight: 720,
        rowHeight: 72,
        itemCount: 100,
      );
      expect(w.start, 8);
      expect(w.end, 29);
      final top = ListWindow.compute(
        scrollOffset: -50,
        viewportHeight: 720,
        rowHeight: 72,
        itemCount: 100,
      );
      expect(top.start, 0);
      final end = ListWindow.compute(
        scrollOffset: 100000,
        viewportHeight: 720,
        rowHeight: 72,
        itemCount: 100,
      );
      expect(end.end, 100);
      expect(
        ListWindow.compute(
          scrollOffset: 0,
          viewportHeight: 720,
          rowHeight: 0,
          itemCount: 100,
        ).length,
        0,
      );
    });
  });

  group('P39 polling policy', () {
    test('visibility, backoff, offline never polls', () {
      const policy = PollingPolicy();
      expect(policy.interval(AppVisibility.offline), isNull);
      expect(
        policy.interval(AppVisibility.foreground),
        const Duration(seconds: 15),
      );
      final backed = policy.interval(AppVisibility.foreground, failures: 3)!;
      expect(backed, greaterThan(const Duration(seconds: 100)));
      expect(
        policy.interval(AppVisibility.background, failures: 10),
        PollingPolicy.maxInterval,
      );
    });
  });

  group('P40 upgrade policy', () {
    test('parse and compare', () {
      expect(AppVersion.parse('1.2.3'), const AppVersion(1, 2, 3));
      expect(AppVersion.parse('1.2'), isNull);
      expect(AppVersion.parse('01.2.3'), isNull);
      expect(AppVersion.parse('1.2.x'), isNull);
      expect(const AppVersion(1, 10, 0) > const AppVersion(1, 9, 9), isTrue);
    });
    test('decisions fail closed', () {
      const policy = UpgradePolicy();
      expect(
        policy.decide(
          current: '1.0.0',
          latest: '1.1.0',
          minimumSupported: '1.0.0',
        ),
        UpgradeDecision.optional,
      );
      expect(
        policy.decide(
          current: '0.9.0',
          latest: '1.1.0',
          minimumSupported: '1.0.0',
        ),
        UpgradeDecision.required,
      );
      expect(
        policy.decide(
          current: '1.1.0',
          latest: '1.0.0',
          minimumSupported: '1.0.0',
        ),
        UpgradeDecision.none,
      );
      expect(
        policy.decide(
          current: 'bad',
          latest: '9.9.9',
          minimumSupported: '9.0.0',
        ),
        UpgradeDecision.none,
      );
    });
  });
}
