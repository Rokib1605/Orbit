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
    final page = await call('sync', {
      'room': room,
      'after': after,
      'limit': limit,
    });
    if (page is! Json) throw const NetworkFailure('bad_response');
    return _validatePage(page, room, after);
  }

  Future<Json> inbox({int limit = 20, String? cursor}) async {
    if (limit < 1 || limit > 50) throw const NetworkFailure('invalid_request');
    final page = await call('inbox', {'limit': limit, 'cursor': cursor});
    if (page is! Json ||
        page['rooms'] is! List ||
        (page['nextCursor'] != null && page['nextCursor'] is! String)) {
      throw const NetworkFailure('bad_response');
    }
    final rooms = page['rooms'] as List;
    final seen = <String>{};
    if (rooms.length > limit) throw const NetworkFailure('bad_response');
    for (final room in rooms) {
      if (room is! Json ||
          room['room'] is! String ||
          !seen.add(room['room'] as String) ||
          !const {'direct', 'group'}.contains(room['kind']) ||
          room['rev'] is! int ||
          room['rev'] < 1 ||
          room['seq'] is! int ||
          room['floor'] is! int ||
          room['floor'] < 0 ||
          room['seq'] < room['floor'] ||
          room['unread'] is! int ||
          room['unread'] < 0 ||
          room['members'] is! List ||
          !(room['members'] as List).every((id) => id is String)) {
        throw const NetworkFailure('bad_response');
      }
    }
    return page;
  }

  /// Validate every room before exposing any part of this batch to the UI.
  Future<Json> syncAll(
    Map<String, int> cursors, {
    int? limit,
    int waitMs = 0,
  }) async {
    final requested = Map<String, int>.unmodifiable(cursors);
    final bound =
        limit ??
        (requested.isEmpty ? 50 : (200 ~/ requested.length).clamp(1, 50));
    if (requested.length > 20 ||
        bound < 1 ||
        bound > 100 ||
        requested.length * bound > 200 ||
        waitMs < 0 ||
        waitMs > 25000 ||
        requested.values.any((n) => n < 0 || n > 2147483647)) {
      throw const NetworkFailure('invalid_request');
    }
    final batch = await call('sync_all', {
      'cursors': requested,
      'limit': bound,
      'waitMs': waitMs,
    });
    if (batch is! Json || batch['rooms'] is! Json)
      throw const NetworkFailure('bad_response');
    final rooms = batch['rooms'] as Json;
    if (rooms.length != requested.length)
      throw const NetworkFailure('bad_response');
    for (final entry in requested.entries) {
      final page = rooms[entry.key];
      if (page is! Json) throw const NetworkFailure('bad_response');
      if (page['error'] is String && page.length == 1) continue;
      if (page.containsKey('error') ||
          page['rev'] is! int ||
          page['rev'] < 1 ||
          page['receipts'] is! List)
        throw const NetworkFailure('bad_response');
      _validatePage(page, entry.key, entry.value);
      if ((page['events'] as List).length > bound)
        throw const NetworkFailure('bad_response');
    }
    return batch;
  }

  Json _validatePage(Json page, String room, int after) {
    final floor = page['floor'], events = page['events'];
    if (floor is! int ||
        floor < 0 ||
        events is! List ||
        page['more'] is! bool) {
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

  // B07 chat controls (synced prefs; drafts stay local-only).
  Future<Json> setChatPref(
    String room, {
    bool? pinned,
    bool? archived,
    bool? readReceipts,
    DateTime? muteUntil,
    bool clearMute = false,
    int? expectedVersion,
  }) async =>
      await call('chat_pref_set', {
            'room': room,
            if (pinned != null) 'pinned': pinned,
            if (archived != null) 'archived': archived,
            if (readReceipts != null) 'readReceipts': readReceipts,
            if (clearMute) 'muteUntil': null,
            if (muteUntil != null)
              'muteUntil': muteUntil.toUtc().toIso8601String(),
            if (expectedVersion != null) 'expectedVersion': expectedVersion,
          })
          as Json;

  Future<List<Json>> chatPrefs() async {
    final prefs = await call('chat_pref_list');
    if (prefs is! List || prefs.any((e) => e is! Json)) {
      throw const NetworkFailure('bad_response');
    }
    return prefs.cast<Json>();
  }

  Future<Json> setSaved(String room, String eventId, bool saved) async =>
      await call('saved_set', {
            'room': room,
            'eventId': eventId,
            'saved': saved,
          })
          as Json;

  Future<List<Json>> savedMessages() async {
    final saved = await call('saved_list');
    if (saved is! List || saved.any((e) => e is! Json)) {
      throw const NetworkFailure('bad_response');
    }
    return saved.cast<Json>();
  }

  // B03/B04 call signalling (no media/SDP/credentials here).
  Future<Json> callInvite(String callee, {bool video = false}) async =>
      await call('call_invite', {'callee': callee, 'video': video}) as Json;

  Future<Json?> incomingCall() async {
    final result = await call('call_incoming') as Json;
    return result['call'] as Json?;
  }

  Future<Json> callAccept(String id, {bool cameraConsent = false}) async =>
      await call('call_accept', {
            'id': id,
            if (cameraConsent) 'cameraConsent': true,
          })
          as Json;

  Future<Json> callDecline(String id) async =>
      await call('call_decline', {'id': id}) as Json;

  Future<Json> callHangup(String id) async =>
      await call('call_hangup', {'id': id}) as Json;

  Future<Json> callState(String id) async =>
      await call('call_state', {'id': id}) as Json;

  // B05 availability / quiet hours.
  Future<Json> setAvailability(
    String status,
    int ttlMinutes, {
    int? quietStart,
    int? quietEnd,
  }) async =>
      await call('availability_set', {
            'status': status,
            'ttlMinutes': ttlMinutes,
            if (quietStart != null) 'quietStart': quietStart,
            if (quietEnd != null) 'quietEnd': quietEnd,
          })
          as Json;

  Future<List<Json>> friendsAvailability() async {
    final list = await call('availability_friends');
    if (list is! List || list.any((e) => e is! Json)) {
      throw const NetworkFailure('bad_response');
    }
    return list.cast<Json>();
  }

  // A07 attachment manifest (metadata only, no content).
  Future<Json> reserveAttachment(
    String room,
    String blobRef,
    int sizeBytes,
    String kind, {
    String? sha256,
  }) async =>
      await call('attachment_reserve', {
            'room': room,
            'blobRef': blobRef,
            'sizeBytes': sizeBytes,
            'kind': kind,
            if (sha256 != null) 'sha256': sha256,
          })
          as Json;

  Future<Json> completeAttachment(String id, String sha256) async {
    if (!RegExp(r'^[A-Za-z0-9_-]{43}$').hasMatch(sha256)) {
      throw const NetworkFailure('invalid_request');
    }
    return await call('attachment_complete', {'id': id, 'sha256': sha256})
        as Json;
  }

  Future<List<Json>> attachments(String room) async {
    final list = await call('attachment_list', {'room': room});
    if (list is! List || list.any((e) => e is! Json)) {
      throw const NetworkFailure('bad_response');
    }
    return list.cast<Json>();
  }

  /// Invalidate local access before waiting for the network. Only a successful
  /// return confirms account-wide logout. Erase persisted credentials separately.
  Future<int> logoutAll() async {
    final access = _access;
    if (access == null) throw const NetworkFailure('sign_in');
    close();
    final request = NetworkClient(access, _transport);
    try {
      final result = await request.call('logout_all');
      if (result is! Json) throw const NetworkFailure('bad_response');
      final ended = result['ended'];
      if (ended is! int || ended < 1) {
        throw const NetworkFailure('bad_response');
      }
      return ended;
    } finally {
      request.close();
    }
  }

  void close() => _access = null;
}
