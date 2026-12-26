import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/material.dart';
import 'package:orbit_network_contract/client.dart';

import 'chrome_l10n.dart';
import 'core/l10n.dart';
import 'core/network.dart' show hasControlChars, parseStrictIso8601;
import 'core/performance.dart';
import 'm04/scheduled.dart';

String newUuid() {
  final rng = Random.secure();
  final bytes = List.generate(16, (_) => rng.nextInt(256));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  final hex = bytes.map((v) => v.toRadixString(16).padLeft(2, '0')).join();
  return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-'
      '${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}';
}

/// `26 Dec 2026, 4:05 PM`; with [bangla], Bengali month,
/// digits and পূর্বাহ্ণ/অপরাহ্ণ (MA52). English is unchanged.
String formatWhen(DateTime d, {bool bangla = false}) {
  const monthsBn = [
    'জানু',
    'ফেব্রু',
    'মার্চ',
    'এপ্রি',
    'মে',
    'জুন',
    'জুলা',
    'আগ',
    'সেপ্টে',
    'অক্টো',
    'নভে',
    'ডিসে',
  ];
  const months = [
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
  final local = d.toLocal();
  final hour = local.hour % 12 == 0 ? 12 : local.hour % 12;
  final minute = local.minute.toString().padLeft(2, '0');
  final ampm = local.hour < 12 ? 'AM' : 'PM';
  final label =
      '${local.day} ${months[local.month - 1]} ${local.year}, '
      '$hour:$minute $ampm';
  if (!bangla) return label;
  return bnClockLabel(
    '${local.day} ${monthsBn[local.month - 1]} ${local.year}, '
    '$hour:$minute $ampm',
  );
}

bool _wireIdOk(Object? v) =>
    v is String &&
    v.isNotEmpty &&
    v.length <= 128 &&
    v.trim() == v &&
    !hasControlChars(v);

/// MA98 chaos bounds for server-reported id lists. A room
/// snapshot is untrusted input: an unbounded/duplicated/
/// malformed typing or online list must not grow memory,
/// rebuild cost or the typing label without limit. Lists are
/// shape-filtered (fail closed: malformed ids drop, never
/// coerce), de-duplicated in first-seen order and capped.
const int maxTypingIds = 64;
const int maxOnlineIds = 512;

List<String> boundedWireIds(Iterable<String> ids, int cap) {
  final seen = <String>{};
  final out = <String>[];
  for (final id in ids) {
    if (out.length >= cap) break;
    if (!_wireIdOk(id) || !seen.add(id)) continue;
    out.add(id);
  }
  return out;
}

/// MA98: a display name is only usable in a typing label when
/// it is short and control-free; anything else falls back
/// instead of rendering unbounded server text.
String? _boundedDisplayName(String? name) {
  if (name == null) return null;
  final trimmed = name.trim();
  if (trimmed.isEmpty ||
      trimmed.runes.length > 64 ||
      hasControlChars(trimmed)) {
    return null;
  }
  return trimmed;
}

/// MA113: bounds for direct assignment to the scheduled
/// lists, mirroring the MA98 online/typing treatment and
/// the MA107 cap/dedupe/shape pattern. Previously
/// `scheduledJobs`/`scheduledIntents` were plain public
/// mutable fields: any caller (or a buggy/hostile
/// projection assigned wholesale) could install an
/// unbounded, duplicated or malformed list that the
/// scheduled screen then rendered and retry then walked.
/// Assignment now shape-filters (fail closed: malformed
/// entries drop, never coerce), de-duplicates by id in
/// first-seen order and caps; the getters expose an
/// unmodifiable list so `.add` cannot bypass the setter.
///
/// Job cap matches the refresh page bound (500); intent
/// cap matches [maxPendingScheduled], the bound
/// scheduleMessage enforces when queueing.
const int maxScheduledJobsListed = 500;
const int maxScheduledIntentsListed = maxPendingScheduled;

/// Scheduled text shape: non-blank, at most the 4000-rune
/// composer cap, no control characters other than the
/// whitespace a typed message legitimately contains.
bool _scheduledTextOk(String? text) {
  if (text == null || text.trim().isEmpty || text.length > 16384) {
    return false;
  }
  var runes = 0;
  for (final r in text.runes) {
    if (++runes > 4000) return false;
    if ((r < 0x20 && r != 0x09 && r != 0x0a && r != 0x0d) ||
        (r >= 0x7f && r <= 0x9f)) {
      return false;
    }
  }
  return true;
}

bool _scheduledJobOk(ScheduledJob job) =>
    _wireIdOk(job.id) &&
    _wireIdOk(job.room) &&
    job.sendAt.year >= 2000 &&
    job.sendAt.year <= 2100 &&
    // Server statuses match the fromJson shape; the one
    // local-preview status is exact-match only.
    (job.status == 'pending (local preview)' ||
        RegExp(r'^[a-z][a-z0-9_ -]{0,63}$').hasMatch(job.status)) &&
    (job.text == null || _scheduledTextOk(job.text));

bool _scheduledIntentOk(ScheduledIntent intent) =>
    _wireIdOk(intent.clientId) &&
    _wireIdOk(intent.room) &&
    _scheduledTextOk(intent.text) &&
    intent.sendAtUtc.year >= 2000 &&
    intent.sendAtUtc.year <= 2100 &&
    (intent.reply == null || _wireIdOk(intent.reply)) &&
    intent.attempts >= 0 &&
    intent.attempts <= 100000;

List<ScheduledJob> _boundedScheduledJobs(Iterable<ScheduledJob> jobs) {
  final seen = <String>{};
  final out = <ScheduledJob>[];
  for (final job in jobs) {
    if (out.length >= maxScheduledJobsListed) break;
    if (!_scheduledJobOk(job) || !seen.add(job.id)) continue;
    out.add(job);
  }
  return List.unmodifiable(out);
}

List<ScheduledIntent> _boundedScheduledIntents(
  Iterable<ScheduledIntent> intents,
) {
  final seen = <String>{};
  final out = <ScheduledIntent>[];
  for (final intent in intents) {
    if (out.length >= maxScheduledIntentsListed) break;
    if (!_scheduledIntentOk(intent) || !seen.add(intent.clientId)) continue;
    out.add(intent);
  }
  return List.unmodifiable(out);
}

/// One pending scheduled message. Server jobs never include the
/// envelope/text, so [text] is only set for local-preview jobs.
class ScheduledJob {
  final String id;
  final String room;
  final DateTime sendAt;
  final String status;
  final String? text;
  const ScheduledJob({
    required this.id,
    required this.room,
    required this.sendAt,
    required this.status,
    this.text,
  });

  /// MA68: strict parse. The previous `?.toString()` coercion
  /// resurrected corrupt jobs with map-shaped ids, sentinel
  /// statuses and epoch-0/overflow-normalized send times.
  /// Malformed entries throw; refresh keeps the last complete
  /// list instead of partially applying the corrupt page.
  factory ScheduledJob.fromJson(Json j) {
    final sendAtRaw = j['sendAt'];
    final sendAt = sendAtRaw is String ? parseStrictIso8601(sendAtRaw) : null;
    final status = j['status'] ?? 'pending';
    if (!_wireIdOk(j['id']) ||
        !_wireIdOk(j['room']) ||
        sendAt == null ||
        sendAt.year < 2000 ||
        sendAt.year > 2100 ||
        status is! String ||
        !RegExp(r'^[a-z][a-z0-9_ -]{0,63}$').hasMatch(status)) {
      throw const FormatException('malformed scheduled job');
    }
    return ScheduledJob(
      id: j['id'] as String,
      room: j['room'] as String,
      sendAt: sendAt,
      status: status,
    );
  }
  ScheduledJob copyWith({DateTime? sendAt}) => ScheduledJob(
    id: id,
    room: room,
    sendAt: sendAt ?? this.sendAt,
    status: status,
    text: text,
  );
}

/// Synced per-chat preference (B07 chat controls).
class ChatPref {
  final String room;
  final bool pinned;
  final bool archived;
  final DateTime? muteUntil;
  final bool readReceipts;
  final int version;
  const ChatPref({
    required this.room,
    this.pinned = false,
    this.archived = false,
    this.muteUntil,
    this.readReceipts = true,
    this.version = 0,
  });

  /// MA68: strict parse, same rationale as ScheduledJob.
  /// In particular an overflow muteUntil must not normalize
  /// into a far-future mute, and a wrong-typed version must
  /// not silently become 0 (breaking optimistic concurrency).
  factory ChatPref.fromJson(Json j) {
    for (final k in ['pinned', 'archived', 'readReceipts']) {
      if (j[k] != null && j[k] is! bool) {
        throw const FormatException('malformed chat pref');
      }
    }
    final muteRaw = j['muteUntil'];
    final muteUntil = muteRaw == null
        ? null
        : muteRaw is String
        ? parseStrictIso8601(muteRaw)
        : null;
    final version = j['version'] ?? 0;
    if (!_wireIdOk(j['room']) ||
        (muteRaw != null && muteUntil == null) ||
        (muteUntil != null &&
            (muteUntil.year < 2000 || muteUntil.year > 2100)) ||
        version is! int ||
        version < 0) {
      throw const FormatException('malformed chat pref');
    }
    return ChatPref(
      room: j['room'] as String,
      pinned: j['pinned'] == true,
      archived: j['archived'] == true,
      muteUntil: muteUntil,
      readReceipts: j['readReceipts'] != false,
      version: version,
    );
  }
  bool get muted => muteUntil != null && muteUntil!.isAfter(DateTime.now());
}

/// Call signalling view (B03/B04). States: inviting / ringing /
/// accepted / ended. No media, SDP or credentials are involved.
class CallView {
  final String id;
  final String caller;
  final String callee;
  final bool video;
  final String state;
  final String? endReason;
  const CallView({
    required this.id,
    required this.caller,
    required this.callee,
    required this.video,
    required this.state,
    this.endReason,
  });

  factory CallView.fromJson(Json j) => CallView(
    id: j['id']?.toString() ?? '',
    caller: j['caller']?.toString() ?? '',
    callee: j['callee']?.toString() ?? '',
    video: j['video'] == true,
    state: j['state']?.toString() ?? 'ended',
    endReason: j['endReason']?.toString(),
  );

  bool get ended => state == 'ended';
}

/// UI-facing wrapper around the typed [NetworkClient] B01–B06 surface.
///
/// Two modes:
/// * Server mode ([client] != null): every action goes through the
///   typed client methods. Feature-flagged-off ops surface as
///   [NetworkFailure] `unavailable` and are shown honestly via
///   [error]; they never crash the UI or clear user text.
/// * Local preview ([client] == null): the main app has no network
///   session, so state is in-memory only and must be labelled
///   "local preview" wherever it is shown. Online/typing state is
///   never invented in local mode; it only appears when injected
///   (tests/screenshots) or reported by a real server.
///
/// Presence is hidden by default: [presenceVisible] starts false and
/// no `presence_set` call is made until the user opts in.
///
/// MA92 fail-closed freshness: `room_state.online` carries no
/// per-peer timestamp, so the client stamps each snapshot on
/// receipt and only trusts it for [onlineFreshnessWindow]. An
/// online list with a missing, stale, or future receipt stamp
/// never reads Online — [onlinePresenceLabel] says unknown
/// (EN/BN) instead — even if polling stops, hangs, or the list
/// was assigned directly without a snapshot.
class NetworkUiController extends ChangeNotifier {
  /// MA92: how long a received `room_state.online` snapshot may
  /// support an Online claim. Room state polls every 4s
  /// ([roomStatePollInterval]) and the server presence TTL is
  /// 45s, so 15s tolerates about three missed polls while
  /// bounding how long a dead connection can keep a peer
  /// looking online. Inclusive: age == window is still fresh.
  static const onlineFreshnessWindow = Duration(seconds: 15);
  NetworkClient? client;
  String? room;
  String? me;
  Map<String, String> names;

  /// Fallback label for a typing peer whose id has no known name
  /// (Network Lab knows its synthetic peer as "Nila").
  String? peerLabel;
  String? peerId;
  CallView? incoming;
  VoidCallback? onSessionEnded;
  bool _refreshing = false;

  final Duration pollInterval;
  final Duration heartbeatInterval;
  final Duration typingThrottle;
  final DateTime Function() clock;

  NetworkUiController({
    this.client,
    this.room,
    this.me,
    Map<String, String> names = const {},
    this.peerLabel,
    this.pollInterval = roomStatePollInterval,
    this.heartbeatInterval = const Duration(seconds: 20),
    this.typingThrottle = const Duration(seconds: 3),
    DateTime Function()? clock,
  }) : names = Map.of(names),
       clock = clock ?? DateTime.now;

  bool get isLocal => client == null;

  /// MA52: Bangla chrome for controller-owned copy (typing
  /// label, error banner text). Set via [configure] from the
  /// owning screen's build; defaults to English so the
  /// standalone Network Lab and existing tests are unchanged.
  bool banglaChrome = false;

  List<String> _online = const [];

  /// MA92: when the current [online] snapshot was received
  /// (client clock), or null when it has no freshness bound.
  DateTime? _onlineReceivedAt;
  Timer? _onlineExpiryTimer;

  /// Ids the last `room_state` snapshot reported online. Raw
  /// membership is not an Online claim — use [isOnline] /
  /// [onlinePresenceLabel], which enforce the receipt bound.
  /// Assigning directly drops any receipt stamp, so an
  /// unbounded list can never read Online.
  List<String> get online => _online;
  set online(List<String> ids) {
    // MA98: cap/dedupe/shape-filter even direct assignment.
    _online = boundedWireIds(ids, maxOnlineIds);
    _onlineReceivedAt = null;
    _onlineExpiryTimer?.cancel();
    _onlineExpiryTimer = null;
  }

  /// Receipt stamp of the current online snapshot, if bounded.
  DateTime? get onlineReceivedAt => _onlineReceivedAt;

  /// MA92: whether the online snapshot's receipt stamp lies in
  /// `[now - onlineFreshnessWindow, now]`. Missing, stale, and
  /// future stamps (e.g. the device clock moved backwards) all
  /// fail closed.
  bool get hasFreshOnlineSnapshot {
    final at = _onlineReceivedAt;
    if (at == null) return false;
    final age = clock().difference(at);
    return !age.isNegative && age <= onlineFreshnessWindow;
  }

  List<String> _typingIds = const [];

  /// MA98: server-reported typists, bounded by [maxTypingIds]
  /// on every assignment (poll, injection or direct), so a
  /// hostile/buggy snapshot cannot inflate the label or state.
  List<String> get typingIds => _typingIds;
  set typingIds(List<String> ids) =>
      _typingIds = boundedWireIds(ids, maxTypingIds);
  bool presenceVisible = false;

  // MA61/MA77: only the failure *code* is retained, never a
  // finished display string, so banners (including legacy
  // `ui.error!` readers in thread/lab) re-render in the current
  // chrome language after a switch. A plain non-null assignment
  // to [error] is treated as an unknown failure: the raw string
  // (which may be server text) is discarded, never echoed.
  String? _errorCode;

  /// Display copy rendered now, in the current chrome language.
  String? get error => _errorCode == null
      ? null
      : messageForCode(_errorCode!, bangla: banglaChrome);
  set error(String? value) => _errorCode = value == null ? null : 'unknown';

  String? get errorCode => _errorCode;

  /// Error copy for [bangla] at display time. Unknown codes
  /// render generic copy; raw code/server text is never shown.
  String? displayError({bool bangla = false}) =>
      _errorCode == null ? null : messageForCode(_errorCode!, bangla: bangla);

  Timer? _poll;
  Timer? _heartbeat;
  bool _pollError = false;

  /// MA53: drop every account-scoped field and stop timers.
  /// Used on purge/logout so scheduled text, chat prefs,
  /// presence and typing never carry to the next account.
  void clearSessionState() {
    // MA56: any scheduled/pref refresh still in flight for the
    // old session must not resurrect its data after the purge.
    _scheduledRefreshGen++;
    _scheduledGen++;
    _prefsRefreshGen++;
    stopPolling();
    _heartbeat?.cancel();
    _heartbeat = null;
    client = null;
    room = null;
    me = null;
    names = {};
    peerId = null;
    incoming = null;
    online = const [];
    typingIds = const [];
    presenceVisible = false;
    error = null;
    _pollError = false;
    _typingActive = false;
    _lastTypingSent = null;
    scheduledJobs = [];
    scheduledIntents = [];
    chatPrefsByRoom = {};
  }

  DateTime? _lastTypingSent;
  bool _typingActive = false;
  bool _disposed = false;

  /// MA92: Online only from a snapshot received within
  /// [onlineFreshnessWindow]; unbounded membership is unknown,
  /// never Online.
  bool isOnline(String? id) =>
      id != null && hasFreshOnlineSnapshot && _online.contains(id);

  /// MA92 presence label for [id]: Online/অনলাইন from a fresh
  /// snapshot, unknown (EN/BN) when the snapshot lists [id] but
  /// its receipt stamp is missing/stale/future, and null when
  /// [id] is not listed (hidden/offline stays unclaimed here;
  /// callers keep their existing fallback copy).
  String? onlinePresenceLabel(String? id, {bool bangla = false}) {
    if (id == null || !_online.contains(id)) return null;
    if (hasFreshOnlineSnapshot) {
      return chromeFor(bangla, 'Online', 'অনলাইন');
    }
    return chromeFor(bangla, 'Online status unknown', 'অনলাইন অবস্থা অজানা');
  }

  /// Install a received online snapshot with its receipt stamp
  /// and schedule a rebuild at the freshness boundary, so a
  /// peer stops reading Online on time even if polling has
  /// stopped or hung (MA89's expiry-rebuild pattern).
  void _setOnlineSnapshot(List<String> ids, DateTime receivedAt) {
    _online = boundedWireIds(ids, maxOnlineIds);
    _onlineReceivedAt = receivedAt;
    _onlineExpiryTimer?.cancel();
    _onlineExpiryTimer = null;
    if (_online.isEmpty) return;
    final age = clock().difference(receivedAt);
    if (age.isNegative || age > onlineFreshnessWindow) return;
    _onlineExpiryTimer = Timer(
      onlineFreshnessWindow - age + const Duration(milliseconds: 1),
      () {
        _onlineExpiryTimer = null;
        _notify();
      },
    );
  }

  List<String> get typingPeers =>
      // MA53: a duplicated id is one typist, not two people.
      typingIds.where((id) => id != me).toSet().toList(growable: false);

  String? get typingLabel {
    final peers = typingPeers;
    if (peers.isEmpty) return null;
    if (peers.length == 1) {
      final name =
          _boundedDisplayName(names[peers.single]) ??
          _boundedDisplayName(peerLabel) ??
          chromeFor(banglaChrome, 'Someone', 'কেউ একজন');
      return chromeFor(banglaChrome, '$name is typing…', '$name লিখছেন…');
    }
    return chromeFor(
      banglaChrome,
      '${peers.length} people are typing…',
      '${bnDigits('${peers.length}')} জন লিখছেন…',
    );
  }

  /// Point the controller at a room/account without notifying
  /// (called from build/init paths). Does not clear injected state.
  void configure({
    String? room,
    String? me,
    Map<String, String>? names,
    bool? bangla,
  }) {
    if (room != null) this.room = room;
    if (me != null) this.me = me;
    if (names != null) this.names = Map.of(names);
    if (bangla != null) banglaChrome = bangla;
  }

  /// Test/screenshot injection of server-reported room state.
  /// MA92: stamped as received at [receivedAt] (default: now),
  /// so injected state is bounded exactly like a real poll;
  /// pass a stale/future [receivedAt] to pin the unknown path.
  void debugSetRoomState({
    List<String> online = const [],
    List<String> typing = const [],
    DateTime? receivedAt,
  }) {
    _setOnlineSnapshot(online, receivedAt ?? clock());
    typingIds = List.of(typing);
    _notify();
  }

  void clearError() {
    if (error == null) return;
    error = null;
    _notify();
  }

  static String messageForCode(String code, {bool bangla = false}) =>
      errorCodeMessage(code, bangla: bangla);

  void _setError(Object e, {bool notify = true}) {
    _pollError = false;
    // MA77: non-coded failures are 'unknown' (generic copy at
    // display time); the exception text is never retained.
    _errorCode = e is NetworkFailure ? e.code : 'unknown';
    if (notify) _notify();
  }

  /// MA61/MA77: coded error retained for display-time rendering.
  void _setErrorCode(String code) => _errorCode = code;

  static String _scheduleTimeCode(ScheduleTimeError e) => switch (e) {
    ScheduleTimeError.past => 'schedule_past',
    ScheduleTimeError.tooSoon => 'schedule_too_soon',
    ScheduleTimeError.tooFar => 'schedule_too_far',
  };

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  /// Discover the Network Lab room/account the same way LabChat does
  /// (generic `scope`/`rooms` calls), then start polling room state.
  /// Failures are recorded in [error] instead of thrown, so the lab
  /// keeps working even if presence ops are flagged off.
  Future<void> discoverLab() async {
    final c = client;
    if (c == null) return;
    try {
      if (room == null || me == null) {
        final scope = await c.call('scope') as Json;
        final rooms = await c.call('rooms') as List;
        if (rooms.length != 1) {
          throw const NetworkFailure('unavailable');
        }
        me = scope['accountId'] as String?;
        final roomJson = rooms.single as Json;
        room = roomJson['room'] as String?;
        final members = roomJson['members'];
        if (roomJson['kind'] == 'direct' &&
            members is List &&
            members.length == 2 &&
            members.contains(me)) {
          peerId = members
              .whereType<String>()
              .where((id) => id != me)
              .firstOrNull;
        }
      }
    } catch (e) {
      _setError(e);
      return;
    }
    await refreshRoomState();
    if (!_disposed && client != null) startPolling();
  }

  static bool _sameIds(List<String> a, List<String> b) {
    if (a.length != b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (a[i] != b[i]) return false;
    }
    return true;
  }

  static bool _sameCall(CallView? a, CallView? b) =>
      a?.id == b?.id &&
      a?.state == b?.state &&
      a?.endReason == b?.endReason &&
      a?.caller == b?.caller &&
      a?.callee == b?.callee &&
      a?.video == b?.video;

  Future<void> refreshRoomState() async {
    final c = client, r = room;
    if (c == null || r == null || _refreshing || _disposed) return;
    // MA53: snapshot the session identity; a room/account/
    // client switch mid-poll discards the result instead of
    // applying the old room's presence/typing/incoming (or
    // ending the new session on the old one's sign_in).
    final meSnapshot = me;
    final peerSnapshot = peerId;
    bool stale() => _disposed || client != c || room != r || me != meSnapshot;
    _refreshing = true;
    // MA52: an unchanged poll must not rebuild listeners
    // (the thread setStates on every notify). Snapshot the
    // observable state and notify only on a real change;
    // the in-flight guard above already bounds overlap.
    final beforeOnline = online;
    // MA92: a same-list poll that restores freshness (unknown
    // -> Online) is a real change and must rebuild.
    final beforeOnlineFresh = hasFreshOnlineSnapshot;
    final beforeTyping = typingIds;
    final beforeIncoming = incoming;
    final beforeErrorCode = _errorCode;
    try {
      var pollFailed = false;
      try {
        final state = await c.roomState(r);
        if (stale()) return;
        // MA92: bound the snapshot at receipt; the server
        // sends no per-peer presence timestamp to trust.
        _setOnlineSnapshot(state.online, clock());
        typingIds = List.of(state.typing);
      } catch (e) {
        if (stale()) return;
        // Setter drops the receipt stamp with the list.
        online = const [];
        typingIds = const [];
        if (e is NetworkFailure && e.code == 'sign_in') rethrow;
        pollFailed = true;
        _setError(e, notify: false);
        _pollError = true;
      }
      if (stale()) return;
      if (peerSnapshot != null) {
        final data = await c.incomingCall();
        if (stale()) return;
        final call = data == null ? null : CallView.fromJson(data);
        incoming = call?.caller == peerSnapshot && call?.callee == meSnapshot
            ? call
            : null;
      }
      if (!pollFailed && _pollError) {
        // A successful poll clears only the poll's own error.
        _pollError = false;
        error = null;
      }
      if (!_sameIds(beforeOnline, online) ||
          beforeOnlineFresh != hasFreshOnlineSnapshot ||
          !_sameIds(beforeTyping, typingIds) ||
          !_sameCall(beforeIncoming, incoming) ||
          beforeErrorCode != _errorCode) {
        _notify();
      }
    } catch (e) {
      if (stale()) return;
      incoming = null;
      if (e is NetworkFailure && e.code == 'sign_in' && !_disposed) {
        stopPolling();
        _heartbeat?.cancel();
        client = null;
        onSessionEnded?.call();
      }
      _setError(e);
    } finally {
      _refreshing = false;
    }
  }

  void startPolling() {
    if (client == null || _poll != null) return;
    _poll = Timer.periodic(pollInterval, (_) => refreshRoomState());
  }

  void stopPolling() {
    _poll?.cancel();
    _poll = null;
  }

  /// Opt-in presence. Turning on sends `presence_set` immediately and
  /// heartbeats while visible (server presence TTL is 45s); turning
  /// off sends `presence_set(visible: false)` so hidden users never
  /// appear online. Local mode only flips the flag (labelled local).
  Future<bool> setPresenceVisible(bool visible) async {
    if (visible == presenceVisible && visible) return true;
    final c = client;
    if (c == null) {
      presenceVisible = visible;
      _notify();
      return true;
    }
    // MA115: hiding stops the heartbeat and flips the flag
    // BEFORE the await. Previously a heartbeat tick landing
    // during `setPresence(visible: false)` still saw
    // presenceVisible == true and could send
    // `visible: true` after the hide, resurrecting presence
    // (and flaking the heartbeat test under load). On
    // failure the visible state + heartbeat are restored,
    // so a failed hide never claims hidden.
    final wasVisible = presenceVisible;
    if (!visible) {
      presenceVisible = false;
      _heartbeat?.cancel();
      _heartbeat = null;
    }
    try {
      await c.setPresence(visible: visible);
    } catch (e) {
      if (!visible && wasVisible && client == c && !_disposed) {
        presenceVisible = true;
        _startHeartbeat(c);
      }
      _setError(e);
      return false;
    }
    presenceVisible = visible;
    error = null;
    _heartbeat?.cancel();
    _heartbeat = null;
    if (visible) _startHeartbeat(c);
    _notify();
    return true;
  }

  void _startHeartbeat(NetworkClient c) {
    _heartbeat?.cancel();
    _heartbeat = Timer.periodic(heartbeatInterval, (_) async {
      // MA53: never heartbeat presence for a superseded
      // client/account or after opting out.
      if (_disposed || client != c || !presenceVisible) return;
      try {
        await c.setPresence(visible: true);
      } catch (e) {
        if (client == c) _setError(e);
      }
    });
  }

  /// Composer hook: throttled `typing_set` while text is non-empty
  /// (server typing TTL is 6s), `typing_clear` when emptied.
  void onComposerChanged(String text) {
    final c = client, r = room;
    if (c == null || r == null) return;
    if (text.trim().isEmpty) {
      unawaited(clearTypingNow());
      return;
    }
    final now = clock();
    if (_typingActive &&
        _lastTypingSent != null &&
        now.difference(_lastTypingSent!) < typingThrottle) {
      return;
    }
    _typingActive = true;
    _lastTypingSent = now;
    unawaited(() async {
      try {
        await c.setTyping(r);
      } catch (e) {
        _typingActive = false;
        _setError(e);
      }
    }());
  }

  Future<void> clearTypingNow() async {
    final c = client, r = room;
    if (c == null || r == null || !_typingActive) return;
    _typingActive = false;
    _lastTypingSent = null;
    try {
      await c.clearTyping(r);
    } catch (e) {
      _setError(e);
    }
  }

  // ---- B06 scheduled messages (experimental) ----

  List<ScheduledJob> _scheduledJobs = const [];

  /// MA113: bounded on every assignment (see
  /// [_boundedScheduledJobs]); unmodifiable to readers.
  List<ScheduledJob> get scheduledJobs => _scheduledJobs;
  set scheduledJobs(List<ScheduledJob> jobs) =>
      _scheduledJobs = _boundedScheduledJobs(jobs);

  /// Schedule [text] for [sendAt]. The envelope is base64Url-encoded
  /// UTF-8 — base64 encoding, not encryption. Returns false (and
  /// sets [error]) on failure so callers keep the composer text.
  Future<bool> scheduleMessage({
    required String room,
    required String text,
    required DateTime sendAt,
    String? reply,
  }) async {
    if (text.trim().isEmpty || text.runes.length > 4000) {
      _setErrorCode('scheduled_length');
      _notify();
      return false;
    }
    final timeError = validateScheduleTime(sendAt, clock());
    if (timeError != null) {
      _setErrorCode(_scheduleTimeCode(timeError));
      _notify();
      return false;
    }
    if (scheduledJobs.length + scheduledIntents.length >= maxPendingScheduled) {
      _setErrorCode('scheduled_limit:$maxPendingScheduled');
      _notify();
      return false;
    }
    final c = client;
    if (c == null) {
      scheduledJobs = [
        ...scheduledJobs,
        ScheduledJob(
          id: 'local-${newUuid()}',
          room: room,
          sendAt: sendAt,
          status: 'pending (local preview)',
          text: text,
        ),
      ]..sort((a, b) => a.sendAt.compareTo(b.sendAt));
      error = null;
      _notify();
      return true;
    }
    final intent = ScheduledIntent(
      clientId: newUuid(),
      room: room,
      text: text,
      sendAtUtc: sendAt.toUtc(),
      reply: reply,
    );
    // MA86: a submit resolving after purge/account switch must
    // not queue its intent into (or report success to) the new
    // session — clearSessionState bumps _scheduledGen.
    final gen = _scheduledGen;
    final meSnapshot = me;
    bool stale() =>
        _disposed || gen != _scheduledGen || client != c || me != meSnapshot;
    try {
      await _submitIntent(c, intent);
      if (stale()) return false;
      error = null;
      await refreshScheduled();
      return !stale();
    } catch (e) {
      if (stale()) return false;
      if (e is NetworkFailure &&
          (e.code == 'unavailable' || e.code == 'unsupported_operation')) {
        // Feature gated off: queueing would never succeed.
        _setError(e);
        return false;
      }
      // Offline: queue the intent on this phone
      // only. It is NOT scheduled on the server and will not
      // send while offline; retry reuses the same clientId.
      scheduledIntents = [...scheduledIntents, intent]
        ..sort((a, b) => a.sendAtUtc.compareTo(b.sendAtUtc));
      _setErrorCode('schedule_queued_offline');
      _notify();
      return false;
    }
  }

  Future<void> _submitIntent(NetworkClient c, ScheduledIntent intent) async {
    intent.attempts++;
    final envelope = base64Url
        .encode(utf8.encode(intent.text))
        .replaceAll('=', '');
    await c.schedule(
      intent.room,
      intent.clientId,
      envelope,
      intent.sendAtUtc,
      reply: intent.reply,
    );
  }

  /// Offline-queued schedule intents (this phone only).
  /// MA113: bounded on every assignment (see
  /// [_boundedScheduledIntents]); unmodifiable to readers.
  List<ScheduledIntent> _scheduledIntents = const [];
  List<ScheduledIntent> get scheduledIntents => _scheduledIntents;
  set scheduledIntents(List<ScheduledIntent> intents) =>
      _scheduledIntents = _boundedScheduledIntents(intents);

  /// Retry queued intents after reconnect. Stale intents
  /// (time passed while offline) are dropped with an honest
  /// error instead of firing late silently.
  bool _retryingIntents = false;

  Future<void> retryScheduledIntents() async {
    final c = client;
    if (c == null || scheduledIntents.isEmpty || _retryingIntents) return;
    _retryingIntents = true;
    // MA86: generation guard — a retry resolving after
    // purge/account switch must not resurrect the old
    // account's intents (the old code assigned `remaining`
    // unconditionally over clearSessionState's empty list).
    final gen = _scheduledGen;
    final meSnapshot = me;
    bool stale() =>
        _disposed || gen != _scheduledGen || client != c || me != meSnapshot;
    try {
      final snapshot = List.of(scheduledIntents);
      final remaining = <ScheduledIntent>[];
      var droppedStale = false;
      for (final intent in snapshot) {
        if (stale()) return;
        // Cancelled/rescheduled while an earlier intent was in
        // flight: the current list is the truth, skip it.
        if (!scheduledIntents.any((i) => i.clientId == intent.clientId)) {
          continue;
        }
        if (intent.isStale(clock())) {
          droppedStale = true;
          continue;
        }
        try {
          await _submitIntent(c, intent);
        } catch (_) {
          remaining.add(intent);
        }
      }
      if (stale()) return;
      // Keep failures still present plus anything queued while
      // the retry ran; never drop a newer intent.
      final snapshotIds = snapshot.map((i) => i.clientId).toSet();
      scheduledIntents = [
        ...remaining.where(
          (i) => scheduledIntents.any((j) => j.clientId == i.clientId),
        ),
        ...scheduledIntents.where((i) => !snapshotIds.contains(i.clientId)),
      ]..sort((a, b) => a.sendAtUtc.compareTo(b.sendAtUtc));
      await refreshScheduled();
      if (stale()) return;
      // MA77: apply after refresh so a refresh failure does not
      // clobber the primary outcome (stale intent not sent).
      if (droppedStale) {
        _setErrorCode('schedule_stale_dropped');
      }
      _notify();
    } finally {
      _retryingIntents = false;
    }
  }

  /// Cancel an offline-queued intent. It only ever existed on
  /// this phone, so removing it is the whole operation; an
  /// unknown id is reported, never a silent success (MA86).
  bool cancelScheduledIntent(String clientId) {
    if (!scheduledIntents.any((i) => i.clientId == clientId)) {
      _setErrorCode('schedule_not_found');
      _notify();
      return false;
    }
    scheduledIntents = scheduledIntents
        .where((i) => i.clientId != clientId)
        .toList();
    error = null;
    _notify();
    return true;
  }

  /// Reschedule an offline-queued intent, keeping its clientId
  /// so a later retry still dedupes on the server.
  bool rescheduleScheduledIntent(String clientId, DateTime sendAt) {
    final timeError = validateScheduleTime(sendAt, clock());
    if (timeError != null) {
      _setErrorCode(_scheduleTimeCode(timeError));
      _notify();
      return false;
    }
    final index = scheduledIntents.indexWhere((i) => i.clientId == clientId);
    if (index < 0) {
      _setErrorCode('schedule_not_found');
      _notify();
      return false;
    }
    final old = scheduledIntents[index];
    scheduledIntents = [
      ...scheduledIntents.take(index),
      ScheduledIntent(
        clientId: old.clientId,
        room: old.room,
        text: old.text,
        sendAtUtc: sendAt.toUtc(),
        reply: old.reply,
        attempts: old.attempts,
      ),
      ...scheduledIntents.skip(index + 1),
    ]..sort((a, b) => a.sendAtUtc.compareTo(b.sendAtUtc));
    error = null;
    _notify();
    return true;
  }

  /// Edit a scheduled message. Local-preview jobs edit in
  /// place; server jobs do not return their text, so editing
  /// means cancel + schedule again with re-entered text —
  /// never a silent fake edit.
  Future<bool> editScheduledJob(
    String id, {
    String? text,
    DateTime? sendAt,
  }) async {
    final c = client;
    if (c != null) {
      _setErrorCode('schedule_server_no_edit');
      _notify();
      return false;
    }
    if (text != null && (text.trim().isEmpty || text.runes.length > 4000)) {
      _setErrorCode('scheduled_length');
      _notify();
      return false;
    }
    if (sendAt != null) {
      final timeError = validateScheduleTime(sendAt, clock());
      if (timeError != null) {
        _setErrorCode(_scheduleTimeCode(timeError));
        _notify();
        return false;
      }
    }
    if (!scheduledJobs.any((j) => j.id == id)) {
      _setErrorCode('schedule_not_found');
      _notify();
      return false;
    }
    scheduledJobs = [
      for (final j in scheduledJobs)
        j.id == id
            ? ScheduledJob(
                id: j.id,
                room: j.room,
                sendAt: sendAt ?? j.sendAt,
                status: j.status,
                text: text ?? j.text,
              )
            : j,
    ]..sort((a, b) => a.sendAt.compareTo(b.sendAt));
    error = null;
    _notify();
    return true;
  }

  // MA56: refresh generation guards. A refresh that resolves
  // after a newer refresh started, or after the client/account
  // switched (incl. clearSessionState), is discarded instead
  // of overwriting fresher state or resurrecting the previous
  // account's jobs/prefs; its error is likewise not shown.
  int _scheduledRefreshGen = 0;
  int _prefsRefreshGen = 0;

  /// MA86: bumped by clearSessionState so scheduled
  /// submit/cancel/reschedule/retry work in flight for the old
  /// session cannot write into the new one.
  int _scheduledGen = 0;

  Future<void> refreshScheduled() async {
    final c = client;
    if (c == null) return;
    // MA86: retryScheduledIntents previously had no caller in
    // lib/, so an offline-queued intent never reached the
    // server after reconnect. A refresh (opening the list,
    // after schedule/cancel/reschedule) retries first; the
    // retry refreshes the list itself, so return after it.
    if (scheduledIntents.isNotEmpty && !_retryingIntents) {
      await retryScheduledIntents();
      return;
    }
    final gen = ++_scheduledRefreshGen;
    final meSnapshot = me;
    bool stale() =>
        _disposed ||
        gen != _scheduledRefreshGen ||
        client != c ||
        me != meSnapshot;
    try {
      final jobs = await c.scheduled();
      if (stale()) return;
      // MA68: bounded, duplicate-free page or the last
      // complete list stands (error surfaced, no partial).
      if (jobs.length > 500) {
        throw const FormatException('oversized scheduled list');
      }
      final parsed = [for (final j in jobs) ScheduledJob.fromJson(j)];
      if (parsed.map((j) => j.id).toSet().length != parsed.length) {
        throw const FormatException('duplicate scheduled job');
      }
      scheduledJobs = parsed..sort((a, b) => a.sendAt.compareTo(b.sendAt));
      _notify();
    } catch (e) {
      if (stale()) return;
      _setError(e);
    }
  }

  Future<bool> cancelScheduledJob(String id) async {
    final c = client;
    if (c == null) {
      // MA86: unknown id is not a silent success.
      if (!scheduledJobs.any((j) => j.id == id)) {
        _setErrorCode('schedule_not_found');
        _notify();
        return false;
      }
      scheduledJobs = scheduledJobs.where((j) => j.id != id).toList();
      error = null;
      _notify();
      return true;
    }
    final gen = _scheduledGen;
    final meSnapshot = me;
    bool stale() =>
        _disposed || gen != _scheduledGen || client != c || me != meSnapshot;
    try {
      await c.cancelScheduled(id);
      if (stale()) return false;
      // Server confirmed the cancel: drop it locally even if
      // the refresh below fails, so the list never keeps
      // showing a cancelled job as pending.
      scheduledJobs = scheduledJobs.where((j) => j.id != id).toList();
      _notify();
      await refreshScheduled();
      return !stale();
    } catch (e) {
      if (stale()) return false;
      _setError(e);
      return false;
    }
  }

  Future<bool> rescheduleJob(String id, DateTime sendAt) async {
    final timeError = validateScheduleTime(sendAt, clock());
    if (timeError != null) {
      _setErrorCode(_scheduleTimeCode(timeError));
      _notify();
      return false;
    }
    // MA86: no pending-cap check here — rescheduling an
    // existing job adds nothing, and the old check blocked
    // rescheduling exactly when the list was full.
    final c = client;
    if (c == null) {
      if (!scheduledJobs.any((j) => j.id == id)) {
        _setErrorCode('schedule_not_found');
        _notify();
        return false;
      }
      scheduledJobs = [
        for (final j in scheduledJobs)
          j.id == id ? j.copyWith(sendAt: sendAt) : j,
      ]..sort((a, b) => a.sendAt.compareTo(b.sendAt));
      error = null;
      _notify();
      return true;
    }
    final gen = _scheduledGen;
    final meSnapshot = me;
    bool stale() =>
        _disposed || gen != _scheduledGen || client != c || me != meSnapshot;
    try {
      await c.reschedule(id, sendAt);
      if (stale()) return false;
      // Server confirmed: reflect the new time even if the
      // refresh below fails.
      scheduledJobs = [
        for (final j in scheduledJobs)
          j.id == id ? j.copyWith(sendAt: sendAt) : j,
      ]..sort((a, b) => a.sendAt.compareTo(b.sendAt));
      _notify();
      await refreshScheduled();
      return !stale();
    } catch (e) {
      if (stale()) return false;
      _setError(e);
      return false;
    }
  }

  // ---- B07 chat prefs sync (pin/archive/mute) ----

  Map<String, ChatPref> chatPrefsByRoom = {};

  Future<void> refreshChatPrefs() async {
    final c = client;
    if (c == null) return;
    final gen = ++_prefsRefreshGen;
    final meSnapshot = me;
    bool stale() =>
        _disposed || gen != _prefsRefreshGen || client != c || me != meSnapshot;
    try {
      final prefs = await c.chatPrefs();
      if (stale()) return;
      if (prefs.length > 1000) {
        throw const FormatException('oversized chat pref list');
      }
      final parsed = <String, ChatPref>{};
      for (final j in prefs) {
        final pref = ChatPref.fromJson(j);
        if (parsed.containsKey(pref.room)) {
          throw const FormatException('duplicate chat pref');
        }
        parsed[pref.room] = pref;
      }
      chatPrefsByRoom = parsed;
      _notify();
    } catch (e) {
      if (stale()) return;
      _setError(e);
    }
  }

  /// Sync one pref change with optimistic-concurrency
  /// [expectedVersion]. On a version conflict the latest prefs are
  /// reloaded and an honest message is shown; the change is not
  /// silently overwritten. Local mode is a no-op success (the store
  /// owns local pin/archive/mute, labelled local preview).
  Future<bool> syncChatPref(
    String room, {
    bool? pinned,
    bool? archived,
    DateTime? muteUntil,
    bool clearMute = false,
  }) async {
    final c = client;
    if (c == null) return true;
    try {
      final result = await c.setChatPref(
        room,
        pinned: pinned,
        archived: archived,
        muteUntil: muteUntil,
        clearMute: clearMute,
        expectedVersion: chatPrefsByRoom[room]?.version,
      );
      final pref = ChatPref.fromJson(result);
      if (pref.room != room) {
        // MA68: a pref for another room is never applied.
        throw const FormatException('chat pref room mismatch');
      }
      chatPrefsByRoom[pref.room] = pref;
      error = null;
      _notify();
      return true;
    } on NetworkFailure catch (e) {
      if (e.code.contains('version') || e.code.contains('conflict')) {
        await refreshChatPrefs();
        _setErrorCode('version_conflict');
        _notify();
      } else {
        _setError(e);
      }
      return false;
    } catch (e) {
      _setError(e);
      return false;
    }
  }

  // ---- B03/B04 call signalling (no WebRTC/media) ----

  Future<CallView?> inviteCall(String callee, {bool video = false}) async {
    final c = client;
    if (c == null) return null;
    try {
      final view = CallView.fromJson(await c.callInvite(callee, video: video));
      // MA53 echo: a view for another callee/video mode is
      // not the call we placed.
      if (view.id.isEmpty || view.callee != callee || view.video != video) {
        throw const NetworkFailure('bad_response');
      }
      error = null;
      _notify();
      return view;
    } catch (e) {
      _setError(e);
      return null;
    }
  }

  Future<CallView?> acceptCall(String id, {bool cameraConsent = false}) async {
    final c = client;
    if (c == null) return null;
    try {
      final view = CallView.fromJson(
        await c.callAccept(id, cameraConsent: cameraConsent),
      );
      if (view.id != id) throw const NetworkFailure('bad_response');
      return view;
    } catch (e) {
      _setError(e);
      return null;
    }
  }

  Future<CallView?> declineCall(String id) async {
    final c = client;
    if (c == null) return null;
    try {
      final view = CallView.fromJson(await c.callDecline(id));
      if (view.id != id) throw const NetworkFailure('bad_response');
      return view;
    } catch (e) {
      _setError(e);
      return null;
    }
  }

  Future<CallView?> hangupCall(String id) async {
    final c = client;
    if (c == null) return null;
    try {
      final view = CallView.fromJson(await c.callHangup(id));
      if (view.id != id) throw const NetworkFailure('bad_response');
      return view;
    } catch (e) {
      _setError(e);
      return null;
    }
  }

  Future<CallView?> fetchCallState(String id) async {
    final c = client;
    if (c == null) return null;
    try {
      final view = CallView.fromJson(await c.callState(id));
      if (view.id != id) throw const NetworkFailure('bad_response');
      return view;
    } catch (e) {
      _setError(e);
      return null;
    }
  }

  @override
  void dispose() {
    _disposed = true;
    stopPolling();
    _heartbeat?.cancel();
    _onlineExpiryTimer?.cancel();
    _onlineExpiryTimer = null;
    if (_typingActive && client != null && room != null) {
      _typingActive = false;
      unawaited(client!.clearTyping(room!).catchError((Object _) {}));
    }
    super.dispose();
  }
}

/// Green online dot. Only rendered when the server reported the peer
/// in a fresh `room_state.online` snapshot (MA92 receipt bound;
/// hidden/expired/blocked never appear, stale reads unknown).
class OnlineDot extends StatelessWidget {
  final double size;
  final String label;
  const OnlineDot({super.key, this.size = 12, this.label = 'Online'});

  @override
  Widget build(BuildContext context) => Semantics(
    label: label,
    child: Container(
      width: size,
      height: size,
      decoration: BoxDecoration(
        color: const Color(0xff2fbf71),
        shape: BoxShape.circle,
        border: Border.all(
          color: Theme.of(context).colorScheme.surface,
          width: 2,
        ),
      ),
    ),
  );
}

class AvatarWithOnline extends StatelessWidget {
  final Widget child;
  final bool online;
  final String onlineLabel;
  const AvatarWithOnline({
    super.key,
    required this.child,
    required this.online,
    this.onlineLabel = 'Online',
  });

  @override
  // MA67: the dot is decorative here — callers convey online
  // state in the adjacent title/subtitle text, and a separate
  // "Online" stop duplicated it. [onlineLabel] is retained
  // for API compatibility.
  Widget build(BuildContext context) => Stack(
    clipBehavior: Clip.none,
    children: [
      child,
      if (online)
        const Positioned(
          right: -1,
          bottom: -1,
          child: ExcludeSemantics(child: OnlineDot()),
        ),
    ],
  );
}

class TypingIndicator extends StatelessWidget {
  final String label;
  const TypingIndicator({super.key, required this.label});

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(16, 4, 16, 2),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        ExcludeSemantics(
          child: Icon(
            Icons.more_horiz,
            size: 18,
            color: Theme.of(context).colorScheme.onSurfaceVariant,
          ),
        ),
        const SizedBox(width: 6),
        Expanded(
          // MA67/MA99: typing state is announced when it
          // appears, as one explicit live-region label (the
          // visible text is excluded so it is not read
          // twice), and wraps instead of ellipsising away at
          // large text.
          child: Semantics(
            container: true,
            liveRegion: true,
            label: label,
            child: ExcludeSemantics(
              child: Text(
                label,
                style: TextStyle(
                  fontSize: 13,
                  fontStyle: FontStyle.italic,
                  color: Theme.of(context).colorScheme.onSurfaceVariant,
                ),
              ),
            ),
          ),
        ),
      ],
    ),
  );
}

