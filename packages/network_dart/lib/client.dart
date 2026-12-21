typedef Json = Map<String, dynamic>;
typedef Transport = Future<Json> Function(String access, Json request);

final class NetworkFailure implements Exception {
  final String code;
  const NetworkFailure(this.code);
}

/// Transport-neutral v1 contract. No endpoint, provider, token persistence,
/// cryptography or UI in this package. App integration needs reviewed device
/// proof and packet encryption. Keep fixture use isolated from real accounts.
final class NetworkClient {
  final Transport _transport;
  String? _access;

  NetworkClient(String access, this._transport) : _access = access;

  Future<dynamic> call(String op, [Json data = const {}]) async {
    final access = _access;
    if (access == null) throw const NetworkFailure('sign_in');
    final reply = await _transport(access, {
      'version': 1,
      'op': op,
      'data': data,
    });
    if (_access != access) throw const NetworkFailure('session_changed');
    if (reply['version'] != 1) throw const NetworkFailure('bad_response');
    if (reply['error'] case final Json error) {
      final code = error['code'];
      if (code == 'sign_in') _access = null;
      throw NetworkFailure(code is String ? code : 'bad_response');
    }
    if (!reply.containsKey('result')) {
      throw const NetworkFailure('bad_response');
    }
    return reply['result'];
  }

  Future<Json> send(
    String room,
    int rev,
    String clientId,
    String envelope, {
    String? reply,
  }) async =>
      await call('send', {
            'room': room,
            'rev': rev,
            'clientId': clientId,
            'envelope': envelope,
            if (reply != null) 'reply': reply,
          })
          as Json;

  Future<Json> edit(
    String room,
    int rev,
    String clientId,
    String envelope,
    String target,
  ) async =>
      await call('edit', {
            'room': room,
            'rev': rev,
            'clientId': clientId,
            'envelope': envelope,
            'target': target,
          })
          as Json;

  Future<Json> deleteMessage(
    String room,
    int rev,
    String clientId,
    String target,
  ) async =>
      await call('delete', {
            'room': room,
            'rev': rev,
            'clientId': clientId,
            'target': target,
          })
          as Json;

  Future<Json> heart(
    String room,
    int rev,
    String clientId,
    String target, {
    required bool active,
  }) async =>
      await call('heart', {
            'room': room,
            'rev': rev,
            'clientId': clientId,
            'target': target,
            'active': active,
          })
          as Json;

  Future<Json> sync(String room, int after, {int limit = 50}) async {
    final page =
        await call('sync', {'room': room, 'after': after, 'limit': limit})
            as Json;
    final floor = page['floor'], events = page['events'];
    if (floor is! int || events is! List || page['more'] is! bool) {
      throw const NetworkFailure('bad_response');
    }
    var cursor = after > floor ? after : floor;
    for (final event in events) {
      cursor++;
      if (event is! Json || event['room'] != room || event['seq'] != cursor) {
        throw const NetworkFailure('sync_gap');
      }
    }
    if (page['next'] != cursor || (events.isEmpty && page['more'] == true)) {
      throw const NetworkFailure('sync_gap');
    }
    return page;
  }

  // B01 presence/typing (experimental, synthetic until gates pass).
  Future<void> setPresence({required bool visible}) async {
    await call('presence_set', {'visible': visible});
  }

  Future<void> setTyping(String room) async {
    await call('typing_set', {'room': room});
  }

  Future<void> clearTyping(String room) async {
    await call('typing_clear', {'room': room});
  }

  Future<({List<String> typing, List<String> online})> roomState(
    String room,
  ) async {
    final state = await call('room_state', {'room': room}) as Json;
    List<String> ids(String key) {
      final value = state[key];
      if (value is! List || value.any((e) => e is! String)) {
        throw const NetworkFailure('bad_response');
      }
      return value.cast<String>();
    }

    return (typing: ids('typing'), online: ids('online'));
  }

  // B06 scheduled queue (experimental server prototype; envelope is
  // opaque, base64 is not encryption).
  Future<Json> schedule(
    String room,
    String clientId,
    String envelope,
    DateTime sendAt, {
    String? reply,
  }) async =>
      await call('schedule', {
            'room': room,
            'clientId': clientId,
            'envelope': envelope,
            'sendAt': sendAt.toUtc().toIso8601String(),
            if (reply != null) 'reply': reply,
          })
          as Json;

  Future<Json> reschedule(String id, DateTime sendAt) async =>
      await call('schedule_reschedule', {
            'id': id,
            'sendAt': sendAt.toUtc().toIso8601String(),
          })
          as Json;

  Future<Json> cancelScheduled(String id) async =>
      await call('schedule_cancel', {'id': id}) as Json;

  Future<List<Json>> scheduled() async {
    final jobs = await call('schedule_list');
    if (jobs is! List || jobs.any((e) => e is! Json)) {
      throw const NetworkFailure('bad_response');
    }
    return jobs.cast<Json>();
  }

  void close() => _access = null;
}
