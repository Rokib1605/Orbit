import 'dart:async';
import 'dart:math';

import 'package:flutter/material.dart';

/// MA13 — backend/network integration layer (Android side).
///
/// Contract source: `docs/ADDA_API_CONTRACT.md` on
/// `muse/adda-backend-next` (head 85b35f05 at fetch time; MB11–MB14):
/// RPC v1 envelope `POST /v1/rpc`, Bearer access, `{version,op,data}`
/// -> `{version,result}` or `{version,error:{code}}`; acting account
/// derived from token only; envelopes opaque (base64 is not
/// encryption); synthetic/loopback only until CP02 gates pass;
/// feature-gated ops return `unavailable`.
///
/// There is **no WebSocket contract** in backend docs at fetch time.
/// Current transport is HTTP RPC with `sync_all` long-poll
/// (waitMs 0–25000); [PollingSyncController] models that lifecycle.
/// Correlation ids are local diagnostics only — the contract does
/// not accept a correlation field (some ops require exact `data`),
/// so they are never injected into request data.

enum AddaEnvironment { lab, staging, production }

/// Fail-closed environment configuration.
///
/// Defaults are lab/loopback only. Staging/production require an
/// explicit https endpoint; production additionally requires an
/// explicit approval define, so a stray build can never silently
/// point at (or send credentials to) a production or experimental
/// server. Credential use requires exact environment match.
class EnvironmentConfig {
  final AddaEnvironment environment;
  final Uri endpoint;

  const EnvironmentConfig._(this.environment, this.endpoint);

  String get label => switch (environment) {
    AddaEnvironment.lab => 'Lab (loopback, synthetic)',
    AddaEnvironment.staging => 'Staging',
    AddaEnvironment.production => 'Production',
  };

  bool get isExperimental => environment != AddaEnvironment.production;

  /// A credential issued for [credentialEnvironment] may only be
  /// used against the identical environment.
  bool canUseCredential(AddaEnvironment credentialEnvironment) =>
      credentialEnvironment == environment;

  static EnvironmentConfig parse(Map<String, String> defines) {
    final name = (defines['ADDA_ENV'] ?? 'lab').trim().toLowerCase();
    final environment = switch (name) {
      'lab' || 'debug' => AddaEnvironment.lab,
      'staging' => AddaEnvironment.staging,
      'production' || 'prod' => AddaEnvironment.production,
      _ => throw const FormatException('Unknown ADDA_ENV value'),
    };
    final rawUrl = defines['ADDA_API_URL']?.trim();
    if (environment == AddaEnvironment.lab) {
      final endpoint = Uri.parse(
        (rawUrl == null || rawUrl.isEmpty) ? 'http://127.0.0.1:4197' : rawUrl,
      );
      _checkShape(endpoint);
      if (endpoint.scheme != 'http' ||
          !{'127.0.0.1', '::1'}.contains(endpoint.host) ||
          !endpoint.hasPort) {
        throw const FormatException(
          'Lab environment requires a literal loopback http endpoint '
          'with port (matches packages/network_dart transport)',
        );
      }
      return EnvironmentConfig._(environment, endpoint);
    }
    if (rawUrl == null || rawUrl.isEmpty) {
      throw FormatException(
        '${environment.name} requires explicit ADDA_API_URL (fail-closed)',
      );
    }
    final endpoint = Uri.parse(rawUrl);
    _checkShape(endpoint);
    if (endpoint.scheme != 'https' ||
        endpoint.host.isEmpty ||
        {'127.0.0.1', '::1', 'localhost'}.contains(endpoint.host) ||
        endpoint.host.endsWith('.invalid')) {
      throw FormatException(
        '${environment.name} requires a non-loopback https endpoint',
      );
    }
    if (environment == AddaEnvironment.production &&
        defines['ADDA_PRODUCTION_APPROVED'] != 'true') {
      throw const FormatException(
        'Production requires ADDA_PRODUCTION_APPROVED=true (fail-closed; '
        'no production deployment is approved yet)',
      );
    }
    return EnvironmentConfig._(environment, endpoint);
  }

