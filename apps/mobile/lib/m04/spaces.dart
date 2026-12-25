import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'design_tokens.dart';
import 'meetup_backend.dart' show BackendMeetupPanel, MeetupBackendController;
import 'meetups.dart' show MeetupCommunityController, MeetupSafetyPanel;
import 'storage.dart' show StorageBackend;

/// MA06 — A08/B05 Spaces and meetups (Android side).
///
/// HONESTY BOUNDARY: meetup/RSVP backend ops do not exist yet
/// (polls + availability exist in network_dart; see
/// MA06_INTEGRATION.md for the ops Muse 1 must add). Data here
/// is fictional/synthetic, sync goes through an injectable
/// [SpacesTransport] with a labelled fake, reminders are
/// BEST-EFFORT only (never guaranteed delivery), quiet hours
/// suppresses reminders locally, and add-to-calendar / exact
/// alarms sit behind interfaces whose platform providers fail
/// honestly until the native side exists.

const bestEffortReminderLabel =
    'Best-effort reminder — delivery is not guaranteed';
const syntheticSpacesLabel =
    'Synthetic Spaces data — meetup sync is not live yet';

enum SpaceRole { owner, member }

enum RsvpState { none, going, maybe, cant, waitlist }

enum AvailabilityStatus { available, busy, quiet, away, hidden }

extension AvailabilityLabel on AvailabilityStatus {
  String get label => switch (this) {
    AvailabilityStatus.available => 'Available',
    AvailabilityStatus.busy => 'Busy',
    AvailabilityStatus.quiet => 'Quiet',
    AvailabilityStatus.away => 'Away',
    AvailabilityStatus.hidden => 'Hidden',
  };
}

class Space {
  final String id;
  String name;
  String description;
  final String ownerId;
  final List<String> memberIds;
  bool archived;
  final String? chatRoomId;
  Space({
    required this.id,
    required this.name,
    this.description = '',
    required this.ownerId,
    required this.memberIds,
    this.archived = false,
    this.chatRoomId,
  });
  SpaceRole roleOf(String user) =>
      user == ownerId ? SpaceRole.owner : SpaceRole.member;
}

class MeetupPlan {
  final String id;
  final String? spaceId;
  String title;
  String place;
  DateTime startsAtUtc;
  String description;
  final String organizerId;
  final List<String> inviteeIds;
  final Map<String, RsvpState> rsvps;
  int? capacity;
  bool confirmed;
  bool cancelled;
  String? cancelReason;
  final List<String> history;
  final Set<String> needsReconfirm;
  int rev;
  MeetupPlan({
    required this.id,
    this.spaceId,
    required this.title,
    required this.place,
    required this.startsAtUtc,
    this.description = '',
    required this.organizerId,
    required this.inviteeIds,
    Map<String, RsvpState>? rsvps,
    this.capacity,
    this.confirmed = false,
    this.cancelled = false,
    this.cancelReason,
    List<String>? history,
    Set<String>? needsReconfirm,
    this.rev = 1,
  }) : rsvps = rsvps ?? {},
       history = history ?? [],
       needsReconfirm = needsReconfirm ?? {};

  int count(RsvpState s) => rsvps.values.where((v) => v == s).length;
  bool get isFull => capacity != null && count(RsvpState.going) >= capacity!;
}

class Poll {
  final String id;
  final String? spaceId;
  final String question;
  final List<String> options;
  final bool multiChoice;

  /// Anonymous voting needs backend support; UI labels it.
  final bool anonymous;
  bool closed;
  final Map<String, Set<int>> votes;
  int rev;
  Poll({
    required this.id,
    this.spaceId,
    required this.question,
    required this.options,
    this.multiChoice = false,
    this.anonymous = false,
    this.closed = false,
    Map<String, Set<int>>? votes,
    this.rev = 1,
  }) : votes = votes ?? {};

  int votesFor(int option) =>
      votes.values.where((v) => v.contains(option)).length;
  int get totalVotes => votes.values.fold(0, (a, v) => a + v.length);
  int get voterCount => votes.length;
  double percentFor(int option) =>
      totalVotes == 0 ? 0 : votesFor(option) / totalVotes;
  int get winningOption {
    var best = 0;
    for (var i = 1; i < options.length; i++) {
      if (votesFor(i) > votesFor(best)) best = i;
    }
    return best;
  }
}

class Availability {
  final String userId;
  AvailabilityStatus status;
  DateTime? expiresAtUtc;
  Availability(this.userId, this.status, {this.expiresAtUtc});

  /// Expired availability reads as hidden (never stale presence).
  AvailabilityStatus effectiveAt(DateTime nowUtc) {
    if (expiresAtUtc != null && !nowUtc.isBefore(expiresAtUtc!)) {
      return AvailabilityStatus.hidden;
    }
    return status;
  }
}

/// Quiet hours: start inclusive, end exclusive; overnight
/// windows (start > end) belong to the day they start.
class QuietHours {
  bool enabled;
  int startMinute; // minutes after local midnight
  int endMinute;
  Set<int> days; // DateTime.weekday 1..7
  bool meetupException; // allow meetup reminders during quiet
  QuietHours({
    this.enabled = false,
    this.startMinute = 22 * 60,
    this.endMinute = 7 * 60,
    Set<int>? days,
    this.meetupException = false,
  }) : days = days ?? {1, 2, 3, 4, 5, 6, 7};

  bool isQuiet(DateTime local, {bool isMeetupReminder = false}) {
    if (!enabled) return false;
    if (isMeetupReminder && meetupException) return false;
    final m = local.hour * 60 + local.minute;
    if (startMinute == endMinute) return false;
    if (startMinute < endMinute) {
      return days.contains(local.weekday) && m >= startMinute && m < endMinute;
    }
    // Overnight: evening part belongs to today, morning part
    // belongs to yesterday's window.
    if (m >= startMinute) return days.contains(local.weekday);
    if (m < endMinute) {
      final yesterday = local.subtract(const Duration(days: 1));
      return days.contains(yesterday.weekday);
    }
    return false;
  }

  String get label => '${_fmt(startMinute)} – ${_fmt(endMinute)}';
  static String _fmt(int minute) {
    final h = minute ~/ 60, m = minute % 60;
    final hh = h % 12 == 0 ? 12 : h % 12;
    return '$hh:${m.toString().padLeft(2, '0')} ${h < 12 ? 'AM' : 'PM'}';
  }

  Map<String, Object?> toJson() => {
    'enabled': enabled,
    'start': startMinute,
    'end': endMinute,
    'days': days.toList(),
    'meetupException': meetupException,
  };
  static QuietHours fromJson(Map<String, dynamic> j) => QuietHours(
    enabled: j['enabled'] == true,
    startMinute: (j['start'] as num?)?.toInt() ?? 22 * 60,
    endMinute: (j['end'] as num?)?.toInt() ?? 7 * 60,
    days: ((j['days'] as List?) ?? []).map((e) => (e as num).toInt()).toSet(),
    meetupException: j['meetupException'] == true,
  );
}

