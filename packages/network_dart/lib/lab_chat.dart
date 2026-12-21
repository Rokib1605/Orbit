import 'dart:convert';
import 'dart:math';

import 'client.dart';

String _uuid() {
  final rng = Random.secure();
  final bytes = List.generate(16, (_) => rng.nextInt(256));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  final s = bytes.map((v) => v.toRadixString(16).padLeft(2, '0')).join();
  return '${s.substring(0, 8)}-${s.substring(8, 12)}-${s.substring(12, 16)}-'
      '${s.substring(16, 20)}-${s.substring(20)}';
}

final class LabMessage {
  final String id;
  final String sender;
  final int seq;
  String text;
  bool edited = false;
  bool deleted = false;
  final hearts = <String>{};

  LabMessage(this.id, this.sender, this.seq, this.text);
}

/// A single synthetic direct room. Keep tokens and messages in memory only.
final class LabChat {
  final NetworkClient client;
  LabChat(this.client);

  String? _room;
  String? _account;
  int _rev = 0;
  int _cursor = 0;
  int _seen = 0;
  final _messages = <String, LabMessage>{};
  String? _operation;
  Json? _pending;
  bool closed = false;
  bool _busy = false;

  List<LabMessage> get messages => _messages.values.toList().reversed.toList();
  bool mine(LabMessage m) => m.sender == _account;
  bool seen(LabMessage m) => mine(m) && m.seq <= _seen;
  bool liked(LabMessage m) => m.hearts.contains(_account);
  bool get pending => _pending != null;
  bool get ready => _room != null && !closed;

  void close() {
    closed = true;
    client.close();
    _pending = null;
    _operation = null;
    _messages.clear();
    _room = null;
    _account = null;
    _seen = _cursor = _rev = 0;
  }

  void _apply(Json e) {
    final kind = e['kind'];
    if (kind == 'hidden') return;
    final sender = e['sender'] as String;
    String body() {
      final encoded = base64Url.normalize(e['envelope'] as String);
      return utf8.decode(base64Url.decode(encoded));
    }

    if (kind == 'message') {
      final id = e['id'] as String;
      _messages[id] = LabMessage(id, sender, e['seq'] as int, body());
      return;
    }
    final m = _messages[e['target']];
    if (m == null || m.deleted) throw const NetworkFailure('sync_gap');
    switch (kind) {
      case 'heart':
        m.hearts.add(sender);
      case 'unheart':
        m.hearts.remove(sender);
      case 'edit':
      case 'delete':
        if (sender != m.sender) throw const NetworkFailure('bad_response');
        m.deleted = kind == 'delete';
        m.edited = !m.deleted;
        m.text = m.deleted ? 'Message deleted' : body();
        if (m.deleted) m.hearts.clear();
      default:
        throw const NetworkFailure('bad_response');
    }
  }

  Future<void> _sync() async {
    if (_room == null) {
      final scope = await client.call('scope') as Json;
      final rooms = await client.call('rooms') as List;
      if (rooms.length != 1 || rooms.single['kind'] != 'direct') {
        throw const NetworkFailure('unavailable');
      }
      _account = scope['accountId'] as String;
      _rev = rooms.single['rev'] as int;
      _room = rooms.single['room'] as String;
    }
    while (true) {
      final page = await client.sync(_room!, _cursor);
      if (page['rev'] != _rev || page['floor'] != 0) {
        throw const NetworkFailure('roster_changed');
      }
      for (final event in page['events'] as List) {
        _apply(event as Json);
      }
      _cursor = page['next'] as int;
      _seen = 0;
      for (final r in page['receipts'] as List) {
        final n = r['through'] as int;
        if (n < 1 || n > _cursor) throw const NetworkFailure('bad_response');
        if (r['accountId'] != _account) _seen = n;
      }
      if (page['more'] == false) return;
    }
  }

  /// An ambiguous write stays pending. Refresh retries the exact same request.
  Future<void> run([String op = 'sync', LabMessage? target]) async {
    if (_busy || closed) throw const NetworkFailure('session_changed');
    _busy = true;
    try {
      if (op != 'sync') {
        if (!ready || pending) throw const NetworkFailure('busy');
        if (op == 'read') {
          if (_cursor > 0) {
            await client.call('read', {
              'room': _room,
              'rev': _rev,
              'through': _cursor,
            });
          }
        } else {
          const reply = 'চলো! See you at five';
          final text = op == 'edit' ? 'See you at six!' : reply;
          final packet = base64Url.encode(utf8.encode(text));
          _operation = op;
          _pending = {
            'room': _room,
            'rev': _rev,
            'clientId': _uuid(),
            if (target != null) 'target': target.id,
            if (op == 'heart') 'active': !liked(target!),
            if (op == 'send' || op == 'edit')
              'envelope': packet.replaceAll('=', ''),
          };
        }
      }
      if (_pending != null) {
        final result = await client.call(_operation!, _pending!) as Json;
        final event = result['event'] as Json;
        if (event['room'] != _room ||
            event['sender'] != _account ||
            event['clientId'] != _pending!['clientId']) {
          throw const NetworkFailure('bad_response');
        }
        _pending = null;
        _operation = null;
      }
      await _sync();
    } on NetworkFailure catch (e) {
      if (e.code != 'network_unavailable' && e.code != 'internal_error') {
        close();
      }
      rethrow;
    } catch (_, stack) {
      close();
      Error.throwWithStackTrace(const NetworkFailure('bad_response'), stack);
    } finally {
      _busy = false;
    }
  }
}
