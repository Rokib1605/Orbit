/// Bounded in-session draft store (MA11 architecture).
///
/// Replaces the former unbounded static map in connected.dart.
/// Instance-based so tests and future account-scoped owners can
/// inject their own store; [DraftVault] remains as a compatibility
/// facade over one shared instance for existing call sites.
///
/// Bounds: at most [DraftStore.maxEntries] drafts are retained;
/// least-recently-written entries are evicted first.
///
/// MA44 draft-bound decision: each draft is capped at
/// [DraftStore.maxDraftRunes] runes, aligning with the preview
/// message cap (OrbitStore.maxRunes = 4000). Oversized text is
/// NEVER silently truncated (that would lose user input without
/// a signal): [DraftStore.set] rejects it, keeps the prior draft
/// for that room untouched, and returns false so callers can
/// surface the rejection. The 200-entry count cap stands.
/// Durable persistence remains AccountLocalStore, whose restore
/// drops oversized persisted drafts instead of resurrecting them.
class DraftStore {
  /// MA42: shared bound so the controller's persisted draft map
  /// enforces the same cap as this in-session store.
  static const defaultMaxEntries = 200;

  /// MA44: per-draft cap in runes (see class doc decision).
  static const maxDraftRunes = 4000;

  static bool isOversized(String text) => text.runes.length > maxDraftRunes;

  DraftStore({this.maxEntries = defaultMaxEntries})
    : assert(maxEntries > 0, 'maxEntries must be positive');

  final int maxEntries;

  // Insertion-ordered map: first key is least recently written.
  final Map<String, String> _drafts = {};

  // Length-prefixed account segment: account ids containing '|'
  // cannot collide with, or be cleared by, another account.
  static String _key(String account, String room) =>
      '${account.length}#$account|$room';

  int get length => _drafts.length;

  String get(String account, String room) => _drafts[_key(account, room)] ?? '';

  /// Returns false (keeping any prior draft for [room] exactly
  /// as it was, including eviction order) when [text] exceeds
  /// [maxDraftRunes]; true when stored/cleared.
  bool set(String account, String room, String text) {
    if (isOversized(text)) return false;
    final key = _key(account, room);
    _drafts.remove(key);
    if (text.isEmpty) return true;
    _drafts[key] = text;
    while (_drafts.length > maxEntries) {
      _drafts.remove(_drafts.keys.first);
    }
    return true;
  }

  void clearAccount(String account) {
    final prefix = '${account.length}#$account|';
    _drafts.removeWhere((k, _) => k.startsWith(prefix));
  }

  void clearAll() => _drafts.clear();
}

/// Compatibility facade preserving the pre-MA11 static API.
/// New code should prefer an injected [DraftStore] instance.
abstract final class DraftVault {
  static final DraftStore shared = DraftStore();

  static String get(String account, String room) => shared.get(account, room);

  static bool set(String account, String room, String text) =>
      shared.set(account, room, text);

  static void clearAccount(String account) => shared.clearAccount(account);

  static void clearAll() => shared.clearAll();
}
