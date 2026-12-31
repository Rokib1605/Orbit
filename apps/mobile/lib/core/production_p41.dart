// P41–P44 messaging logic. Pure and bounded; local/UI-ready
// only, no server outcome is claimed.

/// P41 — typing presence with expiry. A typing signal is
/// stale after [ttl]; hidden presence never shows typing.
class TypingPresence {
  TypingPresence({this.ttl = const Duration(seconds: 6)});

  static const maxTypists = 32;
  final Duration ttl;
  final _seen = <String, DateTime>{};

  void note(String memberId, DateTime now, {bool hidden = false}) {
    if (memberId.isEmpty || memberId.length > 128) return;
    if (hidden) {
      _seen.remove(memberId);
      return;
    }
    if (!_seen.containsKey(memberId) && _seen.length >= maxTypists) {
      // Evict the oldest entry rather than growing unbounded.
      final oldest = _seen.entries.reduce(
        (a, b) => a.value.isBefore(b.value) ? a : b,
      );
      _seen.remove(oldest.key);
    }
    _seen[memberId] = now;
  }

  void stop(String memberId) => _seen.remove(memberId);

  List<String> active(DateTime now, {String? excludeSelf}) {
    _seen.removeWhere((_, t) => now.difference(t) > ttl || t.isAfter(now));
    return [
      for (final id in _seen.keys)
        if (id != excludeSelf) id,
    ]..sort();
  }

  static String labelEn(int count) => switch (count) {
    <= 0 => '',
    1 => 'typing…',
    _ => '$count people typing…',
  };

  static String labelBn(int count) => switch (count) {
    <= 0 => '',
    1 => 'লিখছেন…',
    _ => '$count জন লিখছেন…',
  };
}

/// P42 — message edit / delete-for-me policy. Editing is
/// own-message only inside a bounded window; delete-for-me
/// is local and never claims removal for anyone else.
class MessageEditPolicy {
  static const editWindow = Duration(minutes: 15);
  static const maxEditedRunes = 4000;

  static bool canEdit({
    required bool isOwn,
    required DateTime sentAt,
    required DateTime now,
    required bool alreadyDeletedForMe,
  }) {
    if (!isOwn || alreadyDeletedForMe) return false;
    final age = now.difference(sentAt);
    return !age.isNegative && age <= editWindow;
  }

  static bool validEditedText(String text) {
    final trimmed = text.trim();
    return trimmed.isNotEmpty && trimmed.runes.length <= maxEditedRunes;
  }

  static const deleteForMeLabelEn =
      'Removed on this device only — others still see it';
  static const deleteForMeLabelBn =
      'শুধু এই ডিভাইস থেকে সরানো হয়েছে — অন্যরা এখনো দেখবেন';
}

/// P43 — link safety check before any preview fetch. Only
/// http/https, no embedded credentials, no private/loopback
/// hosts, bounded length. This is a syntax filter only. A future
/// fetcher must independently check resolved addresses and redirects.
class LinkSafety {
  static const maxUrlLength = 2048;

  static Uri? validate(String raw) {
    if (raw.length > maxUrlLength) return null;
    final s = raw.trim();
    if (s.isEmpty || RegExp(r'[\x00-\x20\x7f\\]').hasMatch(s)) return null;
    final uri = Uri.tryParse(s);
    if (uri == null) return null;
    if (uri.scheme != 'https' && uri.scheme != 'http') return null;
    if (uri.host.isEmpty || uri.userInfo.isNotEmpty) return null;
    final host = uri.host.toLowerCase();
    if (uri.port < 1 || uri.port > 65535 || host.length > 253) return null;
    if (host.endsWith('.localhost') || host.endsWith('.local')) return null;
    final ip = _parseIpv4(host);
    if (ip != null) return _isPrivateIpv4(ip) ? null : uri;
    // Only canonical dotted IPv4 is accepted as a numeric address.
    final labels = host.split('.');
    if (labels.length < 2) return null;
    final label = RegExp(r'^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?
    return uri;
  }

  static List<int>? _parseIpv4(String host) {
    final parts = host.split('.');
    if (parts.length != 4) return null;
    final out = <int>[];
    for (final p in parts) {
      final n = int.tryParse(p);
      if (n == null || n < 0 || n > 255 || p != n.toString()) return null;
      out.add(n);
    }
    return out;
  }

  static bool _isPrivateIpv4(List<int> ip) {
    if (ip[0] == 10 || ip[0] == 127 || ip[0] == 0) return true;
    if (ip[0] >= 224) return true;
    if (ip[0] == 100 && ip[1] >= 64 && ip[1] <= 127) return true;
    if (ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31) return true;
    if (ip[0] == 192 && ip[1] == 168) return true;
    if (ip[0] == 169 && ip[1] == 254) return true;
    return false;
  }
}

/// P44 — media gallery grouping. Groups items by UTC day,
/// newest day first, bounded total; unknown kinds rejected.
enum GalleryKind { photo, video, file, voice }

class GalleryItem {
  const GalleryItem({required this.id, required this.kind, required this.at});
  final String id;
  final GalleryKind kind;
  final DateTime at;
}

class MediaGalleryGrouper {
  static const maxItems = 2000;

