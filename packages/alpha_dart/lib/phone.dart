import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'delivery.dart';

String newRoomId() {
  final chars = newClientId().split('');
  chars[12] = '4';
  chars[16] = '89ab'[Random.secure().nextInt(4)];
  final s = chars.join();
  return '${s.substring(0, 8)}-${s.substring(8, 12)}-${s.substring(12, 16)}-${s.substring(16, 20)}-${s.substring(20)}';
}

/// Only the fixture port is configurable for ephemeral test servers. Android
/// always uses localhost:4184 over adb reverse. Never follow redirects.
final class PhoneConnection {
  final int port;
  final HttpClient _http = HttpClient()
    ..connectionTimeout = const Duration(seconds: 5)
    ..findProxy = (_) => 'DIRECT';
  String? _token;
  PhoneConnection({this.port = 4184});

  Future<Json> _post(Json body) async {
    final origin = 'http://localhost:$port';
    final request = await _http.postUrl(Uri.parse('$origin/v1/alpha/phone'));
    request.followRedirects = false;
    request.headers.set('origin', origin);
    request.headers.set('content-type', 'application/json');
    if (_token != null) request.headers.set('authorization', 'Bearer $_token');
    request.add(utf8.encode(jsonEncode(body)));
    final response = await request.close();
    final data =
        jsonDecode(await response.transform(utf8.decoder).join()) as Json;
    if (response.statusCode != 200) {
      throw DeliveryFailure(data['code'] ?? 'request_failed');
    }
    return data;
  }

  Future<Json> call(Json body) =>
      _post(body).timeout(Duration(seconds: body['op'] == 'watch' ? 32 : 12));

  Future<Json> pair(String input) async {
    final code = input.replaceAll(RegExp(r'[\s-]'), '').toUpperCase();
    if (_token != null || !RegExp(r'^[0-9A-F]{16}$').hasMatch(code)) {
      throw const DeliveryFailure('invalid_code');
    }
    final data = await call({'op': 'pair', 'code': code});
    _token = data.remove('token') as String;
    return data;
  }

  void close() {
    _token = null;
    _http.close(force: true);
  }
}

/// Coordinates one paired account. The UI never imports fixture messages.
/// Refreshes serialize. Watch responses are hints, never message cursors.
final class PhoneInbox {
  final Json identity;
  final Rpc rpc;
  final DeliveryClient client;
  final void Function() changed;
  final Map<String, List<Json>> _logs = {};
  final Map<String, String> issues = {};
  List<Json> rooms = [];
  String? active;
  bool closed = false;
  String status = 'Connecting';
  String? _stamp;
  Timer? _retry;
  Future<void>? _running;
  bool _again = false, _watching = false, _paused = false;
  int _delay = 1;

  PhoneInbox(
    this.identity,
    this.rpc,
    Save save,
    this.changed, {
    String? snapshot,
  }) : client = DeliveryClient(
         identity['session'],
         rpc,
         save,
         snapshot: snapshot,
       );

  String get uid => identity['uid'];
  Json? get current => rooms.where((r) => r['room'] == active).firstOrNull;
  List<Json> get events => List.unmodifiable(_logs[active] ?? const <Json>[]);
  List<Json> history(String room) =>
      List.unmodifiable(_logs[room] ?? const <Json>[]);
  // Enable only in the small fixture lab for inbox search and meetup cards.
  bool syncInbox = false;
  String title(Json room) => (room['people'] as List)
      .where((p) => p['uid'] != uid)
      .map((p) => p['alias'])
      .join(', ');

  Future<Json> control(String op, {String? code, String? id}) async {
    if (closed) throw const DeliveryFailure('session_ended');
    try {
      final result = await rpc({
        'op': op,
        'session': client.session,
        if (code != null) 'code': code,
        if (id != null) 'id': id,
      });
      if (closed) throw const DeliveryFailure('session_ended');
      if (const {'accept', 'block', 'unblock'}.contains(op)) {
        await refresh();
      }
      return result;
    } on DeliveryFailure catch (e) {
      if (e.code == 'sign_in' || e.code == 'session_changed') await end();
      rethrow;
    }
  }

  Future<void> select(String? id) {
    active = id;
    changed();
    return refresh();
  }

  void pause(bool value) {
    _paused = value;
    if (value) {
      _retry?.cancel();
    } else {
      unawaited(refresh());
    }
  }

  Future<void> refresh() {
    if (closed || _paused) return Future.value();
    _again = true;
    return _running ??= _cycle().whenComplete(() {
      _running = null;
      if (_again && !closed && !_paused) unawaited(refresh());
    });
  }

