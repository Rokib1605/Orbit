// Fixture-only Android integration boundary. The app supplies authentication
// and durable storage. Never put access or refresh tokens in the outbox.
import 'dart:convert';
import 'dart:math';
import 'meetup.dart';

typedef Json = Map<String, dynamic>;
typedef Rpc = Future<Json> Function(Json request);
typedef Save = Future<void> Function(String snapshot);

final class DeliveryFailure implements Exception {
  final String code;
  const DeliveryFailure(this.code);
  @override
  String toString() => 'DeliveryFailure($code)';
}

String newClientId() {
  final random = Random.secure();
  return List.generate(
    16,
    (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
  ).join();
}

final _uuid = RegExp(
  r'^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$',
);
final _clientId = RegExp(r'^[a-f0-9]{32}$');
void _require(bool value, String code) {
  if (!value) throw DeliveryFailure(code);
}

String encodeMessage(String text) {
  final bytes = utf8.encode(text);
  _require(
    text.trim().isNotEmpty &&
        !text.contains('\u0000') &&
        bytes.length <= 8192 &&
        utf8.decode(bytes) == text,
    'invalid_text',
  );
  return base64Url.encode(bytes).replaceAll('=', '');
}

String decodeMessage(String payload) {
  final text = utf8.decode(base64Url.decode(base64Url.normalize(payload)));
  return text.startsWith('\u0000orbit/plan/1:') ? 'Group activity' : text;
}

final class Outgoing {
  final String clientId, room, payload;
  final String? reply;
  final int rev;

  Outgoing._(this.clientId, this.room, this.rev, this.payload, this.reply) {
    _require(
      _uuid.hasMatch(room) &&
          rev > 0 &&
          _clientId.hasMatch(clientId) &&
          (reply == null || _uuid.hasMatch(reply!)),
      'invalid_draft',
    );
    _require(payload.length <= 10923, 'invalid_draft');
    final activity = planBody(payload);
    if (activity == null) {
      _require(
        encodeMessage(decodeMessage(payload)) == payload,
        'invalid_draft',
      );
    } else {
      final item = jsonDecode(activity);
      _require(
        reply == null &&
            item is Json &&
            validActivity(item) &&
            activityPayload(item) == payload,
        'invalid_draft',
      );
    }
  }

  Json toJson() => {
    'clientId': clientId,
    'room': room,
    'rev': rev,
    'payload': payload,
    'reply': reply,
  };
}

/// Create one instance per signed-in session. Save must atomically replace
/// its previous snapshot. Wait for enqueue before clearing the composer.
final class DeliveryClient {
  final String session;
  final Rpc _rpc;
  final Save _save;
  List<Outgoing> _queue = [];
  Future<void> _tail = Future.value();
  bool _closed = false;

  DeliveryClient(this.session, this._rpc, this._save, {String? snapshot}) {
    _require(_uuid.hasMatch(session), 'invalid_session');
    if (snapshot == null) return;
    final data = jsonDecode(snapshot) as Json;
    _require(
      data['session'] == session && data['version'] == 1,
      'wrong_snapshot',
    );
    final rows = data['queue'] as List;
    _require(rows.length <= 100, 'invalid_queue');
    final ids = <String>{};
    for (final row in rows) {
      final item = Outgoing._(
        row['clientId'],
        row['room'],
        row['rev'],
        row['payload'],
        row['reply'],
      );
      _require(ids.add(item.clientId), 'duplicate_draft');
      _queue.add(item);
    }
  }

  List<Outgoing> get pending => List.unmodifiable(_queue);

  Future<T> _serial<T>(Future<T> Function() work) {
    final result = _tail.then<T>((_) => work());
    _tail = result.then<void>((_) {}, onError: (Object _) {});
    return result;
  }

  Future<void> _commit(List<Outgoing> items) async {
    await _save(
      jsonEncode({
        'version': 1,
        'session': session,
        'queue': items.map((m) => m.toJson()).toList(),
      }),
    );
    _queue = items;
  }

  Future<Json> _call(Json fields) async {
    _require(!_closed, 'session_ended');
    final result = await _rpc({...fields, 'session': session});
    _require(!_closed, 'session_ended');
    return result;
  }

  Future<Json> list() => _call({'op': 'list'});
  Future<Json> watch(String stamp) => _call({'op': 'watch', 'stamp': stamp});
  Future<Json> create(String room, List<String> members) =>
      _call({'op': 'create', 'room': room, 'members': members});
  Future<Json> read(String room, int rev, int through) =>
      _call({'op': 'read', 'room': room, 'rev': rev, 'through': through});

  Future<Outgoing> enqueue(
    String room,
    int rev,
    String text, {
    String? reply,
  }) => _serial(() async {
    _require(!_closed, 'session_ended');
    _require(_queue.length < 100, 'queue_full');
    final draft = Outgoing._(
      newClientId(),
      room,
      rev,
      encodeMessage(text),
      reply,
    );
    await _commit([..._queue, draft]);
    return draft;
  });

  Future<Outgoing> enqueueActivity(String room, int rev, Json item) =>
      _serial(() async {
        _require(!_closed, 'session_ended');
        _require(_queue.length < 100, 'queue_full');
        final draft = Outgoing._(
          newClientId(),
          room,
          rev,
          activityPayload(item),
          null,
        );
        await _commit([..._queue, draft]);
        return draft;
      });

  Future<void> discard(String clientId) => _serial(() async {
    await _commit(_queue.where((m) => m.clientId != clientId).toList());
  });

  Future<void> forgetRoom(String room) => _serial(() async {
    await _commit(_queue.where((m) => m.room != room).toList());
  });

  Future<void> close() {
    _closed = true;
    return _serial(() => _commit([]));
  }

  // Hold the queue lock only around local persistence. No blocked composer
  // while a send waits for the network. Parallel retries use the same key.
  Future<void> flush(String room, int rev) async {
    final batch = pending.where((m) => m.room == room);
    for (final m in batch) {
      if (!_queue.contains(m)) continue;
      _require(m.rev == rev, 'roster_changed');
      final body = await _call({'op': 'send', ...m.toJson()});
      final event = body['event'];
      _require(
        event is Json &&
            m.toJson().entries.every((p) => event[p.key] == p.value) &&
            event['seq'] is int &&
            event['seq'] > 0 &&
            event['id'] is String &&
            _uuid.hasMatch(event['id']),
        'bad_ack',
      );
      await discard(m.clientId);
    }
  }

  // The caller persists a whole page with its cursor in one transaction.
  // A failed page leaves the previous durable cursor replayable.
  Future<int> catchUp(
    String room,
    int rev,
    int after,
    Future<void> Function(List<Json> events, int next) apply, {
    int limit = 50,
  }) async {
    var cursor = after;
    while (true) {
      final page = await _call({
        'op': 'sync',
        'room': room,
        'after': cursor,
        'limit': limit,
      });
      _require(page['rev'] == rev, 'roster_changed');
      final events = (page['events'] as List).cast<Json>();
      var next = cursor;
      for (final e in events) {
        next++;
        _require(e['room'] == room && e['seq'] == next, 'sync_gap');
      }
      _require(
        page['next'] == next &&
            page['more'] is bool &&
            (events.isNotEmpty || page['more'] == false),
        'sync_gap',
      );
      if (events.isNotEmpty) await apply(events, next);
      cursor = next;
      if (!page['more']) return cursor;
    }
  }
}
