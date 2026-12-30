import 'dart:math' as math;

/// P25–P28 premium UI + remaining-feature logic. Pure, fail-closed,
/// flags off. Nothing here claims a backend feature is live.
class DesignTokens {
  static const touchMin = 48.0;
  static const radiusCard = 20.0, radiusPill = 999.0;
  static const space = [4.0, 8.0, 12.0, 16.0, 24.0, 32.0];
  static double clampTextScale(double s) =>
      s.isFinite ? s.clamp(1.0, 2.5).toDouble() : 1.0;
  static Duration motion(bool reduced, [int ms = 240]) =>
      reduced ? Duration.zero : Duration(milliseconds: ms.clamp(0, 400));
  static int columns(double width) => width >= 840 ? 3 : (width >= 600 ? 2 : 1);
  static double contentMaxWidth(double width) => width >= 840 ? 720 : width;
}

/// WCAG contrast ratio for ARGB ints.
double contrastRatio(int fg, int bg) {
  double lum(int c) {
    double ch(int v) {
      final s = v / 255;
      return s <= 0.03928
          ? s / 12.92
          : math.pow((s + 0.055) / 1.055, 2.4).toDouble();
    }

    return 0.2126 * ch((c >> 16) & 255) +
        0.7152 * ch((c >> 8) & 255) +
        0.0722 * ch(c & 255);
  }

  final a = lum(fg), b = lum(bg);
  return (math.max(a, b) + 0.05) / (math.min(a, b) + 0.05);
}

bool meetsAA(int fg, int bg, {bool large = false}) =>
    contrastRatio(fg, bg) >= (large ? 3 : 4.5);

enum FeatureState { gated, preview, ready }

class FeatureGate {
  final bool backend, tests, privacy, offline, bangla;
  const FeatureGate({
    this.backend = false,
    this.tests = false,
    this.privacy = false,
    this.offline = false,
    this.bangla = false,
  });
  FeatureState get state {
    if (backend && tests && privacy && offline && bangla) {
      return FeatureState.ready;
    }
    if (tests && privacy) return FeatureState.preview;
    return FeatureState.gated;
  }

  String label(bool bn) => switch (state) {
    FeatureState.ready => bn ? 'প্রস্তুত' : 'Ready',
    FeatureState.preview =>
      bn ? 'প্রিভিউ — এখনও সক্রিয় নয়' : 'Preview — not active yet',
    FeatureState.gated => bn ? 'এখনও সক্রিয় নয়' : 'Not active yet',
  };
}

/// Local inbox organisation: pinned first, muted/archived separated,
/// stable order, caps. Local only — no server claim.
class InboxOrganiser {
  static List<String> order(
    List<({String id, bool pinned, bool archived})> rows, {
    int cap = 200,
  }) {
    final seen = <String>{};
    final live = rows
        .where((r) => !r.archived && r.id.isNotEmpty && seen.add(r.id))
        .toList();
    final pinned = live.where((r) => r.pinned).map((r) => r.id);
    final rest = live.where((r) => !r.pinned).map((r) => r.id);
    return [...pinned, ...rest].take(cap.clamp(1, 500)).toList();
  }

  static bool quietHours(int hour, int start, int end) {
    if (hour < 0 || hour > 23) return false;
    return start <= end
        ? hour >= start && hour < end
        : hour >= start || hour < end;
  }
}