  static void _checkShape(Uri endpoint) {
    if (endpoint.userInfo.isNotEmpty ||
        endpoint.hasQuery ||
        endpoint.hasFragment ||
        (endpoint.path.isNotEmpty && endpoint.path != '/')) {
      throw const FormatException(
        'Endpoint must be scheme://host[:port] with no credentials, '
        'path, query or fragment',
      );
    }
  }

  /// Compile-time defines: `--dart-define=ADDA_ENV=staging
  /// --dart-define=ADDA_API_URL=https://…`.
  factory EnvironmentConfig.fromDefines() => parse(const {
    'ADDA_ENV': String.fromEnvironment('ADDA_ENV', defaultValue: 'lab'),
    'ADDA_API_URL': String.fromEnvironment('ADDA_API_URL'),
    'ADDA_PRODUCTION_APPROVED': String.fromEnvironment(
      'ADDA_PRODUCTION_APPROVED',
    ),
  });
}

/// MA36 central prototype-flag resolver. Every unreviewed /
/// prototype feature (backend meetups, backend history, MLS
/// `a05`, device-approval lab) resolves through here keyed off
/// [EnvironmentConfig]: lab/staging are opt-in (default off),
/// production is FORCED OFF regardless of what any flag
/// constructor requested. MA63: backend flag ids
/// (`b01`/`b03`/`b05`/`b06`/`b07`/`a07`/`a05`/`core`) live in
/// `feature_flags.dart` (`FlagMirror`, stricter: `a05` lab
/// only, staging `core` needs the synthetic ack); per-feature
/// flag classes resolve through [prototypeEnabled] below.
class PrototypeFlagResolver {
  final EnvironmentConfig config;
  const PrototypeFlagResolver(this.config);

  bool resolve(bool requested) =>
      requested && config.environment != AddaEnvironment.production;

  /// MA63: [environment] can only narrow, never widen — a
  /// production-configured resolver stays forced off even if
  /// asked to resolve as lab/staging.
  bool resolveIn(AddaEnvironment environment, bool requested) =>
      resolve(requested) && environment != AddaEnvironment.production;
}

/// Convenience for flag classes that carry their environment.
bool prototypeEnabled(AddaEnvironment environment, bool requested) =>
    requested && environment != AddaEnvironment.production;

enum ApiErrorKind {
  authRequired,
  sessionRevoked,
  forbidden,
  validation,
  conflict,
  rateLimited,
  unsupported,
  server,
  network,
  timeout,
  cancelled,
  badResponse,
  staleAccount,
}

/// Structured API error mapped from contract error codes
/// (ADDA_API_CONTRACT.md) plus local transport failures.
class ApiException implements Exception {
  final String code;
  final ApiErrorKind kind;
  final int? status;
  final String? correlationId;

  const ApiException(
    this.code, {
    required this.kind,
    this.status,
    this.correlationId,
  });

  /// Only transient failures are retryable, and only for idempotent
  /// ops (enforced by [AddaRpcGateway]). Auth/validation/conflict
  /// are never retried automatically.
  bool get isTransient => switch (kind) {
    ApiErrorKind.network ||
    ApiErrorKind.timeout ||
    ApiErrorKind.server ||
    ApiErrorKind.rateLimited => true,
    _ => false,
  };

