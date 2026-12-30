// P49–P52 device-budget logic. Pure and bounded; no
// device, battery, or storage outcome is claimed.

/// P49 — notification coalescing. Repeated alerts for the
/// same room inside a short window collapse into one with a
/// count, so a busy group cannot spam the shade. Content is
/// never carried here — room id and count only.
class NotificationCoalescer {
  NotificationCoalescer({this.window = const Duration(minutes: 2)});

  static const maxRooms = 64;
  final Duration window;
  final _last = <String, ({DateTime at, int count})>{};

  /// Returns the count to show, or null to suppress.
  int? note(String roomId, DateTime now) {
    if (roomId.isEmpty || roomId.length > 128) return null;
    final prev = _last[roomId];
    if (prev != null && now.difference(prev.at) <= window) {
      final count = prev.count + 1;
      _last[roomId] = (at: now, count: count);
      return count;
    }
    if (prev == null && _last.length >= maxRooms) {
      final oldest = _last.entries.reduce(
        (a, b) => a.value.at.isBefore(b.value.at) ? a : b,
      );
      _last.remove(oldest.key);
    }
    _last[roomId] = (at: now, count: 1);
    return 1;
  }

  void clear(String roomId) => _last.remove(roomId);
}

/// P50 — background sync budget. Bounded runs per hour and
/// a minimum gap; charging/unmetered relaxes the gap but
/// never removes the cap.
class BackgroundSyncBudget {
  static const maxRunsPerHour = 6;
  static const minGap = Duration(minutes: 10);
  static const relaxedGap = Duration(minutes: 2);

  final _runs = <DateTime>[];

  bool mayRun(DateTime now, {required bool charging, required bool unmetered}) {
    _runs.removeWhere((t) => now.difference(t) > const Duration(hours: 1));
    if (_runs.length >= maxRunsPerHour) return false;
    if (_runs.isEmpty) return true;
    final gap = (charging && unmetered) ? relaxedGap : minGap;
    return now.difference(_runs.last) >= gap;
  }

  void record(DateTime now) {
    _runs.add(now);
    if (_runs.length > maxRunsPerHour * 2) {
      _runs.removeRange(0, _runs.length - maxRunsPerHour * 2);
    }
  }
}

/// P51 — storage cleanup planner. Given cache entries and a
/// byte budget, picks oldest-first evictions until under
/// budget. Pinned entries are never evicted; if pinned alone
/// exceed budget the plan says so instead of deleting them.
class CacheEntry {
  const CacheEntry({
    required this.id,
    required this.bytes,
    required this.lastUsedAt,
    this.pinned = false,
  });
  final String id;
  final int bytes;
  final DateTime lastUsedAt;
  final bool pinned;
}

class StorageCleanupPlanner {
  static ({List<String> evict, bool stillOverBudget}) plan({
    required List<CacheEntry> entries,
    required int budgetBytes,
  }) {
    if (budgetBytes < 0) {
      return (evict: const [], stillOverBudget: true);
    }
    var total = 0;
    for (final e in entries) {
      if (e.bytes > 0) total += e.bytes;
    }
    if (total <= budgetBytes) {
      return (evict: const [], stillOverBudget: false);
    }
    final candidates = [
      for (final e in entries)
        if (!e.pinned && e.bytes > 0 && e.id.isNotEmpty) e,
    ]..sort((a, b) => a.lastUsedAt.compareTo(b.lastUsedAt));
    final evict = <String>[];
    for (final e in candidates) {
      if (total <= budgetBytes) break;
      evict.add(e.id);
      total -= e.bytes;
    }
    return (evict: evict, stillOverBudget: total > budgetBytes);
  }
}

/// P52 — accessibility announcement queue. Polite messages
/// queue in order with duplicates collapsed; assertive
/// messages jump ahead but are rate-limited so a screen
/// reader is never flooded.
enum AnnouncePriority { polite, assertive }

class AnnouncementQueue {
  static const maxQueued = 16;
  static const assertiveMinGap = Duration(seconds: 3);

  final _queue = <({String text, AnnouncePriority priority})>[];
  DateTime? _lastAssertiveAt;

  bool enqueue(String text, AnnouncePriority priority, DateTime now) {
    final t = text.trim();
    if (t.isEmpty || t.length > 500) return false;
    if (_queue.any((q) => q.text == t)) return false;
    if (priority == AnnouncePriority.assertive) {
      final last = _lastAssertiveAt;
      if (last != null && now.difference(last) < assertiveMinGap) {
        return false;
      }
      _lastAssertiveAt = now;
      _queue.insert(0, (text: t, priority: priority));
    } else {
      if (_queue.length >= maxQueued) return false;
      _queue.add((text: t, priority: priority));
    }
    if (_queue.length > maxQueued) {
      _queue.removeRange(maxQueued, _queue.length);
    }
    return true;
  }

  String? next() => _queue.isEmpty ? null : _queue.removeAt(0).text;
  int get length => _queue.length;
}
