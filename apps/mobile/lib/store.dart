import 'dart:convert';
import 'dart:async';
import 'dart:math';
import 'package:orbit_delivery/phone.dart';
import 'package:orbit_delivery/delivery.dart' show decodeMessage;
import 'package:orbit_delivery/meetup.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'm04/inbox_state.dart';
import 'network_ui.dart';

typedef Json = Map<String, dynamic>;

/// Persistence sink, keyed so small metadata (drafts, read positions,
/// flags, hearts, pending send ids) can be written without rewriting
/// the whole message history. Keys: [OrbitStore.historyKey] and
/// [OrbitStore.metaKey].
typedef Save = Future<void> Function(String key, String data);

/// MA45: persistence delete sink for purge (mirrors [Save]).
typedef Delete = Future<void> Function(String key);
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

  /// Persistent client-generated id for one intentional send
  /// (Alpha 1 contract: 32 lowercase hex digits). Retries reuse it;
  /// a deliberate repeat of the same text gets a fresh one. Null for
  /// seeded sample messages.
  final String? clientId;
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
    this.clientId,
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
    'clientId': clientId,
  };
}

class OrbitStore extends ChangeNotifier {
  static const historyKey = 'orbit.local.v1';
  static const metaKey = 'orbit.local.v1.meta';
  static const maxRunes = 4000;

  final Save? save;

  /// MA45: deletes persisted keys on [purge]. Null = memory-only
  /// purge (preview/tests without a prefs backend).
  final Delete? onDelete;
  final String seed;

  /// B01–B06 network UI state. The main app has no network session,
  /// so this stays in local-preview mode (client == null) and is
  /// labelled as such in the UI; Network Lab owns its own controller
  /// bound to the real typed client.
  final NetworkUiController networkUi = NetworkUiController();

  /// M04 CP1 connected-inbox presentation state (loading / offline /
  /// error + retry). Changes re-notify store listeners so the inbox
  /// rebuilds without a separate listenable in the widget tree.
  final InboxController inboxState = InboxController();

  /// M04 CP1: last opened/selected conversation, retained across
  /// navigation and rebuilds so the inbox can highlight it and
  /// restore context after returning from a thread.
  String? selectedRoomId;

  void selectRoom(String? id) {
    if (selectedRoomId == id) return;
    selectedRoomId = id;
    _metaDirty = true;
    flush();
    notifyListeners();
  }

  /// MA28: last home tab, persisted for process-death restore.
  int navTab = 0;

  void setNavTab(int tab) {
    if (tab < 0 || tab > 4 || navTab == tab) return;
    navTab = tab;
    _metaDirty = true;
    flush();
  }

  /// MA28 low-memory: shed derived visible-list cache only.
  /// Drafts/outbox/messages are data and are never shed.
  void shedDerivedCaches() {
    _visibleCache.clear();
    _inboxCache = null;
  }

  final DateTime Function() clock;
  final Random _random = Random.secure();

  OrbitStore(
    this.seed, {
    String? saved,
    String? savedMeta,
    this.save,
    this.onDelete,
    DateTime Function()? now,
  }) : clock = now ?? DateTime.now {
    inboxState.addListener(_inboxStateChanged);
    if (saved == null && savedMeta == null) {
      _load(seed, seeded: true);
    } else {
      try {
        _load(saved ?? seed, meta: savedMeta, seeded: saved == null);
        if (recovered) failed = true;
      } catch (_) {
        // Undecodable storage: fall back to the fixture rather than
        // crash-looping on every launch.
        _load(seed, seeded: true);
        failed = true;
      }
    }
  }

  // Connected mode is a projection of the paired account. Never hydrate it
  // from the sample seed or write live data into the preview preferences.
  PhoneInbox? _phone;
  PhoneInbox? get phone => _phone;
  bool get connected => _phone != null;
  final Map<String, Json> serverRooms = {};
  final Map<String, Meetup> plans = {};
  final Map<String, String> delivery = {};
  final Map<String, String> queued = {};
  Timer? _tick;
  String avatar(String id) => connected ? (names[id]?.toLowerCase() ?? id) : id;