enum ReminderOffset { off, m15, h1, d1, custom }

class ReminderPrefs {
  ReminderOffset offset;
  int customMinutes;
  ReminderPrefs({this.offset = ReminderOffset.h1, this.customMinutes = 30});
  int? get minutesBefore => switch (offset) {
    ReminderOffset.off => null,
    ReminderOffset.m15 => 15,
    ReminderOffset.h1 => 60,
    ReminderOffset.d1 => 1440,
    ReminderOffset.custom => customMinutes,
  };
  String get label => switch (offset) {
    ReminderOffset.off => 'Off',
    ReminderOffset.m15 => '15 minutes before',
    ReminderOffset.h1 => '1 hour before',
    ReminderOffset.d1 => '1 day before',
    ReminderOffset.custom => '$customMinutes minutes before',
  };
}

class ScheduledReminder {
  final String id;
  final String meetupId;
  final DateTime fireAtUtc;
  final int offsetMinutes;
  const ScheduledReminder({
    required this.id,
    required this.meetupId,
    required this.fireAtUtc,
    required this.offsetMinutes,
  });
  Map<String, Object?> toJson() => {
    'id': id,
    'meetupId': meetupId,
    'fireAt': fireAtUtc.toIso8601String(),
    'offset': offsetMinutes,
  };
  static ScheduledReminder fromJson(Map<String, dynamic> j) =>
      ScheduledReminder(
        id: j['id'] as String,
        meetupId: j['meetupId'] as String,
        fireAtUtc: DateTime.parse(j['fireAt'] as String),
        offsetMinutes: (j['offset'] as num).toInt(),
      );
}

/// Exact-alarm permission states (Android 12+ SCHEDULE_EXACT_ALARM).
enum AlarmPermission { unknown, granted, denied, notRequired }

abstract interface class ReminderScheduler {
  String get label;
  Future<AlarmPermission> permission();
  Future<bool> schedule(ScheduledReminder r);
  Future<void> cancel(String reminderId);
}

/// Synthetic scheduler: records intent, delivers nothing.
class FakeReminderScheduler implements ReminderScheduler {
  AlarmPermission state;
  final Map<String, ScheduledReminder> scheduled = {};
  FakeReminderScheduler({this.state = AlarmPermission.granted});
  @override
  String get label => 'Synthetic reminders — nothing is scheduled on device';
  @override
  Future<AlarmPermission> permission() async => state;
  @override
  Future<bool> schedule(ScheduledReminder r) async {
    if (state == AlarmPermission.denied) return false;
    scheduled[r.id] = r;
    return true;
  }

  @override
  Future<void> cancel(String reminderId) async => scheduled.remove(reminderId);
}

class PlatformReminderScheduler implements ReminderScheduler {
  static const _channel = MethodChannel('adda/reminders');
  @override
  String get label => 'Device reminders (best effort)';
  @override
  Future<AlarmPermission> permission() async {
    try {
      final v = await _channel.invokeMethod<String>('permission');
      return AlarmPermission.values.firstWhere(
        (e) => e.name == v,
        orElse: () => AlarmPermission.unknown,
      );
    } on MissingPluginException {
      return AlarmPermission.unknown;
    } on PlatformException {
      return AlarmPermission.unknown;
    }
  }

  @override
  Future<bool> schedule(ScheduledReminder r) async {
    try {
      return await _channel.invokeMethod<bool>('schedule', r.toJson()) ?? false;
    } on MissingPluginException {
      return false; // honest: native side not built yet
    } on PlatformException {
      return false;
    }
  }

  @override
  Future<void> cancel(String reminderId) async {
    try {
      await _channel.invokeMethod<void>('cancel', {'id': reminderId});
    } on MissingPluginException {
      // Nothing scheduled natively; nothing to cancel.
    } on PlatformException {
      // Best effort.
    }
  }
}

abstract interface class CalendarGateway {
  String get label;
  Future<bool> addEvent(MeetupPlan m);
}

class FakeCalendarGateway implements CalendarGateway {
  final List<String> added = [];
  @override
  String get label => 'Synthetic calendar — no event is created';
  @override
  Future<bool> addEvent(MeetupPlan m) async {
    added.add(m.id);
    return true;
  }
}

class PlatformCalendarGateway implements CalendarGateway {
  static const _channel = MethodChannel('adda/calendar');
  @override
  String get label => 'Device calendar';
  @override
  Future<bool> addEvent(MeetupPlan m) async {
    try {
      return await _channel.invokeMethod<bool>('addEvent', {
            'title': m.title,
            'place': m.place,
            'startsAt': m.startsAtUtc.toIso8601String(),
            'description': m.description,
          }) ??
          false;
    } on MissingPluginException {
      return false;
    } on PlatformException {
      return false;
    }
  }
}

/// Pure-Dart .ics generation (RFC 5545 subset), testable.
String buildIcs(MeetupPlan m, {required DateTime nowUtc}) {
  String esc(String s) => s
      .replaceAll('\\', '\\\\')
      .replaceAll(';', '\\;')
      .replaceAll(',', '\\,')
      .replaceAll('\n', '\\n');
  String stamp(DateTime d) {
    final u = d.toUtc();
    String two(int n) => n.toString().padLeft(2, '0');
    return '${u.year}${two(u.month)}${two(u.day)}T'
        '${two(u.hour)}${two(u.minute)}${two(u.second)}Z';
  }

  final end = m.startsAtUtc.add(const Duration(hours: 2));
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Adda//Meetups//EN',
    'BEGIN:VEVENT',
    'UID:${m.id}@adda.synthetic',
    'DTSTAMP:${stamp(nowUtc)}',
    'DTSTART:${stamp(m.startsAtUtc)}',
    'DTEND:${stamp(end)}',
    'SUMMARY:${esc(m.title)}',
    if (m.place.isNotEmpty) 'LOCATION:${esc(m.place)}',
    if (m.description.isNotEmpty) 'DESCRIPTION:${esc(m.description)}',
    'STATUS:${m.cancelled ? 'CANCELLED' : 'CONFIRMED'}',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');
}

/// Dhaka time label (UTC+6, no DST) + device timezone note.
String dhakaLabel(DateTime utc) {
  final d = utc.toUtc().add(const Duration(hours: 6));
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  final h = d.hour % 12 == 0 ? 12 : d.hour % 12;
  final ap = d.hour < 12 ? 'AM' : 'PM';
  return '${d.day} ${months[d.month - 1]} · $h:'
      '${d.minute.toString().padLeft(2, '0')} $ap (Dhaka)';
}

// ---------------------------------------------------------------------------
// Sync boundary + controller
// ---------------------------------------------------------------------------

/// Mirrors existing network_dart polls/availability ops; meetup/
/// RSVP ops are documented requirements (MA06_INTEGRATION.md).
abstract interface class SpacesTransport {
  String get label;
  Future<void> vote(String pollId, Set<int> options, int rev);
  Future<void> rsvp(String meetupId, RsvpState state, int rev);
  Future<void> setAvailability(
    AvailabilityStatus status,
    int ttlMinutes, {
    int? quietStartMinute,
    int? quietEndMinute,
  });
}

