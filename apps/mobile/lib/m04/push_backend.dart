import '../core/network.dart';

/// MA37 — Push registration adapter (flag `a07` backend-side).
///
/// Contract (docs/ADDA_API_CONTRACT.md, integration-next
/// b6c034a4): `push_register` data exact
/// `{provider:"fcm"|"apns"|"webpush", token}` (token 16–512
/// chars), result exact `{provider, registered:true}`; token
/// stored hashed only and NO provider dispatch exists yet —
/// registration does not mean notifications will arrive.
/// `push_unregister` data exact `{provider}`, result exact
/// `{provider, registered:false}`. Push payloads, when a
/// provider lands, are wake-up only, never message content.
///
/// HONESTY: client flag default off; synthetic tokens are
/// never sent to the backend; no delivery/provider claim is
/// made anywhere. `logout_all` deletes registrations
/// server-side; the client also unregisters best-effort first
/// (see AuthSessionController.onBeforeLogoutAll wiring).

const pushBackendOffLabel =
    'Push registration is off in this build — no notifications '
    'will be delivered';
const pushRegisteredNoDispatchLabel =
    'Registered with the lab server. No push provider is '
    'configured yet, so notifications will not arrive.';

enum PushProvider {
  fcm('fcm'),
  apns('apns'),
  webpush('webpush');

  final String wire;
  const PushProvider(this.wire);
}

class PushBackendFlags {
  final bool backendPush;
  final AddaEnvironment environment;
  const PushBackendFlags({
    this.backendPush = false,
    this.environment = AddaEnvironment.lab,
  });

  factory PushBackendFlags.forEnvironment(
    EnvironmentConfig config, {
    bool requested = false,
  }) =>
      PushBackendFlags(backendPush: requested, environment: config.environment);

  bool get effectiveBackendPush => prototypeEnabled(environment, backendPush);
}

class PushBackendUnavailable implements Exception {
  final String message;
  const PushBackendUnavailable(this.message);
  @override
  String toString() => message;
}

class BackendPushRepository {
  final AddaRpcGateway gateway;
  BackendPushRepository(this.gateway);

  static const minTokenChars = 16;
  static const maxTokenChars = 512;

  Future<void> register(PushProvider provider, String token) async {
    if (token.length < minTokenChars || token.length > maxTokenChars) {
      throw const PushBackendUnavailable(
        'Push token must be 16–512 characters',
      );
    }
    // MA41: whitespace/control characters in a token are a
    // header/log injection vector; real provider tokens
    // never contain them.
    if (hasControlChars(token) || token.contains(RegExp(r'\s'))) {
      throw const PushBackendUnavailable('Push token is malformed');
    }
    final raw = await gateway.call('push_register', {
      'provider': provider.wire,
      'token': token,
    });
    _requireExact(raw, provider, true);
  }

  Future<void> unregister(PushProvider provider) async {
    final raw = await gateway.call('push_unregister', {
      'provider': provider.wire,
    });
    _requireExact(raw, provider, false);
  }

  void _requireExact(Object? raw, PushProvider provider, bool registered) {
    if (raw is! Map ||
        raw.length != 2 ||
        raw['provider'] != provider.wire ||
        raw['registered'] != registered) {
      throw const PushBackendUnavailable(
        'Malformed push registration response',
      );
    }
  }
}