  OrbitStore.linked(PhoneInbox link)
    : seed = '',
      save = null,
      onDelete = null,
      clock = DateTime.now {
    inboxState.addListener(_inboxStateChanged);
    _phone = link;
    me = link.uid;
    _flags = {};
    _muteUntil = {};
    _draft = {};
    _read = {};
    _hearts = {};
    _pending = {};
    _next = 0;
    link.syncInbox = true;
    synchronize();
    _tick = Timer.periodic(const Duration(seconds: 15), (_) {
      if (plans.isNotEmpty) synchronize();
    });
  }

  void synchronize() {
    final link = _phone;
    if (_disposed || link == null) return;
    final previous = {
      for (final e in serverRooms.entries) e.key: e.value['rev'],
    };
    serverRooms.clear();
    plans.clear();
    queued.clear();
    delivery.clear();
    _hearts.clear();
    names = {me: link.identity['alias']};
    _rooms = [];
    _messages = [];
    final now = clock().millisecondsSinceEpoch;
    final captions = <String, String>{};
    final confirmed = <String>{};
    for (final room in link.rooms) {
      final String id = room['room'];
      serverRooms[id] = room;
      for (final heart in (room['hearts'] as List? ?? const []).cast<Json>()) {
        _hearts.putIfAbsent(heart['message'], () => []).add(heart['uid']);
      }
      final members = (room['members'] as List).cast<String>();
      final people = (room['people'] as List).cast<Json>();
      for (final person in people) {
        names[person['uid']] = person['alias'];
      }
      final title = room['kind'] == 'group' ? link.title(room) : '';
      _rooms.add(Room(id, title, members));
      // MA01b: map CP03 inbox summary fields into inbox UI state
      // when present (absent in older projections = local flags).
      if (room['pinned'] is bool) {
        room['pinned'] == true
            ? _flags.add('pin:$me:$id')
            : _flags.remove('pin:$me:$id');
      }
      if (room['archived'] is bool) {
        room['archived'] == true
            ? _flags.add('archive:$me:$id')
            : _flags.remove('archive:$me:$id');
      }
      if (room.containsKey('muteUntil')) {
        final until = room['muteUntil'];
        final parsed = until is String ? DateTime.tryParse(until) : null;
        if (parsed != null) {
          _muteUntil['$me:$id'] = parsed;
        } else {
          _muteUntil.remove('$me:$id');
        }
      }
      final events = link.history(id);
      final plan = projectMeetup(events, room, now, captions);
      if (plan != null) plans[id] = plan;
      for (final event in events) {
        final String author = event['sender'], mid = event['id'];
        names.putIfAbsent(author, () => 'Former member');
        String body;
        try {
          body = captions[mid] ?? decodeMessage(event['payload']);
        } on FormatException {
          body = '[Unsupported message]';
        }
        _messages.add(
          Message(
            mid,
            id,
            author,
            body,
            DateTime.fromMillisecondsSinceEpoch(event['at']),
            reply: event['reply'],
            clientId: event['clientId'],
          ),
        );
        if (author == me) {
          final clientId = event['clientId'];
          if (clientId is String) confirmed.add(clientId);
          // MA01b: `people[].through` cannot distinguish PRIVATE
          // read progress from PUBLIC receipts, so it must not be
          // shown as "Read by N" (that would publish private
          // progress). Honest weaker state until the snapshot
          // exposes public receipts separately (API need); the
          // multi-room layer derives public counts from sync_all
          // receipts instead.
          delivery[mid] = 'Sent';
        }
      }
    }
    _messages.sort((a, b) => a.time.compareTo(b.time));
    for (final item in link.client.pending) {
      if (link.closed ||
          !serverRooms.containsKey(item.room) ||
          confirmed.contains(item.clientId))
        continue;
      final id = 'queued-${item.clientId}';
      queued[id] = item.clientId;
      _messages.add(
        Message(
          id,
          item.room,
          me,
          decodeMessage(item.payload),
          clock(),
          reply: item.reply,
          clientId: item.clientId,
        ),
      );
      delivery[id] =
          link.issues.containsKey(item.room) ||
              item.rev != serverRooms[item.room]?['rev']
          ? 'Review required'
          : 'Queued';
    }
    bool invalid(String key) {
      final id = key.split(':').last;
      return !serverRooms.containsKey(id) ||
          previous[id] != serverRooms[id]?['rev'];
    }

    _draft.removeWhere((k, v) => invalid(k));
    _pending.removeWhere((k, v) => invalid(k));
    _flags.removeWhere(
      (k) => k.startsWith('save:') || k.startsWith('hide:')
          ? _byId[k.split(':').last] == null &&
                !_messages.any((m) => m.id == k.split(':').last)
          : !serverRooms.containsKey(k.split(':').last),
    );
    _muteUntil.removeWhere(
      (k, v) => !serverRooms.containsKey(k.split(':').last),
    );
    _visibleVersion++;
    _reindex();
    notifyListeners();
  }

