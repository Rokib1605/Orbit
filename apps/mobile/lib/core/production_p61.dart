// P61–P64 call and sharing policy logic. Pure and bounded;
// no call media, screen, or location outcome is claimed.

enum CallQuality { good, fair, poor, unknown }

/// P61 — call quality indicator from network measurements
/// only; it says nothing about media being connected.
class CallQualityPolicy {
  CallQuality rate({
    required int? rttMs,
    required int? jitterMs,
    required double? lossPercent,
  }) {
    if (rttMs == null || jitterMs == null || lossPercent == null) {
      return CallQuality.unknown;
    }
    if (!lossPercent.isFinite) return CallQuality.unknown;
    if (rttMs < 0 || jitterMs < 0 || lossPercent < 0 || lossPercent > 100) {
      return CallQuality.unknown;
    }
    if (rttMs <= 150 && jitterMs <= 30 && lossPercent <= 2) {
      return CallQuality.good;
    }
    if (rttMs <= 400 && jitterMs <= 80 && lossPercent <= 8) {
      return CallQuality.fair;
    }
    return CallQuality.poor;
  }
}

/// P62 — screen-share consent gate. Explicit consent and a
/// reviewed media path are both required; otherwise refused.
class ScreenShareGate {
  bool mayStart({required bool consented, required bool mediaReviewed}) =>
      consented && mediaReviewed;
  String label(bool bangla) => bangla
      ? 'স্ক্রিন শেয়ার এখনো সক্রিয় নয়'
      : 'Screen sharing is not active yet';
}

/// P63 — location sharing policy. Coarse precision by
/// default, bounded duration, honest label.
class LocationSharePolicy {
  static const maxDuration = Duration(hours: 8);
  bool mayShare({required bool consented, required Duration duration}) =>
      consented && duration > Duration.zero && duration <= maxDuration;
  double coarse(double degrees) {
    if (!degrees.isFinite || degrees.abs() > 180) {
      throw ArgumentError('Invalid coordinate');
    }
    return (degrees * 100).roundToDouble() / 100;
  }

  String label(bool bangla) => bangla
      ? 'আনুমানিক অবস্থান শেয়ার করা হচ্ছে'
      : 'Sharing approximate location';
}

/// P64 — device list presentation. Current device first,
/// then most recent; long-inactive devices flagged.
class DeviceEntry {
  const DeviceEntry({
    required this.id,
    required this.lastSeenAt,
    this.current = false,
  });
  final String id;
  final DateTime lastSeenAt;
  final bool current;
}

class DeviceListPolicy {
  static const staleAfter = Duration(days: 90);
  List<DeviceEntry> order(List<DeviceEntry> devices) {
    final out = [...devices];
    out.sort((a, b) {
      if (a.current != b.current) return a.current ? -1 : 1;
      final recent = b.lastSeenAt.compareTo(a.lastSeenAt);
      return recent != 0 ? recent : a.id.compareTo(b.id);
    });
    return out.take(32).toList();
  }

  bool isStale(DeviceEntry d, DateTime now) =>
      !d.current && now.difference(d.lastSeenAt) > staleAfter;
}
