import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';

import '../chrome_l10n.dart';
import '../core/l10n.dart';
import '../core/search_text.dart';

/// MA07 — B01/B07 advanced chat features.
///
/// Privacy rules enforced here:
/// * Presence is opt-in and off by default; hidden presence is
///   never rendered anywhere (inbox, thread, profile, Spaces).
/// * Typing can be disabled entirely ("don't send typing").
/// * Private read progress (clearing your own unread) is separate
///   from public read receipts (MA01b split). Turning public
///   receipts back on never publishes past private progress.
/// * All data in preview is fictional/synthetic; sync boundaries
///   are injectable and labelled backend-dependent where the
///   server op does not exist yet.

// ----------------------------------------------------------------
// 1. Typing indicators
// ----------------------------------------------------------------

/// Per-room typing state with expiry (server typing TTL is 6s).
class TypingTracker {
  TypingTracker({this.ttl = const Duration(seconds: 6)});

  final Duration ttl;
  final Map<String, Map<String, DateTime>> _rooms = {};

  void setTyping(String room, String user, DateTime now) {
    (_rooms[room] ??= {})[user] = now.add(ttl);
  }

  void clearTyping(String room, String user) {
    _rooms[room]?.remove(user);
  }

  void clearRoom(String room) => _rooms.remove(room);

  /// Users currently typing in [room], excluding [me], pruned of
  /// expired entries. Order is stable (first-seen).
  List<String> typingUsers(String room, String me, DateTime now) {
    final users = _rooms[room];
    if (users == null) return const [];
    users.removeWhere((_, expiry) => !expiry.isAfter(now));
    return [
      for (final u in users.keys)
        if (u != me) u,
    ];
  }

  /// Human label: "Rahim is typing…", "Rahim and Fatima are
  /// typing…", "3 people are typing…". Null when nobody types.
  String? label(
    String room,
    String me,
    DateTime now, {
    required String Function(String user) nameOf,
  }) {
    final users = typingUsers(room, me, now);
    if (users.isEmpty) return null;
    if (users.length == 1) return '${nameOf(users.single)} is typing…';
    if (users.length == 2) {
      return '${nameOf(users[0])} and ${nameOf(users[1])} are typing…';
    }
    return '${users.length} people are typing…';
  }
}

/// Sends typing signals with throttle/debounce and a privacy
/// switch. When [sendTypingEnabled] is false nothing is ever sent.
class TypingSender {
  TypingSender({
    required this.onTyping,
    required this.onClear,
    this.throttle = const Duration(seconds: 3),
    DateTime Function()? now,
  }) : _now = now ?? DateTime.now;

  final Future<void> Function(String room) onTyping;
  final Future<void> Function(String room) onClear;
  final Duration throttle;
  final DateTime Function() _now;

  bool sendTypingEnabled = true;
  String? _room;
  DateTime? _lastSent;
  bool _active = false;

  bool get active => _active;

  /// Composer hook. Non-empty text sends at most once per
  /// [throttle]; empty text clears immediately.
  Future<void> composerChanged(String room, String text) async {
    if (!sendTypingEnabled) return;
    if (text.trim().isEmpty) {
      await stop();
      return;
    }
    final now = _now();
    if (_active &&
        _room == room &&
        _lastSent != null &&
        now.difference(_lastSent!) < throttle) {
      return;
    }
    if (_active && _room != null && _room != room) {
      await onClear(_room!);
    }
    _room = room;
    _active = true;
    _lastSent = now;
    await onTyping(room);
  }

  /// Stop on send / leaving the room / disabling the toggle.
  Future<void> stop() async {
    if (!_active || _room == null) return;
    final room = _room!;
    _active = false;
    _room = null;
    _lastSent = null;
    await onClear(room);
  }

  Future<void> setEnabled(bool enabled) async {
    sendTypingEnabled = enabled;
    if (!enabled) await stop();
  }
}

// ----------------------------------------------------------------
// 2. Presence privacy
// ----------------------------------------------------------------

enum LastSeenAudience { everyone, contacts, nobody }

/// MA92: the bounded freshness window an `online` claim must be
/// corroborated within. An online flag alone is unbounded data
/// (it could be cached, replayed, or simply never cleared), so
/// it never renders as Online by itself: [PresenceInfo.lastSeen]
/// must lie in `[now - window, now]`, or — with no last-seen —
/// [PresenceInfo.expiresAt] must lie in `(now, now + window]`.
/// A present expiry outside `(now, now + window]` is likewise
/// unbounded/bogus and poisons the claim. Future timestamps are
/// never tolerated for presence (no clock-skew allowance): they
/// read unknown, not Online and not "just now". Five minutes
/// keeps MA89's corroboration bound; the live room-state path
/// uses the stricter receipt bound in `network_ui.dart`.
const presenceOnlineFreshnessWindow = Duration(minutes: 5);

/// MA92: presence is permitted to be shown but the data cannot
/// support an online/last-seen claim. Distinct from hidden
/// (privacy: [presenceLabel] returns null), so a surface can say
/// "unknown" instead of silently implying offline.
String presenceUnknownLabel({bool bangla = false}) =>
    bangla ? 'অনলাইন অবস্থা অজানা' : 'Online status unknown';

/// One person's presence as the server may report it. [visible]
/// is the owner's opt-in; when false the person is hidden and no
/// surface may render online/last-seen for them.
class PresenceInfo {
  const PresenceInfo({
    required this.user,
    required this.visible,
    this.online = false,
    this.lastSeen,
    this.expiresAt,
    this.audience = LastSeenAudience.everyone,
  });

  final String user;
  final bool visible;
  final bool online;
  final DateTime? lastSeen;
  final DateTime? expiresAt;
  final LastSeenAudience audience;

  /// Not yet expired. This is only the privacy/expiry gate for
  /// [canSeePresence]; it is NOT evidence of being online — a
  /// missing or far-future [expiresAt] must never be read as a
  /// freshness bound. Use [hasFreshOnlineEvidence] for that.
  bool isFresh(DateTime now) => expiresAt == null || expiresAt!.isAfter(now);