  factory ApiException.fromCode(String rawCode, {String? correlationId}) {
    // MA41: a server-supplied "code" is untrusted text that
    // reaches UI and diagnostics. Only machine-shaped codes
    // pass through; anything else (spaces, control chars,
    // oversized, secret-shaped) collapses to bad_response.
    final code = RegExp(r'^[a-z][a-z0-9_]{0,63}$').hasMatch(rawCode)
        ? rawCode
        : 'bad_response';
    final (kind, status) = switch (code) {
      'sign_in' => (ApiErrorKind.authRequired, 401),
      // Not in the current contract (sign_in covers expiry and
      // revocation); mapped distinctly if the backend adds it.
      'session_revoked' => (ApiErrorKind.sessionRevoked, 401),
      'session_changed' => (ApiErrorKind.staleAccount, null),
      'unavailable' => (ApiErrorKind.forbidden, 403),
      'invalid_request' || 'bad_reply' => (ApiErrorKind.validation, 400),
      'invite_unavailable' ||
      'last_device' ||
      'roster_changed' ||
      'cursor_ahead' ||
      'id_conflict' ||
      'room_conflict' ||
      'room_full' => (ApiErrorKind.conflict, 409),
      'invite_limit' || 'rate_limited' => (ApiErrorKind.rateLimited, 429),
      'unsupported_version' ||
      'unsupported_operation' => (ApiErrorKind.unsupported, 400),
      'internal_error' => (ApiErrorKind.server, 500),
      'network_unavailable' => (ApiErrorKind.network, null),
      'bad_response' => (ApiErrorKind.badResponse, null),
      'timeout' => (ApiErrorKind.timeout, null),
      'cancelled' => (ApiErrorKind.cancelled, null),
      _ => (ApiErrorKind.badResponse, null),
    };
    return ApiException(
      code,
      kind: kind,
      status: status,
      correlationId: correlationId,
    );
  }

  @override
  String toString() => 'ApiException($code, $kind)';
}

class CancellationSource {
  final _completer = Completer<void>();
  bool get isCancelled => _completer.isCompleted;
  CancellationToken get token => CancellationToken._(_completer.future);
  void cancel() {
    if (!_completer.isCompleted) _completer.complete();
  }
}

class CancellationToken {
  final Future<void> _whenCancelled;
  const CancellationToken._(this._whenCancelled);
}

/// Credential access seam. Real storage is MA15 (Keystore-wrapped);
/// the in-memory implementation is for tests/preview only and must
/// never hold production credentials.
abstract interface class CredentialProvider {
  Future<String?> accessToken();
  Future<void> clear();
}

class InMemoryCredentialProvider implements CredentialProvider {
  String? _token;
  InMemoryCredentialProvider([this._token]);
  @override
  Future<String?> accessToken() async => _token;
  @override
  Future<void> clear() async => _token = null;
}

typedef RpcTransport =
    Future<dynamic> Function(String op, Map<String, dynamic> data);
typedef Sleeper = Future<void> Function(Duration);

/// Read-only / idempotent ops safe to retry automatically.
/// `send` is idempotent on (sender, clientId) per MB14, but retry
/// of sends belongs to the durable outbox (MA18), not here.
const idempotentOps = <String>{
  'friends',
  'rooms',
  'inbox',
  'sync_all',
  'sync',
  'history',
  'devices',
  'sessions_list',
  'chat_pref_list',
  'saved_list',
  'availability_friends',
  'attachment_list',
  'call_state',
  'room_state',
  'schedule_list',
  'poll_get',
};

/// RPC gateway: timeout, cancellation, structured errors, bounded
/// retry for idempotent ops, account-generation stale guard, and
/// auth/revocation callbacks. Wraps the existing typed client via
/// `rpcFromNetworkClient` (connected.dart) in production paths.
class AddaRpcGateway {
  final RpcTransport _transport;
  final Sleeper _sleep;
  final Random _random;
  final Duration timeout;
  final int maxAttempts;
  final void Function()? onAuthRequired;
  final void Function()? onSessionRevoked;

  int _generation = 0;
  String? _accountId;
  int _correlationCounter = 0;

  AddaRpcGateway(
    this._transport, {
    Sleeper? sleep,
    Random? random,
    this.timeout = const Duration(seconds: 20),
    this.maxAttempts = 3,
    this.onAuthRequired,
    this.onSessionRevoked,
  }) : _sleep = sleep ?? Future.delayed,
       _random = random ?? Random();

  String? get accountId => _accountId;