  late String me;
  late Map<String, String> names;
  late List<Room> _rooms;
  late List<Message> _messages;

  /// MA17: per-room message index + id index so inbox projection,
  /// unread and last-message lookups are O(room) not O(all history).
  /// Rebuilt on load/synchronize, maintained incrementally on
  /// send/remove/revise.
  final Map<String, List<Message>> _byRoom = {};
  final Map<String, Message> _byId = {};

  /// MA27: room id index so room()/messages()/message() are O(1)
  /// instead of a linear scan per inbox row / thread read.
  final Map<String, Room> _roomById = {};

  /// MA27: cached visible-message list per room. Thread builds
  /// read messages(id) several times; without this each read
  /// copies+filters the whole room. Invalidated by bumping
  /// [_visibleVersion] on every _changed()/synchronize().
  int _visibleVersion = 0;
  final Map<String, (int, String, List<Message>)> _visibleCache = {};

  /// MA48: cached [inbox] projection. Computing it scans every
  /// message of every room (search lowercases each text) and
  /// sorts; the home build reads it several times per frame.
  /// Keyed by (_visibleVersion, me, filter, search): every data
  /// mutation bumps _visibleVersion via _changed()/synchronize(),
  /// and filter/search are in the key, so a hit is exact.
  (int, String, String, String, List<Room>)? _inboxCache;

  void _reindex() {
    _byRoom.clear();
    _byId.clear();
    _roomById.clear();
    _visibleCache.clear();
    _inboxCache = null;
    for (final r in _rooms) {
      _roomById[r.id] = r;
    }
    for (final m in _messages) {
      (_byRoom[m.room] ??= []).add(m);
      _byId[m.id] = m;
    }
  }

  /// MA17 privacy: when false, inbox/search previews hide message
  /// and draft text (row still shows title/time/unread/draft state).
  bool showPreviews = true;

  void setShowPreviews(bool value) {
    if (showPreviews == value) return;
    showPreviews = value;
    _changed();
  }

  late Set<String> _flags;
  Map<String, DateTime> _muteUntil = {};
  late Map<String, String> _draft;
  late Map<String, int> _read;
  late Map<String, List<String>> _hearts;
  late Map<String, String> _pending;
  late int _next;
  String filter = 'All', search = '';
  bool failed = false;

  /// True when corrupt entries were dropped/clamped during load while
  /// valid history was preserved.
  bool recovered = false;
  bool _disposed = false;
  bool _saving = false;
  Future<void>? _writeFuture;
  bool _historyDirty = false;
  bool _metaDirty = false;
  final Map<String, String> _queued = {};
  Timer? _debounce;

  // ---- loading (defensive: preserve valid data, drop the rest) ----

  static List<dynamic> _list(Object? v) => v is List ? v : const [];
  static Map<String, dynamic> _map(Object? v) =>
      v is Map ? v.cast<String, dynamic>() : const {};
  static Set<String> _strings(Object? v) => {
    for (final x in _list(v))
      if (x is String) x,
  };

