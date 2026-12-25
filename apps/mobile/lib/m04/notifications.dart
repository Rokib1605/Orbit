import 'package:flutter/foundation.dart';

import '../core/secure_storage.dart' show AppLockController;
import 'attachments.dart'
    show
        NotificationPermissionState,
        NotificationPrefs,
        PushTokenRegistry,
        maskPushToken;
import 'push_backend.dart';
import 'spaces.dart' show QuietHours;

/// MA22 — notifications and deep links (brief §15).
///
/// HONESTY BOUNDARY: there is no push provider and no FCM in
/// this build. MA37: `push_register`/`push_unregister` exact
/// schemas are published (integration-next b6c034a4) and wired
/// in push_backend.dart behind a default-off client flag;
/// tokens are stored hashed server-side, NO provider dispatch
/// exists, and registration never means notifications will
/// arrive. Synthetic tokens are never sent to the backend.
///
/// Privacy rules enforced here, in one place:
/// - Notifications are content-free unless the user opted in
///   to BOTH notification preview and chat-list previews.
/// - Quiet hours, per-conversation mute, archived state and
///   permission state suppress before anything is shown.
/// - A notification tap or deep link NEVER bypasses app lock
///   or authentication: the route is held pending, bound to
///   the account it arrived for, and expires.

/// Shared instance so settings survive navigation (previously
/// a fresh prefs object was created on every build in main).
final sharedNotificationPrefs = NotificationPrefs();

enum NotificationKind { message, call, meetup, reminder }

enum NotificationSuppression {
  disabled,
  permissionNotGranted,
  muted,
  archived,
  quietHours,
}

class NotificationDecision {
  final bool show;
  final NotificationSuppression? suppression;

  /// Text safe to put on a lock screen. Null when suppressed.
  final String? text;
  const NotificationDecision.show(this.text) : show = true, suppression = null;
  const NotificationDecision.suppress(this.suppression)
    : show = false,
      text = null;
}

/// Decide whether a notification may be shown, and with what
/// text. [previewsAllowed] must already combine the
/// notification-preview opt-in with the chat-list preview
/// setting; either one off means content-free.
NotificationDecision decideNotification({
  required NotificationKind kind,
  required NotificationPrefs prefs,
  required NotificationPermissionState permission,
  required bool previewsAllowed,
  QuietHours? quietHours,
  bool muted = false,
  bool archived = false,
  String? sender,
  String? preview,
  DateTime? now,
}) {
  if (!prefs.enabled) {
    return const NotificationDecision.suppress(
      NotificationSuppression.disabled,
    );
  }
  if (permission != NotificationPermissionState.granted) {
    return const NotificationDecision.suppress(
      NotificationSuppression.permissionNotGranted,
    );
  }
  if (muted) {
    return const NotificationDecision.suppress(NotificationSuppression.muted);
  }
  if (archived && kind == NotificationKind.message) {
    return const NotificationDecision.suppress(
      NotificationSuppression.archived,
    );
  }
  // Calls ring through quiet hours (like a phone call) but
  // never through disabled/permission/mute above. Meetups use
  // the user's meetup exception; messages and reminders are
  // suppressed during quiet hours.
  final quiet =
      quietHours?.isQuiet(
        now ?? DateTime.now(),
        isMeetupReminder: kind == NotificationKind.meetup,
      ) ??
      false;
  if (quiet && kind != NotificationKind.call) {
    return const NotificationDecision.suppress(
      NotificationSuppression.quietHours,
    );
  }
  final who = (sender == null || sender.isEmpty) ? 'Someone' : sender;
  final text = switch (kind) {
    NotificationKind.message =>
      !previewsAllowed
          ? 'New message in Adda'
          : (preview == null || preview.isEmpty
                ? '$who sent a message'
                : '$who: $preview'),
    NotificationKind.call =>
      previewsAllowed ? 'Incoming call from $who' : 'Incoming Adda call',
    NotificationKind.meetup =>
      previewsAllowed && preview != null && preview.isNotEmpty
          ? 'Meetup reminder: $preview'
          : 'You have a meetup coming up in Adda',
    NotificationKind.reminder => 'Reminder from Adda',
  };
  return NotificationDecision.show(text);
}