class FakeSpacesTransport implements SpacesTransport {
  bool online = true;
  final List<String> sent = [];
  @override
  String get label => 'Synthetic sync — no server is contacted';
  void _gate(String op) {
    if (!online) throw StateError('offline');
    sent.add(op);
  }

  @override
  Future<void> vote(String pollId, Set<int> options, int rev) async =>
      _gate('vote:$pollId:${options.join(',')}@$rev');
  @override
  Future<void> rsvp(String meetupId, RsvpState state, int rev) async =>
      _gate('rsvp:$meetupId:${state.name}@$rev');
  @override
  Future<void> setAvailability(
    AvailabilityStatus status,
    int ttlMinutes, {
    int? quietStartMinute,
    int? quietEndMinute,
  }) async => _gate('availability:${status.name}:$ttlMinutes');
}

class QueuedSpaceAction {
  final String kind; // vote | rsvp
  final String targetId;
  final String payload;
  final int rev;
  const QueuedSpaceAction(this.kind, this.targetId, this.payload, this.rev);
}

class SpacesController extends ChangeNotifier {
  final String me;
  final Map<String, String> names;
  final SpacesTransport transport;
  final ReminderScheduler scheduler;
  final CalendarGateway calendar;
  final StorageBackend? backend;

  /// A-UI-01: MB18 backend meetups. Null (default) keeps the
  /// local synthetic meetup flow only; when injected, its own
  /// flag (default off) still gates every backend action.
  final MeetupBackendController? meetupBackend;
  final DateTime Function() clock;
  final List<Space> spaces = [];
  final List<MeetupPlan> meetups = [];
  final List<Poll> polls = [];
  final Map<String, Availability> availability = {};
  final List<QueuedSpaceAction> offlineQueue = [];
  final Map<String, ScheduledReminder> reminderRegistry = {};
  QuietHours quietHours = QuietHours();
  late final MeetupCommunityController community = MeetupCommunityController(
    me: me,
    clock: clock,
  );
  ReminderPrefs reminderPrefs = ReminderPrefs();
  bool loading = false;
  String? error;
  int _seq = 0;

  SpacesController({
    required this.me,
    required this.names,
    SpacesTransport? transport,
    ReminderScheduler? scheduler,
    CalendarGateway? calendar,
    this.backend,
    this.meetupBackend,
    DateTime Function()? clock,
  }) : transport = transport ?? FakeSpacesTransport(),
       scheduler = scheduler ?? FakeReminderScheduler(),
       calendar = calendar ?? FakeCalendarGateway(),
       clock = clock ?? (() => DateTime.now().toUtc());

  String nameOf(String id) => names[id] ?? id;
  void refresh() => notifyListeners();
  List<Space> get activeSpaces => spaces.where((s) => !s.archived).toList();
  List<MeetupPlan> get upcoming {
    final list = meetups.where((m) => !m.cancelled).toList()
      ..sort((a, b) => a.startsAtUtc.compareTo(b.startsAtUtc));
    return list;
  }

  /// Agenda grouped by Dhaka calendar day.
  Map<String, List<MeetupPlan>> agendaByDay() {
    final out = <String, List<MeetupPlan>>{};
    for (final m in upcoming) {
      final d = m.startsAtUtc.toUtc().add(const Duration(hours: 6));
      final key = '${d.year}-${d.month}-${d.day}';
      out.putIfAbsent(key, () => []).add(m);
    }
    return out;
  }

  void seedDemo() {
    if (spaces.isNotEmpty) return;
    final friends = names.keys.where((k) => k != me).take(4).toList();
    spaces.add(
      Space(
        id: 'space-friday',
        name: 'Friday Adda',
        description: 'Weekly hangout planning',
        ownerId: me,
        memberIds: [me, ...friends],
        chatRoomId: 'friday',
      ),
    );
    final start = clock().add(const Duration(days: 2, hours: 3));
    meetups.add(
      MeetupPlan(
        id: 'meetup-lake',
        spaceId: 'space-friday',
        title: 'Chikli Lake picnic',
        place: 'Chikli Lake gate',
        startsAtUtc: start,
        description: 'Bring snacks to share.',
        organizerId: me,
        inviteeIds: friends,
        rsvps: {if (friends.isNotEmpty) friends.first: RsvpState.going},
        capacity: 12,
        history: ['Created'],
      ),
    );
    polls.add(
      Poll(
        id: 'poll-place',
        spaceId: 'space-friday',
        question: 'Where should Friday Adda meet?',
        options: ['Chikli Lake', 'Rooftop', 'Tea stall'],
        votes: {
          if (friends.isNotEmpty) friends.first: {0},
          if (friends.length > 1) friends[1]: {0},
        },
      ),
    );
    for (final f in friends) {
      availability[f] = Availability(f, AvailabilityStatus.available);
    }
    availability[me] = Availability(me, AvailabilityStatus.available);
  }

  String _id(String prefix) =>
      '$prefix-${++_seq}-${clock().millisecondsSinceEpoch}';

  Space createSpace(String name, String description, List<String> members) {
    final s = Space(
      id: _id('space'),
      name: name.trim(),
      description: description.trim(),
      ownerId: me,
      memberIds: [me, ...members.where((m) => m != me)],
    );
    spaces.add(s);
    notifyListeners();
    return s;
  }

  void leaveSpace(Space s) {
    s.memberIds.remove(me);
    if (s.ownerId == me && s.memberIds.isNotEmpty) {
      // Ownership transfer is a backend op; locally archive
      // rather than pretending transfer happened.
      s.archived = true;
    }
    notifyListeners();
  }

  void archiveSpace(Space s) {
    s.archived = true;
    notifyListeners();
  }

  /// Returns validation error or null.
  String? validateMeetup({
    required String title,
    required String place,
    required DateTime startsAtUtc,
  }) {
    if (title.trim().isEmpty) return 'Give the meetup a title.';
    if (place.trim().isEmpty) return 'Add a place.';
    if (!startsAtUtc.isAfter(clock())) {
      return 'Pick a time in the future.';
    }
    return null;
  }

  MeetupPlan createMeetup({
    String? spaceId,
    required String title,
    required String place,
    required DateTime startsAtUtc,
    String description = '',
    List<String> invitees = const [],
    int? capacity,
  }) {
    final err = validateMeetup(
      title: title,
      place: place,
      startsAtUtc: startsAtUtc,
    );
    if (err != null) throw ArgumentError(err);
    final m = MeetupPlan(
      id: _id('meetup'),
      spaceId: spaceId,
      title: title.trim(),
      place: place.trim(),
      startsAtUtc: startsAtUtc.toUtc(),
      description: description.trim(),
      organizerId: me,
      inviteeIds: List.of(invitees),
      capacity: capacity,
      history: ['Created'],
    );
    meetups.add(m);
    notifyListeners();
    return m;
  }