  void _load(String input, {String? meta, bool seeded = false}) {
    recovered = false;
    final decoded = jsonDecode(input);
    if (decoded is! Map) throw const FormatException('bad state');
    final data = decoded.cast<String, dynamic>();
    final metaData = meta == null
        ? data
        : _map(jsonDecode(meta).cast<String, dynamic>());
    final t = clock();

    names = {};
    for (final raw in _list(data['people'])) {
      final p = _map(raw);
      if (p['id'] is String && p['name'] is String) {
        names[p['id'] as String] = p['name'] as String;
      } else {
        recovered = true;
      }
    }
    if (names.isEmpty) throw const FormatException('no people');
    final meRaw = metaData['me'];
    me = meRaw is String && names.containsKey(meRaw) ? meRaw : 'rokib';
    if (!names.containsKey(me)) me = names.keys.first;

    _rooms = [];
    final roomIds = <String>{};
    for (final raw in _list(data['rooms'])) {
      final r = _map(raw);
      final id = r['id'], name = r['name'];
      final members = _strings(r['members']).toList();
      // A usable room needs >=2 distinct known members. This drops
      // corrupt solo "direct" rooms that used to crash the inbox.
      if (id is! String ||
          name is! String ||
          roomIds.contains(id) ||
          members.length < 2 ||
          members.any((m) => !names.containsKey(m))) {
        recovered = true;
        continue;
      }
      roomIds.add(id);
      _rooms.add(Room(id, name, members));
    }
    if (_rooms.isEmpty) throw const FormatException('no valid rooms');

    _messages = [];
    final messageIds = <String>{};
    final clientIds = <String>{};
    var maxNext = 100;
    for (final raw in _list(data['messages'])) {
      final m = _map(raw);
      final id = m['id'], room = m['room'], from = m['from'], text = m['text'];
      final clientId = m['clientId'] is String ? m['clientId'] as String : null;
      if (id is! String ||
          room is! String ||
          from is! String ||
          text is! String ||
          messageIds.contains(id) ||
          !roomIds.contains(room) ||
          !names.containsKey(from) ||
          (clientId != null && clientIds.contains(clientId))) {
        recovered = true;
        continue;
      }
      final time = m['time'] is int
          ? DateTime.fromMillisecondsSinceEpoch(m['time'] as int)
          : m['minutes'] is num
          ? t.subtract(Duration(minutes: (m['minutes'] as num).toInt()))
          : null;
      if (time == null) {
        recovered = true;
        continue;
      }
      messageIds.add(id);
      if (clientId != null) clientIds.add(clientId);
      final n = int.tryParse(id.replaceFirst(RegExp(r'^[mg]'), '')) ?? 0;
      if (n >= maxNext) maxNext = n + 1;
      _messages.add(
        Message(
          id,
          room,
          from,
          text,
          time,
          reply: m['reply'] is String ? m['reply'] as String : null,
          lake: m['art'] == 'lake',
          edited: m['edited'] == true,
          clientId: clientId,
        ),
      );
    }
    // Drop reply links pointing at missing messages.
    _messages = [
      for (final m in _messages)
        if (m.reply != null && !messageIds.contains(m.reply))
          Message(
            m.id,
            m.room,
            m.from,
            m.text,
            m.time,
            lake: m.lake,
            edited: m.edited,
            clientId: m.clientId,
          )
        else
          m,
    ];

    _flags = _strings(metaData['flags'] ?? ['going:nila', 'going:maya']);
    // Backward compatible: older meta has no muteUntil map; the
    // indefinite 'mute:' flag still works on its own.
    _muteUntil = {
      for (final e in _map(metaData['muteUntil']).entries)
        if (e.value is int)
          e.key: DateTime.fromMillisecondsSinceEpoch(e.value as int),
    };
    _draft = {
      for (final e in _map(metaData['drafts']).entries)
        if (e.value is String && (e.value as String).isNotEmpty)
          e.key: e.value as String,
    };
    _pending = {
      for (final e in _map(metaData['pending']).entries)
        if (e.value is String) e.key: e.value as String,
    };
    final counts = <String, int>{};
    for (final m in _messages) {
      counts[m.room] = (counts[m.room] ?? 0) + 1;
    }
    _read = {};
    for (final e in _map(metaData['read']).entries) {
      final v = e.value;
      final roomId = e.key.split(':').last;
      if (v is int && roomIds.contains(roomId)) {
        final max = counts[roomId] ?? 0;
        final clamped = v < 0 ? 0 : (v > max ? max : v);
        if (clamped != v) recovered = true;
        _read[e.key] = clamped;
      } else if (v != null) {
        recovered = true;
      }
    }
    if (seeded) {
      // First launch starts calm: sample history is already read for
      // every sample profile, so no unread badges greet a new user.
      for (final uid in names.keys) {
        for (final r in _rooms) {
          _read['$uid:${r.id}'] = counts[r.id] ?? 0;
        }
      }
    }
    _hearts = {};
    for (final e in _map(metaData['hearts']).entries) {
      if (!messageIds.contains(e.key)) {
        recovered = true;
        continue;
      }
      final who = _strings(e.value).where(names.containsKey).toList();
      if (who.isNotEmpty) _hearts[e.key] = who;
    }
    final storedNext = metaData['next'];
    _next = storedNext is int && storedNext > maxNext ? storedNext : maxNext;
    filter = 'All';
    search = '';
    showPreviews = metaData['showPreviews'] != false;
    // MA28 restore: validate tab range and that the room still
    // exists; anything else falls back to a calm home state.
    final storedTab = metaData['navTab'];
    navTab = storedTab is int && storedTab >= 0 && storedTab <= 4
        ? storedTab
        : 0;
    final storedRoom = metaData['selectedRoom'];
    selectedRoomId =
        storedRoom is String && _rooms.any((r) => r.id == storedRoom)
        ? storedRoom
        : null;
    _reindex();
    _historyDirty = false;
    _metaDirty = false;
  }