  /// MA92: whether the timestamps bound the [online] flag to
  /// [presenceOnlineFreshnessWindow] around [now] (see the
  /// window's doc). Missing, stale, future, or unbounded
  /// timestamps all fail closed.
  bool hasFreshOnlineEvidence(DateTime now) {
    if (!online) return false;
    final expiry = expiresAt;
    if (expiry != null &&
        (!expiry.isAfter(now) ||
            expiry.isAfter(now.add(presenceOnlineFreshnessWindow)))) {
      return false;
    }
    final seen = lastSeen;
    if (seen == null) return expiry != null;
    return !seen.isAfter(now) &&
        now.difference(seen) <= presenceOnlineFreshnessWindow;
  }
}

/// Whether [viewer] may see [info]'s presence. Hidden, expired,
/// blocked and audience rules all fail closed.
bool canSeePresence(
  PresenceInfo info, {
  required String viewer,
  required DateTime now,
  required bool viewerIsContact,
  required bool blockedEitherWay,
}) {
  // MA89: seeing your own row bypasses audience/block only —
  // hidden or expired presence must not render even for self.
  if (info.user == viewer) return info.visible && info.isFresh(now);
  if (!info.visible) return false;
  if (blockedEitherWay) return false;
  if (!info.isFresh(now)) return false;
  return switch (info.audience) {
    LastSeenAudience.everyone => true,
    LastSeenAudience.contacts => viewerIsContact,
    LastSeenAudience.nobody => false,
  };
}

/// Label for a presence line, or null when it must be hidden
/// for privacy/expiry ([canSeePresence] fails). Never invents
/// presence.
///
/// MA89: an `online` flag contradicted by an old
/// [PresenceInfo.lastSeen] is not shown as online (it falls
/// back to the last-seen line). MA92 fail-closed freshness:
/// Online additionally requires bounded evidence within
/// [presenceOnlineFreshnessWindow] ([PresenceInfo
/// .hasFreshOnlineEvidence]); an online flag with a missing,
/// future, or unbounded timestamp reads
/// [presenceUnknownLabel] (EN/BN), never Online. A future
/// last-seen is bogus data at any offset — unknown, not "just
/// now" (MA89's small-skew tolerance is withdrawn) — and a
/// missing last-seen with no online claim is likewise unknown
/// rather than silently implying offline. A valid past
/// last-seen still renders as last-seen however old it is:
/// that is a historical fact, not a live presence claim.
/// [bangla] renders the same facts in Bangla with Bengali
/// digits.
String? presenceLabel(
  PresenceInfo info, {
  required String viewer,
  required DateTime now,
  required bool viewerIsContact,
  required bool blockedEitherWay,
  bool bangla = false,
}) {
  if (!canSeePresence(
    info,
    viewer: viewer,
    now: now,
    viewerIsContact: viewerIsContact,
    blockedEitherWay: blockedEitherWay,
  )) {
    return null;
  }
  if (info.hasFreshOnlineEvidence(now)) {
    return bangla ? 'অনলাইন' : 'Online';
  }
  final seen = info.lastSeen;
  final expiry = info.expiresAt;
  // Unbounded expiry or a future timestamp poisons even the
  // last-seen fallback: the record's bounds cannot be trusted.
  if ((expiry != null &&
          expiry.isAfter(now.add(presenceOnlineFreshnessWindow))) ||
      (seen != null && seen.isAfter(now))) {
    return presenceUnknownLabel(bangla: bangla);
  }
  if (seen == null) return presenceUnknownLabel(bangla: bangla);
  final seenAge = now.difference(seen);
  final mins = seenAge.inMinutes;
  if (mins < 1) return bangla ? 'শেষ দেখা এইমাত্র' : 'Last seen just now';
  if (mins < 60) {
    return bangla
        ? 'শেষ দেখা ${bnDigits('$mins')} মিনিট আগে'
        : 'Last seen ${mins}m ago';
  }
  final hours = seenAge.inHours;
  if (hours < 24) {
    return bangla
        ? 'শেষ দেখা ${bnDigits('$hours')} ঘণ্টা আগে'
        : 'Last seen ${hours}h ago';
  }
  final days = seenAge.inDays;
  return bangla
      ? 'শেষ দেখা ${bnDigits('$days')} দিন আগে'
      : 'Last seen ${days}d ago';
}

// ----------------------------------------------------------------
// 3. Pin / archive / mute / notification level / mentions
// ----------------------------------------------------------------

enum ChatNotificationLevel { all, mentionsOnly, none }

enum PinResult { pinned, unpinned, limitReached }

/// Advanced per-chat controls layered over the existing local
/// pin/archive/mute flags.
class AdvancedChatPrefs extends ChangeNotifier {
  AdvancedChatPrefs({this.pinLimit = 5});

  final int pinLimit;

  /// room -> pin order stamp (lower = pinned earlier, shown first
  /// within the pinned section after recency ties).
  final Map<String, int> _pinOrder = {};
  int _pinSeq = 0;

  /// When false (default), a new message unarchives the chat.
  /// When true, archived chats stay archived on new messages.
  bool keepArchivedOnNewMessage = false;

  final Map<String, ChatNotificationLevel> _levels = {};

  int get pinnedCount => _pinOrder.length;
  bool isPinned(String room) => _pinOrder.containsKey(room);

  /// Pin with a limit; unpin always succeeds. Returns what
  /// happened so the UI can explain a refused pin.
  PinResult togglePin(String room) {
    if (_pinOrder.remove(room) != null) {
      notifyListeners();
      return PinResult.unpinned;
    }
    if (_pinOrder.length >= pinLimit) return PinResult.limitReached;
    _pinOrder[room] = _pinSeq++;
    notifyListeners();
    return PinResult.pinned;
  }

  /// Pinned rooms in pin order.
  List<String> get pinnedRooms {
    final entries = _pinOrder.entries.toList()
      ..sort((a, b) => a.value.compareTo(b.value));
    return [for (final e in entries) e.key];
  }

  /// Whether an archived chat should surface on a new message.
  bool shouldUnarchiveOnNewMessage(String room, {required bool archived}) =>
      archived && !keepArchivedOnNewMessage;

  ChatNotificationLevel levelFor(String room) =>
      _levels[room] ?? ChatNotificationLevel.all;

  void setLevel(String room, ChatNotificationLevel level) {
    _levels[room] = level;
    notifyListeners();
  }