  Future<void> setRsvp(MeetupPlan m, RsvpState state) async {
    var effective = state;
    if (state == RsvpState.going &&
        m.isFull &&
        m.rsvps[me] != RsvpState.going) {
      effective = RsvpState.waitlist;
    }
    m.rsvps[me] = effective;
    m.needsReconfirm.remove(me);
    m.rev++;
    notifyListeners();
    try {
      await transport.rsvp(m.id, effective, m.rev);
    } on StateError {
      offlineQueue.add(QueuedSpaceAction('rsvp', m.id, effective.name, m.rev));
    }
    if (effective == RsvpState.going) {
      await scheduleReminder(m);
    } else {
      await cancelReminder(m);
    }
  }

  void confirmMeetup(MeetupPlan m) {
    m.confirmed = true;
    m.history.add('Confirmed by organizer');
    m.rev++;
    notifyListeners();
  }

  Future<void> reschedule(MeetupPlan m, DateTime newStartUtc) async {
    m.startsAtUtc = newStartUtc.toUtc();
    m.history.add('Rescheduled to ${dhakaLabel(m.startsAtUtc)}');
    m.needsReconfirm
      ..clear()
      ..addAll(
        m.rsvps.entries
            .where((e) => e.value == RsvpState.going && e.key != me)
            .map((e) => e.key),
      );
    m.rev++;
    notifyListeners();
    if (m.rsvps[me] == RsvpState.going) await scheduleReminder(m);
  }

  Future<void> cancelMeetup(MeetupPlan m, String reason) async {
    m.cancelled = true;
    m.cancelReason = reason.trim().isEmpty ? null : reason.trim();
    m.history.add(
      'Cancelled${m.cancelReason == null ? '' : ': ${m.cancelReason}'}',
    );
    m.rev++;
    await cancelReminder(m);
    notifyListeners();
  }

  Poll createPoll({
    String? spaceId,
    required String question,
    required List<String> options,
    bool multiChoice = false,
    bool anonymous = false,
  }) {
    final opts = options
        .map((o) => o.trim())
        .where((o) => o.isNotEmpty)
        .toList();
    if (question.trim().isEmpty) throw ArgumentError('Add a question.');
    if (opts.length < 2 || opts.length > 6) {
      throw ArgumentError('Polls need 2–6 options.');
    }
    final p = Poll(
      id: _id('poll'),
      spaceId: spaceId,
      question: question.trim(),
      options: opts,
      multiChoice: multiChoice,
      anonymous: anonymous,
    );
    polls.add(p);
    notifyListeners();
    return p;
  }

  Future<void> vote(Poll p, int option) async {
    if (p.closed) return;
    final current = {...?p.votes[me]};
    if (p.multiChoice) {
      current.contains(option) ? current.remove(option) : current.add(option);
    } else {
      current
        ..clear()
        ..add(option);
    }
    if (current.isEmpty) {
      p.votes.remove(me);
    } else {
      p.votes[me] = current;
    }
    p.rev++;
    notifyListeners();
    try {
      await transport.vote(p.id, current, p.rev);
    } on StateError {
      offlineQueue.add(
        QueuedSpaceAction('vote', p.id, current.join(','), p.rev),
      );
    }
  }

  void closePoll(Poll p) {
    p.closed = true;
    p.rev++;
    notifyListeners();
  }

  /// Convert winning option into a meetup draft (pre-filled).
  MeetupPlan convertPollToMeetup(
    Poll p, {
    required DateTime startsAtUtc,
    String place = '',
  }) {
    final winner = p.options[p.winningOption];
    return createMeetup(
      spaceId: p.spaceId,
      title: winner,
      place: place.isEmpty ? winner : place,
      startsAtUtc: startsAtUtc,
      description: 'From poll: ${p.question}',
      invitees: names.keys.where((k) => k != me).take(4).toList(),
    );
  }

  Future<void> setMyAvailability(
    AvailabilityStatus status, {
    int ttlMinutes = 120,
  }) async {
    availability[me] = Availability(
      me,
      status,
      expiresAtUtc: clock().add(Duration(minutes: ttlMinutes)),
    );
    notifyListeners();
    try {
      await transport.setAvailability(
        status,
        ttlMinutes,
        quietStartMinute: quietHours.enabled ? quietHours.startMinute : null,
        quietEndMinute: quietHours.enabled ? quietHours.endMinute : null,
      );
    } on StateError {
      // Availability is ephemeral; offline changes stay local
      // and expire rather than queueing stale presence.
    }
  }

  /// Group availability summary; hidden/expired never shown.
  Map<AvailabilityStatus, List<String>> availabilitySummary() {
    final now = clock();
    final out = <AvailabilityStatus, List<String>>{};
    for (final a in availability.values) {
      final eff = a.effectiveAt(now);
      if (eff == AvailabilityStatus.hidden) continue;
      out.putIfAbsent(eff, () => []).add(a.userId);
    }
    return out;
  }

  /// Flush offline RSVP/vote queue; last-write wins per target
  /// (server rev check documented for Muse 1).
  Future<int> flushOfflineQueue() async {
    var sent = 0;
    final pending = List.of(offlineQueue);
    offlineQueue.clear();
    for (final a in pending) {
      try {
        if (a.kind == 'rsvp') {
          await transport.rsvp(
            a.targetId,
            RsvpState.values.byName(a.payload),
            a.rev,
          );
        } else {
          await transport.vote(
            a.targetId,
            a.payload.isEmpty
                ? {}
                : a.payload.split(',').map(int.parse).toSet(),
            a.rev,
          );
        }
        sent++;
      } on StateError {
        offlineQueue.add(a);
      }
    }
    notifyListeners();
    return sent;
  }

  // Reminders ---------------------------------------------------------------

  Future<bool> scheduleReminder(MeetupPlan m) async {
    final minutes = reminderPrefs.minutesBefore;
    await cancelReminder(m);
    if (minutes == null || m.cancelled) return false;
    final fire = m.startsAtUtc.subtract(Duration(minutes: minutes));
    if (!fire.isAfter(clock())) return false;
    final r = ScheduledReminder(
      id: 'reminder-${m.id}',
      meetupId: m.id,
      fireAtUtc: fire,
      offsetMinutes: minutes,
    );
    final ok = await scheduler.schedule(r);
    if (ok) {
      reminderRegistry[r.id] = r;
      await persistReminders();
    }
    notifyListeners();
    return ok;
  }

  Future<void> cancelReminder(MeetupPlan m) async {
    final id = 'reminder-${m.id}';
    if (reminderRegistry.remove(id) != null) {
      await scheduler.cancel(id);
      await persistReminders();
    }
  }

  bool reminderSuppressedByQuiet(DateTime fireLocal) =>
      quietHours.isQuiet(fireLocal, isMeetupReminder: true);

  static const _registryKey = 'adda.ma06.reminders';
  static const _quietKey = 'adda.ma06.quietHours';

  Future<void> persistReminders() async {
    final b = backend;
    if (b == null) return;
    await b.write(
      _registryKey,
      jsonEncode(reminderRegistry.values.map((r) => r.toJson()).toList()),
    );
    await b.write(_quietKey, jsonEncode(quietHours.toJson()));
  }