  // ---- persistence (split history/meta, write only what changed) ----

  String encodeHistory() => jsonEncode({
    'version': 2,
    'people': [
      for (final x in names.entries) {'id': x.key, 'name': x.value},
    ],
    'rooms': _rooms,
    'messages': _messages,
  });

  String encodeMeta() => jsonEncode({
    'version': 2,
    'me': me,
    'flags': _flags.toList(),
    'drafts': _draft,
    'read': _read,
    'hearts': _hearts,
    'pending': _pending,
    'muteUntil': {
      for (final e in _muteUntil.entries) e.key: e.value.millisecondsSinceEpoch,
    },
    'next': _next,
    'showPreviews': showPreviews,
    'navTab': navTab,
    'selectedRoom': selectedRoomId,
  });

  /// Combined single-document encoding (back-compat / tests).
  String encode() => jsonEncode({
    ...jsonDecode(encodeHistory()) as Map<String, dynamic>,
    ...jsonDecode(encodeMeta()) as Map<String, dynamic>,
  });

  bool _purged = false;

  /// True after [purge] until [reset] reloads preview samples.
  bool get purged => _purged;

  void flush() {
    _debounce?.cancel();
    // MA45: a debounced flush queued before purge must not
    // re-write purged history/meta afterwards.
    if (save == null || _purged) return;
    if (_historyDirty) {
      _queued[historyKey] = encodeHistory();
      _historyDirty = false;
    }
    if (_metaDirty) {
      _queued[metaKey] = encodeMeta();
      _metaDirty = false;
    }
    if (_queued.isNotEmpty && !_saving) {
      _writeFuture = _write();
      unawaited(_writeFuture);
    }
  }

  Future<void> _write() async {
    _saving = true;
    while (_queued.isNotEmpty) {
      final entry = _queued.entries.first;
      _queued.remove(entry.key);
      final previous = failed;
      try {
        await save!(entry.key, entry.value);
        if (_queued.isEmpty) failed = recovered;
      } catch (_) {
        failed = true;
        // Keep the failed payload dirty so a later flush retries it.
        if (entry.key == historyKey) {
          _historyDirty = true;
        } else {
          _metaDirty = true;
        }
      }
      if (!_disposed && previous != failed) notifyListeners();
    }
    _saving = false;
  }

  void _inboxStateChanged() {
    if (!_disposed) notifyListeners();
  }

  @override
  void dispose() {
    if (_disposed) return;
    _disposed = true;
    inboxState.removeListener(_inboxStateChanged);
    inboxState.dispose();
    networkUi.dispose();
    _tick?.cancel();
    _debounce?.cancel();
    super.dispose();
  }

  void _changed({bool history = false}) {
    _visibleVersion++;
    _metaDirty = true;
    if (history) _historyDirty = true;
    flush();
    notifyListeners();
  }

  /// Preview sample reset (labelled as such in UI): reloads
  /// the fictional seed. This is NOT a sign-out retention
  /// path — logout uses [purge] first (MA45).
  void reset() {
    _purged = false;
    _load(seed, seeded: true);
    failed = false;
    _changed(history: true);
  }

