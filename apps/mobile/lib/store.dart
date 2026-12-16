import 'dart:convert';
import 'dart:async';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

typedef Json = Map<String, dynamic>;
typedef Save = Future<void> Function(String data);
final storeProvider = ChangeNotifierProvider<OrbitStore>(
  (_) => throw StateError('Provide an account store'),
);

class Room {
  final String id, title;
  final List<String> members;
  Room(this.id, this.title, List<String> ids)
    : members = List.unmodifiable(ids);
  bool get group => title.isNotEmpty;
  Json toJson() => {'id': id, 'name': title, 'members': members};
}

class Message {
  final String id, room, from, text;
  final String? reply;
  final DateTime time;
  final bool lake, edited;
  const Message(
    this.id,
    this.room,
    this.from,
    this.text,
    this.time, {
    this.reply,
    this.lake = false,
    this.edited = false,
  });
  Json toJson() => {
    'id': id,
    'room': room,
    'from': from,
    'text': text,
    'time': time.millisecondsSinceEpoch,
    'reply': reply,
    'art': lake ? 'lake' : null,
    'edited': edited,
  };
}

class OrbitStore extends ChangeNotifier {
  final Save? save;
  final String seed;
  final DateTime Function() clock;
  OrbitStore(this.seed, {String? saved, this.save, DateTime Function()? now})
    : clock = now ?? DateTime.now {
    try {
      _load(saved ?? seed);
    } catch (_) {
      _load(seed);
      failed = true;
    }
  }
  late String me;
  late Map<String, String> names;
  late List<Room> _rooms;
  late List<Message> _messages;
  late Set<String> _flags;
  late Map<String, String> _draft;
  late Map<String, int> _read;
  late Map<String, List<String>> _hearts;
  late int _next;
  String filter = 'All', search = '';
  bool failed = false;
  bool _disposed = false;
  bool _saving = false;
  String? _queued;
  Timer? _debounce;
  void _load(String input) {
    final Json data = jsonDecode(input);
    final t = clock();
    me = data['me'] ?? 'rokib';
    names = {for (final p in data['people']) p['id']: p['name']};
    _rooms = [
      for (final r in data['rooms'])
        Room(r['id'], r['name'], List<String>.from(r['members'])),
    ];
    _messages = [
      for (final m in data['messages'])
        Message(
          m['id'],
          m['room'],
          m['from'],
          m['text'],
          m['time'] == null
              ? t.subtract(Duration(minutes: m['minutes']))
              : DateTime.fromMillisecondsSinceEpoch(m['time']),
          reply: m['reply'],
          lake: m['art'] == 'lake',
          edited: m['edited'] == true,
        ),
    ];
    _flags = Set<String>.from(data['flags'] ?? ['going:nila', 'going:maya']);
    _draft = Map<String, String>.from(data['drafts'] ?? {});
    _read = Map<String, int>.from(data['read'] ?? {});
    _hearts = {
      for (final e in (data['hearts'] as Map? ?? {}).entries)
        e.key: List<String>.from(e.value),
    };
    _next = data['next'] ?? 100;
    filter = 'All';
    search = '';
  }

  String encode() => jsonEncode({
    'version': 1,
    'people': [
      for (final x in names.entries) {'id': x.key, 'name': x.value},
    ],
    'me': me,
    'rooms': _rooms,
    'messages': _messages,
    'flags': _flags.toList(),
    'drafts': _draft,
    'read': _read,
    'hearts': _hearts,
    'next': _next,
  });
  void flush() {
    _debounce?.cancel();
    if (save == null) return;
    _queued = encode();
    if (!_saving) unawaited(_write());
  }

  Future<void> _write() async {
    _saving = true;
    while (_queued != null) {
      final value = _queued!;
      _queued = null;
      final previous = failed;
      try {
        await save!(value);
        failed = false;
      } catch (_) {
        failed = true;
      }
      if (!_disposed && previous != failed) notifyListeners();
    }
    _saving = false;
  }

  @override
  void dispose() {
    _disposed = true;
    _debounce?.cancel();
    super.dispose();
  }

  void _changed() {
    flush();
    notifyListeners();
  }

  void reset() {
    _load(seed);
    _changed();
  }

  void switchTo(String uid) {
    if (!names.containsKey(uid)) return;
    me = uid;
    filter = 'All';
    search = '';
    _changed();
  }

  void setFilter(String value) {
    filter = value;
    notifyListeners();
  }

  void setSearch(String value) {
    search = value;
    notifyListeners();
  }