  /// Reboot/launch recovery: restore registry, drop past
  /// reminders, re-register future ones with the scheduler.
  Future<int> restoreReminders() async {
    final b = backend;
    if (b == null) return 0;
    final quietRaw = await b.read(_quietKey);
    if (quietRaw != null) {
      try {
        quietHours = QuietHours.fromJson(
          jsonDecode(quietRaw) as Map<String, dynamic>,
        );
      } on FormatException {
        // Corrupt prefs fall back to defaults, never crash.
      }
    }
    final raw = await b.read(_registryKey);
    if (raw == null) return 0;
    var restored = 0;
    try {
      for (final e in jsonDecode(raw) as List) {
        final r = ScheduledReminder.fromJson(e as Map<String, dynamic>);
        if (!r.fireAtUtc.isAfter(clock())) continue;
        if (await scheduler.schedule(r)) {
          reminderRegistry[r.id] = r;
          restored++;
        }
      }
    } on FormatException {
      reminderRegistry.clear();
    }
    notifyListeners();
    return restored;
  }
}

// ---------------------------------------------------------------------------
// UI
// ---------------------------------------------------------------------------

class SpacesHome extends StatelessWidget {
  final SpacesController controller;
  final void Function(String roomId)? onOpenChat;
  const SpacesHome({super.key, required this.controller, this.onOpenChat});

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: controller,
      builder: (context, _) {
        final c = controller;
        return Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text(syntheticSpacesLabel, style: TextStyle(fontSize: 12)),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                FilledButton.icon(
                  onPressed: () =>
                      _push(context, CreateMeetupScreen(controller: c)),
                  icon: const Icon(Icons.event_outlined),
                  label: const Text('New meetup'),
                ),
                OutlinedButton.icon(
                  onPressed: () =>
                      _push(context, CreatePollScreen(controller: c)),
                  icon: const Icon(Icons.poll_outlined),
                  label: const Text('New poll'),
                ),
                OutlinedButton.icon(
                  onPressed: () => _createSpace(context),
                  icon: const Icon(Icons.grid_view_rounded),
                  label: const Text('New space'),
                ),
              ],
            ),
            const SizedBox(height: 16),
            _header('Agenda'),
            if (c.upcoming.isEmpty)
              const AddaStatePanel(
                icon: Icons.event_busy_outlined,
                title: 'No upcoming meetups',
                body: 'Create a meetup or convert a poll.',
              ),
            for (final entry in c.agendaByDay().entries) ...[
              Padding(
                padding: const EdgeInsets.only(top: 8, bottom: 4),
                child: Text(
                  dhakaLabel(
                    entry.value.first.startsAtUtc,
                  ).split('·').first.trim(),
                  style: const TextStyle(fontWeight: FontWeight.w700),
                ),
              ),
              for (final m in entry.value)
                Card(
                  child: ListTile(
                    leading: const Icon(Icons.place_outlined),
                    title: Text(m.title),
                    subtitle: Text(
                      '${dhakaLabel(m.startsAtUtc)} · ${m.place}\n'
                      '${m.count(RsvpState.going)} going · '
                      '${m.count(RsvpState.maybe)} maybe'
                      '${m.confirmed ? ' · Confirmed' : ''}',
                    ),
                    isThreeLine: true,
                    trailing: const Icon(Icons.chevron_right),
                    onTap: () => _push(
                      context,
                      MeetupDetailScreen(controller: c, meetup: m),
                    ),
                  ),
                ),
            ],
            const SizedBox(height: 16),
            _header('Spaces'),
            if (c.activeSpaces.isEmpty)
              const AddaStatePanel(
                icon: Icons.grid_view_rounded,
                title: 'No spaces yet',
                body: 'Spaces group friends, meetups and polls.',
              ),
            for (final s in c.activeSpaces)
              Card(
                child: ListTile(
                  leading: AddaGroupAvatar(
                    title: s.name,
                    memberNames: s.memberIds.map(c.nameOf).toList(),
                  ),
                  title: Text(s.name),
                  subtitle: Text(
                    '${s.memberIds.length} members · '
                    '${s.roleOf(c.me) == SpaceRole.owner ? 'Owner' : 'Member'}'
                    '${s.description.isEmpty ? '' : '\n${s.description}'}',
                  ),
                  isThreeLine: s.description.isNotEmpty,
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => _push(
                    context,
                    SpaceDetailScreen(
                      controller: c,
                      space: s,
                      onOpenChat: onOpenChat,
                    ),
                  ),
                ),
              ),
            const SizedBox(height: 16),
            _header('Polls'),
            if (c.polls.isEmpty) const Text('No polls yet.'),
            for (final p in c.polls) PollCard(controller: c, poll: p),
            const SizedBox(height: 16),
            _header('Availability'),
            AvailabilityPicker(controller: c),
            const SizedBox(height: 12),
            Card(
              child: ListTile(
                leading: const Icon(Icons.bedtime_outlined),
                title: const Text('Quiet hours & reminders'),
                subtitle: Text(
                  c.quietHours.enabled
                      ? 'Quiet ${c.quietHours.label} · '
                            'Reminder: ${c.reminderPrefs.label}'
                      : 'Off · Reminder: ${c.reminderPrefs.label}\n'
                            '$bestEffortReminderLabel',
                ),
                isThreeLine: true,
                trailing: const Icon(Icons.chevron_right),
                onTap: () => _push(context, QuietHoursScreen(controller: c)),
              ),
            ),
            if (c.offlineQueue.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text(
                  '${c.offlineQueue.length} change(s) queued offline — '
                  'they will sync when connection returns.',
                ),
              ),
          ],
        );
      },
    );
  }

  Widget _header(String t) => Padding(
    padding: const EdgeInsets.only(bottom: 6),
    child: Text(
      t,
      style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800),
    ),
  );

  void _push(BuildContext context, Widget page) =>
      Navigator.push(context, MaterialPageRoute<void>(builder: (_) => page));

  Future<void> _createSpace(BuildContext context) async {
    final name = TextEditingController();
    final desc = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (d) => AlertDialog(
        title: const Text('New space'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            TextField(
              controller: name,
              decoration: const InputDecoration(labelText: 'Name'),
            ),
            TextField(
              controller: desc,
              decoration: const InputDecoration(
                labelText: 'Description (optional)',
              ),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(d),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(d, true),
            child: const Text('Create'),
          ),
        ],
      ),
    );
    if (ok == true && name.text.trim().isNotEmpty) {
      controller.createSpace(name.text, desc.text, const []);
    }
  }
}

class AvailabilityPicker extends StatelessWidget {
  final SpacesController controller;
  const AvailabilityPicker({super.key, required this.controller});