/// Both opt-ins are required before any sender/message text
/// may appear in a notification.
bool notificationPreviewsAllowed(
  NotificationPrefs prefs, {
  required bool chatListPreviews,
}) => prefs.contentPreview && chatListPreviews;

// ---------------------------------------------------------------------------
// Deep links and notification routes
// ---------------------------------------------------------------------------

enum AddaRouteKind { chat, meetup, call, settings }

class AddaRoute {
  final AddaRouteKind kind;

  /// Room/meetup/call id; null for settings.
  final String? id;

  /// Settings section (e.g. 'notifications'); null otherwise.
  final String? section;
  const AddaRoute(this.kind, {this.id, this.section});

  @override
  bool operator ==(Object other) =>
      other is AddaRoute &&
      other.kind == kind &&
      other.id == id &&
      other.section == section;
  @override
  int get hashCode => Object.hash(kind, id, section);
  @override
  String toString() => 'AddaRoute($kind, $id, $section)';
}

final _idPattern = RegExp(r'^[A-Za-z0-9_-]{1,64}$');
const _settingsSections = {'notifications', 'privacy', 'account', 'storage'};
const _sensitiveKeys = {
  'token',
  'access',
  'refresh',
  'password',
  'envelope',
  'text',
  'secret',
  'key',
};

/// Parse an `adda://` deep link:
/// `adda://chat/<id>`, `adda://meetup/<id>`,
/// `adda://call/<id>`, `adda://settings[/<section>]`.
/// Anything else — other schemes (the App Links domain is not
/// verified yet, MA14), userinfo, ports, extra segments,
/// sensitive query keys, malformed ids — is rejected with a
/// reason instead of being routed.
({AddaRoute? route, String? error}) parseDeepLink(String raw) {
  if (raw.length > 512) return (route: null, error: 'Link too long');
  final uri = Uri.tryParse(raw);
  if (uri == null) return (route: null, error: 'Malformed link');
  if (uri.scheme != 'adda') {
    return (route: null, error: 'Unsupported link scheme');
  }
  if (uri.userInfo.isNotEmpty || uri.hasPort) {
    return (route: null, error: 'Malformed link');
  }
  if (uri.queryParameters.keys.any(
    (k) => _sensitiveKeys.contains(k.toLowerCase()),
  )) {
    return (route: null, error: 'Link carries sensitive data');
  }
  final segments = uri.pathSegments.where((s) => s.isNotEmpty).toList();
  switch (uri.host) {
    case 'chat':
    case 'meetup':
    case 'call':
      if (segments.length != 1 || !_idPattern.hasMatch(segments.single)) {
        return (route: null, error: 'Invalid ${uri.host} link');
      }
      final kind = switch (uri.host) {
        'chat' => AddaRouteKind.chat,
        'meetup' => AddaRouteKind.meetup,
        _ => AddaRouteKind.call,
      };
      return (route: AddaRoute(kind, id: segments.single), error: null);
    case 'settings':
      if (segments.isEmpty) {
        return (route: const AddaRoute(AddaRouteKind.settings), error: null);
      }
      if (segments.length == 1 && _settingsSections.contains(segments.single)) {
        return (
          route: AddaRoute(AddaRouteKind.settings, section: segments.single),
          error: null,
        );
      }
      return (route: null, error: 'Invalid settings link');
    default:
      return (route: null, error: 'Unknown Adda link');
  }
}

/// Parse a notification-tap payload for any kind. Payloads
/// carrying sensitive keys, unknown types or malformed ids
/// are rejected; a payload never carries message text.
({AddaRoute? route, String? error}) parseNotificationPayload(Object? payload) {
  if (payload is! Map) return (route: null, error: 'Malformed payload');
  if (payload.keys.any(
    (k) => k is String && _sensitiveKeys.contains(k.toLowerCase()),
  )) {
    return (route: null, error: 'Payload carries sensitive data');
  }
  final type = payload['type'];
  switch (type) {
    case 'message':
    case 'meetup':
    case 'call':
      final key = type == 'message' ? 'room' : 'id';
      final id = payload[key];
      if (id is! String || !_idPattern.hasMatch(id)) {
        return (route: null, error: 'Invalid $type payload');
      }
      final kind = switch (type) {
        'message' => AddaRouteKind.chat,
        'meetup' => AddaRouteKind.meetup,
        _ => AddaRouteKind.call,
      };
      return (route: AddaRoute(kind, id: id), error: null);
    case 'reminder':
      return (
        route: const AddaRoute(
          AddaRouteKind.settings,
          section: 'notifications',
        ),
        error: null,
      );
    default:
      return (route: null, error: 'Unknown notification type');
  }
}

