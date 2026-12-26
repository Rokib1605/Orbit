import 'package:flutter/foundation.dart';

import '../core/network.dart' show hasControlChars;
import '../core/secure_storage.dart' show AppLockController;
import 'account.dart' show AddaDeepLink, DeepLinkDestination;
import 'attachments.dart'
    show NotificationPermissionState, NotificationPrefs, PushTokenRegistry;
import 'push_backend.dart';
import 'spaces.dart' show QuietHours;

/// MA22 — notifications and deep links (brief §15).
///
/// HONESTY BOUNDARY: there is no push provider and no FCM in
/// this build. MA37: `push_register`/`push_unregister` exact
/// schemas are published (integration-next b6c034a4) and wired
/// in push_backend.dart behind a default-off client flag
/// (`a07`); the raw token is sent only for server-side
/// hashing and is hash-only at rest there, NO provider
/// dispatch exists, and registration never means
/// notifications will arrive. Synthetic tokens are never
/// sent to the backend. MA46: the client neither persists
/// the raw token nor retains it in memory after registration
/// — provider/state only.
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

/// MA112: lock-screen bounds for sender/preview, mirroring
/// the MA107 bounds in NotificationPrefs.notificationText.
/// Even with both preview opt-ins, sender/preview are
/// untrusted input (a peer controls both): oversized,
/// control-char or bidi-override-bearing values fail closed
/// to the content-free form instead of rendering unbounded
/// or spoofable text on a lock screen. The raw-length caps
/// bound the scan itself, so a multi-megabyte "preview"
/// is rejected by length, never walked.
const maxNotificationSenderRunes = 64;
const maxNotificationPreviewRunes = 200;
const _maxNotificationSenderRawLength = 1024;
const _maxNotificationPreviewRawLength = 16384;

/// Bidi embedding/override/isolate controls can visually
/// reorder lock-screen text (spoofing who sent what);
/// hasControlChars does not cover them.
bool _hasBidiControls(String value) => value.runes.any(
  (r) => (r >= 0x202a && r <= 0x202e) || (r >= 0x2066 && r <= 0x2069),
);

/// Trimmed, shape-checked, rune-capped text, or null when
/// the input is absent/blank/oversized/malformed — callers
/// then use their content-free fallback.
String? _boundedNotificationText(
  String? raw, {
  required int maxRunes,
  required int maxRawLength,
}) {
  if (raw == null || raw.length > maxRawLength) return null;
  final trimmed = raw.trim();
  if (trimmed.isEmpty ||
      hasControlChars(trimmed) ||
      _hasBidiControls(trimmed)) {
    return null;
  }
  final runes = trimmed.runes;
  if (runes.length <= maxRunes) return trimmed;
  return '${String.fromCharCodes(runes.take(maxRunes))}…';
}

/// Decide whether a notification may be shown, and with what
/// text. [previewsAllowed] must already combine the
/// notification-preview opt-in with the chat-list preview
/// setting; either one off means content-free. MA112:
/// sender/preview are bounded/shape-filtered even when
/// previews are allowed (see [_boundedNotificationText]).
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
  // MA112: only bounded sender/preview may reach the text;
  // anything malformed falls back content-free. When
  // previews are off the inputs are not even inspected.
  final who = previewsAllowed
      ? (_boundedNotificationText(
              sender,
              maxRunes: maxNotificationSenderRunes,
              maxRawLength: _maxNotificationSenderRawLength,
            ) ??
            'Someone')
      : 'Someone';
  final boundedPreview = previewsAllowed
      ? _boundedNotificationText(
          preview,
          maxRunes: maxNotificationPreviewRunes,
          maxRawLength: _maxNotificationPreviewRawLength,
        )
      : null;
  final text = switch (kind) {
    NotificationKind.message =>
      !previewsAllowed
          ? 'New message in Adda'
          : (boundedPreview == null
                ? '$who sent a message'
                : '$who: $boundedPreview'),
    NotificationKind.call =>
      previewsAllowed ? 'Incoming call from $who' : 'Incoming Adda call',
    NotificationKind.meetup =>
      boundedPreview != null
          ? 'Meetup reminder: $boundedPreview'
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

  /// MA64: the room/meetup/call id is an account-scoped
  /// identifier; never interpolate it into logs,
  /// diagnostics or lock-screen UI via toString.
  @override
  String toString() =>
      'AddaRoute($kind, id: ${id == null ? 'none' : '[redacted]'}, '
      'section: $section)';
}