  @override
  Widget build(BuildContext context) {
    final c = controller;
    final mine =
        c.availability[c.me]?.effectiveAt(c.clock()) ??
        AvailabilityStatus.hidden;
    final summary = c.availabilitySummary();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Wrap(
          spacing: 8,
          children: [
            for (final s in AvailabilityStatus.values)
              ChoiceChip(
                label: Text(s.label),
                selected: mine == s,
                onSelected: (_) => c.setMyAvailability(s),
              ),
          ],
        ),
        const SizedBox(height: 6),
        const Text(
          'Expires after 2 hours. Hidden is never shown to friends.',
          style: TextStyle(fontSize: 12),
        ),
        for (final e in summary.entries)
          Text(
            '${e.key.label}: '
            '${e.value.map(c.nameOf).join(', ')}',
          ),
      ],
    );
  }
}

class PollCard extends StatelessWidget {
  final SpacesController controller;
  final Poll poll;
  const PollCard({super.key, required this.controller, required this.poll});

  @override
  Widget build(BuildContext context) {
    final c = controller, p = poll;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              p.question,
              style: const TextStyle(fontWeight: FontWeight.w800),
            ),
            Text(
              '${p.voterCount} voted'
              '${p.multiChoice ? ' · multiple choice' : ''}'
              '${p.anonymous ? ' · anonymous (needs backend)' : ''}'
              '${p.closed ? ' · Closed' : ''}',
              style: const TextStyle(fontSize: 12),
            ),
            const SizedBox(height: 8),
            for (var i = 0; i < p.options.length; i++) ...[
              Semantics(
                button: true,
                selected: p.votes[c.me]?.contains(i) ?? false,
                label:
                    '${p.options[i]}, ${p.votesFor(i)} votes, '
                    '${(p.percentFor(i) * 100).round()} percent',
                child: InkWell(
                  onTap: p.closed ? null : () => c.vote(p, i),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 6),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        Row(
                          children: [
                            Icon(
                              (p.votes[c.me]?.contains(i) ?? false)
                                  ? Icons.check_circle
                                  : Icons.circle_outlined,
                              size: 20,
                            ),
                            const SizedBox(width: 8),
                            Expanded(child: Text(p.options[i])),
                            Text(
                              '${p.votesFor(i)} · '
                              '${(p.percentFor(i) * 100).round()}%',
                            ),
                          ],
                        ),
                        const SizedBox(height: 4),
                        LinearProgressIndicator(value: p.percentFor(i)),
                      ],
                    ),
                  ),
                ),
              ),
            ],
            Wrap(
              spacing: 8,
              children: [
                if (!p.closed)
                  TextButton(
                    onPressed: () => c.closePoll(p),
                    child: const Text('Close poll'),
                  ),
                FilledButton.tonal(
                  onPressed: () {
                    final m = c.convertPollToMeetup(
                      p,
                      startsAtUtc: c.clock().add(const Duration(days: 3)),
                    );
                    Navigator.push(
                      context,
                      MaterialPageRoute<void>(
                        builder: (_) =>
                            MeetupDetailScreen(controller: c, meetup: m),
                      ),
                    );
                  },
                  child: const Text('Make meetup from winner'),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class SpaceDetailScreen extends StatelessWidget {
  final SpacesController controller;
  final Space space;
  final void Function(String roomId)? onOpenChat;
  const SpaceDetailScreen({
    super.key,
    required this.controller,
    required this.space,
    this.onOpenChat,
  });

  @override
  Widget build(BuildContext context) {
    final c = controller, s = space;
    return Scaffold(
      appBar: AppBar(title: Text(s.name)),
      body: AnimatedBuilder(
        animation: c,
        builder: (context, _) => ListView(
          padding: const EdgeInsets.all(16),
          children: [
            if (s.description.isNotEmpty) Text(s.description),
            const SizedBox(height: 8),
            Text(
              'You are ${s.roleOf(c.me) == SpaceRole.owner ? 'the owner' : 'a member'}',
            ),
            const SizedBox(height: 12),
            const Text(
              'Members',
              style: TextStyle(fontWeight: FontWeight.w800),
            ),
            for (final id in s.memberIds)
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: AddaAvatar(name: c.nameOf(id)),
                title: Text(
                  id == c.me ? '${c.nameOf(id)} (You)' : c.nameOf(id),
                ),
                subtitle: Text(
                  s.roleOf(id) == SpaceRole.owner ? 'Owner' : 'Member',
                ),
              ),
            if (s.chatRoomId != null && onOpenChat != null)
              FilledButton.icon(
                onPressed: () => onOpenChat!(s.chatRoomId!),
                icon: const Icon(Icons.forum_outlined),
                label: const Text('Open space chat'),
              ),
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              children: [
                OutlinedButton(
                  onPressed: () {
                    c.archiveSpace(s);
                    Navigator.pop(context);
                  },
                  child: const Text('Archive space'),
                ),
                OutlinedButton(
                  onPressed: () {
                    c.leaveSpace(s);
                    Navigator.pop(context);
                  },
                  child: const Text('Leave space'),
                ),
              ],
            ),
            const SizedBox(height: 8),
            const Text(
              'Ownership transfer needs a backend op; leaving as '
              'owner archives the space locally.',
              style: TextStyle(fontSize: 12),
            ),
          ],
        ),
      ),
    );
  }
}

class MeetupDetailScreen extends StatelessWidget {
  final SpacesController controller;
  final MeetupPlan meetup;
  const MeetupDetailScreen({
    super.key,
    required this.controller,
    required this.meetup,
  });

  @override
  Widget build(BuildContext context) {
    final c = controller, m = meetup;
    return Scaffold(
      appBar: AppBar(title: const Text('Meetup')),
      body: AnimatedBuilder(
        animation: c,
        builder: (context, _) {
          final mine = m.rsvps[c.me] ?? RsvpState.none;
          return ListView(
            padding: const EdgeInsets.all(16),
            children: [
              Text(
                m.title,
                style: const TextStyle(
                  fontSize: 24,
                  fontWeight: FontWeight.w800,
                ),
              ),
              const SizedBox(height: 6),
              Text('${dhakaLabel(m.startsAtUtc)} · ${m.place}'),
              const Text(
                'Times shown in Asia/Dhaka; stored in UTC.',
                style: TextStyle(fontSize: 12),
              ),
              if (m.description.isNotEmpty) ...[
                const SizedBox(height: 8),
                Text(m.description),
              ],
              if (m.cancelled)
                Card(
                  child: ListTile(
                    leading: const Icon(Icons.event_busy_outlined),
                    title: const Text('Cancelled'),
                    subtitle: Text(m.cancelReason ?? 'No reason given'),
                  ),
                ),
              if (m.needsReconfirm.contains(c.me))
                const Card(
                  child: ListTile(
                    leading: Icon(Icons.schedule_outlined),
                    title: Text('Time changed — please re-confirm'),
                  ),
                ),
              const SizedBox(height: 14),
              const Text(
                'Your RSVP',
                style: TextStyle(fontWeight: FontWeight.w800),
              ),
              Wrap(
                spacing: 8,
                children: [
                  for (final (state, label) in [
                    (RsvpState.going, 'Going'),
                    (RsvpState.maybe, 'Maybe'),
                    (RsvpState.cant, "Can't go"),
                  ])
                    ChoiceChip(
                      label: Text(label),
                      selected: mine == state,
                      onSelected: m.cancelled
                          ? null
                          : (_) => c.setRsvp(m, state),
                    ),
                ],
              ),
              if (mine == RsvpState.waitlist)
                const Text('You are on the waitlist (meetup is full).'),
              const SizedBox(height: 14),
              Text(
                'Attendees · ${m.count(RsvpState.going)} going, '
                '${m.count(RsvpState.maybe)} maybe, '
                '${m.count(RsvpState.cant)} can\'t, '
                '${m.count(RsvpState.waitlist)} waitlist'
                '${m.capacity == null ? '' : ' · capacity ${m.capacity}'}',
                style: const TextStyle(fontWeight: FontWeight.w800),
              ),
              for (final id in {...m.inviteeIds, ...m.rsvps.keys})
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: AddaAvatar(name: c.nameOf(id)),
                  title: Text(
                    id == c.me ? '${c.nameOf(id)} (You)' : c.nameOf(id),
                  ),
                  subtitle: Text(switch (m.rsvps[id] ?? RsvpState.none) {
                    RsvpState.going => 'Going',
                    RsvpState.maybe => 'Maybe',
                    RsvpState.cant => "Can't go",
                    RsvpState.waitlist => 'Waitlist',
                    RsvpState.none => 'No reply yet',
                  }),
                ),
              const SizedBox(height: 12),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  OutlinedButton.icon(
                    onPressed: () async {
                      final ok = await c.calendar.addEvent(m);
                      if (context.mounted) {
                        ScaffoldMessenger.of(context).showSnackBar(
                          SnackBar(
                            content: Text(
                              ok
                                  ? c.calendar.label
                                  : 'Calendar unavailable in this build',
                            ),
                          ),
                        );
                      }
                    },
                    icon: const Icon(Icons.calendar_month_outlined),
                    label: const Text('Add to calendar'),
                  ),
                  OutlinedButton.icon(
                    onPressed: () => _showIcs(context),
                    icon: const Icon(Icons.ios_share_outlined),
                    label: const Text('Export .ics'),
                  ),
                  if (m.organizerId == c.me && !m.confirmed && !m.cancelled)
                    FilledButton(
                      onPressed: () => c.confirmMeetup(m),
                      child: const Text('Confirm meetup'),
                    ),
                  if (m.organizerId == c.me && !m.cancelled) ...[
                    OutlinedButton(
                      onPressed: () => c.reschedule(
                        m,
                        m.startsAtUtc.add(const Duration(days: 1)),
                      ),
                      child: const Text('Move +1 day'),
                    ),
                    OutlinedButton(
                      onPressed: () => _cancel(context),
                      child: const Text('Cancel meetup'),
                    ),
                  ],
                ],
              ),
              const SizedBox(height: 10),
              Text(
                'Reminder: ${c.reminderPrefs.label}. '
                '$bestEffortReminderLabel',
                style: const TextStyle(fontSize: 12),
              ),
              const SizedBox(height: 14),
              MeetupSafetyPanel(
                controller: c.community,
                meetup: m,
                nameOf: c.nameOf,
              ),
              if (c.meetupBackend != null) ...[
                const SizedBox(height: 14),
                BackendMeetupPanel(
                  controller: c.meetupBackend!,
                  roomId: c.spaces
                      .where((s) => s.id == m.spaceId)
                      .map((s) => s.chatRoomId)
                      .firstOrNull,
                  viewerIsMember: c.spaces.any(
                    (s) => s.id == m.spaceId && s.memberIds.contains(c.me),
                  ),
                ),
              ],
              const SizedBox(height: 14),
              const Text(
                'History',
                style: TextStyle(fontWeight: FontWeight.w800),
              ),
              for (final h in m.history) Text('· $h'),
            ],
          );
        },
      ),
    );
  }

  void _showIcs(BuildContext context) {
    final ics = buildIcs(meetup, nowUtc: controller.clock());
    showDialog<void>(
      context: context,
      builder: (d) => AlertDialog(
        title: const Text('Calendar file (.ics)'),
        content: SingleChildScrollView(child: SelectableText(ics)),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(d),
            child: const Text('Close'),
          ),
        ],
      ),
    );
  }

  Future<void> _cancel(BuildContext context) async {
    final reason = TextEditingController();
    final ok = await showDialog<bool>(
      context: context,
      builder: (d) => AlertDialog(
        title: const Text('Cancel meetup?'),
        content: TextField(
          controller: reason,
          decoration: const InputDecoration(labelText: 'Reason (optional)'),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(d),
            child: const Text('Keep'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(d, true),
            child: const Text('Cancel meetup'),
          ),
        ],
      ),
    );
    if (ok == true) await controller.cancelMeetup(meetup, reason.text);
  }
}