  String _pair(String uid) => ([uid, me]..sort()).join('-');
  String peer(Room r) => r.members.firstWhere((id) => id != me);
  bool blocked(String uid) => _flags.contains('block:$me:$uid');
  bool unavailable(String uid) =>
      blocked(uid) || _flags.contains('block:$uid:$me');
  bool canSee(Room r) =>
      r.members.contains(me) && (r.group || !unavailable(peer(r)));
  Room? room(String id) =>
      _rooms.where((r) => r.id == id && canSee(r)).firstOrNull;
  String title(Room r) => r.group ? r.title : names[peer(r)]!;
  List<Message> messages(String id) =>
      room(id) == null ? [] : _messages.where((m) => m.room == id).toList();
  Message? message(String? id) =>
      _messages.where((m) => m.id == id && room(m.room) != null).firstOrNull;
  String draft(String id) => _draft['$me:$id'] ?? '';
  void type(String id, String text) {
    if (room(id) == null) return;
    if (text.isEmpty) {
      _draft.remove('$me:$id');
    } else {
      _draft['$me:$id'] = text;
    }
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 220), flush);
  }

  bool get revoked => _flags.contains("revoked:$me");
  void revoke() {
    if (!revoked) toggle("revoked:$me");
  }

  bool muted(String id) => _flags.contains('mute:$me:$id');
  bool saved(String id) => _flags.contains('save:$me:$id');
  bool pinned(String id) => _flags.contains('pin:$me:$id');
  void toggle(String key) {
    if (!_flags.remove(key)) _flags.add(key);
    _changed();
  }

  void mute(String id) => toggle('mute:$me:$id');
  void pin(String id) => toggle('pin:$me:$id');
  void bookmark(String id) {
    if (message(id) != null) toggle('save:$me:$id');
  }

  List<Message> get bookmarks => _messages.reversed
      .where((m) => saved(m.id) && room(m.room) != null)
      .toList();
  List<String> get going =>
      names.keys.where((u) => _flags.contains('going:$u')).toList();
  void rsvp() => toggle('going:$me');
  int unread(String id) => messages(
    id,
  ).skip(_read['$me:$id'] ?? 0).where((m) => m.from != me).length;
  void mark(String id) {
    _read['$me:$id'] = messages(id).length;
    _changed();
  }

  List<Room> get inbox {
    final q = search.toLowerCase().trim();
    final rooms = _rooms
        .where(
          (r) =>
              canSee(r) &&
              (filter != 'Groups' || r.group) &&
              (filter != 'Direct' || !r.group) &&
              (filter != 'Unread' || unread(r.id) > 0) &&
              (q.isEmpty ||
                  title(r).toLowerCase().contains(q) ||
                  messages(r.id).any((m) => m.text.toLowerCase().contains(q))),
        )
        .toList();
    int recent(Room r) => _messages.lastIndexWhere((m) => m.room == r.id);
    rooms.sort(
      (a, b) => pinned(a.id) != pinned(b.id)
          ? (pinned(a.id) ? -1 : 1)
          : recent(b).compareTo(recent(a)),
    );
    return rooms;
  }

  bool send(String id, String text, {String? reply}) {
    if (room(id) == null ||
        text.trim().isEmpty ||
        text.length > 4000 ||
        reply != null && message(reply)?.room != id)
      return false;
    _messages.add(
      Message('m${_next++}', id, me, text.trim(), clock(), reply: reply),
    );
    type(id, '');
    mark(id);
    return true;
  }

  bool revise(String id, String text) {
    final m = message(id);
    if (m == null || m.from != me || text.trim().isEmpty || text.length > 4000)
      return false;
    _messages[_messages.indexOf(m)] = Message(
      m.id,
      m.room,
      m.from,
      text.trim(),
      m.time,
      reply: m.reply,
      lake: m.lake,
      edited: true,
    );
    _changed();
    return true;
  }

  List<String> hearts(String id) => List.unmodifiable(_hearts[id] ?? []);
  void react(String id) {
    if (message(id) == null) return;
    final list = _hearts.putIfAbsent(id, () => []);
    if (!list.remove(me)) list.add(me);
    _changed();
  }

  void remove(String id) {
    final m = message(id);
    if (m == null || m.from != me) return;
    final pos = messages(m.room).indexOf(m);
    for (final uid in names.keys) {
      final k = '$uid:${m.room}';
      if ((_read[k] ?? 0) > pos) _read[k] = _read[k]! - 1;
      _flags.remove('save:$uid:$id');
    }
    _hearts.remove(id);
    _messages.remove(m);
    _changed();
  }

  String? direct(String uid) => room(_pair(uid))?.id;
  bool incoming(String uid) => _flags.contains('request:$uid:$me');
  bool sent(String uid) => _flags.contains('request:$me:$uid');
  void request(String uid) {
    if (!names.containsKey(uid) ||
        uid == me ||
        unavailable(uid) ||
        direct(uid) != null)
      return;
    if (incoming(uid)) {
      _flags.remove('request:$uid:$me');
      _rooms.add(Room(_pair(uid), '', [me, uid]));
      _changed();
    } else {
      toggle('request:$me:$uid');
    }
  }

  void block(String uid) {
    if (!names.containsKey(uid) || uid == me) return;
    _flags.removeAll(['request:$me:$uid', 'request:$uid:$me']);
    _draft.remove('$me:${_pair(uid)}');
    toggle('block:$me:$uid');
  }

  String? createGroup(String name, Set<String> members) {
    final label = name.trim();
    if (label.isEmpty ||
        members.length < 2 ||
        members.any((v) => direct(v) == null))
      return null;
    final id = 'g${_next++}';
    _rooms.add(Room(id, label, [me, ...members]));
    _changed();
    return id;
  }
}
