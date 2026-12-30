import 'dart:convert';
import 'dart:async';
import 'dart:math';
import 'package:orbit_delivery/phone.dart';
import 'package:orbit_delivery/delivery.dart' show decodeMessage;
import 'package:orbit_delivery/meetup.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'core/search_text.dart';
import 'm04/inbox_state.dart';
import 'network_ui.dart';

typedef Json = Map<String, dynamic>;

/// MA62 (Muse 1): a malformed/partial synchronize() projection
/// (or a room rev moving backwards) fails as `bad_response`
/// with the last complete state intact — never a raw cast
/// error and never half-applied.
class SynchronizeFailure implements Exception {
  final String code;
  const SynchronizeFailure(this.code);
  @override
  String toString() => code;
}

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

  /// MA105: clears held pending deep links/routes
  /// (PendingDeepLinkRegistry.clearAll) at the start of
  /// [purge] (logout / clear-local-data). Settable because
  /// the store is created before the routers exist. A
  /// throwing callback never blocks the purge.
  void Function()? onClearPendingDeepLinks;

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
    _totalUnreadCache = null;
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
      var corrupt = false;
      try {
        _load(saved ?? seed, meta: savedMeta, seeded: saved == null);
        if (recovered) {
          failed = true;
          corrupt = true;
        }
      } catch (_) {
        // Undecodable storage: fall back to the fixture rather than
        // crash-looping on every launch. The whole corrupt
        // document is discarded — never partially applied.
        _load(seed, seeded: true);
        failed = true;
        corrupt = true;
      }
      if (corrupt) {
        // MA68: clear corrupt residue from disk so it cannot
        // resurrect next launch. With a save sink, rewrite the
        // cleaned in-memory state through the normal serialized
        // write queue (valid history survives, sentinel fields
        // do not); with only a delete sink, delete both keys.
        if (save != null) {
          _historyDirty = true;
          _metaDirty = true;
          flush();
        } else if (onDelete != null) {
          for (final key in [historyKey, metaKey]) {
            unawaited(
              Future<void>(() async {
                try {
                  await onDelete!(key);
                } catch (_) {}
              }),
            );
          }
        }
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
    try {
      _synchronize();
    } on SynchronizeFailure {
      rethrow;
    } catch (_) {
      // Partial/malformed projection: locals were discarded,
      // last complete state stands; surface bad_response only.
      throw const SynchronizeFailure('bad_response');
    }
  }

  // MA107: server-projection bounds. A hostile/buggy snapshot
  // must fail closed as bad_response (last complete state
  // intact) instead of inflating rooms/members/reactions/
  // people/events without limit. Caps mirror the persisted
  // bounds below and the connected summary member cap.
  static const maxSyncRooms = 1000;
  static const maxSyncMembersPerRoom = 4096;
  static const maxSyncPeoplePerRoom = 4096;
  static const maxSyncNames = 20000;
  static const maxSyncHearts = 50000;
  static const maxSyncMessages = 50000;
  static const maxSyncPending = 1000;

  void _synchronize() {
    final link = _phone;
    if (_disposed || link == null) return;
    Never bad() => throw const SynchronizeFailure('bad_response');
    if (link.rooms.length > maxSyncRooms ||
        link.client.pending.length > maxSyncPending ||
        !_idOk(me) ||
        !_labelOk(link.identity['alias']) ||
        (link.identity['alias'] as String).trim().isEmpty) {
      bad();
    }
    // MA56: build the whole projection in locals and commit
    // only once every room/event has parsed. A malformed entry
    // mid-loop previously left serverRooms/_rooms/_messages
    // half-cleared with stale indexes and caches; now the last
    // complete state stays intact and the error propagates.
    final previous = {
      for (final e in serverRooms.entries) e.key: e.value['rev'],
    };
    final newServerRooms = <String, Json>{};
    final newPlans = <String, Meetup>{};
    final newQueued = <String, String>{};
    final newDelivery = <String, String>{};
    final newHearts = <String, List<String>>{};
    final newNames = <String, String>{me: link.identity['alias']};
    final newRooms = <Room>[];
    final newMessages = <Message>[];
    final newFlags = Set<String>.of(_flags);
    final newMuteUntil = Map<String, DateTime>.of(_muteUntil);
    final newDraft = Map<String, String>.of(_draft);
    final newPending = Map<String, String>.of(_pending);
    final now = clock().millisecondsSinceEpoch;
    final captions = <String, String>{};
    final confirmed = <String>{};
    final seenMessageIds = <String>{};
    var heartCount = 0;
    for (final room in link.rooms) {
      if (!_idOk(room['room']) ||
          (room['kind'] != 'direct' && room['kind'] != 'group')) {
        bad();
      }
      final String id = room['room'] as String;
      // MA62: rev is monotonic per room — a lower rev than the
      // last complete projection is a stale/replayed snapshot,
      // bad_response, not a silent rollback. (A room absent
      // from the previous projection has no rev to compare.)
      final rev = room['rev'];
      final priorRev = previous[id];
      if (rev is! int || rev < 0 || (priorRev is int && rev < priorRev)) {
        throw const SynchronizeFailure('bad_response');
      }
      if (newServerRooms.containsKey(id)) {
        throw const SynchronizeFailure('bad_response');
      }
      newServerRooms[id] = room;
      // MA107: reactions are deduped per message (a replayed
      // heart must not inflate the count) and shape-filtered.
      final heartsRaw = room['hearts'] ?? const [];
      if (heartsRaw is! List) bad();
      for (final heart in heartsRaw) {
        if (heart is! Map || !_idOk(heart['message']) || !_idOk(heart['uid'])) {
          bad();
        }
        final who = newHearts.putIfAbsent(heart['message'] as String, () => []);
        if (!who.contains(heart['uid'])) {
          if (who.length >= maxSyncMembersPerRoom ||
              ++heartCount > maxSyncHearts) {
            bad();
          }
          who.add(heart['uid'] as String);
        }
      }
      final membersRaw = room['members'];
      if (membersRaw is! List ||
          membersRaw.length > maxSyncMembersPerRoom ||
          membersRaw.any((m) => !_idOk(m)) ||
          membersRaw.toSet().length != membersRaw.length) {
        bad();
      }
      final members = membersRaw.cast<String>();
      final peopleRaw = room['people'];
      if (peopleRaw is! List || peopleRaw.length > maxSyncPeoplePerRoom) {
        bad();
      }
      final seenPeople = <String>{};
      for (final person in peopleRaw) {
        if (person is! Map ||
            !_idOk(person['uid']) ||
            !_labelOk(person['alias']) ||
            (person['alias'] as String).trim().isEmpty ||
            !seenPeople.add(person['uid'] as String)) {
          bad();
        }
        newNames[person['uid'] as String] = person['alias'] as String;
        if (newNames.length > maxSyncNames) bad();
      }
      final title = room['kind'] == 'group' ? link.title(room) : '';
      if (!_labelOk(title)) bad();
      newRooms.add(Room(id, title, members));
      // MA01b: map CP03 inbox summary fields into inbox UI state
      // when present (absent in older projections = local flags).
      if (room['pinned'] is bool) {
        room['pinned'] == true
            ? newFlags.add('pin:$me:$id')
            : newFlags.remove('pin:$me:$id');
      }
      if (room['archived'] is bool) {
        room['archived'] == true
            ? newFlags.add('archive:$me:$id')
            : newFlags.remove('archive:$me:$id');
      }
      if (room.containsKey('muteUntil')) {
        final until = room['muteUntil'];
        final parsed = until is String ? DateTime.tryParse(until) : null;
        if (parsed != null) {
          newMuteUntil['$me:$id'] = parsed;
        } else {
          newMuteUntil.remove('$me:$id');
        }
      }
      final events = link.history(id);
      if (events.length > maxSyncMessages ||
          newMessages.length + events.length > maxSyncMessages) {
        bad();
      }
      final plan = projectMeetup(events, room, now, captions);
      if (captions.length > maxSyncMessages) bad();
      if (plan != null) newPlans[id] = plan;
      for (final event in events) {
        if (!_idOk(event['sender']) ||
            !_idOk(event['id']) ||
            event['at'] is! int ||
            (event['at'] as int) < 0 ||
            (event['at'] as int) > 4102444800000 ||
            (event['reply'] != null && !_idOk(event['reply'])) ||
            (event['clientId'] != null && !_idOk(event['clientId'])) ||
            !seenMessageIds.add(event['id'] as String)) {
          bad();
        }
        final String author = event['sender'] as String;
        final String mid = event['id'] as String;
        newNames.putIfAbsent(author, () => 'Former member');
        if (newNames.length > maxSyncNames) bad();
        String body;
        try {
          body = captions[mid] ?? decodeMessage(event['payload']);
        } on FormatException {
          body = '[Unsupported message]';
        }
        if (body.length > 65536) bad();
        newMessages.add(
          Message(
            mid,
            id,
            author,
            body,
            DateTime.fromMillisecondsSinceEpoch(event['at'] as int),
            reply: event['reply'] as String?,
            clientId: event['clientId'] as String?,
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
          newDelivery[mid] = 'Sent';
        }
      }
    }
    newMessages.sort((a, b) => a.time.compareTo(b.time));
    final seenPending = <String>{};
    for (final item in link.client.pending) {
      // MA107: a duplicated pending clientId is one send, not
      // two queued bubbles.
      if (!seenPending.add(item.clientId)) continue;
      if (link.closed ||
          !newServerRooms.containsKey(item.room) ||
          confirmed.contains(item.clientId))
        continue;
      final id = 'queued-${item.clientId}';
      final pendingBody = decodeMessage(item.payload);
      if (pendingBody.length > 65536 || newMessages.length >= maxSyncMessages) {
        bad();
      }
      newQueued[id] = item.clientId;
      newMessages.add(
        Message(
          id,
          item.room,
          me,
          pendingBody,
          clock(),
          reply: item.reply,
          clientId: item.clientId,
        ),
      );
      newDelivery[id] =
          link.issues.containsKey(item.room) ||
              item.rev != newServerRooms[item.room]?['rev']
          ? 'Review required'
          : 'Queued';
    }
    bool invalid(String key) {
      final id = key.split(':').last;
      return !newServerRooms.containsKey(id) ||
          previous[id] != newServerRooms[id]?['rev'];
    }

    newDraft.removeWhere((k, v) => invalid(k));
    newPending.removeWhere((k, v) => invalid(k));
    newFlags.removeWhere(
      (k) => k.startsWith('save:') || k.startsWith('hide:')
          ? _byId[k.split(':').last] == null &&
                !newMessages.any((m) => m.id == k.split(':').last)
          : !newServerRooms.containsKey(k.split(':').last),
    );
    newMuteUntil.removeWhere(
      (k, v) => !newServerRooms.containsKey(k.split(':').last),
    );
    // Commit: no parsing past this point, so no partial state.
    serverRooms
      ..clear()
      ..addAll(newServerRooms);
    plans
      ..clear()
      ..addAll(newPlans);
    queued
      ..clear()
      ..addAll(newQueued);
    delivery
      ..clear()
      ..addAll(newDelivery);
    _hearts
      ..clear()
      ..addAll(newHearts);
    names = newNames;
    _rooms = newRooms;
    _messages = newMessages;
    _flags = newFlags;
    _muteUntil = newMuteUntil;
    _draft = newDraft;
    _pending = newPending;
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

  /// MA52: cached [totalUnread]. Computing it scans every
  /// visible room and, per room, the unread tail of its
  /// messages; the home build reads it for the tab badge on
  /// every frame. Keyed by (_visibleVersion, me) like the
  /// inbox cache — every data/flag/read mutation bumps
  /// _visibleVersion via _changed()/synchronize() — plus the
  /// mute-expiry interval containing the compute instant,
  /// because muted() is time-dependent: the cached value is
  /// only served while the clock stays in [latest expiry at
  /// or before compute, earliest expiry after compute), so an
  /// expiring mute is never masked — and neither is a mute
  /// revived by the clock moving backwards past its expiry
  /// (MA56).
  (int, String, DateTime?, DateTime?, int)? _totalUnreadCache;

  void _reindex() {
    _byRoom.clear();
    _byId.clear();
    _roomById.clear();
    _visibleCache.clear();
    _inboxCache = null;
    _totalUnreadCache = null;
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

  // MA68 restore bounds: documents/collections larger than
  // the writers can legitimately produce are corrupt residue.
  static const maxHistoryChars = 8 * 1024 * 1024;
  static const maxMetaChars = 2 * 1024 * 1024;
  static const _maxPeople = 1000;
  static const _maxRooms = 1000;
  static const _maxMessages = 50000;
  static const _maxDrafts = 200;

  static bool _idOk(Object? v) =>
      v is String &&
      v.isNotEmpty &&
      v.length <= 128 &&
      v.trim() == v &&
      !v.runes.any((r) => r < 0x20 || r == 0x7f || (r >= 0x80 && r <= 0x9f));

  static bool _labelOk(Object? v) =>
      v is String &&
      v.length <= 256 &&
      !v.runes.any((r) => r < 0x20 || r == 0x7f || (r >= 0x80 && r <= 0x9f));

  void _checkVersion(Map<String, dynamic> data, {required bool meta}) {
    // Seed history is v1, written history/meta are v2, legacy
    // meta may omit the field. Anything else (future version,
    // string, double, bool) is unknown: reject the document
    // whole instead of partially applying a foreign schema.
    final v = data['version'];
    if (v == null) return; // legacy document
    if (v is! int || (v != 1 && v != 2)) {
      throw const FormatException('unknown schema version');
    }
  }

  void _load(String input, {String? meta, bool seeded = false}) {
    recovered = false;
    if (input.length > maxHistoryChars ||
        (meta != null && meta.length > maxMetaChars)) {
      throw const FormatException('oversized persisted state');
    }
    final decoded = jsonDecode(input);
    if (decoded is! Map) throw const FormatException('bad state');
    final data = decoded.cast<String, dynamic>();
    _checkVersion(data, meta: false);
    final Map<String, dynamic> metaData;
    if (meta == null) {
      metaData = data;
    } else {
      final metaDecoded = jsonDecode(meta);
      if (metaDecoded is! Map) {
        throw const FormatException('bad meta state');
      }
      metaData = metaDecoded.cast<String, dynamic>();
      _checkVersion(metaData, meta: true);
    }
    final t = clock();

    names = {};
    final peopleRaw = data['people'];
    if (peopleRaw != null && peopleRaw is! List) recovered = true;
    for (final raw in _list(peopleRaw)) {
      final p = _map(raw);
      if (_idOk(p['id']) &&
          _labelOk(p['name']) &&
          (p['name'] as String).isNotEmpty &&
          !names.containsKey(p['id']) &&
          names.length < _maxPeople) {
        names[p['id'] as String] = p['name'] as String;
      } else {
        recovered = true;
      }
    }
    if (names.isEmpty) throw const FormatException('no people');
    final meRaw = metaData['me'];
    if (meRaw != null && !(meRaw is String && names.containsKey(meRaw))) {
      recovered = true;
    }
    me = meRaw is String && names.containsKey(meRaw) ? meRaw : 'rokib';
    if (!names.containsKey(me)) me = names.keys.first;

    _rooms = [];
    final roomIds = <String>{};
    final roomsRaw = data['rooms'];
    if (roomsRaw != null && roomsRaw is! List) recovered = true;
    for (final raw in _list(roomsRaw)) {
      final r = _map(raw);
      final id = r['id'], name = r['name'];
      final membersRaw = r['members'];
      final members = _strings(membersRaw).toList();
      if (membersRaw is List &&
          (members.length != membersRaw.length ||
              membersRaw.any((m) => !_idOk(m)))) {
        recovered = true;
      }
      // A usable room needs >=2 distinct known members. This drops
      // corrupt solo "direct" rooms that used to crash the inbox.
      if (!_idOk(id) ||
          !_labelOk(name) ||
          roomIds.contains(id) ||
          _rooms.length >= _maxRooms ||
          members.length < 2 ||
          members.length > _maxPeople ||
          members.any((m) => !names.containsKey(m))) {
        recovered = true;
        continue;
      }
      roomIds.add(id as String);
      _rooms.add(Room(id, name as String, members));
    }
    if (_rooms.isEmpty) throw const FormatException('no valid rooms');

    _messages = [];
    final messageIds = <String>{};
    final clientIds = <String>{};
    var maxNext = 100;
    final messagesRaw = data['messages'];
    if (messagesRaw != null && messagesRaw is! List) recovered = true;
    // Message instants must be plausible: an extreme epoch
    // throws RangeError in DateTime construction and a
    // far-future sentinel would pin a fake message at the
    // top of every inbox forever.
    final earliest = DateTime.utc(2000).millisecondsSinceEpoch;
    final latest = t.add(const Duration(days: 366)).millisecondsSinceEpoch;
    for (final raw in _list(messagesRaw)) {
      final m = _map(raw);
      final id = m['id'], room = m['room'], from = m['from'], text = m['text'];
      final clientRaw = m['clientId'];
      final clientId = clientRaw is String ? clientRaw : null;
      if (clientRaw != null && !_idOk(clientRaw)) {
        recovered = true;
        continue;
      }
      if (!_idOk(id) ||
          !_idOk(room) ||
          !_idOk(from) ||
          text is! String ||
          text.isEmpty ||
          text.runes.length > maxRunes ||
          _messages.length >= _maxMessages ||
          messageIds.contains(id) ||
          !roomIds.contains(room) ||
          !names.containsKey(from) ||
          (clientId != null && clientIds.contains(clientId))) {
        recovered = true;
        continue;
      }
      DateTime? time;
      if (m['time'] is int) {
        final ms = m['time'] as int;
        if (ms >= earliest && ms <= latest) {
          time = DateTime.fromMillisecondsSinceEpoch(ms);
        }
      } else if (m['minutes'] is int) {
        final minutes = m['minutes'] as int;
        if (minutes >= 0 && minutes <= 366 * 24 * 60) {
          time = t.subtract(Duration(minutes: minutes));
        }
      }
      if (time == null) {
        recovered = true;
        continue;
      }
      if ((m['reply'] != null && !_idOk(m['reply'])) ||
          (m['edited'] != null && m['edited'] is! bool) ||
          (m['art'] != null && m['art'] != 'lake')) {
        recovered = true;
      }
      messageIds.add(id as String);
      if (clientId != null) clientIds.add(clientId);
      final n = int.tryParse(id.replaceFirst(RegExp(r'^[mg]'), '')) ?? 0;
      if (n >= maxNext && n < 100000000) maxNext = n + 1;
      _messages.add(
        Message(
          id,
          room as String,
          from as String,
          text,
          time,
          reply: _idOk(m['reply']) ? m['reply'] as String : null,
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

    // MA68: flags are an allowlisted vocabulary referencing
    // known people/rooms/messages. Unknown or dangling flags
    // are corrupt residue, not state to re-persist forever.
    bool flagOk(String flag) {
      final parts = flag.split(':');
      return switch (parts) {
        ['going', final uid] ||
        ['revoked', final uid] => names.containsKey(uid),
        ['pin' || 'archive' || 'mute', final uid, final room] =>
          names.containsKey(uid) && roomIds.contains(room),
        ['block' || 'request', final a, final b] =>
          names.containsKey(a) && names.containsKey(b),
        ['save' || 'hide', final uid, final mid] =>
          names.containsKey(uid) && messageIds.contains(mid),
        _ => false,
      };
    }

    final flagsRaw = metaData['flags'];
    if (flagsRaw != null && flagsRaw is! List) recovered = true;
    _flags = {};
    for (final flag in _strings(flagsRaw ?? ['going:nila', 'going:maya'])) {
      if (flagOk(flag)) {
        _flags.add(flag);
      } else {
        recovered = true;
      }
    }
    if (flagsRaw is List && flagsRaw.any((f) => f is! String)) {
      recovered = true;
    }
    // Backward compatible: older meta has no muteUntil map; the
    // indefinite 'mute:' flag still works on its own.
    _muteUntil = {};
    final muteRaw = metaData['muteUntil'];
    if (muteRaw != null && muteRaw is! Map) recovered = true;
    for (final e in _map(muteRaw).entries) {
      final parts = e.key.split(':');
      final v = e.value;
      if (parts.length == 2 &&
          names.containsKey(parts[0]) &&
          roomIds.contains(parts[1]) &&
          v is int &&
          v >= t.subtract(const Duration(days: 366)).millisecondsSinceEpoch &&
          v <= latest) {
        _muteUntil[e.key] = DateTime.fromMillisecondsSinceEpoch(v);
      } else {
        recovered = true;
      }
    }
    bool draftKeyOk(String key) {
      final parts = key.split(':');
      return parts.length == 2 &&
          names.containsKey(parts[0]) &&
          roomIds.contains(parts[1]);
    }

    _draft = {};
    final draftsRaw = metaData['drafts'];
    if (draftsRaw != null && draftsRaw is! Map) recovered = true;
    for (final e in _map(draftsRaw).entries) {
      final v = e.value;
      if (draftKeyOk(e.key) &&
          v is String &&
          v.isNotEmpty &&
          v.runes.length <= maxRunes) {
        _draft[e.key] = v;
      } else {
        recovered = true;
      }
    }
    while (_draft.length > _maxDrafts) {
      _draft.remove(_draft.keys.first);
      recovered = true;
    }
    _pending = {};
    final pendingRaw = metaData['pending'];
    if (pendingRaw != null && pendingRaw is! Map) recovered = true;
    for (final e in _map(pendingRaw).entries) {
      if (draftKeyOk(e.key) && _idOk(e.value)) {
        _pending[e.key] = e.value as String;
      } else {
        recovered = true;
      }
    }
    while (_pending.length > _maxDrafts) {
      _pending.remove(_pending.keys.first);
      recovered = true;
    }
    final counts = <String, int>{};
    for (final m in _messages) {
      counts[m.room] = (counts[m.room] ?? 0) + 1;
    }
    _read = {};
    final readRaw = metaData['read'];
    if (readRaw != null && readRaw is! Map) recovered = true;
    for (final e in _map(readRaw).entries) {
      final v = e.value;
      final parts = e.key.split(':');
      final roomId = parts.length == 2 ? parts[1] : '';
      if (v is int &&
          names.containsKey(parts.first) &&
          roomIds.contains(roomId)) {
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
    final heartsRaw = metaData['hearts'];
    if (heartsRaw != null && heartsRaw is! Map) recovered = true;
    for (final e in _map(heartsRaw).entries) {
      if (!messageIds.contains(e.key)) {
        recovered = true;
        continue;
      }
      final whoRaw = e.value;
      final who = _strings(whoRaw).where(names.containsKey).toList();
      if (whoRaw is! List || who.length != whoRaw.length) {
        recovered = true;
      }
      if (who.isNotEmpty) _hearts[e.key] = who;
    }
    final storedNext = metaData['next'];
    if (storedNext != null &&
        (storedNext is! int ||
            storedNext <= 0 ||
            storedNext > maxNext + 100000)) {
      recovered = true;
    }
    _next =
        storedNext is int &&
            storedNext > maxNext &&
            storedNext <= maxNext + 100000
        ? storedNext
        : maxNext;
    filter = 'All';
    search = '';
    if (metaData['showPreviews'] != null && metaData['showPreviews'] is! bool) {
      recovered = true;
    }
    showPreviews = metaData['showPreviews'] != false;
    // MA28 restore: validate tab range and that the room still
    // exists; anything else falls back to a calm home state.
    final storedTab = metaData['navTab'];
    if (storedTab != null &&
        (storedTab is! int || storedTab < 0 || storedTab > 4)) {
      recovered = true;
    }
    navTab = storedTab is int && storedTab >= 0 && storedTab <= 4
        ? storedTab
        : 0;
    final storedRoom = metaData['selectedRoom'];
    if (storedRoom != null &&
        !(storedRoom is String && roomIds.contains(storedRoom))) {
      recovered = true;
    }
    selectedRoomId = storedRoom is String && roomIds.contains(storedRoom)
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
    try {
      onClearPendingDeepLinks?.call();
    } catch (_) {
      // Clearing must not abort the purge.
    }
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
    // MA53: purge the whole network session surface —
    // scheduled intents carry message text and chat prefs
    // carry mute/pin state for the purged account.
    networkUi.clearSessionState();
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

  /// MA70: only the known inbox chips are valid filters; an
  /// unknown value (stale persisted state, typo) falls back to
  /// 'All' instead of leaving no chip selected while behaving
  /// almost like All.
  static const inboxFilters = {'All', 'Groups', 'Direct', 'Unread', 'Archived'};

  void setFilter(String value) {
    filter = inboxFilters.contains(value) ? value : 'All';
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

  /// MA71: returns false when [text] exceeds the 4000-rune
  /// draft cap — the prior draft and its pending clientId are
  /// kept exactly and nothing oversized is persisted (restore
  /// drops oversized drafts, so storing one here silently lost
  /// the whole draft on restart). The composer field still
  /// holds the typed text, so the too-long send error and
  /// editing back under the cap keep working. This aligns the
  /// preview store with DraftStore/connected (MA44).
  bool type(String id, String text) {
    if (room(id) == null) return false;
    if (text.runes.length > maxRunes) {
      // Keep a stable pending clientId for the too-long ->
      // fix -> Retry flow even when there is no prior draft
      // to keep; the oversized text itself is never stored.
      final key = '$me:$id';
      if (draft(id).isEmpty && !_pending.containsKey(key)) {
        _pending[key] = newClientId();
        _metaDirty = true;
        _debounce?.cancel();
        _debounce = Timer(const Duration(milliseconds: 220), flush);
      }
      return false;
    }
    // MA52 draft-typing: typing never notifies listeners (the
    // composer owns its own rebuild; the inbox draft preview
    // refreshes on the next store change), and an unchanged
    // draft is a no-op so repeated onChanged callbacks with
    // the same text do not churn the debounce timer or the
    // pending-id map on every keystroke.
    if (draft(id) == text &&
        (text.isEmpty
            ? !_pending.containsKey('$me:$id')
            : _pending.containsKey('$me:$id'))) {
      return true;
    }
    final key = '$me:$id';
    if (text.isEmpty) {
      _draft.remove(key);
      _pending.remove(key);
    } else {
      // Least-recently-written eviction, same bound restore
      // enforces, so the in-session map cannot outgrow it.
      _draft.remove(key);
      _draft[key] = text;
      _pending.putIfAbsent(key, newClientId);
      while (_draft.length > _maxDrafts) {
        final evicted = _draft.keys.first;
        if (evicted == key) break;
        _draft.remove(evicted);
        _pending.remove(evicted);
      }
    }
    _metaDirty = true;
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 220), flush);
    return true;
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

  /// MA70: saved moments must not resurrect content the user
  /// hid (delete-for-me) or that came from a blocked sender in
  /// a shared group — both leaked through Moments search.
  List<Message> get bookmarks => _messages.reversed
      .where((m) => saved(m.id) && room(m.room) != null && searchable(m))
      .toList();

  /// MA70: a message may surface in search/preview only when it
  /// is not hidden-for-me and its sender is not blocked by me.
  /// (Direct chats with blocked peers are already invisible via
  /// [canSee]; this closes the shared-group sender leak.)
  bool searchable(Message m) =>
      !hiddenForMe(m.id) && (m.from == me || !blocked(m.from));
  List<String> get going =>
      names.keys.where((u) => _flags.contains('going:$u')).toList();
  void rsvp() => toggle('going:$me');

  int unread(String id) {
    if (connected) {
      final raw = serverRooms[id]?['unread'];
      return raw is int && raw > 0 ? raw : 0;
    }
    final list = _byRoom[id] ?? const <Message>[];
    final raw = _read['$me:$id'] ?? 0;
    final start = raw < 0 ? 0 : (raw > list.length ? list.length : raw);
    return list.skip(start).where((m) => m.from != me).length;
  }

  /// Total unread across visible, unmuted, unarchived chats
  /// (MA02 tab badge). Muted/archived never inflate the badge.
  int get totalUnread {
    final now = clock();
    final hit = _totalUnreadCache;
    if (hit != null && hit.$1 == _visibleVersion && hit.$2 == me) {
      final validFrom = hit.$3;
      final validUntil = hit.$4;
      if ((validFrom == null || !now.isBefore(validFrom)) &&
          (validUntil == null || now.isBefore(validUntil))) {
        return hit.$5;
      }
    }
    final total = _rooms
        .where((r) => canSee(r) && !archived(r.id) && !muted(r.id))
        .fold(0, (sum, r) => sum + unread(r.id));
    DateTime? validFrom;
    DateTime? validUntil;
    for (final entry in _muteUntil.entries) {
      if (!entry.key.startsWith('$me:')) continue;
      final until = entry.value;
      if (until.isAfter(now)) {
        if (validUntil == null || until.isBefore(validUntil)) {
          validUntil = until;
        }
      } else if (validFrom == null || until.isAfter(validFrom)) {
        validFrom = until;
      }
    }
    _totalUnreadCache = (_visibleVersion, me, validFrom, validUntil, total);
    return total;
  }

  void mark(String id) {
    // MA53: index into _byRoom, not the visible subset —
    // hidden-for-me messages otherwise resurrect as unread.
    _read['$me:$id'] = (_byRoom[id] ?? const []).length;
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
    // MA70: normalized comparison (Bangla NFC/NFD, ZWJ/ZWNJ,
    // Bengali digits, case) and only searchable messages — the
    // raw _byRoom scan let hidden-for-me text and blocked group
    // senders match, leaking their existence via the room row.
    // A query that normalizes to empty (blank / zero-width only)
    // is no search at all, matching the empty-query UI state.
    final q = normalizeForSearch(search);
    bool matches(Room r) {
      if (q.isEmpty) return true;
      if (searchContains(title(r), q)) return true;
      for (final m in _byRoom[r.id] ?? const <Message>[]) {
        if (!searchable(m)) continue;
        if (searchContains(m.text, q) ||
            searchContains(names[m.from] ?? '', q)) {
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
    // MA53: _read indexes _byRoom (unread()); messages() is
    // the visible subset and may be a stale cached list
    // without the just-sent message.
    _read['$me:$id'] = (_byRoom[id] ?? const []).length;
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
    // MA53: position in _byRoom (the _read index space); a
    // hidden-for-me message is absent from messages() and
    // its -1 position decremented every read marker.
    final pos = (_byRoom[m.room] ?? const []).indexWhere((x) => x.id == id);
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