  static Map<String, List<GalleryItem>> groupByDay(List<GalleryItem> items) {
    final seen = <String>{};
    final sorted = [
      for (final item in items)
        if (item.id.isNotEmpty && seen.add(item.id)) item,
    ]..sort((a, b) => b.at.compareTo(a.at));
    final out = <String, List<GalleryItem>>{};
    for (final item in sorted.take(maxItems)) {
      final u = item.at.toUtc();
      final key =
          '${u.year}-${u.month.toString().padLeft(2, '0')}-${u.day.toString().padLeft(2, '0')}';
      (out[key] ??= []).add(item);
    }
    return out;
  }

  static Map<GalleryKind, int> countByKind(List<GalleryItem> items) {
    final out = <GalleryKind, int>{};
    final seen = <String>{};
    for (final item in items) {
      if (item.id.isEmpty || !seen.add(item.id)) continue;
      out[item.kind] = (out[item.kind] ?? 0) + 1;
    }
    return out;
  }
}
);
    if (!labels.every(label.hasMatch)) return null;
    if (RegExp(r'^(?:[0-9]+|0x[0-9a-f]*)
    return uri;
  }

  static List<int>? _parseIpv4(String host) {
    final parts = host.split('.');
    if (parts.length != 4) return null;
    final out = <int>[];
    for (final p in parts) {
      final n = int.tryParse(p);
      if (n == null || n < 0 || n > 255 || p != n.toString()) return null;
      out.add(n);
    }
    return out;
  }

  static bool _isPrivateIpv4(List<int> ip) {
    if (ip[0] == 10 || ip[0] == 127 || ip[0] == 0) return true;
    if (ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31) return true;
    if (ip[0] == 192 && ip[1] == 168) return true;
    if (ip[0] == 169 && ip[1] == 254) return true;
    return false;
  }
}

/// P44 — media gallery grouping. Groups items by UTC day,
/// newest day first, bounded total; unknown kinds rejected.
enum GalleryKind { photo, video, file, voice }

class GalleryItem {
  const GalleryItem({required this.id, required this.kind, required this.at});
  final String id;
  final GalleryKind kind;
  final DateTime at;
}

class MediaGalleryGrouper {
  static const maxItems = 2000;

  static Map<String, List<GalleryItem>> groupByDay(List<GalleryItem> items) {
    final seen = <String>{};
    final sorted = [
      for (final item in items)
        if (item.id.isNotEmpty && seen.add(item.id)) item,
    ]..sort((a, b) => b.at.compareTo(a.at));
    final out = <String, List<GalleryItem>>{};
    for (final item in sorted.take(maxItems)) {
      final u = item.at.toUtc();
      final key =
          '${u.year}-${u.month.toString().padLeft(2, '0')}-${u.day.toString().padLeft(2, '0')}';
      (out[key] ??= []).add(item);
    }
    return out;
  }

  static Map<GalleryKind, int> countByKind(List<GalleryItem> items) {
    final out = <GalleryKind, int>{};
    final seen = <String>{};
    for (final item in items) {
      if (item.id.isEmpty || !seen.add(item.id)) continue;
      out[item.kind] = (out[item.kind] ?? 0) + 1;
    }
    return out;
  }
}
).hasMatch(labels.last)) {
      return null;
    }
    return uri;
  }

  static List<int>? _parseIpv4(String host) {
    final parts = host.split('.');
    if (parts.length != 4) return null;
    final out = <int>[];
    for (final p in parts) {
      final n = int.tryParse(p);
      if (n == null || n < 0 || n > 255 || p != n.toString()) return null;
      out.add(n);
    }
    return out;
  }

  static bool _isPrivateIpv4(List<int> ip) {
    if (ip[0] == 10 || ip[0] == 127 || ip[0] == 0) return true;
    if (ip[0] == 172 && ip[1] >= 16 && ip[1] <= 31) return true;
    if (ip[0] == 192 && ip[1] == 168) return true;
    if (ip[0] == 169 && ip[1] == 254) return true;
    return false;
  }
}

/// P44 — media gallery grouping. Groups items by UTC day,
/// newest day first, bounded total; unknown kinds rejected.
enum GalleryKind { photo, video, file, voice }

class GalleryItem {
  const GalleryItem({required this.id, required this.kind, required this.at});
  final String id;
  final GalleryKind kind;
  final DateTime at;
}

class MediaGalleryGrouper {
  static const maxItems = 2000;

  static Map<String, List<GalleryItem>> groupByDay(List<GalleryItem> items) {
    final seen = <String>{};
    final sorted = [
      for (final item in items)
        if (item.id.isNotEmpty && seen.add(item.id)) item,
    ]..sort((a, b) => b.at.compareTo(a.at));
    final out = <String, List<GalleryItem>>{};
    for (final item in sorted.take(maxItems)) {
      final u = item.at.toUtc();
      final key =
          '${u.year}-${u.month.toString().padLeft(2, '0')}-${u.day.toString().padLeft(2, '0')}';
      (out[key] ??= []).add(item);
    }
    return out;
  }

  static Map<GalleryKind, int> countByKind(List<GalleryItem> items) {
    final out = <GalleryKind, int>{};
    final seen = <String>{};
    for (final item in items) {
      if (item.id.isEmpty || !seen.add(item.id)) continue;
      out[item.kind] = (out[item.kind] ?? 0) + 1;
    }
    return out;
  }
}
