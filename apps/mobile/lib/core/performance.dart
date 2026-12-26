import 'dart:collection';

import 'package:flutter/painting.dart';

/// MA27 — measured-performance guards.
///
/// Everything measured for MA27 is headless (`flutter test`):
/// not emulator, not physical-device FPS or cold-start. Budgets
/// in `test/ma27_performance_test.dart` are regression guards
/// with wide headroom over the recorded best-of-5 values.

/// Raster image cache bounds. Adda currently renders no raster
/// images (avatars/art are CustomPaint, media bytes are
/// synthetic), so this is a guard for when real media lands:
/// decoded bitmaps must never grow without bound on low-memory
/// phones. 100 entries / 32 MiB is well under Flutter's defaults
/// (1000 entries / 100 MiB).
const imageCacheMaxEntries = 100;
const imageCacheMaxBytes = 32 << 20;

/// MA52 poll throttles. Room-state polling drives presence,
/// typing and incoming-call detection: the server typing TTL is
/// 6s and a typing peer re-sends at most every 3s, so a 4s
/// sample still observes an active typist while cutting idle
/// requests/rebuilds versus the old 3s (incoming-call and
/// revocation detection latency grows by at most ~1s). Call-state polling only
/// tracks signalling transitions (inviting/ringing/accepted/
/// ended), so 3s versus the old 2s bounds ring/accept latency
/// growth to ~1s. Both stay overridable per controller/screen
/// for tests; no device/FPS claim is made from these numbers.
const roomStatePollInterval = Duration(seconds: 4);
const callStatePollInterval = Duration(seconds: 3);

/// MA52 startup: run [future] so a failure is reported as a
/// `(null, true)` record instead of an unhandled async error.
/// Startup starts its independent loads (seed asset, history,
/// meta, appearance, onboarded flag) concurrently and awaits
/// them in the original order; without this guard, an early
/// failure (e.g. the seed asset) would leave the other
/// in-flight futures' errors unhandled. Success is `(value,
/// false)` — a legitimately null value stays distinguishable
/// from a failure.
Future<(T?, bool)> guardedLoad<T>(Future<T> future) async {
  try {
    return (await future, false);
  } catch (_) {
    return (null, true);
  }
}

/// Apply [imageCacheMaxEntries]/[imageCacheMaxBytes] to the
/// framework image cache. Called once at startup.
void configureImageCacheBounds() {
  final cache = PaintingBinding.instance.imageCache;
  cache.maximumSize = imageCacheMaxEntries;
  cache.maximumSizeBytes = imageCacheMaxBytes;
}

/// MA115: median of timing samples for perf regression
/// guards. A single Stopwatch run on a loaded CI/VM host
/// can spike (GC, scheduler) and flip a ratio assertion
/// either way; the median of several runs rejects those
/// outliers without changing the threshold being asserted.
/// Throws on empty input rather than inventing a sample;
/// does not mutate [samples].
double medianValue(List<num> samples) {
  if (samples.isEmpty) {
    throw ArgumentError.value(samples, 'samples', 'must not be empty');
  }
  final sorted = [...samples]..sort();
  final mid = sorted.length ~/ 2;
  if (sorted.length.isOdd) return sorted[mid].toDouble();
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

/// Small bounded LRU cache for memory-sensitive derived data
/// (e.g. decoded thumbnails/metadata). Insertion beyond
/// [maxEntries] evicts the least-recently-used entry; [get]
/// refreshes recency. Never unbounded.
class BoundedLruCache<K, V> {
  BoundedLruCache({required this.maxEntries}) {
    // MA53: runtime guard, not assert-only (release builds
    // strip asserts and a non-positive bound evicted all).
    if (maxEntries <= 0) {
      throw ArgumentError.value(maxEntries, 'maxEntries', 'must be positive');
    }
  }

  final int maxEntries;
  final LinkedHashMap<K, V> _entries = LinkedHashMap<K, V>();

  int get length => _entries.length;

  V? get(K key) {
    // MA48: containsKey, not a null check — a stored null value
    // is a hit and must refresh recency, not evict itself.
    if (!_entries.containsKey(key)) return null;
    final value = _entries.remove(key) as V;
    _entries[key] = value;
    return value;
  }

  void put(K key, V value) {
    _entries.remove(key);
    _entries[key] = value;
    while (_entries.length > maxEntries) {
      _entries.remove(_entries.keys.first);
    }
  }

  void clear() => _entries.clear();
}