final _idPattern = RegExp(r'^(?=.*[A-Za-z0-9])[A-Za-z0-9_-]{1,64}$');
final _rawReject = RegExp(r'[\s\x00-\x1f\x7f%\\]');
const _settingsSections = {'notifications', 'privacy', 'account', 'storage'};

/// MA64: structural validity, independent of how the route
/// was constructed. The public [AddaRoute] constructor let
/// callers build e.g. a chat route with no id, a settings
/// route carrying an id, or an id with arbitrary characters;
/// the router now drops such routes instead of executing.
bool isWellFormedRoute(AddaRoute route) => switch (route.kind) {
  AddaRouteKind.chat || AddaRouteKind.meetup || AddaRouteKind.call =>
    route.section == null && route.id != null && _idPattern.hasMatch(route.id!),
  AddaRouteKind.settings =>
    route.id == null &&
        (route.section == null || _settingsSections.contains(route.section)),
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
  // MA64: percent-encoding/backslash/whitespace/control
  // characters are never needed (ids are unreserved) and
  // only create parser differentials with the platform
  // intent layer.
  if (_rawReject.hasMatch(raw)) return (route: null, error: 'Malformed link');
  final uri = Uri.tryParse(raw);
  if (uri == null) return (route: null, error: 'Malformed link');
  if (uri.scheme != 'adda') {
    return (route: null, error: 'Unsupported link scheme');
  }
  if (uri.userInfo.isNotEmpty || uri.hasPort || uri.hasFragment) {
    return (route: null, error: 'Malformed link');
  }
  // MA64: no query at all. The old sensitive-key denylist
  // missed access_token/auth/otp/account/redirect and
  // every other spelling, and no legitimate route needs a
  // query parameter.
  if (uri.hasQuery) {
    return (route: null, error: 'Link carries unexpected data');
  }
  // MA64: exact segments — doubled/trailing slashes were
  // previously filtered away and accepted. (`adda://settings/`
  // has empty pathSegments, so check the raw path too.)
  if (uri.path.endsWith('/')) {
    return (route: null, error: 'Malformed link');
  }
  final segments = uri.pathSegments;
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
  final type = payload['type'];
  switch (type) {
    case 'message':
    case 'meetup':
    case 'call':
      final key = type == 'message' ? 'room' : 'id';
      // MA64: exact key allowlist. Extra keys (body,
      // preview, sender, account_id, access_token, …)
      // previously passed the denylist, and an
      // account-looking extra key could confuse a caller
      // into binding the route to the wrong account.
      if (payload.length != 2 ||
          !payload.containsKey('type') ||
          !payload.containsKey(key)) {
        return (route: null, error: 'Payload carries unexpected data');
      }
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
      if (payload.length != 1) {
        return (route: null, error: 'Payload carries unexpected data');
      }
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

/// MA105: a gate holding a pending deep link / route that
/// account switch / logout / revocation / purge must clear.
/// Both lock-safe routers implement this; lifecycle owners
/// take a plain `onClearPendingDeepLinks` callback (usually
/// [PendingDeepLinkRegistry.clearAll]) so they need no
/// import of this file.
abstract interface class PendingDeepLinkGate {
  bool get hasPending;
  void clearPending();
}

/// MA105: registry of live pending-link gates. The app
/// integrator registers each router once and passes
/// [clearAll] to the lifecycle owners (SessionController,
/// MultiRoomController, AuthSessionController, OrbitStore,
/// SecureCleanup); every switch/logout/revoke/purge call
/// site then clears every held item. Clearing is
/// fail-closed: one gate throwing never stops the others,
/// and [clearAll] itself never throws into a purge path.
class PendingDeepLinkRegistry {
  final Set<PendingDeepLinkGate> _gates = {};

  void register(PendingDeepLinkGate gate) => _gates.add(gate);
  void unregister(PendingDeepLinkGate gate) => _gates.remove(gate);
  bool get hasPending => _gates.any((g) => g.hasPending);

  void clearAll() {
    for (final gate in List.of(_gates)) {
      try {
        gate.clearPending();
      } catch (_) {
        // Keep clearing the rest; a held link must not
        // survive because another gate misbehaved.
      }
    }
  }
}

/// MA64 shared gate for pending deep-link routing.
///
/// A pending item is ALWAYS bound to a concrete account:
/// - Arrival with no resolvable account (signed out and no
///   explicit `forAccountId`, or signed-in state with no
///   account id) is dropped, never held unbound for
///   whoever signs in next. Previously an unbound pending
///   route executed under the next account to sign in.
/// - Arrival for a different account than the one currently
///   signed in is dropped immediately, not queued into
///   that other account's future session (a switch within
///   the TTL previously resurrected it).
/// - Flush re-checks lock, sign-in, account identity and
///   age; a clock that moved backwards fails closed.
/// - Account switch / logout / revocation / purge must
///   call `clearPending()` so a held item cannot survive
///   a switch away-and-back within the TTL.
abstract class _LockSafeGate<T> extends ChangeNotifier
    implements PendingDeepLinkGate {
  final AppLockController? lock;
  final bool Function() isSignedIn;
  final String? Function() currentAccountId;
  final Duration pendingTtl;
  final DateTime Function() _now;

  T? _pending;
  String? _pendingAccountId;
  DateTime? _pendingAt;

  _LockSafeGate({
    this.lock,
    required this.isSignedIn,
    required this.currentAccountId,
    this.pendingTtl = const Duration(minutes: 5),
    DateTime Function()? now,
  }) : _now = now ?? DateTime.now {
    lock?.addListener(_maybeFlush);
  }

  /// Only existence is exposed: the pending route/link
  /// itself (room id, invite/enrollment code) must not be
  /// readable by lock-screen UI or diagnostics. MA64
  /// removed the old `pendingRoute` getter for this reason.
  @override
  bool get hasPending => _pending != null;

  bool get _blocked => (lock?.locked ?? false) || !isSignedIn();

  /// Extra validity re-checked at flush time (e.g. link
  /// expiry). Arrival-time validity is checked by callers.
  bool stillValid(T value, DateTime now) => true;

  void execute(T value);

  /// Returns true if [value] executed immediately. Dropped
  /// (malformed/unbound/wrong-account) and held-pending
  /// both return false; a dropped arrival never replaces
  /// an existing pending item.
  bool submit(T value, {String? forAccountId}) {
    final account = forAccountId ?? currentAccountId();
    if (account == null || account.isEmpty) return false;
    final current = currentAccountId();
    if (isSignedIn() && current != account) return false;
    if (!_blocked && current == account) {
      execute(value);
      return true;
    }
    _pending = value;
    _pendingAccountId = account;
    _pendingAt = _now();
    notifyListeners();
    return false;
  }

  /// Call after sign-in completes; lock changes flush via
  /// the lock listener automatically.
  void onAuthChanged() => _maybeFlush();

  void _maybeFlush() {
    final pending = _pending;
    if (pending == null || _blocked) return;
    final now = _now();
    final at = _pendingAt;
    final age = at == null ? null : now.difference(at);
    final expired = age == null || age.isNegative || age >= pendingTtl;
    final wrongAccount = _pendingAccountId != currentAccountId();
    final valid = stillValid(pending, now);
    // Single-use: clear before executing so a re-entrant
    // callback cannot replay the pending item.
    _pending = null;
    _pendingAccountId = null;
    _pendingAt = null;
    notifyListeners();
    if (!expired && !wrongAccount && valid) execute(pending);
  }

  /// Logout / revocation / account switch / purge: a held
  /// item must not survive into the next session.
  @override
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

/// Routes notification taps / deep links without ever
/// bypassing app lock or authentication. While locked or
/// signed out the route is held pending (bound to the
/// account it arrived for, expiring after [pendingTtl]);
/// it executes only once the app is unlocked AND signed
/// in as that same account. See [_LockSafeGate] for the
/// account-binding rules.
class LockSafeRouter extends _LockSafeGate<AddaRoute> {
  final void Function(AddaRoute route) onRoute;

  LockSafeRouter({
    super.lock,
    required super.isSignedIn,
    required super.currentAccountId,
    required this.onRoute,
    super.pendingTtl,
    super.now,
  });

  @override
  void execute(AddaRoute value) => onRoute(value);

  /// Returns true if the route executed immediately.
  /// Structurally malformed routes are dropped.
  bool route(AddaRoute route, {String? forAccountId}) {
    if (!isWellFormedRoute(route)) return false;
    return submit(route, forAccountId: forAccountId);
  }
}

/// MA64: invite/enrollment links get the same lock- and
/// account-safe treatment as notification routes.
/// Previously [AddaDeepLink] had no routing gate at all,
/// so a caller holding a parsed link across app-lock,
/// account switch or purge could act on its code under
/// the wrong account or while locked. Invalid or already
/// expired links are dropped at arrival (their code is
/// never retained pending), expiry is re-checked at
/// flush, and an arrival with no bound account — e.g.
/// signed out with no explicit account — is dropped
/// rather than held for the next sign-in; the user
/// re-taps the link after signing in.
class LockSafeAccountLinkRouter extends _LockSafeGate<AddaDeepLink> {
  final void Function(AddaDeepLink link) onLink;

  LockSafeAccountLinkRouter({
    super.lock,
    required super.isSignedIn,
    required super.currentAccountId,
    required this.onLink,
    super.pendingTtl,
    super.now,
  });

  @override
  void execute(AddaDeepLink value) => onLink(value);

  @override
  bool stillValid(AddaDeepLink value, DateTime now) =>
      value.usableCodeAt(now) != null;

  /// Returns true if the link executed immediately.
  bool route(AddaDeepLink link, {String? forAccountId}) {
    if (link.destinationAt(_now()) == DeepLinkDestination.invalid ||
        link.destinationAt(_now()) == DeepLinkDestination.expired) {
      return false;
    }
    return submit(link, forAccountId: forAccountId);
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

/// Token registration lifecycle (MA46).
///
/// Registration requires a signed-in account AND granted
/// notification permission. The raw token is never persisted
/// by this controller and is not retained in memory after
/// registration completes: only the account id, provider and
/// state are kept, so [maskedToken] reports
/// "Registered (token not stored)" instead of token
/// fragments. Synthetic-registry tokens are labelled
/// synthetic, are discarded the same way, and deliver
/// nothing; backend registration is hash-only server-side
/// with no dispatch (flag `a07` off by default).
///
/// Failure honesty:
/// - A failed re-registration keeps the previous handle
///   (account/provider/state) instead of silently dropping it.
/// - Changing provider unregisters the old provider; changing
///   account unregisters the previous account first, and a
///   failed unregister there aborts the switch so it can be
///   retried rather than stranding the old registration.
/// - Explicit unregister / sign-out / revocation / switch
///   ([unregister], [unregisterForSignOut] and aliases) always
///   clears local state — token, provider and account — even
///   when the server cannot confirm removal, and then says
///   so honestly instead of claiming notifications are
///   guaranteed to stop.
class PushRegistrationController extends ChangeNotifier {
  final PushTokenRegistry registry;

  /// MA37 backend adapter; null/off = synthetic-only path.
  final BackendPushRepository? backend;
  final PushBackendFlags pushFlags;
  PushProvider? _backendProvider;
  PushRegistrationState state = PushRegistrationState.unregistered;
  String? _accountId;

  /// A local (synthetic/preview) registry registration exists
  /// for [_accountId]. The token value itself is discarded.
  bool _localRegistered = false;
  String? notice;

  PushRegistrationController(
    this.registry, {
    this.backend,
    this.pushFlags = const PushBackendFlags(),
  });

  bool get backendEnabled => backend != null && pushFlags.effectiveBackendPush;
  PushProvider? get backendProvider => _backendProvider;
  String? get accountId => _accountId;
  bool get isSynthetic => registry.isSynthetic;

  /// Any live handle (backend provider or local registry).
  bool get hasRegistration => _backendProvider != null || _localRegistered;
  bool get hasBackendRegistration => _backendProvider != null;

  /// No raw token is retained, so there is nothing to mask:
  /// report that plainly rather than showing fragments.
  String get maskedToken =>
      hasRegistration ? pushTokenNotStoredLabel : 'Not registered';

  PushRegistrationState get _priorState => _backendProvider != null
      ? PushRegistrationState.registeredBackendNoDispatch
      : _localRegistered
      ? (registry.isSynthetic
            ? PushRegistrationState.registeredSynthetic
            : PushRegistrationState.unavailable)
      : PushRegistrationState.unregistered;

  /// Refuse a new attempt without destroying a live handle.
  bool _refuse(String reason) {
    if (hasRegistration) {
      state = _priorState;
      notice = '$reason Previous registration kept.';
    } else {
      state = PushRegistrationState.unavailable;
      notice = reason;
    }
    notifyListeners();
    return false;
  }

  /// Register a real provider token with the backend (exact
  /// contract payload). Refuses when the flag is off and
  /// refuses synthetic-registry tokens: a lab token must
  /// never be presented to the server as a device token.
  /// Success means stored-hashed only — no dispatch claim —
  /// and [token] is discarded, never retained or persisted.
  ///
  /// Same-account provider change registers the new provider
  /// first, then unregisters the old one, so a failed
  /// re-registration retains the previous handle. Account
  /// change unregisters the previous account first (while
  /// that session can still authorise it); if that fails the
  /// switch is aborted and the previous handle kept for
  /// retry.
  Future<bool> registerBackend({
    required String? accountId,
    required NotificationPermissionState permission,
    required PushProvider provider,
    required String token,
    required bool tokenIsSynthetic,
  }) async {
    if (!backendEnabled) return _refuse(pushBackendOffLabel);
    if (tokenIsSynthetic) {
      return _refuse('Synthetic tokens are never sent to the server.');
    }
    if (accountId == null || accountId.isEmpty) {
      return _refuse('Sign in before registering for notifications.');
    }
    if (permission != NotificationPermissionState.granted) {
      return _refuse('Notification permission is not granted.');
    }
    final priorAccount = _accountId;
    final priorProvider = _backendProvider;
    final priorLocal = _localRegistered;
    final accountSwitch = priorAccount != null && priorAccount != accountId;
    if (accountSwitch) {
      if (!await _unregisterCurrent(clearLocalOnFailure: false)) {
        state = _priorState;
        notice =
            '$pushUnregisterUnconfirmedLabel '
            'Account switch was not completed; previous '
            'registration kept so removal can be retried.';
        notifyListeners();
        return false;
      }
    }
    state = PushRegistrationState.registering;
    notifyListeners();
    try {
      await backend!.register(provider, token);
    } catch (_) {
      if (accountSwitch) {
        // Previous registration was already removed above.
        _clearLocal();
        state = PushRegistrationState.failed;
        notice =
            'Push registration failed. The previous '
            'registration was removed and nothing is now '
            'registered.';
      } else if (priorProvider != null || priorLocal) {
        // Failed re-register: previous handle retained.
        state = _priorState;
        notice =
            'Push re-registration failed. Previous '
            'registration kept; no new token was stored on '
            'this device.';
      } else {
        _clearLocal();
        state = PushRegistrationState.failed;
        notice = 'Push registration failed. Nothing was registered.';
      }
      notifyListeners();
      return false;
    }
    // Success: keep provider/state only; the raw token goes
    // out of scope here and was never stored.
    _accountId = accountId;
    _backendProvider = provider;
    state = PushRegistrationState.registeredBackendNoDispatch;
    notice = pushRegisteredNoDispatchLabel;
    // Provider change: unregister the old provider now that
    // the new one is registered.
    if (!accountSwitch && priorProvider != null && priorProvider != provider) {
      try {
        await backend!.unregister(priorProvider);
      } catch (_) {
        notice =
            '$pushRegisteredNoDispatchLabel Removing the '
            'previous ${priorProvider.wire} registration '
            'could not be confirmed — it may still exist on '
            'the server.';
      }
    }
    // A superseded local/synthetic registration for the same
    // account is removed client-side too.
    if (!accountSwitch && priorLocal) {
      _localRegistered = false;
      try {
        await registry.unregister(accountId);
      } catch (_) {
        notice =
            '$notice Removing the previous local registration '
            'could not be confirmed.';
      }
    }
    notifyListeners();
    return true;
  }

  /// Local/synthetic registration path. The registry token
  /// value is discarded; only the fact of registration is
  /// kept. Switching account — or moving from a backend
  /// registration to the local path — unregisters the
  /// previous handle first and aborts honestly if that
  /// removal cannot be confirmed.
  Future<void> register({
    required String? accountId,
    required NotificationPermissionState permission,
  }) async {
    if (accountId == null || accountId.isEmpty) {
      _refuse('Sign in before registering for notifications.');
      return;
    }
    if (permission != NotificationPermissionState.granted) {
      _refuse('Notification permission is not granted.');
      return;
    }
    final priorAccount = _accountId;
    final hadPrior = hasRegistration;
    final needsUnregisterFirst =
        hadPrior && (priorAccount != accountId || _backendProvider != null);
    var priorRemoved = false;
    if (needsUnregisterFirst) {
      if (!await _unregisterCurrent(clearLocalOnFailure: false)) {
        state = _priorState;
        notice =
            '$pushUnregisterUnconfirmedLabel '
            'New registration was not attempted; previous '
            'registration kept so removal can be retried.';
        notifyListeners();
        return;
      }
      priorRemoved = true;
    }
    state = PushRegistrationState.registering;
    notifyListeners();
    try {
      final token = await registry.register(accountId);
      if (token == null || token.isEmpty) {
        throw StateError('registry returned no token');
      }
      // Token value intentionally discarded, not retained.
      _accountId = accountId;
      _localRegistered = true;
      state = registry.isSynthetic
          ? PushRegistrationState.registeredSynthetic
          : PushRegistrationState.unavailable;
      notice = registry.isSynthetic
          ? 'Registered (synthetic). No push will be delivered.'
          : 'Push provider is not configured in this build.';
    } catch (_) {
      if (hadPrior && !priorRemoved) {
        state = _priorState;
        notice =
            'Push re-registration failed. Previous '
            'registration kept.';
      } else {
        _clearLocal();
        state = PushRegistrationState.failed;
        notice = priorRemoved
            ? 'Push registration failed. The previous '
                  'registration was removed and nothing is now '
                  'registered.'
            : 'Push registration failed. Nothing was registered.';
      }
    }
    notifyListeners();
  }

  /// Rotate the token.
  ///
  /// Backend-registered: rotation must re-register with the
  /// backend using a fresh real provider token
  /// ([newToken], [tokenIsSynthetic] false); without one it
  /// reports unavailable and keeps the previous backend
  /// handle — it never silently falls back to synthetic-only
  /// rotation while claiming to be backend-registered. The
  /// new raw token is discarded after registration.
  ///
  /// Local/synthetic: rotates through the registry and
  /// discards the returned value. A failed rotation keeps
  /// the previous handle.
  Future<bool> rotate({String? newToken, bool tokenIsSynthetic = false}) async {
    final account = _accountId;
    if (account == null || !hasRegistration) {
      notice = 'Token rotation is unavailable: nothing is registered.';
      notifyListeners();
      return false;
    }
    final provider = _backendProvider;
    if (provider != null) {
      if (!backendEnabled ||
          newToken == null ||
          newToken.isEmpty ||
          tokenIsSynthetic) {
        state = PushRegistrationState.registeredBackendNoDispatch;
        notice =
            'Token rotation is unavailable in this build: a '
            'fresh provider token is required to re-register '
            'with the server, and synthetic rotation was not '
            'used. Previous backend registration kept.';
        notifyListeners();
        return false;
      }
      try {
        await backend!.register(provider, newToken);
      } catch (_) {
        state = PushRegistrationState.registeredBackendNoDispatch;
        notice =
            'Token rotation failed. Previous backend '
            'registration kept; no new token was stored on '
            'this device.';
        notifyListeners();
        return false;
      }
      state = PushRegistrationState.registeredBackendNoDispatch;
      notice =
          'Token rotated and re-registered with the lab '
          'server (token not stored on this device). No push '
          'provider is configured yet, so notifications will '
          'not arrive.';
      notifyListeners();
      return true;
    }
    try {
      final token = await registry.rotate(account);
      if (token == null || token.isEmpty) {
        throw StateError('registry returned no token');
      }
      // Rotated token value intentionally discarded.
      state = _priorState;
      notice = registry.isSynthetic
          ? 'Token rotated (synthetic). No push will be delivered.'
          : 'Token rotated.';
      notifyListeners();
      return true;
    } catch (_) {
      state = _priorState;
      notice = 'Token rotation failed. Previous registration kept.';
      notifyListeners();
      return false;
    }
  }

  /// Explicit unregister. Local state (account, provider,
  /// any local registration) always clears; returns whether
  /// removal was confirmed. On failure the notice says the
  /// server registration may still exist — it never claims
  /// notifications are guaranteed to stop.
  Future<bool> unregister() => _unregisterAndReport();

  /// Hook for sign-out: call BEFORE the session is ended
  /// where possible, so the backend unregister can still be
  /// authorised (best-effort; `logout_all` also deletes
  /// registrations server-side per contract). Always clears
  /// local token/provider/account state, even on failure.
  /// Returns whether removal was confirmed. Wiring this into
  /// auth is the auth owner's job; this is the clean API for
  /// it (also usable as a `Future<void> Function()` tear-off).
  Future<bool> unregisterForSignOut() => _unregisterAndReport();

  /// Hook for session revocation. If the session is already
  /// revoked the backend call may fail; local state still
  /// clears and the notice stays honest about the possible
  /// remaining server registration.
  Future<bool> unregisterForRevocation() => _unregisterAndReport();

  /// Hook for account switch: unregister the outgoing
  /// account before the incoming one registers. Local state
  /// always clears; check the return value / [notice] before
  /// claiming the old registration is gone.
  Future<bool> unregisterForAccountSwitch() => _unregisterAndReport();

  Future<bool> _unregisterAndReport() async {
    final hadRegistration = hasRegistration;
    final confirmed = await _unregisterCurrent(clearLocalOnFailure: true);
    state = PushRegistrationState.unregistered;
    if (!hadRegistration) {
      notice = 'Not registered for push on this device.';
    } else if (confirmed) {
      notice =
          'Unregistered. This device is no longer registered '
          'for push.';
    } else {
      notice = pushUnregisterUnconfirmedLabel;
    }
    notifyListeners();
    return confirmed;
  }

  void _clearLocal() {
    _backendProvider = null;
    _accountId = null;
    _localRegistered = false;
  }

  /// Attempt to remove the current handle. Returns true only
  /// when every removal that applies was confirmed. Local
  /// state clears on success, and also on failure when
  /// [clearLocalOnFailure] (sign-out/revoke/switch/explicit
  /// unregister — the token/provider must not survive into
  /// the next session). When it is false (re-register /
  /// switch-in-progress), the handle is retained so removal
  /// can be retried.
  Future<bool> _unregisterCurrent({required bool clearLocalOnFailure}) async {
    final account = _accountId;
    final provider = _backendProvider;
    final local = _localRegistered;
    var confirmed = true;
    if (provider != null) {
      if (backend == null) {
        confirmed = false;
      } else {
        try {
          await backend!.unregister(provider);
        } catch (_) {
          confirmed = false;
        }
      }
    }
    if (local && account != null) {
      try {
        await registry.unregister(account);
      } catch (_) {
        confirmed = false;
      }
    }
    if (confirmed || clearLocalOnFailure) _clearLocal();
    return confirmed;
  }
}
