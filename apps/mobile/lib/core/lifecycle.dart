import 'package:flutter/widgets.dart';

import 'secure_storage.dart' show AppLockController;

/// MA28 — Android lifecycle coordination.
///
/// One place translates platform lifecycle into Adda actions:
/// backgrounding flushes persistence (drafts/outbox meta, MA19),
/// starts the MA15 app-lock timeout and pauses polling;
/// foregrounding applies the lock timeout, resumes polling and
/// rechecks permissions (a grant revoked in system Settings
/// while backgrounded must be noticed, not assumed).
/// Memory pressure sheds derived caches only — never drafts,
/// outbox or message data.
class LifecycleCoordinator extends ChangeNotifier {
  LifecycleCoordinator({
    required this.onFlush,
    this.appLock,
    this.onPauseSync,
    this.onResumeSync,
    this.recheckPermissions,
    this.onShedCaches,
  });

  /// Persist pending state now (store.flush).
  final VoidCallback onFlush;

  /// MA15 app lock; null/disabled = no locking (off by default,
  /// unreviewed). Wiring exists so enabling it actually works.
  final AppLockController? appLock;
  final VoidCallback? onPauseSync;
  final VoidCallback? onResumeSync;

  /// Returns current permission states by name, e.g.
  /// {'notifications': true, 'camera': false}. Null = platform
  /// state unavailable (no Android shell yet) — treated as
  /// unknown, never as granted.
  final Future<Map<String, bool>?> Function()? recheckPermissions;

  /// Shed derived caches (image/visible-list/LRU) on pressure.
  final VoidCallback? onShedCaches;

  AppLifecycleState? lastState;
  bool backgrounded = false;
  int flushCount = 0;
  int shedCount = 0;

  Map<String, bool> _permissions = {};
  final List<String> _revokedPermissions = [];

  /// MA114: unmodifiable view; revocation state changes
  /// only through the permission recheck.
  List<String> get revokedPermissions => List.unmodifiable(_revokedPermissions);

  Future<void> handle(AppLifecycleState state) async {
    lastState = state;
    switch (state) {
      case AppLifecycleState.inactive:
        // Transient (call shade, permission dialog): flush so a
        // kill from here loses nothing, but do not lock/pause.
        _flush();
      case AppLifecycleState.hidden:
      case AppLifecycleState.paused:
        if (!backgrounded) {
          backgrounded = true;
          _flush();
          appLock?.onBackground();
          onPauseSync?.call();
        }
      case AppLifecycleState.detached:
        _flush();
      case AppLifecycleState.resumed:
        final wasBackgrounded = backgrounded;
        backgrounded = false;
        if (wasBackgrounded) {
          appLock?.onForeground();
          onResumeSync?.call();
          await _recheck();
        }
    }
    notifyListeners();
  }

  void _flush() {
    flushCount++;
    onFlush();
  }

  Future<void> _recheck() async {
    final check = recheckPermissions;
    if (check == null) return;
    Map<String, bool>? current;
    try {
      current = await check();
    } catch (_) {
      return; // unknown stays unknown; never assume granted
    }
    if (current == null) return;
    for (final e in current.entries) {
      if (_permissions[e.key] == true && !e.value) {
        if (!_revokedPermissions.contains(e.key)) {
          _revokedPermissions.add(e.key);
        }
      }
      if (e.value) _revokedPermissions.remove(e.key);
    }
    _permissions = current;
  }

  /// Seed known permission states (e.g. after a grant flow).
  void notePermissions(Map<String, bool> states) =>
      _permissions = {..._permissions, ...states};

  /// Low-memory: shed derived caches. Drafts/outbox/messages
  /// are data, not cache, and are never shed here.
  void handleMemoryPressure() {
    shedCount++;
    onShedCaches?.call();
    notifyListeners();
  }
}

/// Battery/network constraints, honestly sourced. Without the
/// Android shell these are unknown; unknown means normal
/// behaviour, not an invented saver state.
enum ConstraintState { unknown, normal, constrained }

class SyncConstraints {
  final ConstraintState battery;
  final ConstraintState network; // constrained = metered/roaming
  const SyncConstraints({
    this.battery = ConstraintState.unknown,
    this.network = ConstraintState.unknown,
  });

  bool get constrained =>
      battery == ConstraintState.constrained ||
      network == ConstraintState.constrained;

  /// Polling interval multiplier: constrained devices poll
  /// less often; message sending is never blocked by this.
  int get pollMultiplier => constrained ? 4 : 1;

  /// MA109: no background sync exists in this build; only
  /// foreground polling in the preview/lab. Copy must not
  /// imply a background sync service.
  String labelFor({bool bangla = false}) {
    if (bangla) {
      return constrained
          ? 'ব্যাটারি/ডেটা সেভার ধরা পড়েছে — প্রিভিউতে সামনের '
                'পোলিং কম ঘন ঘন হবে, ব্যাকগ্রাউন্ড সিঙ্ক নেই। '
                'পাঠানো এখনো কাজ করে।'
          : 'প্রিভিউতে সামনের পোলিং স্বাভাবিক ব্যবধানে চলে; '
                'ব্যাকগ্রাউন্ড সিঙ্ক নেই।';
    }
    return constrained
        ? 'Battery/data saver detected — foreground polling '
              'in this preview is less frequent; no background '
              'sync. Sending still works.'
        : 'Foreground polling in this preview uses normal '
              'intervals; no background sync.';
  }

  String get label => labelFor();
}

/// Navigation restore snapshot for process-death recovery.
/// Account-bound and validated on decode: a snapshot for a
/// different account, an unknown tab, or a stale timestamp is
/// discarded rather than restored into the wrong context.
class NavRestore {
  final String accountId;
  final int tab;
  final String? roomId;
  final DateTime savedAt;
  const NavRestore({
    required this.accountId,
    required this.tab,
    required this.roomId,
    required this.savedAt,
  });

  static const maxTab = 4;
  static const maxAge = Duration(days: 7);

  Map<String, Object?> encode() => {
    'account': accountId,
    'tab': tab,
    'room': roomId,
    'at': savedAt.millisecondsSinceEpoch,
  };

  static NavRestore? decode(
    Object? raw, {
    required String accountId,
    required DateTime now,
    required bool Function(String roomId) roomExists,
  }) {
    if (raw is! Map) return null;
    final account = raw['account'];
    final tab = raw['tab'];
    final room = raw['room'];
    final at = raw['at'];
    if (account != accountId) return null;
    if (tab is! int || tab < 0 || tab > maxTab) return null;
    if (room != null &&
        (room is! String ||
            room.isEmpty ||
            room.length > 128 ||
            room.trim() != room ||
            !roomExists(room))) {
      return null;
    }
    if (at is! int) return null;
    // MA68: bound before constructing — an extreme epoch
    // throws RangeError instead of failing safe to null.
    final nowMs = now.millisecondsSinceEpoch;
    if (at > nowMs || at < nowMs - maxAge.inMilliseconds) return null;
    final savedAt = DateTime.fromMillisecondsSinceEpoch(at);
    if (now.difference(savedAt) > maxAge || savedAt.isAfter(now)) {
      return null;
    }
    return NavRestore(
      accountId: accountId,
      tab: tab,
      roomId: room as String?,
      savedAt: savedAt,
    );
  }
}
