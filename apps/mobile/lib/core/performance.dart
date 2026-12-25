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

/// Apply [imageCacheMaxEntries]/[imageCacheMaxBytes] to the
/// framework image cache. Called once at startup.
void configureImageCacheBounds() {
  final cache = PaintingBinding.instance.imageCache;
  cache.maximumSize = imageCacheMaxEntries;
  cache.maximumSizeBytes = imageCacheMaxBytes;
}

/// Small bounded LRU cache for memory-sensitive derived data
/// (e.g. decoded thumbnails/metadata). Insertion beyond
/// [maxEntries] evicts the least-recently-used entry; [get]
/// refreshes recency. Never unbounded.
class BoundedLruCache<K, V> {
  BoundedLruCache({required this.maxEntries})
    : assert(maxEntries > 0, 'maxEntries must be positive');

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