class CreateMeetupScreen extends StatefulWidget {
  final SpacesController controller;
  const CreateMeetupScreen({super.key, required this.controller});
  @override
  State<CreateMeetupScreen> createState() => _CreateMeetupState();
}

class _CreateMeetupState extends State<CreateMeetupScreen> {
  final title = TextEditingController();
  final place = TextEditingController();
  final description = TextEditingController();
  late DateTime whenUtc = widget.controller.clock().add(
    const Duration(days: 1),
  );
  final Set<String> invitees = {};
  String? error;

  @override
  void dispose() {
    title.dispose();
    place.dispose();
    description.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = widget.controller;
    return Scaffold(
      appBar: AppBar(title: const Text('New meetup')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          TextField(
            controller: title,
            decoration: const InputDecoration(labelText: 'Title'),
          ),
          TextField(
            controller: place,
            decoration: const InputDecoration(
              labelText: 'Place',
              helperText: 'Text only — no map is attached.',
            ),
          ),
          TextField(
            controller: description,
            decoration: const InputDecoration(
              labelText: 'Description (optional)',
            ),
            maxLines: 3,
          ),
          const SizedBox(height: 12),
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.schedule_outlined),
            title: Text(dhakaLabel(whenUtc)),
            subtitle: const Text('Asia/Dhaka · stored in UTC'),
            trailing: TextButton(
              onPressed: _pickTime,
              child: const Text('Change'),
            ),
          ),
          const Text(
            'Invite friends',
            style: TextStyle(fontWeight: FontWeight.w800),
          ),
          for (final id in c.names.keys.where((k) => k != c.me))
            CheckboxListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(c.nameOf(id)),
              value: invitees.contains(id),
              onChanged: (v) => setState(
                () => v == true ? invitees.add(id) : invitees.remove(id),
              ),
            ),
          if (error != null)
            Text(
              error!,
              style: TextStyle(color: Theme.of(context).colorScheme.error),
            ),
          const SizedBox(height: 12),
          FilledButton(
            onPressed: () {
              final err = c.validateMeetup(
                title: title.text,
                place: place.text,
                startsAtUtc: whenUtc,
              );
              if (err != null) {
                setState(() => error = err);
                return;
              }
              final m = c.createMeetup(
                title: title.text,
                place: place.text,
                startsAtUtc: whenUtc,
                description: description.text,
                invitees: invitees.toList(),
              );
              Navigator.pushReplacement(
                context,
                MaterialPageRoute<void>(
                  builder: (_) => MeetupDetailScreen(controller: c, meetup: m),
                ),
              );
            },
            child: const Text('Create meetup'),
          ),
        ],
      ),
    );
  }

  Future<void> _pickTime() async {
    final local = whenUtc.toLocal();
    final date = await showDatePicker(
      context: context,
      initialDate: local,
      firstDate: DateTime.now(),
      lastDate: DateTime.now().add(const Duration(days: 366)),
    );
    if (date == null || !mounted) return;
    final time = await showTimePicker(
      context: context,
      initialTime: TimeOfDay.fromDateTime(local),
    );
    if (time == null) return;
    setState(() {
      whenUtc = DateTime(
        date.year,
        date.month,
        date.day,
        time.hour,
        time.minute,
      ).toUtc();
    });
  }
}

