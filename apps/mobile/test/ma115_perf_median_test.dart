// MA115 — perf/timing robustness: median-of-runs for the
// ma48/ma52 ratio assertions, thresholds unchanged
// (warm * 5 < cold). This file pins the median helper the
// ratio tests use: outliers are rejected, the input is
// not mutated, and a ratio at exactly the threshold still
// fails the strict less-than the tests assert.
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/performance.dart';

void main() {
  group('MA115 medianValue', () {
    test('odd/even/single samples', () {
      expect(medianValue([3, 1, 2]), 2);
      expect(medianValue([4, 1, 3, 2]), 2.5);
      expect(medianValue([7]), 7);
      expect(medianValue([1.5, 2.5]), 2);
    });

    test('a single host spike does not move the median', () {
      // One GC/scheduler spike in 5 runs: mean would be
      // ~208, median stays at the typical run.
      expect(medianValue([10, 11, 10, 1000, 9]), 10);
      expect(medianValue([100, 101, 99, 100, 1]), 100);
    });

    test('does not mutate the input list', () {
      final samples = [3, 1, 2];
      medianValue(samples);
      expect(samples, [3, 1, 2]);
    });

    test('empty input throws instead of inventing a sample', () {
      expect(() => medianValue([]), throwsArgumentError);
    });

    test('ratio threshold semantics unchanged (strict 5x)', () {
      // Exactly 5x cheaper is NOT enough for warm * 5 < cold;
      // median sampling must not soften that.
      final warm = medianValue([10, 10, 10, 10, 10]);
      final cold = medianValue([50, 50, 50, 50, 50]);
      expect(warm * 5 < cold, isFalse);
      final coldFaster = medianValue([51, 51, 51, 51, 51]);
      expect(warm * 5 < coldFaster, isTrue);
      // A warm spike alone no longer flips a passing ratio,
      // and a cold spike alone no longer creates one.
      expect(
        medianValue([10, 10, 10, 10, 500]) * 5 <
            medianValue([60, 60, 60, 60, 60]),
        isTrue,
      );
      expect(
        medianValue([10, 10, 10, 10, 10]) * 5 <
            medianValue([40, 40, 40, 40, 5000]),
        isFalse,
      );
    });
  });
}