  /// Mention detection: @username or @Display Name (case
  /// insensitive, word-boundary aware for usernames).
  static bool mentionsMe(
    String text, {
    required String username,
    required String displayName,
  }) {
    final lower = text.toLowerCase();
    final user = username.toLowerCase();
    final name = displayName.toLowerCase();
    if (name.isNotEmpty && lower.contains('@$name')) return true;
    var from = 0;
    while (true) {
      final at = lower.indexOf('@$user', from);
      if (at < 0) return false;
      final after = at + 1 + user.length;
      if (after >= lower.length ||
          !RegExp(r'[a-z0-9_]').hasMatch(lower[after])) {
        return true;
      }
      from = at + 1;
    }
  }

  /// Whether a new message should notify, honouring mute,
  /// archived state and the per-chat level. Mentions break
  /// through mentions-only, never through mute/none.
  bool shouldNotify({
    required String room,
    required String text,
    required String username,
    required String displayName,
    required bool muted,
    required bool archived,
    required bool fromMe,
  }) {
    if (fromMe || muted) return false;
    final level = levelFor(room);
    if (level == ChatNotificationLevel.none) return false;
    final mentioned = mentionsMe(
      text,
      username: username,
      displayName: displayName,
    );
    if (archived && !mentioned) return false;
    return switch (level) {
      ChatNotificationLevel.all => true,
      ChatNotificationLevel.mentionsOnly => mentioned,
      ChatNotificationLevel.none => false,
    };
  }
}

// ----------------------------------------------------------------
// 4. Read-receipt privacy
// ----------------------------------------------------------------

/// Public read receipts vs private read progress.
///
/// Contract (MA01b / multi-room API): private progress clears
/// your own unread on every device and is never shown to others.
/// Public receipts are what others see as "Read by N". Turning
/// public receipts off stops publishing; turning them back on
/// starts from *now* — past private progress is never published
/// retroactively. This class models that baseline explicitly.
class ReceiptPrivacy extends ChangeNotifier {
  bool _publicReceipts = true;
  final Map<String, bool> _perChat = {};

  /// room -> highest seq read privately.
  final Map<String, int> _privateThrough = {};

  /// room -> highest seq published as a public receipt.
  final Map<String, int> _publicThrough = {};

  bool get publicReceipts => _publicReceipts;

  bool effectiveFor(String room) => _perChat[room] ?? _publicReceipts;

  void setPublicReceipts(bool value) {
    _publicReceipts = value;
    if (value) {
      // Re-enabling must not publish past private progress:
      // the public baseline jumps to the current private point,
      // so only reads from now on can ever be published.
      _publicThrough.addAll(_privateThrough);
    }
    notifyListeners();
  }

  void setForChat(String room, bool? value) {
    if (value == null) {
      _perChat.remove(room);
      if (effectiveFor(room)) {
        // Returning to receipts-on must not publish past
        // private progress either.
        _publicThrough[room] = _privateThrough[room] ?? 0;
      }
    } else {
      _perChat[room] = value;
      if (value) {
        _publicThrough[room] = _privateThrough[room] ?? 0;
      }
    }
    notifyListeners();
  }

  /// Record that I read [room] through [seq]. Private progress
  /// always advances (unread clears). A public receipt is
  /// published only when receipts are effectively on, and only
  /// for progress made while they were on.
  /// Returns the seq to publish publicly, or null to publish
  /// nothing.
  int? markRead(String room, int seq) {
    final private = _privateThrough[room] ?? 0;
    if (seq > private) _privateThrough[room] = seq;
    if (!effectiveFor(room)) return null;
    final public = _publicThrough[room] ?? 0;
    if (seq <= public) return null;
    _publicThrough[room] = seq;
    return seq;
  }

  int privateThrough(String room) => _privateThrough[room] ?? 0;
  int publicThrough(String room) => _publicThrough[room] ?? 0;
}

// ----------------------------------------------------------------
// 5 + 6. Saved messages and Moments
// ----------------------------------------------------------------

class SavedItem {
  const SavedItem({
    required this.id,
    required this.room,
    required this.roomTitle,
    required this.sender,
    required this.senderName,
    required this.text,
    required this.time,
    this.hearted = false,
    this.starred = false,
  });

  final String id;
  final String room;
  final String roomTitle;
  final String sender;
  final String senderName;
  final String text;
  final DateTime time;
  final bool hearted;
  final bool starred;

  bool get isMoment => hearted || starred;

  SavedItem copyWith({bool? hearted, bool? starred}) => SavedItem(
    id: id,
    room: room,
    roomTitle: roomTitle,
    sender: sender,
    senderName: senderName,
    text: text,
    time: time,
    hearted: hearted ?? this.hearted,
    starred: starred ?? this.starred,
  );
}

enum SavedSyncOp { save, unsave, star, unstar }

class SavedSyncEntry {
  const SavedSyncEntry(this.op, this.messageId);
  final SavedSyncOp op;
  final String messageId;
}

/// Sync boundary for saved messages. The server has saved ops;
/// until the typed client exposes them this stays injectable.
abstract class SavedTransport {
  Future<void> apply(SavedSyncEntry entry);
}

/// Labelled fake: records ops, moves no data.
class FakeSavedTransport implements SavedTransport {
  final List<SavedSyncEntry> applied = [];
  bool failNext = false;

  @override
  Future<void> apply(SavedSyncEntry entry) async {
    if (failNext) {
      failNext = false;
      throw StateError('synthetic sync failure');
    }
    applied.add(entry);
  }
}

/// Saved collection + Moments (hearted/starred highlights) with
/// search, filters and an offline op queue (MA04 pattern).
class SavedMomentsController extends ChangeNotifier {
  SavedMomentsController({SavedTransport? transport})
    : transport = transport ?? FakeSavedTransport();

  final SavedTransport transport;
  final Map<String, SavedItem> _items = {};
  final List<SavedSyncEntry> _queue = [];
  bool online = true;

  List<SavedItem> get saved {
    final list = _items.values.toList()
      ..sort((a, b) => b.time.compareTo(a.time));
    return List.unmodifiable(list);
  }

  List<SavedItem> get moments => [
    for (final item in saved)
      if (item.isMoment) item,
  ];

  List<SavedSyncEntry> get pendingOps => List.unmodifiable(_queue);
  bool isSaved(String id) => _items.containsKey(id);

  Future<void> save(SavedItem item) async {
    _items[item.id] = item;
    notifyListeners();
    await _enqueue(SavedSyncEntry(SavedSyncOp.save, item.id));
  }

  Future<void> unsave(String id) async {
    _items.remove(id);
    notifyListeners();
    await _enqueue(SavedSyncEntry(SavedSyncOp.unsave, id));
  }