class CreatePollScreen extends StatefulWidget {
  final SpacesController controller;
  const CreatePollScreen({super.key, required this.controller});
  @override
  State<CreatePollScreen> createState() => _CreatePollState();
}

class _CreatePollState extends State<CreatePollScreen> {
  final question = TextEditingController();
  final options = [TextEditingController(), TextEditingController()];
  bool multi = false;
  bool anonymous = false;
  String? error;

  @override
  void dispose() {
    question.dispose();
    for (final o in options) {
      o.dispose();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('New poll')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          TextField(
            controller: question,
            decoration: const InputDecoration(labelText: 'Question'),
          ),
          for (var i = 0; i < options.length; i++)
            TextField(
              controller: options[i],
              decoration: InputDecoration(labelText: 'Option ${i + 1}'),
            ),
          if (options.length < 6)
            TextButton.icon(
              onPressed: () =>
                  setState(() => options.add(TextEditingController())),
              icon: const Icon(Icons.add),
              label: const Text('Add option'),
            ),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: const Text('Multiple choice'),
            value: multi,
            onChanged: (v) => setState(() => multi = v),
          ),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: const Text('Anonymous voting'),
            subtitle: const Text(
              'Needs backend support — votes are visible in this build.',
            ),
            value: anonymous,
            onChanged: (v) => setState(() => anonymous = v),
          ),
          if (error != null)
            Text(
              error!,
              style: TextStyle(color: Theme.of(context).colorScheme.error),
            ),
          FilledButton(
            onPressed: () {
              try {
                widget.controller.createPoll(
                  question: question.text,
                  options: options.map((o) => o.text).toList(),
                  multiChoice: multi,
                  anonymous: anonymous,
                );
                Navigator.pop(context);
              } on ArgumentError catch (e) {
                setState(() => error = '${e.message}');
              }
            },
            child: const Text('Create poll'),
          ),
        ],
      ),
    );
  }
}

class QuietHoursScreen extends StatelessWidget {
  final SpacesController controller;
  const QuietHoursScreen({super.key, required this.controller});

  @override
  Widget build(BuildContext context) {
    final c = controller;
    return Scaffold(
      appBar: AppBar(title: const Text('Quiet hours & reminders')),
      body: AnimatedBuilder(
        animation: c,
        builder: (context, _) {
          final q = c.quietHours;
          return ListView(
            padding: const EdgeInsets.all(16),
            children: [
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('Quiet hours'),
                subtitle: Text(q.label),
                value: q.enabled,
                onChanged: (v) {
                  q.enabled = v;
                  c.persistReminders();
                  c.refresh();
                },
              ),
              Wrap(
                spacing: 8,
                children: [
                  OutlinedButton(
                    onPressed: () => _pickMinute(context, true),
                    child: Text('Starts ${QuietHours._fmt(q.startMinute)}'),
                  ),
                  OutlinedButton(
                    onPressed: () => _pickMinute(context, false),
                    child: Text('Ends ${QuietHours._fmt(q.endMinute)}'),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              const Text('Days', style: TextStyle(fontWeight: FontWeight.w800)),
              Wrap(
                spacing: 6,
                children: [
                  for (final (day, label) in [
                    (1, 'Mon'),
                    (2, 'Tue'),
                    (3, 'Wed'),
                    (4, 'Thu'),
                    (5, 'Fri'),
                    (6, 'Sat'),
                    (7, 'Sun'),
                  ])
                    FilterChip(
                      label: Text(label),
                      selected: q.days.contains(day),
                      onSelected: (v) {
                        v ? q.days.add(day) : q.days.remove(day);
                        c.persistReminders();
                        c.refresh();
                      },
                    ),
                ],
              ),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('Allow meetup reminders in quiet hours'),
                value: q.meetupException,
                onChanged: (v) {
                  q.meetupException = v;
                  c.persistReminders();
                  c.refresh();
                },
              ),
              const Divider(height: 32),
              const Text(
                'Meetup reminder',
                style: TextStyle(fontWeight: FontWeight.w800),
              ),
              Wrap(
                spacing: 8,
                children: [
                  for (final offset in ReminderOffset.values)
                    ChoiceChip(
                      label: Text(
                        offset == ReminderOffset.custom
                            ? 'Custom (${c.reminderPrefs.customMinutes} min)'
                            : ReminderPrefs(offset: offset).label,
                      ),
                      selected: c.reminderPrefs.offset == offset,
                      onSelected: (_) {
                        c.reminderPrefs.offset = offset;
                        c.refresh();
                      },
                    ),
                ],
              ),
              FutureBuilder<AlarmPermission>(
                future: c.scheduler.permission(),
                builder: (context, snap) => ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: const Icon(Icons.alarm_outlined),
                  title: const Text('Exact alarm permission'),
                  subtitle: Text(switch (snap.data) {
                    AlarmPermission.granted => 'Granted',
                    AlarmPermission.denied =>
                      'Denied — reminders may arrive late or not at all. '
                          'Allow exact alarms in system settings.',
                    AlarmPermission.notRequired => 'Not required',
                    _ => 'Unknown in this build',
                  }),
                ),
              ),
              Text(c.scheduler.label),
              const Text(bestEffortReminderLabel),
              const Text(
                'Reminders are re-registered after reboot from the '
                'saved registry; the OS may still delay them.',
              ),
            ],
          );
        },
      ),
    );
  }

  Future<void> _pickMinute(BuildContext context, bool start) async {
    final c = controller;
    final current = start ? c.quietHours.startMinute : c.quietHours.endMinute;
    final picked = await showTimePicker(
      context: context,
      initialTime: TimeOfDay(hour: current ~/ 60, minute: current % 60),
    );
    if (picked == null) return;
    final minute = picked.hour * 60 + picked.minute;
    if (start) {
      c.quietHours.startMinute = minute;
    } else {
      c.quietHours.endMinute = minute;
    }
    await c.persistReminders();
    c.refresh();
  }
}