/// Honest error surface for flagged-off / failed network ops.
class NetworkErrorBanner extends StatelessWidget {
  final String message;
  final VoidCallback? onDismiss;
  const NetworkErrorBanner({super.key, required this.message, this.onDismiss});

  @override
  Widget build(BuildContext context) => Container(
    width: double.infinity,
    margin: const EdgeInsets.fromLTRB(12, 6, 12, 2),
    padding: const EdgeInsets.fromLTRB(12, 8, 4, 8),
    decoration: BoxDecoration(
      color: Theme.of(context).colorScheme.errorContainer,
      borderRadius: BorderRadius.circular(14),
    ),
    child: Row(
      children: [
        Icon(
          Icons.info_outline,
          size: 18,
          color: Theme.of(context).colorScheme.onErrorContainer,
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            message,
            style: TextStyle(
              fontSize: 13,
              color: Theme.of(context).colorScheme.onErrorContainer,
            ),
          ),
        ),
        if (onDismiss != null)
          IconButton(
            constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
            tooltip: chrome(context, 'Dismiss', 'বন্ধ করুন'),
            onPressed: onDismiss,
            icon: const Icon(Icons.close, size: 18),
          ),
      ],
    ),
  );
}

/// Opt-in presence switch. Default off (hidden); subtitle says
/// plainly whether the choice is local-only or shared.
class PresenceToggleTile extends StatelessWidget {
  final NetworkUiController controller;
  const PresenceToggleTile({super.key, required this.controller});

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: controller,
    builder: (context, _) => SwitchListTile(
      secondary: const Icon(Icons.visibility_outlined),
      title: Text(
        chrome(context, 'Show my online status', 'আমার অনলাইন অবস্থা দেখান'),
      ),
      subtitle: Text(
        controller.isLocal
            ? chrome(
                context,
                'Off by default. Local preview only — not shared with anyone.',
                'ডিফল্টভাবে বন্ধ। শুধু লোকাল প্রিভিউ — কারো সঙ্গে ভাগ করা হয় না।',
              )
            : controller.presenceVisible
            ? chrome(
                context,
                'Friends in this chat can see you are online.',
                'এই চ্যাটের বন্ধুরা দেখতে পাবেন আপনি অনলাইনে আছেন।',
              )
            : chrome(
                context,
                'Off by default. You appear offline until you turn this on.',
                'ডিফল্টভাবে বন্ধ। চালু না করা পর্যন্ত আপনাকে অফলাইন দেখাবে।',
              ),
      ),
      value: controller.presenceVisible,
      onChanged: (v) => controller.setPresenceVisible(v),
    ),
  );
}