  Future<void> setStarred(String id, bool starred) async {
    final item = _items[id];
    if (item == null) return;
    _items[id] = item.copyWith(starred: starred);
    notifyListeners();
    await _enqueue(
      SavedSyncEntry(starred ? SavedSyncOp.star : SavedSyncOp.unstar, id),
    );
  }

  void setHearted(String id, bool hearted) {
    final item = _items[id];
    if (item == null) return;
    _items[id] = item.copyWith(hearted: hearted);
    notifyListeners();
  }

  Future<void> _enqueue(SavedSyncEntry entry) async {
    _queue.add(entry);
    await flush();
  }

  /// Flush queued ops in order; failures stay queued for the
  /// next reconnect. Returns how many ops were applied.
  Future<int> flush() async {
    if (!online) return 0;
    var applied = 0;
    while (_queue.isNotEmpty) {
      try {
        await transport.apply(_queue.first);
      } catch (_) {
        break;
      }
      _queue.removeAt(0);
      applied++;
    }
    if (applied > 0) notifyListeners();
    return applied;
  }

  /// Search + filter. [from]/[to] bound the message time
  /// (inclusive). [momentsOnly] restricts to highlights.
  List<SavedItem> query({
    String search = '',
    String? person,
    String? room,
    DateTime? from,
    DateTime? to,
    bool momentsOnly = false,
  }) {
    // MA70: normalized matching (Bangla NFC/NFD, ZWJ/ZWNJ,
    // Bengali digits, case); blank/zero-width-only is no filter.
    final q = normalizeForSearch(search);
    return [
      for (final item in saved)
        if ((!momentsOnly || item.isMoment) &&
            (person == null || item.sender == person) &&
            (room == null || item.room == room) &&
            (from == null || !item.time.isBefore(from)) &&
            (to == null || !item.time.isAfter(to)) &&
            (q.isEmpty ||
                searchContains(item.text, q) ||
                searchContains(item.senderName, q) ||
                searchContains(item.roomTitle, q)))
          item,
    ];
  }

  void seedDemo(DateTime now) {
    _items.clear();
    final demo = [
      SavedItem(
        id: 'demo-1',
        room: 'friday',
        roomTitle: 'Friday Adda',
        sender: 'fatima',
        senderName: 'Fatima',
        text: 'Chikli Lake at 5 PM, bring the guitar!',
        time: now.subtract(const Duration(hours: 2)),
        hearted: true,
      ),
      SavedItem(
        id: 'demo-2',
        room: 'rahim',
        roomTitle: 'Rahim',
        sender: 'rahim',
        senderName: 'Rahim',
        text: 'The train leaves at 7:40, platform 3.',
        time: now.subtract(const Duration(days: 1)),
        starred: true,
      ),
      SavedItem(
        id: 'demo-3',
        room: 'friday',
        roomTitle: 'Friday Adda',
        sender: 'karim',
        senderName: 'Karim',
        text: 'I booked the boat for Saturday morning.',
        time: now.subtract(const Duration(days: 3)),
      ),
    ];
    for (final item in demo) {
      _items[item.id] = item;
    }
    notifyListeners();
  }
}

// ----------------------------------------------------------------
// 7. Multi-device chat-control sync
// ----------------------------------------------------------------

/// One room's chat controls as synced across devices.
class ChatControlState {
  const ChatControlState({
    this.pinned = false,
    this.archived = false,
    this.muteUntil,
    this.readThrough = 0,
    this.rev = 0,
    this.updatedAt,
    this.deviceId = '',
  });

  final bool pinned;
  final bool archived;
  final DateTime? muteUntil;

  /// Private read progress (never a public receipt).
  final int readThrough;
  final int rev;
  final DateTime? updatedAt;
  final String deviceId;

  bool mutedAt(DateTime now) => muteUntil != null && muteUntil!.isAfter(now);

  ChatControlState copyWith({
    bool? pinned,
    bool? archived,
    DateTime? muteUntil,
    bool clearMute = false,
    int? readThrough,
    int? rev,
    DateTime? updatedAt,
    String? deviceId,
  }) => ChatControlState(
    pinned: pinned ?? this.pinned,
    archived: archived ?? this.archived,
    muteUntil: clearMute ? null : (muteUntil ?? this.muteUntil),
    readThrough: readThrough ?? this.readThrough,
    rev: rev ?? this.rev,
    updatedAt: updatedAt ?? this.updatedAt,
    deviceId: deviceId ?? this.deviceId,
  );
}

/// Conflict rule: higher [ChatControlState.rev] wins. Equal rev
/// is last-write-wins by updatedAt, tie-broken by deviceId so
/// every device converges on the same winner. Read progress is
/// monotonic: it never moves backwards on merge.
ChatControlState mergeChatControl(
  ChatControlState local,
  ChatControlState remote,
) {
  final ChatControlState winner;
  if (remote.rev != local.rev) {
    winner = remote.rev > local.rev ? remote : local;
  } else {
    final lt = local.updatedAt, rt = remote.updatedAt;
    if (lt == null && rt == null) {
      winner = remote.deviceId.compareTo(local.deviceId) > 0 ? remote : local;
    } else if (rt == null) {
      winner = local;
    } else if (lt == null) {
      winner = remote;
    } else if (rt.isAfter(lt)) {
      winner = remote;
    } else if (lt.isAfter(rt)) {
      winner = local;
    } else {
      winner = remote.deviceId.compareTo(local.deviceId) > 0 ? remote : local;
    }
  }
  final read = local.readThrough > remote.readThrough
      ? local.readThrough
      : remote.readThrough;
  return winner.copyWith(readThrough: read);
}

/// Applies local + other-device chat-control changes and
/// reconciles on reconnect. Local changes made offline queue
/// and merge against whatever arrived meanwhile.
class ChatControlSync extends ChangeNotifier {
  ChatControlSync({required this.deviceId, DateTime Function()? now})
    : _now = now ?? DateTime.now;

  final String deviceId;
  final DateTime Function() _now;
  final Map<String, ChatControlState> _rooms = {};
  final Set<String> _dirty = {};
  bool online = true;

  ChatControlState stateFor(String room) =>
      _rooms[room] ?? const ChatControlState();

  Set<String> get dirtyRooms => Set.unmodifiable(_dirty);