  /// Switching accounts invalidates every in-flight response.
  void setAccount(String? accountId) {
    _accountId = accountId;
    _generation++;
  }

  String _nextCorrelationId() =>
      'req-${++_correlationCounter}-${_random.nextInt(1 << 30).toRadixString(36)}';

  Future<dynamic> call(
    String op,
    Map<String, dynamic> data, {
    CancellationToken? cancel,
    bool? idempotent,
  }) async {
    final generation = _generation;
    final correlationId = _nextCorrelationId();
    final canRetry = idempotent ?? idempotentOps.contains(op);
    var attempt = 0;
    while (true) {
      attempt++;
      try {
        final future = _transport(op, data);
        final result = await _race(future, cancel);
        if (generation != _generation) {
          throw ApiException.fromCode(
            'session_changed',
            correlationId: correlationId,
          );
        }
        return result;
      } catch (error) {
        final apiError = _map(error, correlationId);
        if (generation != _generation &&
            apiError.kind != ApiErrorKind.staleAccount) {
          throw ApiException.fromCode(
            'session_changed',
            correlationId: correlationId,
          );
        }
        if (apiError.kind == ApiErrorKind.authRequired) {
          onAuthRequired?.call();
        }
        if (apiError.kind == ApiErrorKind.sessionRevoked) {
          onSessionRevoked?.call();
        }
        final retry = canRetry && apiError.isTransient && attempt < maxAttempts;
        if (!retry) throw apiError;
        // REV-02: a 429 (rate_limited) backs off in seconds,
        // not milliseconds — session refresh / idempotent reads
        // must not hammer a rate-limited backend.
        final backoff = apiError.kind == ApiErrorKind.rateLimited
            ? Duration(
                seconds: (5 << (attempt - 1)).clamp(5, 30),
                milliseconds: _random.nextInt(500),
              )
            : Duration(
                milliseconds: (250 << (attempt - 1)) + _random.nextInt(150),
              );
        await _sleep(backoff);
        if (generation != _generation) {
          throw ApiException.fromCode(
            'session_changed',
            correlationId: correlationId,
          );
        }
      }
    }
  }

  Future<dynamic> _race(Future<dynamic> future, CancellationToken? cancel) {
    final timed = future.timeout(
      timeout,
      onTimeout: () => throw ApiException.fromCode('timeout'),
    );
    if (cancel == null) return timed;
    return Future.any([
      timed,
      cancel._whenCancelled.then<dynamic>(
        (_) => throw ApiException.fromCode('cancelled'),
      ),
    ]);
  }

  ApiException _map(Object error, String correlationId) {
    if (error is ApiException) {
      return ApiException(
        error.code,
        kind: error.kind,
        status: error.status,
        correlationId: correlationId,
      );
    }
    // ConnectedFailure / NetworkFailure both carry a String `code`.
    try {
      final code = (error as dynamic).code;
      if (code is String) {
        return ApiException.fromCode(code, correlationId: correlationId);
      }
    } catch (_) {
      // Fall through to network mapping.
    }
    return ApiException.fromCode(
      'network_unavailable',
      correlationId: correlationId,
    );
  }
}

/// Validate an RPC v1 envelope. Unknown fields are tolerated
/// (additive contract); wrong version or result/error ambiguity
/// is rejected. Returns the result value.
dynamic validateRpcEnvelope(Object? reply) {
  if (reply is! Map) throw ApiException.fromCode('bad_response');
  if (reply['version'] != 1) {
    throw ApiException.fromCode('unsupported_version');
  }
  final hasResult = reply.containsKey('result');
  final error = reply['error'];
  if (hasResult == (error != null)) {
    throw ApiException.fromCode('bad_response');
  }
  if (error != null) {
    final code = error is Map ? error['code'] : null;
    throw ApiException.fromCode(code is String ? code : 'bad_response');
  }
  return reply['result'];
}

