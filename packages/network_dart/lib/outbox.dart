import 'client.dart';

/// A single owner per scope. Replace must commit atomically or throw.
/// Real data requires a reviewed encrypted implementation. No token storage.
abstract interface class PacketStore {
  Future<List<Json>> load(String scope);
  Future<void> replace(String scope, List<Json> packets);
}

/// Bind to one authenticated session family. Reopen after token rotation.
final class Outbox {
  final NetworkClient _client;
  final PacketStore _store;
  final String _scope;
  final String _account;
  final String _device;
  bool _busy = false;
  bool _closed = false;

  Outbox._(this._client, this._store, this._scope, this._account, this._device);

  static Future<Outbox> open(NetworkClient client, PacketStore store) async {
    final data = await client.call('scope');
    if (data is! Json) throw const NetworkFailure('bad_response');
    final account = data['accountId'];
    final device = data['deviceId'];
    final family = data['sessionId'];
    final id = RegExp(r'^[a-f0-9-]{36}$');
    if (account is! String ||
        device is! String ||
        family is! String ||
        !id.hasMatch(account) ||
        !id.hasMatch(device) ||
        !id.hasMatch(family)) {
      throw const NetworkFailure('bad_response');
    }
    final scope = '$account.$device.$family';
    return Outbox._(client, store, scope, account, device);
  }

  Future<void> _run(Future<void> Function() work) async {
    if (_closed) throw const NetworkFailure('session_changed');
    if (_busy) throw const NetworkFailure('outbox_busy');
    _busy = true;
    try {
      await work();
    } finally {
      _busy = false;
    }
  }

  Future<void> enqueue(
    String room,
    int rev,
    String clientId,
    String envelope, {
    String? reply,
  }) => _run(() async {
    final packets = await _store.load(_scope);
    if (packets.length >= 100) throw const NetworkFailure('outbox_full');
    if (packets.any((p) => p['clientId'] == clientId)) {
      throw const NetworkFailure('id_conflict');
    }
    if (rev < 1 || envelope.isEmpty || envelope.length > 16384) {
      throw const NetworkFailure('invalid_request');
    }
    await _store.replace(_scope, [
      ...packets,
      {
        'room': room,
        'rev': rev,
        'clientId': clientId,
        'envelope': envelope,
        'reply': reply,
      },
    ]);
  });

  /// Stop on failure. A retry retains the exact id, revision and packet.
  Future<void> flush() => _run(() async {
    var packets = await _store.load(_scope);
    while (packets.isNotEmpty) {
      final p = packets.first;
      final ack = await _client.send(
        p['room'],
        p['rev'],
        p['clientId'],
        p['envelope'],
        reply: p['reply'],
      );
      final event = ack['event'];
      if (event is! Json ||
          event['kind'] != 'message' ||
          event['sender'] != _account ||
          event['deviceId'] != _device ||
          event['id'] is! String ||
          event['seq'] is! int ||
          ack['duplicate'] is! bool ||
          !p.keys.every((k) => event[k] == p[k])) {
        throw const NetworkFailure('bad_response');
      }
      packets = packets.sublist(1);
      await _store.replace(_scope, packets);
    }
  });

  /// Call on logout or confirmed revocation. Expired access alone can rotate.
  Future<void> purge() => _run(() async {
    await _store.replace(_scope, []);
    _closed = true;
  });
}