  /// Local change (this device). Bumps rev and stamps time.
  void applyLocal(
    String room, {
    bool? pinned,
    bool? archived,
    DateTime? muteUntil,
    bool clearMute = false,
    int? readThrough,
  }) {
    final current = stateFor(room);
    _rooms[room] = current.copyWith(
      pinned: pinned,
      archived: archived,
      muteUntil: muteUntil,
      clearMute: clearMute,
      readThrough: readThrough == null
          ? null
          : (readThrough > current.readThrough
                ? readThrough
                : current.readThrough),
      rev: current.rev + 1,
      updatedAt: _now(),
      deviceId: deviceId,
    );
    if (!online) _dirty.add(room);
    notifyListeners();
  }

  /// Change from another device / server. Reflected immediately,
  /// no restart. Returns true when it changed local state.
  bool applyRemote(String room, ChatControlState remote) {
    final merged = mergeChatControl(stateFor(room), remote);
    final changed = !identical(merged, _rooms[room]);
    _rooms[room] = merged;
    if (changed) notifyListeners();
    return changed;
  }

  /// Reconnect: merge the server's states against local (incl.
  /// offline-queued changes), clear the dirty set, and return
  /// the states to push back for rooms where local won.
  Map<String, ChatControlState> reconcile(
    Map<String, ChatControlState> server,
  ) {
    final pushBack = <String, ChatControlState>{};
    final rooms = {..._rooms.keys, ...server.keys};
    for (final room in rooms) {
      final local = stateFor(room);
      final remote = server[room];
      if (remote == null) {
        if (_dirty.contains(room)) pushBack[room] = local;
        continue;
      }
      final merged = mergeChatControl(local, remote);
      _rooms[room] = merged;
      if (merged.rev > remote.rev || merged.readThrough > remote.readThrough) {
        pushBack[room] = merged;
      }
    }
    _dirty.clear();
    online = true;
    notifyListeners();
    return pushBack;
  }
}

// ----------------------------------------------------------------
// 8. Swipe gestures with accessible alternatives
// ----------------------------------------------------------------

/// Gesture preferences. Swipes can be turned off entirely; every
/// swipe action also exists in the long-press menu and as a
/// semantics action, so nothing is gesture-only.
class GesturePrefs extends ChangeNotifier {
  bool swipeEnabled = true;

  void setSwipeEnabled(bool value) {
    swipeEnabled = value;
    notifyListeners();
  }
}

/// A chat row with swipe-left archive (+ undo via callback),
/// long-press menu and semantics actions. Swipe-right reply in
/// threads already exists (message bubble); this row covers the
/// inbox side.
class SwipeChatRow extends StatelessWidget {
  const SwipeChatRow({
    super.key,
    required this.title,
    required this.subtitle,
    required this.archived,
    required this.gesturesEnabled,
    required this.onArchiveToggle,
    this.onTap,
    this.onMuteToggle,
    this.muted = false,
  });

  final String title;
  final String subtitle;
  final bool archived;
  final bool muted;
  final bool gesturesEnabled;

  /// Called with the new archived value. The caller shows the
  /// undo snackbar; [onArchiveToggle] with the old value undoes.
  final ValueChanged<bool> onArchiveToggle;
  final VoidCallback? onTap;
  final VoidCallback? onMuteToggle;

  void _menu(BuildContext context) {
    showModalBottomSheet<void>(
      context: context,
      builder: (sheetContext) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: const Icon(Icons.archive_outlined),
              title: Text(archived ? 'Unarchive chat' : 'Archive chat'),
              onTap: () {
                Navigator.pop(sheetContext);
                onArchiveToggle(!archived);
              },
            ),
            if (onMuteToggle != null)
              ListTile(
                leading: const Icon(Icons.volume_off_outlined),
                title: Text(muted ? 'Unmute chat' : 'Mute chat'),
                onTap: () {
                  Navigator.pop(sheetContext);
                  onMuteToggle!();
                },
              ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final row = Semantics(
      container: true,
      label:
          '$title${archived ? ', archived' : ''}'
          '${muted ? ', muted' : ''}',
      customSemanticsActions: {
        CustomSemanticsAction(
          label: archived ? 'Unarchive chat' : 'Archive chat',
        ): () =>
            onArchiveToggle(!archived),
        if (onMuteToggle != null)
          CustomSemanticsAction(label: muted ? 'Unmute chat' : 'Mute chat'):
              onMuteToggle!,
      },
      child: ListTile(
        leading: CircleAvatar(child: Text(title.characters.first)),
        title: Text(title),
        subtitle: Text(subtitle),
        trailing: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (muted) const Icon(Icons.volume_off, size: 18),
            if (archived) const Icon(Icons.archive_outlined, size: 18),
          ],
        ),
        onTap: onTap,
        onLongPress: () => _menu(context),
      ),
    );
    if (!gesturesEnabled) return row;
    return Dismissible(
      key: ValueKey('swipe-$title-$archived'),
      direction: DismissDirection.endToStart,
      background: Container(
        alignment: Alignment.centerRight,
        padding: const EdgeInsets.only(right: 20),
        color: Theme.of(context).colorScheme.secondaryContainer,
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Icon(Icons.archive_outlined),
            const SizedBox(width: 6),
            Text(archived ? 'Unarchive' : 'Archive'),
          ],
        ),
      ),
      confirmDismiss: (_) async {
        onArchiveToggle(!archived);
        return false; // row stays; caller animates via state
      },
      child: row,
    );
  }
}

/// Shows the archive undo snackbar. Undo restores the previous
/// archived value through the same callback.
void showArchiveUndo(
  BuildContext context, {
  required String title,
  required bool archived,
  required ValueChanged<bool> onArchiveToggle,
}) {
  ScaffoldMessenger.of(context).showSnackBar(
    SnackBar(
      content: Text(archived ? '$title archived' : '$title moved to inbox'),
      action: SnackBarAction(
        label: 'Undo',
        onPressed: () => onArchiveToggle(!archived),
      ),
    ),
  );
}

// ----------------------------------------------------------------
// Screens
// ----------------------------------------------------------------

/// Privacy & chat settings: typing, presence, last-seen,
/// receipts, gestures, archive behaviour. Copy is exact about
/// what each toggle does and does not do.
class AdvancedPrivacyScreen extends StatefulWidget {
  const AdvancedPrivacyScreen({
    super.key,
    this.typingSender,
    this.receipts,
    this.prefs,
    this.gestures,
    this.presenceVisible = false,
    this.onPresenceChanged,
  });

