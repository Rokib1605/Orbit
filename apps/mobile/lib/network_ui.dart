import 'dart:async';

import 'package:flutter/material.dart';
import 'package:orbit_network_contract/client.dart';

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
        room = (rooms.single as Json)['room'] as String?;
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