/// MA41: strict ISO-8601 timestamp with explicit timezone.
/// [DateTime.tryParse] alone normalizes overflow values
/// (`2026-13-40T25:61:61+99:99` becomes a different valid
/// date), so every component range is validated first and
/// anything else returns null (fail closed, never guessed).
DateTime? parseStrictIso8601(String value) {
  final m = RegExp(
    r'^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})'
    r'(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})$',
  ).firstMatch(value);
  if (m == null) return null;
  final year = int.parse(m.group(1)!);
  final month = int.parse(m.group(2)!);
  final day = int.parse(m.group(3)!);
  final hour = int.parse(m.group(4)!);
  final minute = int.parse(m.group(5)!);
  final second = m.group(6) == null ? 0 : int.parse(m.group(6)!);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) {
    return null;
  }
  if (day < 1 || day > DateTime.utc(year, month + 1, 0).day) return null;
  final offset = m.group(7)!;
  if (offset != 'Z') {
    final digits = offset.substring(1).replaceAll(':', '');
    final offHour = int.parse(digits.substring(0, 2));
    final offMinute = int.parse(digits.substring(2));
    // Real-world UTC offsets span -12:00..+14:00.
    if (offMinute > 59 || offHour * 60 + offMinute > 14 * 60) return null;
  }
  return DateTime.tryParse(value);
}

/// MA41: C0/C1 control characters (incl. NUL, ESC, DEL) have
/// no place in ids, labels or tokens from the wire; they are
/// a log/UI injection vector and fail closed at parse time.
bool hasControlChars(String value) =>
    value.runes.any((r) => r < 0x20 || r == 0x7f || (r >= 0x80 && r <= 0x9f));

/// Opaque pagination cursor sanity (contract: opaque, bounded).
bool isValidPageCursor(Object? cursor) =>
    cursor == null ||
    (cursor is String &&
        cursor.isNotEmpty &&
        cursor.length <= 512 &&
        !cursor.contains(RegExp(r'[\s\x00-\x1f]')));

/// Bounded duplicate-event filter (event ids / room:seq keys).
class EventDedupe {
  final int capacity;
  final _seen = <String>{};
  final _order = <String>[];
  EventDedupe({this.capacity = 2000});

  /// True if [id] is new and should be processed.
  bool accept(String id) {
    if (_seen.contains(id)) return false;
    _seen.add(id);
    _order.add(id);
    if (_order.length > capacity) {
      _seen.remove(_order.removeAt(0));
    }
    return true;
  }

  void clear() {
    _seen.clear();
    _order.clear();
  }
}

enum AddaConnectionState {
  connecting,
  connected,
  reconnecting,
  offline,
  authRequired,
  sessionRevoked,
  unavailable,
}

/// Connection-state model with quiet indicators: brief
/// interruptions do not surface a banner (hysteresis); auth and
/// revocation surface immediately. `connected` is claimed only
/// after a verified round-trip ([markVerifiedLive]).
class ConnectionMonitor extends ChangeNotifier {
  final DateTime Function() _now;
  final Duration bannerAfter;
  AddaConnectionState _state = AddaConnectionState.connecting;
  DateTime? _degradedSince;

  ConnectionMonitor({
    DateTime Function()? now,
    this.bannerAfter = const Duration(seconds: 3),
  }) : _now = now ?? DateTime.now;

  AddaConnectionState get state => _state;

  bool get bannerVisible => switch (_state) {
    AddaConnectionState.authRequired ||
    AddaConnectionState.sessionRevoked ||
    AddaConnectionState.unavailable => true,
    AddaConnectionState.reconnecting || AddaConnectionState.offline =>
      _degradedSince != null &&
          _now().difference(_degradedSince!) >= bannerAfter,
    _ => false,
  };

  String get label => switch (_state) {
    AddaConnectionState.connecting => 'Connecting…',
    AddaConnectionState.connected => 'Connected',
    AddaConnectionState.reconnecting => 'Reconnecting…',
    AddaConnectionState.offline => 'Offline',
    AddaConnectionState.authRequired => 'Sign-in required',
    AddaConnectionState.sessionRevoked => 'Session ended',
    AddaConnectionState.unavailable => 'Service unavailable',
  };