  /// MA45 purge-by-default: clear every in-memory field and
  /// delete the persisted history/meta keys via [onDelete].
  /// Returns keys whose deletion failed (empty = clean /
  /// memory-only). After purge, flush is blocked so queued
  /// writes cannot resurrect purged data; [reset] is the
  /// explicit preview-sample reload.
  Future<List<String>> purge() async {
    _debounce?.cancel();
    _tick?.cancel();
    _tick = null;
    _phone = null;
    serverRooms.clear();
    plans.clear();
    delivery.clear();
    queued.clear();
    _queued.clear();
    me = '';
    names = {};
    _rooms = [];
    _messages = [];
    _flags = {};
    _muteUntil = {};
    _draft = {};
    _read = {};
    _hearts = {};
    _pending = {};
    _next = 100;
    filter = 'All';
    search = '';
    selectedRoomId = null;
    navTab = 0;
    showPreviews = true;
    failed = false;
    recovered = false;
    _historyDirty = false;
    _metaDirty = false;
    _visibleVersion++;
    _reindex();
    networkUi
      ..client = null
      ..room = null
      ..me = null
      ..names = {}
      ..peerId = null
      ..incoming = null
      ..online = const []
      ..typingIds = const []
      ..error = null;
    inboxState.setReady();
    _purged = true;
    if (!_disposed) notifyListeners();
    // Let an already in-flight write land first, then delete:
    // otherwise it could complete after the delete and
    // resurrect purged keys.
    try {
      await _writeFuture;
    } catch (_) {}
    final failures = <String>[];
    final delete = onDelete;
    if (delete != null) {
      for (final key in [historyKey, metaKey]) {
        try {
          await delete(key);
        } catch (_) {
          failures.add(key);
        }
      }
    }
    return failures;
  }