/// Routes notification taps / deep links without ever
/// bypassing app lock or authentication. While locked or
/// signed out the route is held pending (bound to the account
/// it arrived for, expiring after [pendingTtl]); it executes
/// only once the app is unlocked AND signed in as that same
/// account. A route for another account is dropped, never
/// opened under the wrong account.
class LockSafeRouter extends ChangeNotifier {
  final AppLockController? lock;
  final bool Function() isSignedIn;
  final String? Function() currentAccountId;
  final void Function(AddaRoute route) onRoute;
  final Duration pendingTtl;
  final DateTime Function() _now;

  AddaRoute? _pending;
  String? _pendingAccountId;
  DateTime? _pendingAt;

  LockSafeRouter({
    this.lock,
    required this.isSignedIn,
    required this.currentAccountId,
    required this.onRoute,
    this.pendingTtl = const Duration(minutes: 5),
    DateTime Function()? now,
  }) : _now = now ?? DateTime.now {
    lock?.addListener(_maybeFlush);
  }

  bool get hasPending => _pending != null;
  AddaRoute? get pendingRoute => _pending;

  bool get _blocked => (lock?.locked ?? false) || !isSignedIn();

  /// Returns true if the route executed immediately.
  bool route(AddaRoute route, {String? forAccountId}) {
    final account = forAccountId ?? currentAccountId();
    if (!_blocked && (account == null || account == currentAccountId())) {
      onRoute(route);
      return true;
    }
    _pending = route;
    _pendingAccountId = account;
    _pendingAt = _now();
    notifyListeners();
    return false;
  }

  /// Call after sign-in completes; lock changes flush via the
  /// lock listener automatically.
  void onAuthChanged() => _maybeFlush();

  void _maybeFlush() {
    final pending = _pending;
    if (pending == null || _blocked) return;
    final at = _pendingAt;
    final expired = at == null || _now().difference(at) > pendingTtl;
    final wrongAccount =
        _pendingAccountId != null && _pendingAccountId != currentAccountId();
    _pending = null;
    _pendingAccountId = null;
    _pendingAt = null;
    notifyListeners();
    if (!expired && !wrongAccount) onRoute(pending);
  }

  /// Logout/revocation: a held route must not survive into
  /// the next session.
  void clearPending() {
    if (_pending == null) return;
    _pending = null;
    _pendingAccountId = null;
    _pendingAt = null;
    notifyListeners();
  }

  @override
  void dispose() {
    lock?.removeListener(_maybeFlush);
    super.dispose();
  }
}

// ---------------------------------------------------------------------------
// Push registration lifecycle
// ---------------------------------------------------------------------------

enum PushRegistrationState {
  unregistered,
  registering,
  registeredSynthetic,
  registeredBackendNoDispatch,
  unavailable,
  failed,
}

/// Token registration lifecycle. Registration requires a
/// signed-in account AND granted notification permission;
/// logout, revocation and account switch unregister the
/// previous account first. Tokens from the synthetic registry
/// are labelled synthetic and deliver nothing; the backend
/// `push_register` schema is unpublished and delivery is
/// disabled until CP02, so no backend registration is faked.
class PushRegistrationController extends ChangeNotifier {
  final PushTokenRegistry registry;

  /// MA37 backend adapter; null/off = synthetic-only path.
  final BackendPushRepository? backend;
  final PushBackendFlags pushFlags;
  PushProvider? _backendProvider;
  PushRegistrationState state = PushRegistrationState.unregistered;
  String? _accountId;
  String? _token;
  String? notice;

  PushRegistrationController(
    this.registry, {
    this.backend,
    this.pushFlags = const PushBackendFlags(),
  });

  bool get backendEnabled => backend != null && pushFlags.effectiveBackendPush;
  PushProvider? get backendProvider => _backendProvider;