  void _set(AddaConnectionState next) {
    if (next == AddaConnectionState.reconnecting ||
        next == AddaConnectionState.offline) {
      _degradedSince ??= _now();
    } else {
      _degradedSince = null;
    }
    if (_state != next) {
      _state = next;
      notifyListeners();
    }
  }

  void markConnecting() => _set(AddaConnectionState.connecting);
  void markVerifiedLive() => _set(AddaConnectionState.connected);
  void markReconnecting() => _set(AddaConnectionState.reconnecting);
  void markOffline() => _set(AddaConnectionState.offline);
  void markAuthRequired() => _set(AddaConnectionState.authRequired);
  void markRevoked() => _set(AddaConnectionState.sessionRevoked);
  void markUnavailable() => _set(AddaConnectionState.unavailable);

  /// Re-evaluate hysteresis (call from a UI timer while degraded).
  void tick() => notifyListeners();
}

/// Long-poll sync lifecycle (current transport; no WebSocket
/// contract exists). Dedupes event ids, backs off on failure,
/// discards stale-account results, stops cleanly.
class PollingSyncController {
  final Future<List<String>> Function() _fetchEventIds;
  final void Function(List<String> newIds) _onEvents;
  final Sleeper _sleep;
  final EventDedupe dedupe = EventDedupe();
  bool _running = false;
  int _generation = 0;
  int failures = 0;

  PollingSyncController({
    required Future<List<String>> Function() fetchEventIds,
    required void Function(List<String> newIds) onEvents,
    Sleeper? sleep,
  }) : _fetchEventIds = fetchEventIds,
       _onEvents = onEvents,
       _sleep = sleep ?? Future.delayed;

  bool get isRunning => _running;

  void invalidateAccount() {
    _generation++;
    dedupe.clear();
  }

  Future<void> runOnce() async {
    final generation = _generation;
    final ids = await _fetchEventIds();
    if (generation != _generation) return; // stale account: discard
    final fresh = ids.where(dedupe.accept).toList();
    failures = 0;
    if (fresh.isNotEmpty) _onEvents(fresh);
  }

  Future<void> start() async {
    if (_running) return;
    _running = true;
    while (_running) {
      try {
        await runOnce();
      } catch (_) {
        failures++;
        final backoff = Duration(seconds: min(30, 1 << min(failures, 5)));
        await _sleep(backoff);
      }
    }
  }

  void stop() => _running = false;
}

/// Dev/environment label. Shown in lab/staging builds so synthetic
/// or staging data is never mistaken for production.
class EnvironmentBadge extends StatelessWidget {
  final EnvironmentConfig config;
  const EnvironmentBadge({super.key, required this.config});

  @override
  Widget build(BuildContext context) {
    if (config.environment == AddaEnvironment.production) {
      return const SizedBox.shrink();
    }
    return Chip(
      avatar: const Icon(Icons.science_outlined, size: 16),
      label: Text(config.label),
      visualDensity: VisualDensity.compact,
    );
  }
}

/// Quiet connection indicator: dot + label, banner only when the
/// monitor's hysteresis says the interruption is not brief.
class ConnectionIndicator extends StatelessWidget {
  final ConnectionMonitor monitor;
  const ConnectionIndicator({super.key, required this.monitor});

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: monitor,
      builder: (context, _) {
        final color = switch (monitor.state) {
          AddaConnectionState.connected => Colors.green,
          AddaConnectionState.connecting ||
          AddaConnectionState.reconnecting => Colors.orange,
          _ => Colors.red,
        };
        return Semantics(
          label: 'Connection: ${monitor.label}',
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 8,
                height: 8,
                decoration: BoxDecoration(color: color, shape: BoxShape.circle),
              ),
              const SizedBox(width: 6),
              Text(monitor.label),
            ],
          ),
        );
      },
    );
  }
}