  final TypingSender? typingSender;
  final ReceiptPrivacy? receipts;
  final AdvancedChatPrefs? prefs;
  final GesturePrefs? gestures;
  final bool presenceVisible;
  final ValueChanged<bool>? onPresenceChanged;

  @override
  State<AdvancedPrivacyScreen> createState() => _AdvancedPrivacyScreenState();
}

class _AdvancedPrivacyScreenState extends State<AdvancedPrivacyScreen> {
  late final TypingSender _typing =
      widget.typingSender ??
      TypingSender(onTyping: (_) async {}, onClear: (_) async {});
  late final ReceiptPrivacy _receipts = widget.receipts ?? ReceiptPrivacy();
  late final AdvancedChatPrefs _prefs = widget.prefs ?? AdvancedChatPrefs();
  late final GesturePrefs _gestures = widget.gestures ?? GesturePrefs();
  late bool _presence = widget.presenceVisible;
  // MA25: hidden by default — was everyone, contradicting the
  // screen's own promise.
  LastSeenAudience _audience = LastSeenAudience.nobody;

  @override
  void didUpdateWidget(AdvancedPrivacyScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    // MA89: follow the owner's value if it changes above us;
    // a stale toggle would misstate whether presence is shown.
    if (oldWidget.presenceVisible != widget.presenceVisible) {
      _presence = widget.presenceVisible;
    }
  }

  String _audienceLabel(BuildContext context, LastSeenAudience a) =>
      switch (a) {
        LastSeenAudience.everyone => chrome(context, 'Everyone', 'সবাই'),
        LastSeenAudience.contacts => chrome(
          context,
          'My contacts',
          'আমার পরিচিতরা',
        ),
        LastSeenAudience.nobody => chrome(context, 'Nobody', 'কেউ না'),
      };

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Text(chrome(context, 'Privacy & chat', 'গোপনীয়তা ও চ্যাট')),
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
        children: [
          Text(
            chrome(
              context,
              'Presence signals are hidden by default in this '
                  'preview. Server enforcement arrives with verified '
                  'accounts.',
              'এই প্রিভিউতে উপস্থিতির সংকেত ডিফল্টভাবে লুকানো। '
                  'যাচাইকৃত অ্যাকাউন্টের সঙ্গে সার্ভার প্রয়োগ আসবে।',
            ),
          ),
          const SizedBox(height: 8),
          SwitchListTile(
            title: Text(
              chrome(
                context,
                'Show my online status',
                'আমার অনলাইন অবস্থা দেখান',
              ),
            ),
            subtitle: Text(
              _presence
                  ? chrome(
                      context,
                      'On in preview — server enforcement pending.',
                      'প্রিভিউতে চালু — সার্ভার প্রয়োগ বাকি।',
                    )
                  : chrome(
                      context,
                      'Off — hidden in preview surfaces; server '
                          'enforcement pending.',
                      'বন্ধ — প্রিভিউতে লুকানো; সার্ভার প্রয়োগ বাকি।',
                    ),
            ),
            value: _presence,
            onChanged: (v) {
              setState(() => _presence = v);
              widget.onPresenceChanged?.call(v);
            },
          ),
          ListTile(
            title: Text(chrome(context, 'Last seen', 'শেষ দেখা')),
            subtitle: Text(_audienceLabel(context, _audience)),
            trailing: const Icon(Icons.chevron_right),
            onTap: () async {
              final picked = await showModalBottomSheet<LastSeenAudience>(
                context: context,
                // MA89: at large text the options overflowed the
                // sheet off-screen (first option unreachable);
                // scroll instead of clipping.
                isScrollControlled: true,
                builder: (sheetContext) => SafeArea(
                  child: ConstrainedBox(
                    // Cap the viewport so the scroll view can
                    // actually scroll at large text instead of
                    // growing past the screen.
                    constraints: BoxConstraints(
                      maxHeight: MediaQuery.sizeOf(sheetContext).height * 0.9,
                    ),
                    child: SingleChildScrollView(
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          for (final option in LastSeenAudience.values)
                            ListTile(
                              // MA89: selected semantics, not just a
                              // check icon TalkBack cannot see.
                              selected: option == _audience,
                              title: Text(_audienceLabel(sheetContext, option)),
                              trailing: option == _audience
                                  ? const Icon(Icons.check)
                                  : null,
                              onTap: () => Navigator.pop(sheetContext, option),
                            ),
                        ],
                      ),
                    ),
                  ),
                ),
              );
              if (picked != null) setState(() => _audience = picked);
            },
          ),
          // MA91: non-presence rows are Bangla chrome too;
          // English copy is byte-identical, honesty kept.
          SwitchListTile(
            title: Text(
              chrome(context, 'Send typing indicators', 'টাইপিং সংকেত পাঠান'),
            ),
            subtitle: Text(
              chrome(
                context,
                'Preview setting: off means this device does not '
                    'send "typing…". Server enforcement pending.',
                'প্রিভিউ সেটিং: বন্ধ থাকলে এই ডিভাইস “টাইপিং…” '
                    'পাঠায় না। সার্ভার প্রয়োগ বাকি।',
              ),
            ),
            value: _typing.sendTypingEnabled,
            onChanged: (v) async {
              await _typing.setEnabled(v);
              if (mounted) setState(() {});
            },
          ),
          const Divider(),
          SwitchListTile(
            title: Text(chrome(context, 'Read receipts', 'পড়ার রসিদ')),
            subtitle: Text(
              chrome(
                context,
                'Preview setting: when connected and on, others '
                    'may see "Read by you". Turning it back on must '
                    'never publish reads from while it was off; '
                    'server enforcement pending.',
                'প্রিভিউ সেটিং: সংযুক্ত ও চালু থাকলে অন্যরা '
                    '“আপনি পড়েছেন” দেখতে পারে। আবার চালু করলে '
                    'বন্ধ থাকার সময়ের পড়া কখনো প্রকাশ হবে না; '
                    'সার্ভার প্রয়োগ বাকি।',
              ),
            ),
            value: _receipts.publicReceipts,
            onChanged: (v) => setState(() => _receipts.setPublicReceipts(v)),
          ),
          SwitchListTile(
            title: Text(
              chrome(
                context,
                'Keep archived chats archived',
                'আর্কাইভ করা চ্যাট আর্কাইভেই রাখুন',
              ),
            ),
            subtitle: Text(
              chrome(
                context,
                'New messages will not move archived chats back '
                    'to your inbox. Mentions still notify.',
                'নতুন বার্তা আর্কাইভ করা চ্যাট ইনবক্সে ফিরিয়ে '
                    'আনবে না। উল্লেখ (মেনশন) তবু জানানো হবে।',
              ),
            ),
            value: _prefs.keepArchivedOnNewMessage,
            onChanged: (v) =>
                setState(() => _prefs.keepArchivedOnNewMessage = v),
          ),
          SwitchListTile(
            title: Text(chrome(context, 'Swipe gestures', 'সোয়াইপ অঙ্গভঙ্গি')),
            subtitle: Text(
              chrome(
                context,
                'Swipe a chat to archive it. Every swipe action '
                    'is also in the long-press menu.',
                'চ্যাট সোয়াইপ করে আর্কাইভ করুন। প্রতিটি সোয়াইপ '
                    'কাজ লং-প্রেস মেনুতেও আছে।',
              ),
            ),
            value: _gestures.swipeEnabled,
            onChanged: (v) => setState(() => _gestures.setSwipeEnabled(v)),
          ),
          const SizedBox(height: 12),
          Text(
            chrome(
              context,
              'Preview settings on this device. Presence, typing '
                  'and receipt enforcement need the connected backend; '
                  'hidden presence is respected in every preview '
                  'surface now.',
              'এই ডিভাইসে প্রিভিউ সেটিংস। উপস্থিতি, টাইপিং ও '
                  'রসিদ প্রয়োগে সংযুক্ত ব্যাকএন্ড লাগবে; লুকানো '
                  'উপস্থিতি এখন প্রতিটি প্রিভিউতে মানা হয়।',
            ),
          ),
        ],
      ),
    );
  }
}

