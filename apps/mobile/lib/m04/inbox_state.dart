import 'package:flutter/foundation.dart';

/// M04 Checkpoint 1 — connected inbox load/connection state.
///
/// The inbox itself is a projection of [OrbitStore] rooms (local
/// preview sample data, or the paired USB account when connected).
/// This controller only tracks how that projection should be
/// presented: ready, loading (skeletons), offline (cached rows plus
/// a banner), or error (banner with retry). It never fabricates
/// network success: [retry] runs the injected action and only
/// returns to [InboxLoadState.ready] when that action completes;
/// a throwing action lands in [InboxLoadState.error].
enum InboxLoadState { ready, loading, offline, error }

class InboxController extends ChangeNotifier {
  InboxLoadState _state = InboxLoadState.ready;
  bool _retrying = false;
  bool _disposed = false;

  /// Injectable reload action (connected: phone refresh; preview:
  /// local reload). Tests inject failures to exercise retry.
  Future<void> Function()? onRetry;

  InboxLoadState get state => _state;
  bool get retrying => _retrying;
  bool get isLoading => _state == InboxLoadState.loading;
  bool get isOffline => _state == InboxLoadState.offline;
  bool get hasError => _state == InboxLoadState.error;

  void _set(InboxLoadState next) {
    if (_disposed || _state == next) return;
    _state = next;
    notifyListeners();
  }

  void setLoading() => _set(InboxLoadState.loading);
  void setOffline() => _set(InboxLoadState.offline);
  void setError() => _set(InboxLoadState.error);
  void setReady() => _set(InboxLoadState.ready);

  /// Run the injected [onRetry] when set, otherwise [action]. Shows loading while it
  /// runs, ready on success, error on failure. Returns success.
  Future<bool> retry([Future<void> Function()? action]) async {
    if (_retrying) return false;
    _retrying = true;
    _set(InboxLoadState.loading);
    try {
      await (onRetry ?? action)?.call();
      _retrying = false;
      _set(InboxLoadState.ready);
      return true;
    } catch (_) {
      _retrying = false;
      _set(InboxLoadState.error);
      return false;
    }
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}

const _months = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const _weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

String _clockTime(DateTime t) {
  final hour = t.hour % 12 == 0 ? 12 : t.hour % 12;
  final minute = t.minute.toString().padLeft(2, '0');
  return '$hour:$minute ${t.hour < 12 ? 'AM' : 'PM'}';
}

/// Inbox timestamp label relative to [now] (injectable for tests):
/// `now`, `5m`, same-day clock time, `Yesterday`, weekday
/// within the last week, then `18 Dec` (with year when different).
/// Future timestamps (clock skew) clamp to `now`/clock time.
String formatInboxTime(DateTime time, DateTime now) {
  final t = time.toLocal();
  final n = now.toLocal();
  final diff = n.difference(t);
  if (!diff.isNegative && diff.inMinutes < 1) return 'now';
  if (!diff.isNegative && diff.inMinutes < 60) return '${diff.inMinutes}m';
  final sameDay = t.year == n.year && t.month == n.month && t.day == n.day;
  if (sameDay) return _clockTime(t);
  final yesterday = DateTime(n.year, n.month, n.day - 1);
  if (t.year == yesterday.year &&
      t.month == yesterday.month &&
      t.day == yesterday.day) {
    return 'Yesterday';
  }
  if (!diff.isNegative && diff.inDays < 7) return _weekdays[t.weekday - 1];
  final base = '${t.day} ${_months[t.month - 1]}';
  return t.year == n.year ? base : '$base ${t.year}';
}