  /// Register a real provider token with the backend (exact
  /// contract payload). Refuses when the flag is off and
  /// refuses synthetic-registry tokens: a lab token must
  /// never be presented to the server as a device token.
  /// Success means stored-hashed only — no dispatch claim.
  Future<bool> registerBackend({
    required String? accountId,
    required NotificationPermissionState permission,
    required PushProvider provider,
    required String token,
    required bool tokenIsSynthetic,
  }) async {
    if (!backendEnabled) {
      state = PushRegistrationState.unavailable;
      notice = pushBackendOffLabel;
      notifyListeners();
      return false;
    }
    if (tokenIsSynthetic) {
      state = PushRegistrationState.unavailable;
      notice = 'Synthetic tokens are never sent to the server.';
      notifyListeners();
      return false;
    }
    if (accountId == null || accountId.isEmpty) {
      state = PushRegistrationState.unavailable;
      notice = 'Sign in before registering for notifications.';
      notifyListeners();
      return false;
    }
    if (permission != NotificationPermissionState.granted) {
      state = PushRegistrationState.unavailable;
      notice = 'Notification permission is not granted.';
      notifyListeners();
      return false;
    }
    if (_accountId != null && _accountId != accountId) {
      await _unregisterCurrent();
    }
    state = PushRegistrationState.registering;
    notifyListeners();
    try {
      await backend!.register(provider, token);
      _accountId = accountId;
      _token = token;
      _backendProvider = provider;
      state = PushRegistrationState.registeredBackendNoDispatch;
      notice = pushRegisteredNoDispatchLabel;
      notifyListeners();
      return true;
    } catch (_) {
      _accountId = null;
      _token = null;
      _backendProvider = null;
      state = PushRegistrationState.failed;
      notice = 'Push registration failed. Nothing was registered.';
      notifyListeners();
      return false;
    }
  }

  String? get accountId => _accountId;
  String get maskedToken => maskPushToken(_token);
  bool get isSynthetic => registry.isSynthetic;

  Future<void> register({
    required String? accountId,
    required NotificationPermissionState permission,
  }) async {
    if (accountId == null || accountId.isEmpty) {
      state = PushRegistrationState.unavailable;
      notice = 'Sign in before registering for notifications.';
      notifyListeners();
      return;
    }
    if (permission != NotificationPermissionState.granted) {
      state = PushRegistrationState.unavailable;
      notice = 'Notification permission is not granted.';
      notifyListeners();
      return;
    }
    if (_accountId != null && _accountId != accountId) {
      await _unregisterCurrent();
    }
    state = PushRegistrationState.registering;
    notifyListeners();
    try {
      _token = await registry.register(accountId);
      _accountId = accountId;
      state = registry.isSynthetic
          ? PushRegistrationState.registeredSynthetic
          : PushRegistrationState.unavailable;
      notice = registry.isSynthetic
          ? 'Registered (synthetic). No push will be delivered.'
          : 'Push provider is not configured in this build.';
    } catch (_) {
      _token = null;
      state = PushRegistrationState.failed;
      notice = 'Push registration failed. Nothing was registered.';
    }
    notifyListeners();
  }

  Future<void> rotate() async {
    final account = _accountId;
    if (account == null) return;
    try {
      _token = await registry.rotate(account);
      notice = 'Token rotated.';
    } catch (_) {
      state = PushRegistrationState.failed;
      notice = 'Token rotation failed.';
    }
    notifyListeners();
  }

  /// Logout / revocation / account switch.
  Future<void> unregister() async {
    await _unregisterCurrent();
    state = PushRegistrationState.unregistered;
    notice = 'Unregistered. This device will not be notified.';
    notifyListeners();
  }

  Future<void> _unregisterCurrent() async {
    final account = _accountId;
    final provider = _backendProvider;
    _backendProvider = null;
    _accountId = null;
    if (provider != null && backend != null) {
      try {
        await backend!.unregister(provider);
      } catch (_) {
        // Best-effort: logout_all deletes registrations
        // server-side; local state clears regardless.
      }
    }
    _token = null;
    if (account != null) {
      try {
        await registry.unregister(account);
      } catch (_) {
        // Local state is cleared regardless; a failed remote
        // unregister must not keep the old account registered
        // locally. Server-side cleanup on revocation is the
        // backend's contract (push registrations are deleted).
      }
    }
  }
}
