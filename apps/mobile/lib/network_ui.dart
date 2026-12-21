import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/material.dart';
import 'package:orbit_network_contract/client.dart';

String newUuid() {
  final rng = Random.secure();
  final bytes = List.generate(16, (_) => rng.nextInt(256));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  final hex = bytes.map((v) => v.toRadixString(16).padLeft(2, '0')).join();
  return '${hex.substring(0, 8)}-${hex.substring(8, 12)}-'
      '${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}';
}

String formatWhen(DateTime d) {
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
  return '${local.day} ${months[local.month - 1]} ${local.year}, '
      '$hour:$minute $ampm';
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

  factory ScheduledJob.fromJson(Json j) => ScheduledJob(
    id: j['id']?.toString() ?? '',
    room: j['room']?.toString() ?? '',
    sendAt:
        DateTime.tryParse(j['sendAt']?.toString() ?? '') ??
        DateTime.fromMillisecondsSinceEpoch(0),
    status: j['status']?.toString() ?? 'pending',
  );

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

  factory ChatPref.fromJson(Json j) => ChatPref(
    room: j['room']?.toString() ?? '',
    pinned: j['pinned'] == true,
    archived: j['archived'] == true,
    muteUntil: DateTime.tryParse(j['muteUntil']?.toString() ?? ''),
    readReceipts: j['readReceipts'] != false,
    version: j['version'] is int ? j['version'] as int : 0,
  );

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
class NetworkUiController extends ChangeNotifier {
  NetworkClient? client;
  String? room;
  String? me;
  Map<String, String> names;

  /// Fallback label for a typing peer whose id has no known name
  /// (Network Lab knows its synthetic peer as "Nila").
  String? peerLabel;
  String? peerId;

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
    this.pollInterval = const Duration(seconds: 3),
    this.heartbeatInterval = const Duration(seconds: 20),
    this.typingThrottle = const Duration(seconds: 3),
    DateTime Function()? clock,
  }) : names = Map.of(names),
       clock = clock ?? DateTime.now;

  bool get isLocal => client == null;

  List<String> online = const [];
  List<String> typingIds = const [];
  bool presenceVisible = false;
  String? error;

  Timer? _poll;
  Timer? _heartbeat;
  DateTime? _lastTypingSent;
  bool _typingActive = false;
  bool _disposed = false;

  bool isOnline(String? id) => id != null && online.contains(id);

  List<String> get typingPeers =>
      typingIds.where((id) => id != me).toList(growable: false);

  String? get typingLabel {
    final peers = typingPeers;
    if (peers.isEmpty) return null;
    if (peers.length == 1) {
      final name = names[peers.single] ?? peerLabel ?? 'Someone';
      return '$name is typing…';
    }
    return '${peers.length} people are typing…';
  }

  /// Point the controller at a room/account without notifying
  /// (called from build/init paths). Does not clear injected state.
  void configure({String? room, String? me, Map<String, String>? names}) {
    if (room != null) this.room = room;
    if (me != null) this.me = me;
    if (names != null) this.names = Map.of(names);
  }

  /// Test/screenshot injection of server-reported room state.
  void debugSetRoomState({
    List<String> online = const [],
    List<String> typing = const [],
  }) {
    this.online = List.of(online);
    typingIds = List.of(typing);
    _notify();
  }

  void clearError() {
    if (error == null) return;
    error = null;
    _notify();
  }

  static String messageForCode(String code) => switch (code) {
    'unavailable' =>
      'This feature is not available right now (it may be switched '
          'off on the server). Nothing was sent.',
    'sign_in' => 'Your session has ended. Sign in again to continue.',
    'session_changed' => 'Your session changed. Please try again.',
    'busy' => 'Busy right now. Please try again in a moment.',
    'version_conflict' || 'conflict' =>
      'This changed on another device. The latest version was reloaded.',
    _ => 'Something went wrong ($code). Your text is kept here.',
  };

  void _setError(Object e) {
    error = e is NetworkFailure
        ? messageForCode(e.code)
        : 'Something went wrong. Your text is kept here.';
    _notify();
  }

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
        if (members is List) {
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
    startPolling();
  }

  Future<void> refreshRoomState() async {
    final c = client, r = room;
    if (c == null || r == null) return;
    try {
      final state = await c.roomState(r);
      online = state.online;
      typingIds = state.typing;
      _notify();
    } catch (e) {
      _setError(e);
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
    try {
      await c.setPresence(visible: visible);
    } catch (e) {
      _setError(e);
      return false;
    }
    presenceVisible = visible;
    error = null;
    _heartbeat?.cancel();
    _heartbeat = null;
    if (visible) {
      _heartbeat = Timer.periodic(heartbeatInterval, (_) async {
        try {
          await c.setPresence(visible: true);
        } catch (e) {
          _setError(e);
        }
      });
    }
    _notify();
    return true;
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

  List<ScheduledJob> scheduledJobs = [];

  /// Schedule [text] for [sendAt]. The envelope is base64Url-encoded
  /// UTF-8 — base64 encoding, not encryption. Returns false (and
  /// sets [error]) on failure so callers keep the composer text.
  Future<bool> scheduleMessage({
    required String room,
    required String text,
    required DateTime sendAt,
    String? reply,
  }) async {
    if (!sendAt.isAfter(clock())) {
      error = 'Choose a future time for the scheduled message.';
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
    try {
      final envelope = base64Url.encode(utf8.encode(text)).replaceAll('=', '');
      await c.schedule(room, newUuid(), envelope, sendAt, reply: reply);
      error = null;
      await refreshScheduled();
      return true;
    } catch (e) {
      _setError(e);
      return false;
    }
  }

  Future<void> refreshScheduled() async {
    final c = client;
    if (c == null) return;
    try {
      final jobs = await c.scheduled();
      scheduledJobs = [for (final j in jobs) ScheduledJob.fromJson(j)]
        ..sort((a, b) => a.sendAt.compareTo(b.sendAt));
      _notify();
    } catch (e) {
      _setError(e);
    }
  }

  Future<bool> cancelScheduledJob(String id) async {
    final c = client;
    if (c == null) {
      scheduledJobs = scheduledJobs.where((j) => j.id != id).toList();
      _notify();
      return true;
    }
    try {
      await c.cancelScheduled(id);
      await refreshScheduled();
      return true;
    } catch (e) {
      _setError(e);
      return false;
    }
  }

  Future<bool> rescheduleJob(String id, DateTime sendAt) async {
    if (!sendAt.isAfter(clock())) {
      error = 'Choose a future time for the scheduled message.';
      _notify();
      return false;
    }
    final c = client;
    if (c == null) {
      scheduledJobs = [
        for (final j in scheduledJobs)
          j.id == id ? j.copyWith(sendAt: sendAt) : j,
      ]..sort((a, b) => a.sendAt.compareTo(b.sendAt));
      _notify();
      return true;
    }
    try {
      await c.reschedule(id, sendAt);
      await refreshScheduled();
      return true;
    } catch (e) {
      _setError(e);
      return false;
    }
  }

  // ---- B07 chat prefs sync (pin/archive/mute) ----

  Map<String, ChatPref> chatPrefsByRoom = {};

  Future<void> refreshChatPrefs() async {
    final c = client;
    if (c == null) return;
    try {
      final prefs = await c.chatPrefs();
      chatPrefsByRoom = {
        for (final j in prefs) ChatPref.fromJson(j).room: ChatPref.fromJson(j),
      };
      _notify();
    } catch (e) {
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
      if (pref.room.isNotEmpty) chatPrefsByRoom[pref.room] = pref;
      error = null;
      _notify();
      return true;
    } on NetworkFailure catch (e) {
      if (e.code.contains('version') || e.code.contains('conflict')) {
        await refreshChatPrefs();
        error = messageForCode('version_conflict');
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
      return CallView.fromJson(
        await c.callAccept(id, cameraConsent: cameraConsent),
      );
    } catch (e) {
      _setError(e);
      return null;
    }
  }

  Future<CallView?> declineCall(String id) async {
    final c = client;
    if (c == null) return null;
    try {
      return CallView.fromJson(await c.callDecline(id));
    } catch (e) {
      _setError(e);
      return null;
    }
  }

  Future<CallView?> hangupCall(String id) async {
    final c = client;
    if (c == null) return null;
    try {
      return CallView.fromJson(await c.callHangup(id));
    } catch (e) {
      _setError(e);
      return null;
    }
  }

  Future<CallView?> fetchCallState(String id) async {
    final c = client;
    if (c == null) return null;
    try {
      return CallView.fromJson(await c.callState(id));
    } catch (e) {
      _setError(e);
      return null;
    }
  }

  // ---- B05 availability status ----

  static const availabilityStatuses = ['available', 'busy', 'quiet', 'away'];
  String? availabilityStatus;
  DateTime? availabilityExpiresAt;

  String get availabilityLabel {
    final status = availabilityStatus;
    if (status == null) return 'Not set';
    final label = status[0].toUpperCase() + status.substring(1);
    final expiry = availabilityExpiresAt;
    return expiry == null ? label : '$label until ${formatWhen(expiry)}';
  }

  /// Set availability with a TTL (server accepts 5..1440 minutes).
  /// No response-time or pressure claims are made anywhere in UI.
  Future<bool> setAvailabilityStatus(String status, int ttlMinutes) async {
    if (!availabilityStatuses.contains(status) ||
        ttlMinutes < 5 ||
        ttlMinutes > 1440) {
      error = 'Choose a status and an expiry between 5 minutes and 24 hours.';
      _notify();
      return false;
    }
    final c = client;
    if (c == null) {
      availabilityStatus = status;
      availabilityExpiresAt = clock().add(Duration(minutes: ttlMinutes));
      error = null;
      _notify();
      return true;
    }
    try {
      final result = await c.setAvailability(status, ttlMinutes);
      availabilityStatus = result['status']?.toString() ?? status;
      availabilityExpiresAt =
          DateTime.tryParse(result['expiresAt']?.toString() ?? '') ??
          clock().add(Duration(minutes: ttlMinutes));
      error = null;
      _notify();
      return true;
    } catch (e) {
      _setError(e);
      return false;
    }
  }

  /// Clear availability. The typed client has no clear method, so
  /// this uses the generic `availability_clear` op; if the server
  /// does not support it, the honest error is shown and the status
  /// is kept.
  Future<bool> clearAvailability() async {
    final c = client;
    if (c == null) {
      availabilityStatus = null;
      availabilityExpiresAt = null;
      _notify();
      return true;
    }
    try {
      await c.call('availability_clear');
      availabilityStatus = null;
      availabilityExpiresAt = null;
      error = null;
      _notify();
      return true;
    } catch (e) {
      _setError(e);
      return false;
    }
  }

  Future<List<Json>> fetchFriendsAvailability() async {
    final c = client;
    if (c == null) return const [];
    try {
      return await c.friendsAvailability();
    } catch (e) {
      _setError(e);
      return const [];
    }
  }

  @override
  void dispose() {
    _disposed = true;
    stopPolling();
    _heartbeat?.cancel();
    if (_typingActive && client != null && room != null) {
      _typingActive = false;
      unawaited(client!.clearTyping(room!).catchError((Object _) {}));
    }
    super.dispose();
  }
}

/// Green online dot. Only rendered when the server reported the peer
/// in `room_state.online` (hidden/expired/blocked never appear).
class OnlineDot extends StatelessWidget {
  final double size;
  const OnlineDot({super.key, this.size = 12});

  @override
  Widget build(BuildContext context) => Semantics(
    label: 'Online',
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
  const AvatarWithOnline({
    super.key,
    required this.child,
    required this.online,
  });

  @override
  Widget build(BuildContext context) => Stack(
    clipBehavior: Clip.none,
    children: [
      child,
      if (online) const Positioned(right: -1, bottom: -1, child: OnlineDot()),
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
      children: [
        Icon(
          Icons.more_horiz,
          size: 18,
          color: Theme.of(context).colorScheme.onSurfaceVariant,
        ),
        const SizedBox(width: 6),
        Expanded(
          child: Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              fontSize: 13,
              fontStyle: FontStyle.italic,
              color: Theme.of(context).colorScheme.onSurfaceVariant,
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
            tooltip: 'Dismiss',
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
      title: const Text('Show my online status'),
      subtitle: Text(
        controller.isLocal
            ? 'Off by default. Local preview only — not shared with anyone.'
            : controller.presenceVisible
            ? 'Friends in this chat can see you are online.'
            : 'Off by default. You appear offline until you turn this on.',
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
            const Padding(
              padding: EdgeInsets.fromLTRB(20, 4, 20, 4),
              child: Text(
                'Schedule message (Experimental)',
                style: TextStyle(fontSize: 18, fontWeight: FontWeight.bold),
              ),
            ),
            const Padding(
              padding: EdgeInsets.fromLTRB(20, 0, 20, 8),
              child: Text(
                'The message is stored as base64 encoding, not '
                'encryption. Do not schedule secrets.',
                style: TextStyle(fontSize: 13),
              ),
            ),
            ListTile(
              leading: const Icon(Icons.schedule),
              title: const Text('In 1 hour'),
              subtitle: Text(formatWhen(now.add(const Duration(hours: 1)))),
              onTap: () => Navigator.pop(
                sheetContext,
                now.add(const Duration(hours: 1)),
              ),
            ),
            ListTile(
              leading: const Icon(Icons.wb_sunny_outlined),
              title: const Text('Tomorrow, 9:00 AM'),
              subtitle: Text(formatWhen(tomorrow9)),
              onTap: () => Navigator.pop(sheetContext, tomorrow9),
            ),
            ListTile(
              leading: const Icon(Icons.calendar_month_outlined),
              title: const Text('Pick date & time…'),
              onTap: () async {
                final date = await showDatePicker(
                  context: sheetContext,
                  initialDate: now.add(const Duration(days: 1)),
                  firstDate: now,
                  lastDate: now.add(const Duration(days: 365)),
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
class ScheduledListScreen extends StatelessWidget {
  final NetworkUiController controller;
  final Map<String, String> roomNames;
  const ScheduledListScreen({
    super.key,
    required this.controller,
    this.roomNames = const {},
  });

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: const Text('Scheduled (Experimental)'),
      actions: [
        if (!controller.isLocal)
          IconButton(
            tooltip: 'Refresh',
            onPressed: controller.refreshScheduled,
            icon: const Icon(Icons.refresh),
          ),
      ],
    ),
    body: ListenableBuilder(
      listenable: controller,
      builder: (context, _) {
        final jobs = controller.scheduledJobs;
        return ListView(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
          children: [
            Text(
              controller.isLocal
                  ? 'Local preview only — these stay on this phone and '
                        'are not sent by a server.'
                  : 'Stored on the server as base64 encoding, not '
                        'encryption.',
              style: Theme.of(context).textTheme.bodySmall,
            ),
            if (controller.error != null) ...[
              const SizedBox(height: 8),
              NetworkErrorBanner(
                message: controller.error!,
                onDismiss: controller.clearError,
              ),
            ],
            const SizedBox(height: 12),
            if (jobs.isEmpty)
              const Padding(
                padding: EdgeInsets.only(top: 48),
                child: Column(
                  children: [
                    Icon(Icons.schedule, size: 44),
                    SizedBox(height: 12),
                    Text('No scheduled messages'),
                    SizedBox(height: 6),
                    Text(
                      'Long-press the send button in a chat to schedule one.',
                      textAlign: TextAlign.center,
                    ),
                  ],
                ),
              ),
            for (final job in jobs)
              Card(
                margin: const EdgeInsets.only(bottom: 10),
                child: ListTile(
                  leading: const Icon(Icons.schedule_send_outlined),
                  title: Text(
                    job.text ??
                        'Scheduled message (text is not returned by the server)',
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                  ),
                  subtitle: Text(
                    '${roomNames[job.room] ?? job.room} · '
                    '${formatWhen(job.sendAt)} · ${job.status}',
                  ),
                  trailing: PopupMenuButton<String>(
                    tooltip: 'Scheduled message actions',
                    onSelected: (action) async {
                      if (action == 'cancel') {
                        await controller.cancelScheduledJob(job.id);
                      } else if (action == 'reschedule') {
                        final when = await showSchedulePicker(context);
                        if (when != null) {
                          await controller.rescheduleJob(job.id, when);
                        }
                      }
                    },
                    itemBuilder: (_) => const [
                      PopupMenuItem(
                        value: 'reschedule',
                        child: Text('Reschedule…'),
                      ),
                      PopupMenuItem(value: 'cancel', child: Text('Cancel')),
                    ],
                  ),
                ),
              ),
          ],
        );
      },
    ),
  );
}

const _availabilityMeta = <String, (IconData, String, String)>{
  'available': (
    Icons.check_circle_outline,
    'Available',
    'Friends can see you are around.',
  ),
  'busy': (
    Icons.do_not_disturb_on_outlined,
    'Busy',
    'You are occupied right now.',
  ),
  'quiet': (
    Icons.nightlight_outlined,
    'Quiet',
    'Quiet-hours status for friends who check.',
  ),
  'away': (Icons.schedule_outlined, 'Away', 'You are away for a while.'),
};

/// Availability status picker (available/busy/quiet/away + expiry).
/// Local-preview mode is labelled; no pressure/response claims.
class AvailabilityPickerScreen extends StatefulWidget {
  final NetworkUiController controller;
  const AvailabilityPickerScreen({super.key, required this.controller});

  @override
  State<AvailabilityPickerScreen> createState() =>
      _AvailabilityPickerScreenState();
}

class _AvailabilityPickerScreenState extends State<AvailabilityPickerScreen> {
  late String _status = widget.controller.availabilityStatus ?? 'available';
  int _ttlMinutes = 60;

  @override
  Widget build(BuildContext context) {
    final controller = widget.controller;
    return Scaffold(
      appBar: AppBar(title: const Text('Availability')),
      bottomNavigationBar: SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 16),
          child: FilledButton(
            onPressed: () async {
              final ok = await controller.setAvailabilityStatus(
                _status,
                _ttlMinutes,
              );
              if (ok && context.mounted) Navigator.pop(context);
            },
            child: const Text('Set availability'),
          ),
        ),
      ),
      body: ListenableBuilder(
        listenable: controller,
        builder: (context, _) => ListView(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
          children: [
            Text(
              controller.isLocal
                  ? 'Local preview only — this status stays on this '
                        'phone and is not shared.'
                  : 'Shared with friends until it expires.',
              style: Theme.of(context).textTheme.bodySmall,
            ),
            const SizedBox(height: 8),
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: const Icon(Icons.person_outline),
              title: const Text('Current status'),
              subtitle: Text(controller.availabilityLabel),
              trailing: controller.availabilityStatus == null
                  ? null
                  : TextButton(
                      onPressed: controller.clearAvailability,
                      child: const Text('Clear'),
                    ),
            ),
            if (controller.error != null) ...[
              NetworkErrorBanner(
                message: controller.error!,
                onDismiss: controller.clearError,
              ),
              const SizedBox(height: 8),
            ],
            const Divider(),
            RadioGroup<String>(
              groupValue: _status,
              onChanged: (v) => setState(() => _status = v!),
              child: Column(
                children: [
                  for (final entry in _availabilityMeta.entries)
                    RadioListTile<String>(
                      dense: true,
                      value: entry.key,
                      secondary: Icon(entry.value.$1),
                      title: Text(entry.value.$2),
                      subtitle: Text(entry.value.$3),
                    ),
                ],
              ),
            ),
            const SizedBox(height: 12),
            const Text(
              'Expires after',
              style: TextStyle(fontWeight: FontWeight.bold),
            ),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              children: [
                for (final (label, minutes) in const [
                  ('30 minutes', 30),
                  ('1 hour', 60),
                  ('4 hours', 240),
                  ('24 hours', 1440),
                ])
                  ChoiceChip(
                    label: Text(label),
                    selected: _ttlMinutes == minutes,
                    onSelected: (_) => setState(() => _ttlMinutes = minutes),
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

/// Profile/lab entry tile showing the current availability.
class AvailabilityTile extends StatelessWidget {
  final NetworkUiController controller;
  const AvailabilityTile({super.key, required this.controller});

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: controller,
    builder: (context, _) => ListTile(
      contentPadding: const EdgeInsets.symmetric(horizontal: 4),
      leading: const CircleAvatar(child: Icon(Icons.schedule_outlined)),
      title: const Text('Availability'),
      subtitle: Text(
        controller.isLocal
            ? '${controller.availabilityLabel} · local preview'
            : controller.availabilityLabel,
      ),
      trailing: const Icon(Icons.chevron_right),
      onTap: () => Navigator.push(
        context,
        MaterialPageRoute<void>(
          builder: (_) => AvailabilityPickerScreen(controller: controller),
        ),
      ),
    ),
  );
}