  Future<void> _cycle() async {
    try {
      while (_again && !closed && !_paused) {
        _again = false;
        final batch = client.pending;
        final snapshot = await client.list();
        if (closed) return;
        rooms = (snapshot['rooms'] as List).cast<Json>();
        _stamp = snapshot['stamp'];
        final ids = rooms.map((r) => r['room'] as String).toSet();
        _logs.removeWhere((k, _) => !ids.contains(k));
        issues.removeWhere((k, _) => !ids.contains(k));
        if (!ids.contains(active)) active = null;
        changed();
        for (final room in batch.map((m) => m.room).toSet()) {
          if (!ids.contains(room)) {
            await client.forgetRoom(room);
            continue;
          }
          final rev = rooms.firstWhere((r) => r['room'] == room)['rev'];
          try {
            await client.flush(room, rev);
            issues.remove(room);
            _again = true;
          } on DeliveryFailure catch (e) {
            if (!const {
              'roster_changed',
              'id_conflict',
              'bad_reply',
              'bad_ack',
              'invalid_request',
            }.contains(e.code))
              rethrow;
            issues[room] = e.code;
          }
        }
        final selected = current;
        final targets = <Json>[
          if (selected != null) selected,
          if (syncInbox) ...rooms.where((r) => r['room'] != active),
        ];
        for (final r in targets) {
          if (closed || _paused) return;
          final key = r['room'] as String;
          final log = _logs.putIfAbsent(key, () => <Json>[]);
          if (log.length < r['seq']) {
            await client.catchUp(key, r['rev'], log.length, (page, next) async {
              if (!closed) log.addAll(page);
            });
          }
        }
      }
      if (closed || _paused) return;
      status = 'Live';
      _delay = 1;
      _retry?.cancel();
      changed();
      if (!_watching) unawaited(_watch());
    } catch (e) {
      await _failed(e);
    }
  }

  Future<void> _watch() async {
    _watching = true;
    try {
      while (!closed && !_paused && _stamp != null) {
        final next = await client.watch(_stamp!);
        if (next['changed'] == true) await refresh();
        if (status != 'Live') break;
      }
    } catch (e) {
      await _failed(e);
    } finally {
      _watching = false;
    }
  }

  Future<void> _failed(Object error) async {
    if (closed) return;
    final code = error is DeliveryFailure ? error.code : 'offline';
    if (code == 'session_changed' || code == 'sign_in') {
      await end();
      return;
    }
    if (code == 'unavailable' || code == 'roster_changed') {
      _logs.clear();
      active = null;
      rooms = [];
    }
    status = code == 'slow_down' ? 'Rate limited' : 'Reconnecting';
    _again = false;
    changed();
    _retry?.cancel();
    if (!_paused) {
      _retry = Timer(
        Duration(seconds: code == 'slow_down' ? 60 : _delay),
        refresh,
      );
      _delay = min(_delay * 2, 30);
    }
  }

  Future<void> send(String room, int rev, String text, {String? reply}) async {
    if (current?['room'] != room || current?['rev'] != rev) {
      throw const DeliveryFailure('roster_changed');
    }
    await client.enqueue(room, rev, text, reply: reply);
    if (closed) return;
    changed();
    unawaited(refresh());
  }

  Future<void> activity(String room, int rev, Json item) async {
    final target = rooms.where((r) => r['room'] == room).firstOrNull;
    if (closed || target?['rev'] != rev || target?['kind'] != 'group') {
      throw const DeliveryFailure('roster_changed');
    }
    await client.enqueueActivity(room, rev, item);
    if (closed) return;
    changed();
    unawaited(refresh());
  }

  Future<void> setHeart(
    String room,
    int rev,
    String message,
    bool active,
  ) async {
    if (closed || current?['room'] != room || current?['rev'] != rev) {
      throw const DeliveryFailure('roster_changed');
    }
    await rpc({
      'op': 'heart',
      'session': client.session,
      'room': room,
      'rev': rev,
      'message': message,
      'active': active,
    });
    await refresh();
  }

  Future<void> removeMember(String room, int rev, String member) async {
    final r = current;
    if (closed ||
        r == null ||
        r['kind'] != 'group' ||
        r['room'] != room ||
        r['rev'] != rev ||
        member == r['owner'] ||
        (uid != r['owner'] && member != uid) ||
        !r['members'].contains(member)) {
      throw const DeliveryFailure('roster_changed');
    }
    await rpc({
      'op': 'remove',
      'session': client.session,
      'room': room,
      'rev': rev,
      'member': member,
    });
    await refresh();
  }

  Future<void> markRead() async {
    final r = current;
    final log = _logs[active];
    if (r == null || log == null || log.isEmpty) return;
    await client.read(r['room'], r['rev'], log.last['seq']);
    await refresh();
  }

  Future<void> end() async {
    if (closed) return;
    closed = true;
    _retry?.cancel();
    _logs.clear();
    rooms = [];
    active = null;
    try {
      await client.close();
    } finally {
      changed();
    }
  }

  void suspend() {
    closed = true;
    _retry?.cancel();
    _logs.clear();
  }
}