/// Saved messages & Moments with search and filters.
class SavedMomentsScreen extends StatefulWidget {
  const SavedMomentsScreen({
    super.key,
    required this.controller,
    this.onJumpToOriginal,
    this.now,
  });

  final SavedMomentsController controller;

  /// Jump to the original message in its conversation.
  final ValueChanged<SavedItem>? onJumpToOriginal;
  final DateTime? now;

  @override
  State<SavedMomentsScreen> createState() => _SavedMomentsScreenState();
}

class _SavedMomentsScreenState extends State<SavedMomentsScreen> {
  final _query = TextEditingController();
  bool _momentsOnly = false;
  String? _person;
  String? _room;
  int? _days; // null = any time

  @override
  void dispose() {
    _query.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final now = widget.now ?? DateTime.now();
    return Scaffold(
      appBar: AppBar(
        // MA74: chrome around the empty state is Bangla too;
        // English copy is byte-identical.
        title: Text(chrome(context, 'Saved & Moments', 'সংরক্ষিত ও মুহূর্ত')),
        actions: [
          IconButton(
            tooltip: chrome(
              context,
              'Share / export (prototype)',
              'শেয়ার / রপ্তানি (প্রোটোটাইপ)',
            ),
            icon: const Icon(Icons.ios_share_outlined),
            onPressed: () => ScaffoldMessenger.of(context).showSnackBar(
              SnackBar(
                content: Text(
                  chrome(
                    context,
                    'Export is a prototype — nothing was shared.',
                    'রপ্তানি একটি প্রোটোটাইপ — কিছু শেয়ার হয়নি।',
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
      body: AnimatedBuilder(
        animation: widget.controller,
        builder: (context, _) {
          final items = widget.controller.query(
            search: _query.text,
            person: _person,
            room: _room,
            from: _days == null ? null : now.subtract(Duration(days: _days!)),
            momentsOnly: _momentsOnly,
          );
          final people = {
            for (final i in widget.controller.saved) i.sender: i.senderName,
          };
          final rooms = {
            for (final i in widget.controller.saved) i.room: i.roomTitle,
          };
          return ListView(
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
            children: [
              TextField(
                controller: _query,
                onChanged: (_) => setState(() {}),
                decoration: InputDecoration(
                  hintText: chrome(
                    context,
                    'Search saved messages',
                    'সংরক্ষিত বার্তা খুঁজুন',
                  ),
                  prefixIcon: const Icon(Icons.search),
                ),
              ),
              const SizedBox(height: 10),
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: [
                    ChoiceChip(
                      label: Text(chrome(context, 'Saved', 'সংরক্ষিত')),
                      selected: !_momentsOnly,
                      onSelected: (_) => setState(() => _momentsOnly = false),
                    ),
                    const SizedBox(width: 7),
                    ChoiceChip(
                      label: Text(chrome(context, 'Moments', 'মুহূর্ত')),
                      selected: _momentsOnly,
                      onSelected: (_) => setState(() => _momentsOnly = true),
                    ),
                    const SizedBox(width: 7),
                    for (final entry in people.entries) ...[
                      ChoiceChip(
                        label: Text(entry.value),
                        selected: _person == entry.key,
                        onSelected: (selected) => setState(
                          () => _person = selected ? entry.key : null,
                        ),
                      ),
                      const SizedBox(width: 7),
                    ],
                    for (final entry in rooms.entries) ...[
                      ChoiceChip(
                        label: Text(entry.value),
                        selected: _room == entry.key,
                        onSelected: (selected) =>
                            setState(() => _room = selected ? entry.key : null),
                      ),
                      const SizedBox(width: 7),
                    ],
                    ChoiceChip(
                      label: Text(chrome(context, 'Last 7 days', 'শেষ ৭ দিন')),
                      selected: _days == 7,
                      onSelected: (selected) =>
                          setState(() => _days = selected ? 7 : null),
                    ),
                  ],
                ),
              ),
              const SizedBox(height: 12),
              if (items.isEmpty)
                // MA74: honest empty action. "Clear filters"
                // only when a search/filter is actually active
                // (and it now clears the person filter too —
                // before, a person-filtered empty stayed empty).
                // Truly empty offers Go back instead of a no-op
                // clear; a search empty is titled "No results".
                Builder(
                  builder: (context) {
                    final bangla = context.appLanguage.usesBanglaChrome;
                    final searching = _query.text.trim().isNotEmpty;
                    final hasFilter =
                        searching ||
                        _person != null ||
                        _room != null ||
                        _days != null ||
                        _momentsOnly;
                    final copy = emptyStateCopy(
                      searching ? EmptyKind.search : EmptyKind.saved,
                      bangla: bangla,
                    );
                    return Padding(
                      padding: const EdgeInsets.symmetric(vertical: 32),
                      child: Column(
                        children: [
                          const ExcludeSemantics(
                            child: Icon(Icons.bookmarks_outlined, size: 40),
                          ),
                          const SizedBox(height: 10),
                          Semantics(
                            container: true,
                            header: true,
                            child: Text(
                              _momentsOnly && !searching
                                  ? chrome(
                                      context,
                                      'No Moments yet',
                                      'এখনো কোনো মুহূর্ত নেই',
                                    )
                                  : copy.title,
                              style: Theme.of(context).textTheme.titleMedium,
                              textAlign: TextAlign.center,
                            ),
                          ),
                          Text(copy.hint, textAlign: TextAlign.center),
                          const SizedBox(height: 12),
                          FilledButton(
                            onPressed: hasFilter
                                ? () => setState(() {
                                    _query.clear();
                                    _person = null;
                                    _room = null;
                                    _days = null;
                                    _momentsOnly = false;
                                  })
                                : () => Navigator.maybePop(context),
                            style: FilledButton.styleFrom(
                              minimumSize: const Size(48, 48),
                            ),
                            child: Text(
                              !hasFilter
                                  ? chrome(context, 'Go back', 'ফিরে যান')
                                  // Pure search clears the search;
                                  // anything else clears all filters.
                                  : searching &&
                                        _person == null &&
                                        _room == null &&
                                        _days == null &&
                                        !_momentsOnly
                                  ? copy.action!
                                  : emptyStateCopy(
                                      EmptyKind.saved,
                                      bangla: bangla,
                                    ).action!,
                            ),
                          ),
                        ],
                      ),
                    );
                  },
                ),
              for (final item in items)
                Card(
                  child: ListTile(
                    minTileHeight: 48,
                    // MA79: initial avatar is decorative; the
                    // sender is named in the subtitle.
                    leading: ExcludeSemantics(
                      child: CircleAvatar(
                        child: Text(item.senderName.characters.first),
                      ),
                    ),
                    title: Text(item.text),
                    subtitle: Text(
                      '${item.senderName} · ${item.roomTitle}'
                      '${item.isMoment ? ' · ${chrome(context, 'Moment', 'মুহূর্ত')}' : ''}',
                    ),
                    trailing: PopupMenuButton<String>(
                      constraints: const BoxConstraints(
                        minWidth: 48,
                        minHeight: 48,
                      ),
                      tooltip: chrome(
                        context,
                        'Saved message actions',
                        'সংরক্ষিত বার্তার কাজ',
                      ),
                      onSelected: (value) {
                        switch (value) {
                          case 'jump':
                            widget.onJumpToOriginal?.call(item);
                          case 'star':
                            widget.controller.setStarred(
                              item.id,
                              !item.starred,
                            );
                          case 'remove':
                            widget.controller.unsave(item.id);
                        }
                      },
                      itemBuilder: (_) => [
                        PopupMenuItem(
                          value: 'jump',
                          child: Text(
                            chrome(
                              context,
                              'Jump to original',
                              'মূল বার্তায় যান',
                            ),
                          ),
                        ),
                        PopupMenuItem(
                          value: 'star',
                          child: Text(
                            item.starred
                                ? chrome(context, 'Unstar', 'স্টার সরান')
                                : chrome(
                                    context,
                                    'Star as Moment',
                                    'মুহূর্ত হিসেবে স্টার দিন',
                                  ),
                          ),
                        ),
                        PopupMenuItem(
                          value: 'remove',
                          child: Text(
                            chrome(
                              context,
                              'Remove from saved',
                              'সংরক্ষিত থেকে সরান',
                            ),
                          ),
                        ),
                      ],
                    ),
                    onTap: () => widget.onJumpToOriginal?.call(item),
                  ),
                ),
              const SizedBox(height: 12),
              // MA79: this claimed saved sync queues and
              // applies on reconnect, but the transport is a
              // labelled fake (flags off) — saved items stay
              // on this phone and nothing is synced/shared.
              Text(
                chrome(
                  context,
                  'Saved & Moments stay on this phone in this '
                      'preview — nothing is synced, shared or '
                      'uploaded. Share/export is a prototype '
                      'until the backend supports it.',
                  'এই প্রিভিউতে সংরক্ষিত ও মুহূর্ত এই ফোনেই থাকে — '
                      'কিছু সিঙ্ক, শেয়ার বা আপলোড হয় না। ব্যাকএন্ড '
                      'সমর্থন না করা পর্যন্ত শেয়ার/রপ্তানি একটি '
                      'প্রোটোটাইপ।',
                ),
              ),
            ],
          );
        },
      ),
    );
  }
}

/// Demo/list surface for swipe archive + undo, used by the
/// screenshot and as the accessible pattern reference.
class SwipeArchiveDemo extends StatefulWidget {
  const SwipeArchiveDemo({super.key, this.gesturesEnabled = true});

  final bool gesturesEnabled;

  @override
  State<SwipeArchiveDemo> createState() => _SwipeArchiveDemoState();
}

class _SwipeArchiveDemoState extends State<SwipeArchiveDemo> {
  final Map<String, bool> _archived = {
    'Friday Adda': false,
    'Rahim': false,
    'Fatima': true,
  };
  final Map<String, bool> _muted = {'Rahim': true};

  void _toggle(String title, bool value) {
    setState(() => _archived[title] = value);
    showArchiveUndo(
      context,
      title: title,
      archived: value,
      onArchiveToggle: (undo) => setState(() => _archived[title] = undo),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Chats')),
      body: ListView(
        padding: const EdgeInsets.all(8),
        children: [
          const Padding(
            padding: EdgeInsets.fromLTRB(8, 4, 8, 10),
            child: Text(
              'Swipe left to archive, or long-press for the same '
              'actions. Undo always appears.',
            ),
          ),
          for (final entry in _archived.entries)
            SwipeChatRow(
              title: entry.key,
              subtitle: entry.value
                  ? 'Archived — swipe or long-press to restore'
                  : 'Tap to open · swipe left to archive',
              archived: entry.value,
              muted: _muted[entry.key] ?? false,
              gesturesEnabled: widget.gesturesEnabled,
              onArchiveToggle: (value) => _toggle(entry.key, value),
              onMuteToggle: () => setState(
                () => _muted[entry.key] = !(_muted[entry.key] ?? false),
              ),
            ),
        ],
      ),
    );
  }
}
