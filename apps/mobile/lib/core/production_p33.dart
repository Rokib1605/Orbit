/// P33–P36 social/safety logic. Pure, fail-closed, flags
/// off. These are local decision rules; no server state,
/// moderation outcome, or scheduled send is claimed.
library;

enum FriendRequestState { none, pending, accepted, declined, blocked }

/// P33 — friend-request state machine. Only the listed
/// transitions are legal; everything else is rejected and
/// leaves state untouched. A pending request expires after
/// [expiry] and then behaves as none for a fresh request.
class FriendRequestMachine {
  FriendRequestMachine({this.expiry = const Duration(days: 30)});

  final Duration expiry;
  FriendRequestState _state = FriendRequestState.none;
  DateTime? _pendingSince;

  FriendRequestState stateAt(DateTime now) {
    if (_state == FriendRequestState.pending &&
        _pendingSince != null &&
        now.difference(_pendingSince!) > expiry) {
      return FriendRequestState.none;
    }
    return _state;
  }

  bool send(DateTime now) {
    final s = stateAt(now);
    if (s != FriendRequestState.none && s != FriendRequestState.declined) {
      return false;
    }
    _state = FriendRequestState.pending;
    _pendingSince = now;
    return true;
  }

  bool accept(DateTime now) {
    if (stateAt(now) != FriendRequestState.pending) return false;
    _state = FriendRequestState.accepted;
    _pendingSince = null;
    return true;
  }

  bool decline(DateTime now) {
    if (stateAt(now) != FriendRequestState.pending) return false;
    _state = FriendRequestState.declined;
    _pendingSince = null;
    return true;
  }

  bool block() {
    if (_state == FriendRequestState.blocked) return false;
    _state = FriendRequestState.blocked;
    _pendingSince = null;
    return true;
  }

  bool unblock() {
    if (_state != FriendRequestState.blocked) return false;
    _state = FriendRequestState.none;
    return true;
  }

  bool get canMessage => _state == FriendRequestState.accepted;
}

/// P34 — block/mute lists. Blocking is stronger than
/// muting: a blocked account can neither contact nor be
/// contacted from this device's rules, and blocking also
/// clears any mute entry so unblock restores a clean state.
class BlockMuteLists {
  BlockMuteLists({required this.selfId, this.cap = 500});

  final String selfId;
  final int cap;
  final _blocked = <String>{};
  final _muted = <String>{};

  bool block(String id) {
    if (id.isEmpty || id == selfId) return false;
    if (!_blocked.contains(id) && _blocked.length >= cap) return false;
    _muted.remove(id);
    return _blocked.add(id);
  }

  bool unblock(String id) => _blocked.remove(id);

  bool mute(String id) {
    if (id.isEmpty || id == selfId || _blocked.contains(id)) {
      return false;
    }
    if (!_muted.contains(id) && _muted.length >= cap) return false;
    return _muted.add(id);
  }

  bool unmute(String id) => _muted.remove(id);
  bool isBlocked(String id) => _blocked.contains(id);
  bool isMuted(String id) => _muted.contains(id);

  /// Contact is allowed only when neither side is the self
  /// account acting on itself and the peer is not blocked.
  /// Muting never blocks contact; it only silences alerts.
  bool canContact(String id) =>
      id.isNotEmpty && id != selfId && !_blocked.contains(id);

  bool shouldAlert(String id) => canContact(id) && !_muted.contains(id);
}

/// P35 — report draft validation. A report needs a known
/// category and either bounded details or bounded evidence
/// ids. Raw details are never echoed into labels.
enum ReportCategory { spam, harassment, impersonation, unsafe, other }

class ReportDraft {
  const ReportDraft({
    required this.category,
    this.details = '',
    this.evidenceIds = const [],
  });

  static const maxDetailRunes = 1000;
  static const maxEvidence = 20;

  final ReportCategory category;
  final String details;
  final List<String> evidenceIds;

  List<String> get cleanEvidence {
    final seen = <String>{};
    return List.unmodifiable([
      for (final id in evidenceIds)
        if (id.isNotEmpty && id.length <= 128 && seen.add(id)) id,
    ]);
  }

  bool get isValid =>
      details.runes.length <= maxDetailRunes &&
      evidenceIds.length <= maxEvidence &&
      (details.trim().isNotEmpty || cleanEvidence.isNotEmpty);

  String label({bool bn = false}) => isValid
      ? (bn
            ? 'রিপোর্ট তৈরি — এখনো পাঠানো হয়নি'
            : 'Report ready — not sent yet')
      : (bn ? 'রিপোর্ট অসম্পূর্ণ' : 'Report is incomplete');
}

/// P36 — scheduled-send planner (local rules only). A plan
/// must be at least [minLead] ahead, at most [maxLead]
/// ahead, and per-room plans are capped. Rescheduling must
/// move strictly later than the previous plan time or be a
/// cancel; equal/earlier times are rejected so a stale UI
/// cannot silently move a plan backwards.
class ScheduledSendPlanner {
  ScheduledSendPlanner({this.perRoomCap = 20});

  static const minLead = Duration(minutes: 1);
  static const maxLead = Duration(days: 30);

  final int perRoomCap;
  final _plans = <String, Map<String, DateTime>>{};

  bool plan(String roomId, String planId, DateTime at, DateTime now) {
    if (roomId.isEmpty || planId.isEmpty) return false;
    final lead = at.difference(now);
    if (lead < minLead || lead > maxLead) return false;
    final room = _plans.putIfAbsent(roomId, () => {});
    if (!room.containsKey(planId) && room.length >= perRoomCap) {
      return false;
    }
    final existing = room[planId];
    if (existing != null && !at.isAfter(existing)) return false;
    room[planId] = at;
    return true;
  }

  bool cancel(String roomId, String planId) =>
      _plans[roomId]?.remove(planId) != null;

  /// Due plan ids for [roomId] at [now], earliest first.
  /// Listing does not remove them; the caller removes after
  /// acting, so a crash cannot lose a due plan silently.
  List<String> due(String roomId, DateTime now) {
    final room = _plans[roomId];
    if (room == null) return const [];
    final entries = room.entries.where((e) => !e.value.isAfter(now)).toList()
      ..sort((a, b) => a.value.compareTo(b.value));
    return List.unmodifiable(entries.map((e) => e.key));
  }

  int countFor(String roomId) => _plans[roomId]?.length ?? 0;

  String label({bool bn = false}) => bn
      ? 'সময়সূচি এই ডিভাইসেই — সার্ভারে পাঠানো হয়নি'
      : 'Schedule stays on this device — not sent to a server';
}
