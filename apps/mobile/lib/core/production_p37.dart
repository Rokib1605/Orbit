import 'dart:math' as math;

/// P37–P40 performance/release logic. Pure and bounded;
/// no device, FPS, or store outcome is claimed.

/// P37 — image decode plan. Decodes at display size, never
/// upscales, and caps decoded pixels so a huge photo cannot
/// blow the memory budget on a low-end phone. The byte
/// estimate assumes 4 bytes per pixel (RGBA).
class ImageDecodePlan {
  const ImageDecodePlan({
    required this.decodeWidth,
    required this.decodeHeight,
  });

  static const maxPixels = 4 * 1024 * 1024; // 4 MP decoded cap
  static const maxDimension = 4096;

  final int decodeWidth;
  final int decodeHeight;

  int get pixels => decodeWidth * decodeHeight;
  int get estimatedBytes => pixels * 4;

  /// Returns null for invalid input instead of guessing.
  static ImageDecodePlan? plan({
    required int sourceWidth,
    required int sourceHeight,
    required double displayWidthDp,
    required double devicePixelRatio,
  }) {
    if (sourceWidth <= 0 ||
        sourceHeight <= 0 ||
        !displayWidthDp.isFinite ||
        displayWidthDp <= 0 ||
        !devicePixelRatio.isFinite ||
        devicePixelRatio <= 0) {
      return null;
    }
    final targetW = math.min(
      sourceWidth,
      math.max(1, (displayWidthDp * devicePixelRatio).ceil()),
    );
    var scale = targetW / sourceWidth;
    var w = targetW;
    var h = math.max(1, (sourceHeight * scale).ceil());
    if (w * h > maxPixels) {
      scale = math.sqrt(maxPixels / (w * h));
      w = math.max(1, (w * scale).floor());
      h = math.max(1, (h * scale).floor());
    }
    return ImageDecodePlan(
      decodeWidth: math.min(w, maxDimension),
      decodeHeight: math.min(h, maxDimension),
    );
  }
}

/// P38 — list virtualization window. Given scroll offset
/// and fixed row height, returns the [start, end) index
/// range to build, with overscan, clamped to the list.
class ListWindow {
  const ListWindow(this.start, this.end);

  final int start;
  final int end;
  int get length => end - start;

  static ListWindow compute({
    required double scrollOffset,
    required double viewportHeight,
    required double rowHeight,
    required int itemCount,
    int overscan = 5,
  }) {
    if (itemCount <= 0 ||
        !rowHeight.isFinite ||
        rowHeight <= 0 ||
        !viewportHeight.isFinite ||
        viewportHeight <= 0) {
      return const ListWindow(0, 0);
    }
    final offset = scrollOffset.isFinite && scrollOffset > 0
        ? scrollOffset
        : 0.0;
    final over = overscan.clamp(0, 50);
    var start = (offset / rowHeight).floor() - over;
    var end = ((offset + viewportHeight) / rowHeight).ceil() + over;
    start = start.clamp(0, itemCount);
    end = end.clamp(start, itemCount);
    return ListWindow(start, end);
  }
}

/// P39 — adaptive polling interval. Foreground polls
/// fastest, background slowest, offline does not poll at
/// all. Consecutive failures back off exponentially to a
/// cap; a deterministic jitter (seeded by attempt) spreads
/// retries without needing a random source in tests.
enum AppVisibility { foreground, background, offline }

class PollingPolicy {
  const PollingPolicy();

  static const _base = {
    AppVisibility.foreground: Duration(seconds: 15),
    AppVisibility.background: Duration(minutes: 5),
  };
  static const maxInterval = Duration(minutes: 15);

  /// Null means: do not poll in this state.
  Duration? interval(AppVisibility visibility, {int failures = 0}) {
    final base = _base[visibility];
    if (base == null) return null;
    final f = failures.clamp(0, 10);
    var ms = base.inMilliseconds * (1 << f);
    // Deterministic jitter: +0–10% in 1% steps by attempt.
    ms += (ms * ((f * 7) % 11)) ~/ 100;
    final capped = math.min(ms, maxInterval.inMilliseconds);
    return Duration(milliseconds: capped);
  }
}

/// P40 — app version / upgrade policy. Parses strict
/// major.minor.patch, compares numerically, and decides
/// none / optional / required upgrade. Unparseable input
/// fails closed to "no upgrade prompt" rather than nagging
/// or forcing on bad data; a downgrade is never an upgrade.
enum UpgradeDecision { none, optional, required }

class AppVersion implements Comparable<AppVersion> {
  const AppVersion(this.major, this.minor, this.patch);

  final int major;
  final int minor;
  final int patch;

  static AppVersion? parse(String raw) {
    final parts = raw.trim().split('.');
    if (parts.length != 3) return null;
    final nums = <int>[];
    for (final p in parts) {
      if (p.isEmpty || p.length > 6) return null;
      if (!RegExp(r'^(0|[1-9][0-9]*)$').hasMatch(p)) return null;
      nums.add(int.parse(p));
    }
    return AppVersion(nums[0], nums[1], nums[2]);
  }

  @override
  int compareTo(AppVersion other) {
    if (major != other.major) return major.compareTo(other.major);
    if (minor != other.minor) return minor.compareTo(other.minor);
    return patch.compareTo(other.patch);
  }

  bool operator <(AppVersion o) => compareTo(o) < 0;
  bool operator >(AppVersion o) => compareTo(o) > 0;
  @override
  bool operator ==(Object other) =>
      other is AppVersion && compareTo(other) == 0;

  @override
  int get hashCode => Object.hash(major, minor, patch);

  @override
  String toString() => '$major.$minor.$patch';
}

class UpgradePolicy {
  const UpgradePolicy();

  UpgradeDecision decide({
    required String current,
    required String latest,
    required String minimumSupported,
  }) {
    final cur = AppVersion.parse(current);
    final lat = AppVersion.parse(latest);
    final min = AppVersion.parse(minimumSupported);
    if (cur == null || lat == null || min == null) {
      return UpgradeDecision.none;
    }
    if (cur < min) return UpgradeDecision.required;
    if (lat > cur) return UpgradeDecision.optional;
    return UpgradeDecision.none;
  }

  String label(UpgradeDecision decision, {bool bn = false}) =>
      switch (decision) {
        UpgradeDecision.required => bn ? 'আপডেট প্রয়োজন' : 'Update required',
        UpgradeDecision.optional =>
          bn ? 'আপডেট পাওয়া যাচ্ছে' : 'Update available',
        UpgradeDecision.none => bn ? 'হালনাগাদ আছে' : 'Up to date',
      };
}