/// Experimental scheduled-send time picker. Presets plus a
/// date/time picker; the chosen time must be in the future.
Future<DateTime?> showSchedulePicker(BuildContext context) {
  final now = DateTime.now();
  final tomorrow9 = DateTime(now.year, now.month, now.day + 1, 9);
  return showModalBottomSheet<DateTime>(
    context: context,
    useSafeArea: true,
    isScrollControlled: true,
    builder: (sheetContext) => SafeArea(
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 4, 20, 4),
              child: Text(
                chrome(
                  context,
                  'Schedule message (Experimental)',
                  'বার্তা নির্ধারণ করুন (পরীক্ষামূলক)',
                ),
                style: const TextStyle(
                  fontSize: 18,
                  fontWeight: FontWeight.bold,
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
              child: Text(
                chrome(
                  context,
                  'The message is stored as base64 encoding, not '
                      'encryption. Do not schedule secrets.',
                  'বার্তাটি base64 এনকোডিং হিসেবে থাকে, এনক্রিপশন নয়। '
                      'গোপন কিছু নির্ধারণ করবেন না।',
                ),
                style: const TextStyle(fontSize: 13),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
              child: Text(
                // MA86: preset/custom times are device-local;
                // say which zone (Dhaka only when the device
                // zone actually is Dhaka).
                scheduledTimeZoneLabel(
                  offset: now.timeZoneOffset,
                  zoneName: now.timeZoneName,
                  bangla: context.appLanguage.usesBanglaChrome,
                ),
                style: const TextStyle(fontSize: 13),
              ),
            ),
            ListTile(
              minTileHeight: 56,
              leading: const Icon(Icons.schedule),
              title: Text(chrome(context, 'In 1 hour', '১ ঘণ্টা পর')),
              subtitle: Text(
                formatWhen(
                  now.add(const Duration(hours: 1)),
                  bangla: context.appLanguage.usesBanglaChrome,
                ),
              ),
              onTap: () => Navigator.pop(
                sheetContext,
                now.add(const Duration(hours: 1)),
              ),
            ),
            ListTile(
              minTileHeight: 56,
              leading: const Icon(Icons.wb_sunny_outlined),
              title: Text(
                chrome(context, 'Tomorrow, 9:00 AM', 'আগামীকাল, সকাল ৯:০০'),
              ),
              subtitle: Text(
                formatWhen(
                  tomorrow9,
                  bangla: context.appLanguage.usesBanglaChrome,
                ),
              ),
              onTap: () => Navigator.pop(sheetContext, tomorrow9),
            ),
            ListTile(
              minTileHeight: 56,
              leading: const Icon(Icons.calendar_month_outlined),
              title: Text(
                chrome(context, 'Pick date & time…', 'তারিখ ও সময় বাছুন…'),
              ),
              onTap: () async {
                final date = await showDatePicker(
                  context: sheetContext,
                  initialDate: now.add(const Duration(days: 1)),
                  firstDate: now,
                  lastDate: now.add(const Duration(days: 366)),
                );
                if (date == null || !sheetContext.mounted) return;
                final time = await showTimePicker(
                  context: sheetContext,
                  initialTime: const TimeOfDay(hour: 9, minute: 0),
                );
                if (time == null || !sheetContext.mounted) return;
                Navigator.pop(
                  sheetContext,
                  DateTime(
                    date.year,
                    date.month,
                    date.day,
                    time.hour,
                    time.minute,
                  ),
                );
              },
            ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    ),
  );
}

/// Pending scheduled messages (Experimental): cancel / reschedule.
/// Server jobs show room/time/status only — the server does not
/// return the message text, and the UI says so instead of guessing.
///
/// MA86: offline-queued intents are listed too (they were
/// invisible and uncancellable before), state labels render in
/// the current chrome language at display time, raw room ids
/// are never shown, and cancel/reschedule are offered only in
/// states where they can still mean something (terminal jobs
/// get no menu; due-awaiting-dispatch gets cancel only).
class ScheduledListScreen extends StatelessWidget {
  final NetworkUiController controller;
  final Map<String, String> roomNames;
  const ScheduledListScreen({
    super.key,
    required this.controller,
    this.roomNames = const {},
  });

  String _roomLabel(BuildContext context, String room) =>
      roomNames[room] ?? chrome(context, 'Chat', 'চ্যাট');

  Widget _actionsMenu(
    BuildContext context, {
    required bool canReschedule,
    required VoidCallback onCancel,
    required ValueChanged<DateTime> onReschedule,
  }) => SizedBox(
    width: 48,
    height: 48,
    child: PopupMenuButton<String>(
      tooltip: chrome(
        context,
        'Scheduled message actions',
        'নির্ধারিত বার্তার কাজ',
      ),
      onSelected: (action) async {
        if (action == 'cancel') {
          onCancel();
        } else if (action == 'reschedule') {
          final when = await showSchedulePicker(context);
          if (when != null) onReschedule(when);
        }
      },
      itemBuilder: (_) => [
        if (canReschedule)
          PopupMenuItem(
            value: 'reschedule',
            height: 48,
            child: Text(chrome(context, 'Reschedule…', 'সময় বদলান…')),
          ),
        PopupMenuItem(
          value: 'cancel',
          height: 48,
          child: Text(context.tr('cancel')),
        ),
      ],
    ),
  );

  @override
  Widget build(BuildContext context) {
    final bangla = context.appLanguage.usesBanglaChrome;
    final now = DateTime.now();
    return Scaffold(
      appBar: AppBar(
        title: Text(
          chrome(
            context,
            'Scheduled (Experimental)',
            'নির্ধারিত (পরীক্ষামূলক)',
          ),
        ),
        actions: [
          if (!controller.isLocal)
            IconButton(
              constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
              tooltip: chrome(context, 'Refresh', 'রিফ্রেশ করুন'),
              onPressed: controller.refreshScheduled,
              icon: const Icon(Icons.refresh),
            ),
        ],
      ),
      body: ListenableBuilder(
        listenable: controller,
        builder: (context, _) {
          final jobs = controller.scheduledJobs;
          final intents = controller.scheduledIntents;
          return ListView(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
            children: [
              Text(
                controller.isLocal
                    ? chrome(
                        context,
                        'Local preview only — these stay on this phone and '
                            'are not sent by a server.',
                        'শুধু লোকাল প্রিভিউ — এগুলো এই ফোনেই থাকে, '
                            'সার্ভার পাঠায় না।',
                      )
                    : chrome(
                        context,
                        'Stored on the server as base64 encoding, not '
                            'encryption. Not sent until the server '
                            'dispatches at the chosen time.',
                        'সার্ভারে base64 এনকোডিং হিসেবে থাকে, এনক্রিপশন নয়। '
                            'নির্ধারিত সময়ে সার্ভার না পাঠানো পর্যন্ত '
                            'পাঠানো হয়নি।',
                      ),
                style: Theme.of(context).textTheme.bodySmall,
              ),
              const SizedBox(height: 4),
              Text(
                scheduledTimeZoneLabel(
                  offset: now.timeZoneOffset,
                  zoneName: now.timeZoneName,
                  bangla: bangla,
                ),
                style: Theme.of(context).textTheme.bodySmall,
              ),
              if (controller.error != null) ...[
                const SizedBox(height: 8),
                NetworkErrorBanner(
                  message:
                      controller.displayError(bangla: bangla) ??
                      controller.error!,
                  onDismiss: controller.clearError,
                ),
              ],
              const SizedBox(height: 12),
              if (jobs.isEmpty && intents.isEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 48),
                  child: Column(
                    children: [
                      const Icon(Icons.schedule, size: 44),
                      const SizedBox(height: 12),
                      Text(
                        chrome(
                          context,
                          'No scheduled messages',
                          'কোনো নির্ধারিত বার্তা নেই',
                        ),
                      ),
                      const SizedBox(height: 6),
                      Text(
                        chrome(
                          context,
                          'Long-press the send button in a chat to schedule one.',
                          'নির্ধারণ করতে চ্যাটে পাঠান বোতামটি চেপে ধরে রাখুন।',
                        ),
                        textAlign: TextAlign.center,
                      ),
                    ],
                  ),
                ),
              for (final intent in intents)
                Card(
                  margin: const EdgeInsets.only(bottom: 10),
                  child: ListTile(
                    minTileHeight: 56,
                    leading: const Icon(Icons.cloud_off_outlined),
                    title: Text(
                      intent.text,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                    ),
                    subtitle: Text(
                      '${_roomLabel(context, intent.room)} · '
                      '${formatWhen(intent.sendAtUtc, bangla: bangla)} · '
                      '${scheduledStateLabelFor(ScheduledState.queuedOffline.name, bangla: bangla)}',
                    ),
                    trailing: _actionsMenu(
                      context,
                      canReschedule: true,
                      onCancel: () =>
                          controller.cancelScheduledIntent(intent.clientId),
                      onReschedule: (when) => controller
                          .rescheduleScheduledIntent(intent.clientId, when),
                    ),
                  ),
                ),
              for (final job in jobs)
                Builder(
                  builder: (context) {
                    final state = deriveScheduledState(
                      status: job.status,
                      sendAt: job.sendAt,
                      now: DateTime.now(),
                      localPreview: controller.isLocal,
                    );
                    final canReschedule =
                        state == ScheduledState.pending ||
                        state == ScheduledState.localPreviewPending;
                    final canCancel =
                        canReschedule ||
                        state == ScheduledState.dueAwaitingDispatch;
                    return Card(
                      margin: const EdgeInsets.only(bottom: 10),
                      child: ListTile(
                        minTileHeight: 56,
                        leading: const Icon(Icons.schedule_send_outlined),
                        title: Text(
                          job.text ??
                              chrome(
                                context,
                                'Scheduled message (text is not returned by the server)',
                                'নির্ধারিত বার্তা (সার্ভার লেখা ফেরত দেয় না)',
                              ),
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                        ),
                        subtitle: Text(
                          '${_roomLabel(context, job.room)} · '
                          '${formatWhen(job.sendAt, bangla: bangla)} · '
                          '${scheduledStateLabelFor(state.name, bangla: bangla)}',
                        ),
                        trailing: canCancel
                            ? _actionsMenu(
                                context,
                                canReschedule: canReschedule,
                                onCancel: () =>
                                    controller.cancelScheduledJob(job.id),
                                onReschedule: (when) =>
                                    controller.rescheduleJob(job.id, when),
                              )
                            : null,
                      ),
                    );
                  },
                ),
            ],
          );
        },
      ),
    );
  }
}