  void switchTo(String uid) {
    if (!names.containsKey(uid)) return;
    me = uid;
    filter = 'All';
    search = '';
    selectedRoomId = null;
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

  /// The other member of a direct room, or null for a corrupt room
  /// with no other member (never throws).
  String? peer(Room r) {
    for (final id in r.members) {
      if (id != me) return id;
    }
    return null;
  }

  bool blocked(String uid) => _flags.contains('block:$me:$uid');
  bool unavailable(String uid) =>
      blocked(uid) || _flags.contains('block:$uid:$me');
  bool canSee(Room r) {
    if (!r.members.contains(me)) return false;
    if (r.group) return true;
    final other = peer(r);
    return other != null && !unavailable(other);
  }

  Room? room(String id) {
    final r = _roomById[id];
    return r != null && canSee(r) ? r : null;
  }

  String title(Room r) => r.group ? r.title : (names[peer(r)] ?? 'Chat');

  /// MA18 delete-for-me: hidden only on this account/device; the
  /// message still exists for everyone else. Distinct from
  /// delete-for-everyone (tombstone / local remove).
  bool hiddenForMe(String messageId) => _flags.contains('hide:$me:$messageId');

  void deleteForMe(String messageId) {
    if (message(messageId) == null) return;
    _flags.add('hide:$me:$messageId');
    _flags.remove('save:$me:$messageId');
    _changed();
  }

  List<Message> messages(String id) {
    if (room(id) == null) return const [];
    final hit = _visibleCache[id];
    if (hit != null && hit.$1 == _visibleVersion && hit.$2 == me) {
      return hit.$3;
    }
    final list = List<Message>.unmodifiable(
      (_byRoom[id] ?? const <Message>[]).where((m) => !hiddenForMe(m.id)),
    );
    // Bounded: cache at most the rooms actually opened recently.
    if (_visibleCache.length >= 32) _visibleCache.clear();
    _visibleCache[id] = (_visibleVersion, me, list);
    return list;
  }

  Message? message(String? id) {
    final m = id == null ? null : _byId[id];
    return m != null && room(m.room) != null ? m : null;
  }

  String draft(String id) => _draft['$me:$id'] ?? '';

  /// 32 lowercase hex digits from 16 secure random bytes
  /// (Alpha 1 clientId rule).
  String newClientId() => List.generate(
    16,
    (_) => _random.nextInt(256).toRadixString(16).padLeft(2, '0'),
  ).join();

  /// The stable client id for the current draft in [id], created and
  /// persisted when typing starts so a retry after restart reuses it.
  String? pendingClientId(String id) => _pending['$me:$id'];

  void type(String id, String text) {
    if (room(id) == null) return;
    final key = '$me:$id';
    if (text.isEmpty) {
      _draft.remove(key);
      _pending.remove(key);
    } else {
      _draft[key] = text;
      _pending.putIfAbsent(key, newClientId);
    }
    _metaDirty = true;
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 220), flush);
  }

  bool get revoked => _flags.contains("revoked:$me");
  void revoke() {
    if (!revoked) toggle("revoked:$me");
  }

  /// Muted indefinitely (legacy flag) or until an unexpired
  /// [muteUntil] instant.
  bool muted(String id) =>
      _flags.contains('mute:$me:$id') || muteUntil(id) != null;
  DateTime? muteUntil(String id) {
    final until = _muteUntil['$me:$id'];
    return until != null && until.isAfter(clock()) ? until : null;
  }

  bool archived(String id) => _flags.contains('archive:$me:$id');
  void setArchived(String id, bool value) {
    if (value) {
      _flags.add('archive:$me:$id');
    } else {
      _flags.remove('archive:$me:$id');
    }
    _changed();
  }

  void setMuteUntil(String id, DateTime? until) {
    _flags.remove('mute:$me:$id');
    if (until == null) {
      _muteUntil.remove('$me:$id');
    } else {
      _muteUntil['$me:$id'] = until;
    }
    _changed();
  }

  void muteFor(String id, Duration duration) =>
      setMuteUntil(id, clock().add(duration));
  void unmute(String id) {
    _flags.remove('mute:$me:$id');
    _muteUntil.remove('$me:$id');
    _changed();
  }

  bool saved(String id) => _flags.contains('save:$me:$id');
  bool pinned(String id) => _flags.contains('pin:$me:$id');
  void toggle(String key) {
    if (!_flags.remove(key)) _flags.add(key);
    _changed();
  }

  void mute(String id) => muted(id) ? unmute(id) : toggle('mute:$me:$id');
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

  int unread(String id) {
    if (connected) return serverRooms[id]?['unread'] ?? 0;
    final list = _byRoom[id] ?? const <Message>[];
    final raw = _read['$me:$id'] ?? 0;
    final start = raw < 0 ? 0 : (raw > list.length ? list.length : raw);
    return list.skip(start).where((m) => m.from != me).length;
  }

  /// Total unread across visible, unmuted, unarchived chats
  /// (MA02 tab badge). Muted/archived never inflate the badge.
  int get totalUnread => _rooms
      .where((r) => canSee(r) && !archived(r.id) && !muted(r.id))
      .fold(0, (sum, r) => sum + unread(r.id));

  void mark(String id) {
    _read['$me:$id'] = messages(id).length;
    _changed();
  }

  /// All rooms the current profile may see (direct + group),
  /// ignoring inbox filter/search. Used by M04 local search and
  /// unread totals.
  List<Room> get visibleRooms => _rooms.where(canSee).toList();

  /// Latest message in a room, or null for an empty conversation.
  Message? lastMessage(String id) => messages(id).lastOrNull;

  List<Room> get inbox {
    final hit = _inboxCache;
    if (hit != null &&
        hit.$1 == _visibleVersion &&
        hit.$2 == me &&
        hit.$3 == filter &&
        hit.$4 == search) {
      return hit.$5;
    }
    final q = search.toLowerCase().trim();
    bool matches(Room r) {
      if (q.isEmpty) return true;
      if (title(r).toLowerCase().contains(q)) return true;
      for (final m in _byRoom[r.id] ?? const <Message>[]) {
        if (m.text.toLowerCase().contains(q) ||
            (names[m.from]?.toLowerCase().contains(q) ?? false)) {
          return true;
        }
      }
      return false;
    }

    final rooms = _rooms
        .where(
          (r) =>
              canSee(r) &&
              (filter == 'Archived' ? archived(r.id) : !archived(r.id)) &&
              (filter != 'Groups' || r.group) &&
              (filter != 'Direct' || !r.group) &&
              (filter != 'Unread' || unread(r.id) > 0) &&
              matches(r),
        )
        .toList();
    // MA17: sort by pinned, then last activity (message time),
    // then room id — deterministic/stable across rebuilds so the
    // scroll position and row identity do not jump.
    DateTime? lastAt(Room r) => _byRoom[r.id]?.lastOrNull?.time;
    rooms.sort((a, b) {
      final pa = pinned(a.id), pb = pinned(b.id);
      if (pa != pb) return pa ? -1 : 1;
      final ta = lastAt(a), tb = lastAt(b);
      if (ta != null && tb != null) {
        final c = tb.compareTo(ta);
        if (c != 0) return c;
      } else if (ta != null) {
        return -1;
      } else if (tb != null) {
        return 1;
      }
      return a.id.compareTo(b.id);
    });
    final result = List<Room>.unmodifiable(rooms);
    _inboxCache = (_visibleVersion, me, filter, search, result);
    return result;
  }

  /// Send a message. One [clientId] per intentional send: retrying
  /// with the same id and same content is a no-op success, reusing it
  /// with changed content fails (id_conflict), and deliberately
  /// sending identical text again uses a fresh id. When [clientId] is
  /// omitted, the draft's persisted pending id is used.
  bool send(String id, String text, {String? reply, String? clientId}) {
    if (connected) return false;
    final trimmed = text.trim();
    if (room(id) == null ||
        trimmed.isEmpty ||
        trimmed.runes.length > maxRunes ||
        reply != null && message(reply)?.room != id) {
      return false;
    }
    final key = clientId ?? _pending['$me:$id'] ?? newClientId();
    final existing = _messages.where((m) => m.clientId == key).firstOrNull;
    if (existing != null) {
      final same =
          existing.room == id &&
          existing.from == me &&
          existing.text == trimmed &&
          existing.reply == reply;
      if (same) {
        _pending.remove('$me:$id');
        _draft.remove('$me:$id');
        _changed();
      }
      return same;
    }
    final sent = Message(
      'm${_next++}',
      id,
      me,
      trimmed,
      clock(),
      reply: reply,
      clientId: key,
    );
    _messages.add(sent);
    (_byRoom[id] ??= []).add(sent);
    _byId[sent.id] = sent;
    _pending.remove('$me:$id');
    _draft.remove('$me:$id');
    _read['$me:$id'] = messages(id).length;
    _changed(history: true);
    return true;
  }

  bool revise(String id, String text) {
    final m = message(id);
    if (m == null ||
        m.from != me ||
        text.trim().isEmpty ||
        text.trim().runes.length > maxRunes) {
      return false;
    }
    final revised = Message(
      m.id,
      m.room,
      m.from,
      text.trim(),
      m.time,
      reply: m.reply,
      lake: m.lake,
      edited: true,
      clientId: m.clientId,
    );
    _messages[_messages.indexOf(m)] = revised;
    final roomList = _byRoom[m.room];
    if (roomList != null) {
      final i = roomList.indexWhere((x) => x.id == m.id);
      if (i >= 0) roomList[i] = revised;
    }
    _byId[m.id] = revised;
    _changed(history: true);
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
    _byRoom[m.room]?.removeWhere((x) => x.id == id);
    _byId.remove(id);
    _changed(history: true);
  }

  String? direct(String uid) => room(_pair(uid))?.id;
  bool incoming(String uid) => _flags.contains('request:$uid:$me');
  bool sent(String uid) => _flags.contains('request:$me:$uid');
  void request(String uid) {
    if (!names.containsKey(uid) ||
        uid == me ||
        unavailable(uid) ||
        direct(uid) != null) {
      return;
    }
    if (incoming(uid)) {
      _flags.remove('request:$uid:$me');
      final created = Room(_pair(uid), '', [me, uid]);
      _rooms.add(created);
      _roomById[created.id] = created;
      _changed(history: true);
    } else {
      toggle('request:$me:$uid');
    }
  }

  void block(String uid) {
    if (!names.containsKey(uid) || uid == me) return;
    _flags.removeAll(['request:$me:$uid', 'request:$uid:$me']);
    _draft.remove('$me:${_pair(uid)}');
    _pending.remove('$me:${_pair(uid)}');
    toggle('block:$me:$uid');
  }

  String? createGroup(String name, Set<String> members) {
    final label = name.trim();
    if (label.isEmpty ||
        members.length < 2 ||
        members.any((v) => direct(v) == null)) {
      return null;
    }
    final id = 'g${_next++}';
    final created = Room(id, label, [me, ...members]);
    _rooms.add(created);
    _roomById[id] = created;
    _changed(history: true);
    return id;
  }
}
