import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../chrome_l10n.dart';
import '../core/l10n.dart';
import '../core/network.dart' show hasControlChars, parseStrictIso8601;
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

/// MA107: shared shape bounds for Spaces ids/labels.
bool _spaceIdOk(String id) =>
    id.isNotEmpty &&
    id.length <= 128 &&
    id.trim() == id &&
    !hasControlChars(id);

bool _spaceLabelOk(String value, int maxRunes, {bool multiline = false}) =>
    value.runes.length <= maxRunes &&
    !hasControlChars(
      multiline ? value.replaceAll('\n', ' ').replaceAll('\t', ' ') : value,
    );

/// MA107: meetup history is bounded (oldest dropped); the
/// detail screen labels how many entries it does not show.
const maxMeetupHistory = 200;

void addMeetupHistory(MeetupPlan m, String entry) {
  m.history.add(entry);
  while (m.history.length > maxMeetupHistory) {
    m.history.removeAt(0);
  }
}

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

  /// MA85: Bangla form; English is [label].
  String labelFor({bool bangla = false}) => !bangla
      ? label
      : switch (this) {
          AvailabilityStatus.available => 'উপলব্ধ',
          AvailabilityStatus.busy => 'ব্যস্ত',
          AvailabilityStatus.quiet => 'নীরব',
          AvailabilityStatus.away => 'অনুপস্থিত',
          AvailabilityStatus.hidden => 'লুকানো',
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

  /// MA98: the longest remaining window a non-hidden status
  /// may claim — the 2 hours the picker promises. A status
  /// with no expiry, an elapsed expiry, or an expiry further
  /// out than this is unbounded data (cached, replayed or
  /// never cleared) and fails closed to hidden/unknown
  /// instead of reading as presence forever.
  static const Duration maxWindow = Duration(hours: 2);

  /// Whether [expiresAtUtc] bounds this status to
  /// `(nowUtc, nowUtc + maxWindow]`.
  bool hasBoundedExpiry(DateTime nowUtc) {
    final expiry = expiresAtUtc;
    return expiry != null &&
        expiry.isAfter(nowUtc) &&
        !expiry.isAfter(nowUtc.add(maxWindow));
  }

  /// Expired or unbounded availability reads as hidden
  /// (never stale presence). Hidden itself needs no expiry.
  AvailabilityStatus effectiveAt(DateTime nowUtc) {
    if (status == AvailabilityStatus.hidden) {
      return AvailabilityStatus.hidden;
    }
    if (!hasBoundedExpiry(nowUtc)) return AvailabilityStatus.hidden;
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

  /// MA73: a window only suppresses anything when it can
  /// actually occur. Equal start/end, no selected days, or
  /// out-of-range minutes (direct assignment bypasses the
  /// strict [fromJson]) are inactive — never silently treated
  /// as all-day quiet, and the UI says so instead of implying
  /// an active schedule.
  bool get hasValidWindow =>
      startMinute >= 0 &&
      startMinute <= 1439 &&
      endMinute >= 0 &&
      endMinute <= 1439 &&
      startMinute != endMinute &&
      days.isNotEmpty &&
      days.every((d) => d >= 1 && d <= 7);

  bool get isOvernight => hasValidWindow && startMinute > endMinute;

  bool isQuiet(DateTime local, {bool isMeetupReminder = false}) {
    if (!enabled || !hasValidWindow) return false;
    if (isMeetupReminder && meetupException) return false;
    final m = local.hour * 60 + local.minute;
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

  /// Window label in the chrome language (Bengali digits and
  /// পূর্বাহ্ণ/অপরাহ্ণ in Bangla), naming the overnight wrap so
  /// 22:00–07:00 does not read as a same-day window.
  String labelFor({bool bangla = false}) {
    String fmt(int minute) =>
        bangla ? bnClockLabel(_fmt(minute)) : _fmt(minute);
    final window = '${fmt(startMinute)} – ${fmt(endMinute)}';
    if (!isOvernight) return window;
    return bangla
        ? '${fmt(startMinute)} – পরের দিন ${fmt(endMinute)} (রাতভর)'
        : '$window next day (overnight)';
  }

  /// Why an enabled schedule is not active; empty when valid.
  String invalidMessage({bool bangla = false}) {
    if (hasValidWindow) return '';
    if (startMinute < 0 ||
        startMinute > 1439 ||
        endMinute < 0 ||
        endMinute > 1439 ||
        !days.every((d) => d >= 1 && d <= 7)) {
      return chromeFor(
        bangla,
        'Not active — the saved time is invalid. '
            'Choose the start and end again.',
        'সক্রিয় নয় — সংরক্ষিত সময়টি ভুল। শুরু ও শেষ আবার বেছে নিন।',
      );
    }
    if (startMinute == endMinute) {
      return chromeFor(
        bangla,
        'Not active — start and end are the same. '
            'Choose different times.',
        'সক্রিয় নয় — শুরু ও শেষ একই সময়। আলাদা সময় বেছে নিন।',
      );
    }
    return chromeFor(
      bangla,
      'Not active — no days are selected. Choose at least one day.',
      'সক্রিয় নয় — কোনো দিন বেছে নেওয়া হয়নি। অন্তত একটি দিন বেছে নিন।',
    );
  }

  /// One-line state for tiles/switches: on/off/not-active,
  /// window (overnight named), and the days it starts on.
  String summary({bool bangla = false}) {
    if (enabled && !hasValidWindow) return invalidMessage(bangla: bangla);
    const enDays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const bnDays = ['সোম', 'মঙ্গল', 'বুধ', 'বৃহঃ', 'শুক্র', 'শনি', 'রবি'];
    final sorted = days.toList()..sort();
    final dayLabel = sorted.length == 7
        ? chromeFor(bangla, 'every day', 'প্রতিদিন')
        : sorted.map((d) => bangla ? bnDays[d - 1] : enDays[d - 1]).join(', ');
    final state = enabled
        ? chromeFor(bangla, 'On', 'চালু')
        : chromeFor(bangla, 'Off', 'বন্ধ');
    return '$state · ${labelFor(bangla: bangla)} · $dayLabel';
  }

  static String _fmt(int minute) {
    if (minute < 0 || minute > 1439) return '--:--';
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

  /// MA68: strict restore parse. Wrong types previously
  /// threw TypeError past restoreReminders' FormatException
  /// catch (crash), and out-of-range minutes/days were
  /// resurrected as a nonsense quiet window. Invalid input
  /// throws FormatException; the caller falls back to
  /// defaults and clears the corrupt key.
  static QuietHours fromJson(Map<String, dynamic> j) {
    for (final k in ['enabled', 'meetupException']) {
      if (j[k] != null && j[k] is! bool) {
        throw const FormatException('malformed quiet hours');
      }
    }
    int minute(Object? v, int fallback) {
      if (v == null) return fallback;
      if (v is! int || v < 0 || v > 1439) {
        throw const FormatException('malformed quiet hours');
      }
      return v;
    }

    final daysRaw = j['days'];
    final days = <int>{};
    if (daysRaw != null) {
      if (daysRaw is! List || daysRaw.length > 7) {
        throw const FormatException('malformed quiet hours');
      }
      for (final d in daysRaw) {
        if (d is! int || d < 1 || d > 7 || !days.add(d)) {
          throw const FormatException('malformed quiet hours');
        }
      }
    } else {
      days.addAll(const [1, 2, 3, 4, 5, 6, 7]);
    }
    return QuietHours(
      enabled: j['enabled'] == true,
      startMinute: minute(j['start'], 22 * 60),
      endMinute: minute(j['end'], 7 * 60),
      days: days,
      meetupException: j['meetupException'] == true,
    );
  }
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

  /// MA73: Bangla form with Bengali digits; English is [label].
  String labelFor({bool bangla = false}) => !bangla
      ? label
      : switch (offset) {
          ReminderOffset.off => 'বন্ধ',
          ReminderOffset.m15 => '১৫ মিনিট আগে',
          ReminderOffset.h1 => '১ ঘণ্টা আগে',
          ReminderOffset.d1 => '১ দিন আগে',
          ReminderOffset.custom => '${bnDigits('$customMinutes')} মিনিট আগে',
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

  /// MA68: strict restore parse (see QuietHours.fromJson).
  /// Overflow fire times must not normalize into a different
  /// instant, and ids/offsets are bounded.
  static ScheduledReminder fromJson(Map<String, dynamic> j) {
    bool idOk(Object? v) =>
        v is String &&
        v.isNotEmpty &&
        v.length <= 128 &&
        v.trim() == v &&
        !hasControlChars(v);
    final fireRaw = j['fireAt'];
    final fireAt = fireRaw is String ? parseStrictIso8601(fireRaw) : null;
    final offset = j['offset'];
    if (!idOk(j['id']) ||
        !idOk(j['meetupId']) ||
        fireAt == null ||
        offset is! int ||
        offset < 0 ||
        offset > 7 * 24 * 60) {
      throw const FormatException('malformed scheduled reminder');
    }
    return ScheduledReminder(
      id: j['id'] as String,
      meetupId: j['meetupId'] as String,
      fireAtUtc: fireAt.toUtc(),
      offsetMinutes: offset,
    );
  }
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

  /// MA107: mirrors the persisted registry cap.
  static const maxScheduled = 200;
  FakeReminderScheduler({this.state = AlarmPermission.granted});
  @override
  String get label => 'Synthetic reminders — nothing is scheduled on device';
  @override
  Future<AlarmPermission> permission() async => state;
  @override
  Future<bool> schedule(ScheduledReminder r) async {
    if (state == AlarmPermission.denied) return false;
    if (!_spaceIdOk(r.id) ||
        (!scheduled.containsKey(r.id) && scheduled.length >= maxScheduled)) {
      return false;
    }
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

  /// MA107: synthetic record is bounded/deduped.
  static const maxAdded = 200;
  @override
  String get label => 'Synthetic calendar — no event is created';
  @override
  Future<bool> addEvent(MeetupPlan m) async {
    if (!_spaceIdOk(m.id)) return false;
    if (!added.contains(m.id)) {
      if (added.length >= maxAdded) added.removeAt(0);
      added.add(m.id);
    }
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
/// MA85: Bangla form (months/digits/AM-PM); English unchanged.
String dhakaLabel(DateTime utc, {bool bangla = false}) {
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
  const bnMonths = [
    'জানু',
    'ফেব্রু',
    'মার্চ',
    'এপ্রিল',
    'মে',
    'জুন',
    'জুলাই',
    'আগস্ট',
    'সেপ্টে',
    'অক্টো',
    'নভে',
    'ডিসে',
  ];
  final h = d.hour % 12 == 0 ? 12 : d.hour % 12;
  if (bangla) {
    final ap = d.hour < 12 ? 'পূর্বাহ্ণ' : 'অপরাহ্ণ';
    return bnDigits(
      '${d.day} ${bnMonths[d.month - 1]} · $h:'
      '${d.minute.toString().padLeft(2, '0')} $ap (ঢাকা)',
    );
  }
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
    // MA107: synthetic send log is bounded (oldest dropped).
    if (sent.length >= 1000) sent.removeAt(0);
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
  /// MA107: Spaces collections and rendered sections are
  /// bounded; creation beyond a cap fails honestly instead
  /// of growing/rendering without limit.
  static const maxSpaces = 1000;
  static const maxMeetups = 1000;
  static const maxPolls = 1000;
  static const maxMembersPerSpace = 1000;
  static const maxInviteesPerMeetup = 1000;
  static const maxOfflineQueue = 200;
  static const maxRenderedSection = 50;
  static const maxRenderedPeople = 100;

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

  /// MA89: last availability change could not be synced; it
  /// stays local (and expires) and the picker says so instead
  /// of implying it was shared.
  bool availabilitySyncFailed = false;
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

  /// Agenda grouped by Dhaka calendar day. MA107: only the
  /// first [limit] upcoming meetups are grouped/rendered;
  /// the home screen labels any remainder.
  Map<String, List<MeetupPlan>> agendaByDay({int limit = maxRenderedSection}) {
    final out = <String, List<MeetupPlan>>{};
    for (final m in upcoming.take(limit < 0 ? 0 : limit)) {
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
    // MA89: seed no availability. Presence is opt-in and hidden
    // by default; seeding friends (whose names may be real in
    // connected mode) as perpetually Available, and me without
    // opting in or any expiry, was a fake presence claim. The
    // picker defaults to Hidden and the friend list to its
    // honest empty state until a status is actually set.
  }

  String _id(String prefix) =>
      '$prefix-${++_seq}-${clock().millisecondsSinceEpoch}';

  Space createSpace(String name, String description, List<String> members) {
    final cleanName = name.trim();
    final cleanDescription = description.trim();
    final cleanMembers = <String>[];
    final seen = <String>{me};
    for (final m in members) {
      if (!_spaceIdOk(m)) {
        throw ArgumentError('Invalid space member.');
      }
      if (seen.add(m)) cleanMembers.add(m);
    }
    if (cleanName.isEmpty ||
        !_spaceLabelOk(cleanName, 120) ||
        !_spaceLabelOk(cleanDescription, 1000, multiline: true) ||
        cleanMembers.length + 1 > maxMembersPerSpace ||
        spaces.length >= maxSpaces) {
      throw ArgumentError('Space name/description/members are too large.');
    }
    final s = Space(
      id: _id('space'),
      name: cleanName,
      description: cleanDescription,
      ownerId: me,
      memberIds: [me, ...cleanMembers],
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
    String description = '',
  }) {
    if (title.trim().isEmpty) return 'Give the meetup a title.';
    if (!_spaceLabelOk(title.trim(), 120)) {
      return 'Meetup title is too long (120 characters max).';
    }
    if (place.trim().isEmpty) return 'Add a place.';
    if (!_spaceLabelOk(place.trim(), 200)) {
      return 'Meetup place is too long (200 characters max).';
    }
    if (!_spaceLabelOk(description.trim(), 1000, multiline: true)) {
      return 'Meetup description is too long (1000 characters max).';
    }
    if (!startsAtUtc.isAfter(clock())) {
      return 'Pick a time in the future.';
    }
    if (startsAtUtc.isAfter(clock().add(const Duration(days: 366 * 5)))) {
      return 'Pick a time within 5 years.';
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
      description: description,
    );
    if (err != null) throw ArgumentError(err);
    final cleanInvitees = <String>[];
    final seenInvitees = <String>{};
    for (final id in invitees) {
      if (!_spaceIdOk(id)) throw ArgumentError('Invalid invitee.');
      if (seenInvitees.add(id)) cleanInvitees.add(id);
    }
    if (cleanInvitees.length > maxInviteesPerMeetup ||
        (capacity != null && (capacity < 1 || capacity > 100000)) ||
        meetups.length >= maxMeetups) {
      throw ArgumentError('Meetup invitees/capacity are too large.');
    }
    final m = MeetupPlan(
      id: _id('meetup'),
      spaceId: spaceId,
      title: title.trim(),
      place: place.trim(),
      startsAtUtc: startsAtUtc.toUtc(),
      description: description.trim(),
      organizerId: me,
      inviteeIds: cleanInvitees,
      capacity: capacity,
      history: ['Created'],
    );
    meetups.add(m);
    notifyListeners();
    return m;
  }

  /// MA107: offline actions coalesce per kind+target and
  /// are capped; a full queue sets [error] (shown on the
  /// home screen) instead of growing or dropping silently.
  void _queueOffline(QueuedSpaceAction action) {
    offlineQueue.removeWhere(
      (a) => a.kind == action.kind && a.targetId == action.targetId,
    );
    if (offlineQueue.length >= maxOfflineQueue) {
      error = 'offline_queue_full';
      return;
    }
    offlineQueue.add(action);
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
      _queueOffline(QueuedSpaceAction('rsvp', m.id, effective.name, m.rev));
    }
    if (effective == RsvpState.going) {
      await scheduleReminder(m);
    } else {
      await cancelReminder(m);
    }
  }

  void confirmMeetup(MeetupPlan m) {
    m.confirmed = true;
    addMeetupHistory(m, 'Confirmed by organizer');
    m.rev++;
    notifyListeners();
  }

  Future<void> reschedule(MeetupPlan m, DateTime newStartUtc) async {
    m.startsAtUtc = newStartUtc.toUtc();
    addMeetupHistory(m, 'Rescheduled to ${dhakaLabel(m.startsAtUtc)}');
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
    final cleanReason = reason.trim();
    m.cancelReason = cleanReason.isEmpty
        ? null
        : cleanReason.runes.length > 500
        ? String.fromCharCodes(cleanReason.runes.take(500))
        : cleanReason;
    addMeetupHistory(
      m,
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
    if (!_spaceLabelOk(question.trim(), 200)) {
      throw ArgumentError('Poll question is too long (200 characters max).');
    }
    if (opts.length < 2 || opts.length > 6) {
      throw ArgumentError('Polls need 2–6 options.');
    }
    if (opts.any((o) => !_spaceLabelOk(o, 100)) ||
        opts.map((o) => o.toLowerCase()).toSet().length != opts.length ||
        polls.length >= maxPolls) {
      throw ArgumentError('Poll options must be distinct and short.');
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
    if (p.closed || option < 0 || option >= p.options.length) return;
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
      _queueOffline(QueuedSpaceAction('vote', p.id, current.join(','), p.rev));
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
    if (p.options.isEmpty || p.options.length > 6) {
      throw ArgumentError('Poll has no valid options.');
    }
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
    // MA89: fail closed. A non-positive TTL is already expired,
    // so it reads Hidden and nothing is sent; a huge TTL is
    // capped at the 2 hours the picker promises, so presence
    // can never go stale for days.
    if (ttlMinutes <= 0) {
      availability[me] = Availability(me, AvailabilityStatus.hidden);
      availabilitySyncFailed = false;
      notifyListeners();
      return;
    }
    final ttl = ttlMinutes > 120 ? 120 : ttlMinutes;
    availability[me] = Availability(
      me,
      status,
      expiresAtUtc: clock().add(Duration(minutes: ttl)),
    );
    notifyListeners();
    try {
      await transport.setAvailability(
        status,
        ttl,
        quietStartMinute: quietHours.enabled ? quietHours.startMinute : null,
        quietEndMinute: quietHours.enabled ? quietHours.endMinute : null,
      );
      if (availabilitySyncFailed) {
        availabilitySyncFailed = false;
        notifyListeners();
      }
    } catch (_) {
      // MA89: any transport failure (not just offline
      // StateError) keeps the change local and expiring rather
      // than queueing stale presence or surfacing as an
      // unhandled async error from the chip tap. The raw error
      // is never shown.
      availabilitySyncFailed = true;
      notifyListeners();
    }
  }

  /// Friend availability summary; hidden/expired never shown.
  ///
  /// MA89: excludes me — this feeds the "friend availability"
  /// list, and including my own status there both mislabelled
  /// it and suppressed the honest empty state when no friend
  /// status existed. Order is deterministic (status, then id)
  /// so the rendered/TalkBack order is stable.
  Map<AvailabilityStatus, List<String>> availabilitySummary() {
    final now = clock();
    final byStatus = <AvailabilityStatus, List<String>>{};
    for (final a in availability.values) {
      if (a.userId == me) continue;
      final eff = a.effectiveAt(now);
      if (eff == AvailabilityStatus.hidden) continue;
      byStatus.putIfAbsent(eff, () => []).add(a.userId);
    }
    // MA98: cap each rendered row so an injected/huge friend
    // map cannot inflate the picker (or its semantics) without
    // limit; the sorted-first ids are the stable subset.
    return {
      for (final status in AvailabilityStatus.values)
        if (byStatus[status] != null)
          status: (byStatus[status]!..sort()).take(50).toList(),
    };
  }

  /// MA101: how many friend ids per status the capped
  /// [availabilitySummary] row omits, so the UI can say
  /// "+N more" instead of silently implying the capped
  /// subset is everyone.
  Map<AvailabilityStatus, int> availabilitySummaryOverflow() {
    final now = clock();
    final counts = <AvailabilityStatus, int>{};
    for (final a in availability.values) {
      if (a.userId == me) continue;
      final eff = a.effectiveAt(now);
      if (eff == AvailabilityStatus.hidden) continue;
      counts[eff] = (counts[eff] ?? 0) + 1;
    }
    return {
      for (final e in counts.entries)
        if (e.value > 50) e.key: e.value - 50,
    };
  }

  /// Flush offline RSVP/vote queue; last-write wins per target
  /// (server rev check documented for Muse 1).
  Future<int> flushOfflineQueue() async {
    var sent = 0;
    final pending = offlineQueue.take(maxOfflineQueue).toList();
    offlineQueue.clear();
    for (final a in pending) {
      // MA107: malformed queued actions are dropped, never
      // parsed with a throwing int.parse/byName.
      if (!_spaceIdOk(a.targetId) || a.rev < 0) continue;
      try {
        if (a.kind == 'rsvp') {
          final state = RsvpState.values
              .where((v) => v.name == a.payload)
              .firstOrNull;
          if (state == null) continue;
          await transport.rsvp(a.targetId, state, a.rev);
        } else if (a.kind == 'vote') {
          final options = <int>{};
          var valid = true;
          if (a.payload.isNotEmpty) {
            for (final part in a.payload.split(',')) {
              final value = int.tryParse(part);
              if (value == null || value < 0 || value > 5) {
                valid = false;
                break;
              }
              options.add(value);
            }
          }
          if (!valid) continue;
          await transport.vote(a.targetId, options, a.rev);
        } else {
          continue;
        }
        sent++;
      } on StateError {
        _queueOffline(a);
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
    if (!reminderRegistry.containsKey(r.id) && reminderRegistry.length >= 200) {
      return false;
    }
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
    try {
      await b.write(
        _registryKey,
        jsonEncode(reminderRegistry.values.map((r) => r.toJson()).toList()),
      );
      await b.write(_quietKey, jsonEncode(quietHours.toJson()));
    } catch (_) {
      // MA68: a persistence failure must not crash the
      // reminder flow that already scheduled/cancelled.
    }
  }

  /// Reboot/launch recovery: restore registry, drop past
  /// reminders, re-register future ones with the scheduler.
  ///
  /// MA68: the whole payload is validated into locals before
  /// anything is scheduled. Previously only FormatException
  /// was caught (cast errors crashed), and a corrupt tail
  /// entry left earlier reminders scheduled with the
  /// registry cleared — partially applied, uncancellable
  /// residue. Corrupt entries are dropped, the cleaned
  /// registry/quiet-hours are rewritten so residue cannot
  /// resurrect, and a wholly corrupt registry cancels any
  /// previously scheduled reminders.
  Future<int> restoreReminders() async {
    final b = backend;
    if (b == null) return 0;
    var dirty = false;

    String? quietRaw;
    try {
      quietRaw = await b.read(_quietKey);
    } catch (_) {
      quietRaw = null;
    }
    if (quietRaw != null) {
      try {
        if (quietRaw.length > 16384) {
          throw const FormatException('oversized quiet hours');
        }
        final decoded = jsonDecode(quietRaw);
        if (decoded is! Map<String, dynamic>) {
          throw const FormatException('malformed quiet hours');
        }
        quietHours = QuietHours.fromJson(decoded);
      } catch (_) {
        quietHours = QuietHours();
        dirty = true;
      }
    }

    String? raw;
    try {
      raw = await b.read(_registryKey);
    } catch (_) {
      if (dirty) await persistReminders();
      notifyListeners();
      return 0;
    }
    if (raw == null) {
      if (dirty) await persistReminders();
      notifyListeners();
      return 0;
    }

    final valid = <ScheduledReminder>[];
    var wholeCorrupt = false;
    try {
      if (raw.length > 262144) {
        throw const FormatException('oversized reminder registry');
      }
      final decoded = jsonDecode(raw);
      if (decoded is! List) {
        throw const FormatException('malformed reminder registry');
      }
      final seen = <String>{};
      final now = clock();
      final horizon = now.add(const Duration(days: 366 * 5));
      for (final e in decoded) {
        if (e is! Map<String, dynamic>) {
          dirty = true;
          continue;
        }
        final ScheduledReminder r;
        try {
          r = ScheduledReminder.fromJson(e);
        } on FormatException {
          dirty = true;
          continue;
        }
        if (!seen.add(r.id) ||
            valid.length >= 200 ||
            r.fireAtUtc.isAfter(horizon)) {
          dirty = true;
          continue;
        }
        if (!r.fireAtUtc.isAfter(now)) {
          dirty = true; // past: dropped and cleaned from disk
          continue;
        }
        valid.add(r);
      }
    } catch (_) {
      wholeCorrupt = true;
      dirty = true;
    }

    // Replace prior registry/scheduler state atomically:
    // cancel everything previously registered first, so a
    // corrupt or superseded payload leaves no residue.
    for (final id in reminderRegistry.keys.toList()) {
      try {
        await scheduler.cancel(id);
      } catch (_) {}
    }
    reminderRegistry.clear();
    var restored = 0;
    if (!wholeCorrupt) {
      for (final r in valid) {
        var ok = false;
        try {
          ok = await scheduler.schedule(r);
        } catch (_) {
          ok = false;
        }
        if (ok) {
          reminderRegistry[r.id] = r;
          restored++;
        } else {
          dirty = true;
        }
      }
    }
    if (dirty) await persistReminders();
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
            // MA74: preview label + create actions + section
            // headers are Bangla chrome too (English unchanged),
            // and the top actions are real ≥48dp targets.
            Text(
              chrome(
                context,
                syntheticSpacesLabel,
                'সিন্থেটিক স্পেসের তথ্য — মিটআপ সিঙ্ক এখনো লাইভ নয়',
              ),
              style: const TextStyle(fontSize: 12),
            ),
            if (c.error != null)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Semantics(
                  container: true,
                  liveRegion: true,
                  child: Text(
                    c.error == 'offline_queue_full'
                        ? chrome(
                            context,
                            'Offline queue is full — this change '
                                'stays on this phone and was not queued.',
                            'অফলাইন সারি পূর্ণ — এই পরিবর্তন এই '
                                'ফোনেই আছে, সারিতে রাখা হয়নি।',
                          )
                        : chrome(
                            context,
                            'Something could not be completed.',
                            'কিছু সম্পন্ন করা যায়নি।',
                          ),
                    style: TextStyle(
                      color: Theme.of(context).colorScheme.error,
                    ),
                  ),
                ),
              ),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                FilledButton.icon(
                  onPressed: () =>
                      _push(context, CreateMeetupScreen(controller: c)),
                  style: FilledButton.styleFrom(
                    minimumSize: const Size(48, 48),
                  ),
                  icon: const Icon(Icons.event_outlined),
                  label: Text(
                    emptyStateCopy(
                      EmptyKind.meetups,
                      bangla: context.appLanguage.usesBanglaChrome,
                    ).action!,
                  ),
                ),
                OutlinedButton.icon(
                  onPressed: () =>
                      _push(context, CreatePollScreen(controller: c)),
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(48, 48),
                  ),
                  icon: const Icon(Icons.poll_outlined),
                  label: Text(
                    emptyStateCopy(
                      EmptyKind.polls,
                      bangla: context.appLanguage.usesBanglaChrome,
                    ).action!,
                  ),
                ),
                OutlinedButton.icon(
                  onPressed: () => _createSpace(context),
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(48, 48),
                  ),
                  icon: const Icon(Icons.grid_view_rounded),
                  label: Text(
                    emptyStateCopy(
                      EmptyKind.spaces,
                      bangla: context.appLanguage.usesBanglaChrome,
                    ).action!,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 16),
            _header(context, 'Agenda', 'কর্মসূচি'),
            if (c.upcoming.isEmpty)
              AddaStatePanel(
                icon: Icons.event_busy_outlined,
                title: emptyStateCopy(
                  EmptyKind.meetups,
                  bangla: context.appLanguage.usesBanglaChrome,
                ).title,
                body: emptyStateCopy(
                  EmptyKind.meetups,
                  bangla: context.appLanguage.usesBanglaChrome,
                ).hint,
                actionLabel: emptyStateCopy(
                  EmptyKind.meetups,
                  bangla: context.appLanguage.usesBanglaChrome,
                ).action,
                onAction: () =>
                    _push(context, CreateMeetupScreen(controller: c)),
              ),
            for (final entry in c.agendaByDay().entries) ...[
              Padding(
                padding: const EdgeInsets.only(top: 8, bottom: 4),
                child: Text(
                  dhakaLabel(
                    entry.value.first.startsAtUtc,
                    bangla: context.appLanguage.usesBanglaChrome,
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
                      context.appLanguage.usesBanglaChrome
                          ? '${dhakaLabel(m.startsAtUtc, bangla: true)} · ${m.place}\n'
                                '${localizedDigits(context, m.count(RsvpState.going))} জন যাচ্ছেন · '
                                '${localizedDigits(context, m.count(RsvpState.maybe))} জন হয়তো'
                                '${m.confirmed ? ' · নিশ্চিত' : ''}'
                          : '${dhakaLabel(m.startsAtUtc)} · ${m.place}\n'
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
            if (c.upcoming.length > SpacesController.maxRenderedSection)
              Text(
                chrome(
                  context,
                  'Showing first 50 meetups.',
                  'প্রথম ৫০টি মিটআপ দেখানো হচ্ছে।',
                ),
                style: const TextStyle(fontSize: 12),
              ),
            const SizedBox(height: 16),
            _header(context, 'Spaces', 'স্পেস'),
            if (c.activeSpaces.isEmpty)
              AddaStatePanel(
                icon: Icons.grid_view_rounded,
                title: emptyStateCopy(
                  EmptyKind.spaces,
                  bangla: context.appLanguage.usesBanglaChrome,
                ).title,
                body: emptyStateCopy(
                  EmptyKind.spaces,
                  bangla: context.appLanguage.usesBanglaChrome,
                ).hint,
                actionLabel: emptyStateCopy(
                  EmptyKind.spaces,
                  bangla: context.appLanguage.usesBanglaChrome,
                ).action,
                onAction: () => _createSpace(context),
              ),
            for (final s in c.activeSpaces.take(
              SpacesController.maxRenderedSection,
            ))
              Card(
                child: ListTile(
                  leading: AddaGroupAvatar(
                    title: s.name,
                    memberNames: s.memberIds.take(8).map(c.nameOf).toList(),
                  ),
                  title: Text(s.name),
                  subtitle: Text(
                    context.appLanguage.usesBanglaChrome
                        ? '${localizedDigits(context, s.memberIds.length)} জন সদস্য · '
                              '${s.roleOf(c.me) == SpaceRole.owner ? 'মালিক' : 'সদস্য'}'
                              '${s.description.isEmpty ? '' : '\n${s.description}'}'
                        : '${s.memberIds.length} members · '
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
            if (c.activeSpaces.length > SpacesController.maxRenderedSection)
              Text(
                chrome(
                  context,
                  'Showing first 50 spaces.',
                  'প্রথম ৫০টি স্পেস দেখানো হচ্ছে।',
                ),
                style: const TextStyle(fontSize: 12),
              ),
            const SizedBox(height: 16),
            _header(context, 'Polls', 'পোল'),
            if (c.polls.isEmpty)
              AddaStatePanel(
                icon: Icons.poll_outlined,
                title: emptyStateCopy(
                  EmptyKind.polls,
                  bangla: context.appLanguage.usesBanglaChrome,
                ).title,
                body: emptyStateCopy(
                  EmptyKind.polls,
                  bangla: context.appLanguage.usesBanglaChrome,
                ).hint,
                actionLabel: emptyStateCopy(
                  EmptyKind.polls,
                  bangla: context.appLanguage.usesBanglaChrome,
                ).action,
                onAction: () => _push(context, CreatePollScreen(controller: c)),
              ),
            for (final p in c.polls.take(SpacesController.maxRenderedSection))
              PollCard(controller: c, poll: p),
            if (c.polls.length > SpacesController.maxRenderedSection)
              Text(
                chrome(
                  context,
                  'Showing first 50 polls.',
                  'প্রথম ৫০টি পোল দেখানো হচ্ছে।',
                ),
                style: const TextStyle(fontSize: 12),
              ),
            const SizedBox(height: 16),
            _header(context, 'Availability', 'উপস্থিতি'),
            AvailabilityPicker(controller: c),
            const SizedBox(height: 12),
            Card(
              child: ListTile(
                key: const Key('quiet-hours-home-tile'),
                leading: const Icon(Icons.bedtime_outlined),
                title: Text(
                  chrome(
                    context,
                    'Quiet hours & reminders',
                    'নীরব সময় ও রিমাইন্ডার',
                  ),
                ),
                subtitle: Text(
                  '${c.quietHours.summary(bangla: context.appLanguage.usesBanglaChrome)} · '
                  '${chrome(context, 'Reminder', 'রিমাইন্ডার')}: '
                  '${c.reminderPrefs.labelFor(bangla: context.appLanguage.usesBanglaChrome)}\n'
                  '${chrome(context, bestEffortReminderLabel, 'সাধ্যমতো রিমাইন্ডার — পৌঁছানোর নিশ্চয়তা নেই')}',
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
                  // MA85 honesty: the queue is in-memory and no
                  // connectivity flush is wired in this build, so
                  // do not promise it will sync on reconnect.
                  chrome(
                    context,
                    '${c.offlineQueue.length} change(s) queued on '
                        'this phone — not sent yet.',
                    '${localizedDigits(context, c.offlineQueue.length)}টি পরিবর্তন '
                        'এই ফোনে অপেক্ষমাণ — এখনো পাঠানো হয়নি।',
                  ),
                ),
              ),
          ],
        );
      },
    );
  }

  // MA74: section headers are TalkBack headings, Bangla chrome.
  Widget _header(BuildContext context, String en, String bn) => Padding(
    padding: const EdgeInsets.only(bottom: 6),
    child: Semantics(
      container: true,
      header: true,
      child: Text(
        chrome(context, en, bn),
        style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w800),
      ),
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
        // MA74: the empty-state action lands here, so the
        // dialog is Bangla chrome and repeats the preview
        // label at the create point (local only, not shared).
        title: Text(
          emptyStateCopy(
            EmptyKind.spaces,
            bangla: d.appLanguage.usesBanglaChrome,
          ).action!,
        ),
        content: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                chrome(
                  d,
                  'Preview only — this space stays on this phone '
                      'and is not shared yet.',
                  'শুধু প্রিভিউ — এই স্পেস এই ফোনেই থাকবে, '
                      'এখনো শেয়ার হয়নি।',
                ),
              ),
              TextField(
                controller: name,
                maxLength: 120,
                decoration: InputDecoration(
                  labelText: chrome(d, 'Name', 'নাম'),
                  counterText: '',
                ),
              ),
              TextField(
                controller: desc,
                maxLength: 1000,
                decoration: InputDecoration(
                  labelText: chrome(
                    d,
                    'Description (optional)',
                    'বিবরণ (ঐচ্ছিক)',
                  ),
                  counterText: '',
                ),
              ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(d),
            style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
            child: Text(chrome(d, 'Cancel', 'বাতিল')),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(d, true),
            style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
            child: Text(chrome(d, 'Create', 'তৈরি করুন')),
          ),
        ],
      ),
    );
    if (ok == true && name.text.trim().isNotEmpty) {
      try {
        controller.createSpace(name.text, desc.text, const []);
      } on ArgumentError {
        if (context.mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text(
                chrome(
                  context,
                  'Space was not created — name/description '
                      'is too large or there are too many spaces.',
                  'স্পেস তৈরি হয়নি — নাম/বিবরণ বেশি বড় বা '
                      'স্পেসের সংখ্যা বেশি।',
                ),
              ),
            ),
          );
        }
      }
    }
  }
}

/// MA89: availability picker + friend summary.
///
/// Honest scope at the point of use (preview/local/not shared,
/// 2-hour expiry, hidden/expired never listed, sync failure
/// stays local), EN/BN chrome, >=48dp chips, native chip
/// selected semantics under a labelled "My status" heading,
/// and a rebuild scheduled at the next expiry so a status
/// never lingers on screen as stale presence. The selected
/// checkmark animation is dropped under reduced motion
/// (selection still reads via colour + semantics).
class AvailabilityPicker extends StatefulWidget {
  final SpacesController controller;
  const AvailabilityPicker({super.key, required this.controller});

  @override
  State<AvailabilityPicker> createState() => _AvailabilityPickerState();
}

class _AvailabilityPickerState extends State<AvailabilityPicker> {
  Timer? _expiryTimer;

  SpacesController get c => widget.controller;

  @override
  void initState() {
    super.initState();
    c.addListener(_scheduleExpiry);
    _scheduleExpiry();
  }

  @override
  void didUpdateWidget(AvailabilityPicker oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.controller != widget.controller) {
      oldWidget.controller.removeListener(_scheduleExpiry);
      c.addListener(_scheduleExpiry);
      _scheduleExpiry();
    }
  }

  @override
  void dispose() {
    _expiryTimer?.cancel();
    c.removeListener(_scheduleExpiry);
    super.dispose();
  }

  /// Rebuild when the soonest visible status expires, so the
  /// selected chip and friend list drop it on time instead of
  /// waiting for some unrelated rebuild.
  void _scheduleExpiry() {
    _expiryTimer?.cancel();
    _expiryTimer = null;
    final now = c.clock();
    DateTime? next;
    for (final a in c.availability.values) {
      final expiry = a.expiresAtUtc;
      if (expiry == null || !expiry.isAfter(now)) continue;
      if (a.status == AvailabilityStatus.hidden) continue;
      // MA98: an unbounded (far-future) status is hidden now
      // but enters the bounded window at expiry-maxWindow;
      // rebuild then as well as at expiry itself.
      final candidate = a.hasBoundedExpiry(now)
          ? expiry
          : expiry.subtract(Availability.maxWindow);
      if (next == null || candidate.isBefore(next)) next = candidate;
    }
    if (next == null) return;
    var wait = next.difference(now);
    // Cap far-future (injected) expiries; rescheduled on fire.
    if (wait > const Duration(days: 1)) wait = const Duration(days: 1);
    _expiryTimer = Timer(wait, () {
      if (!mounted) return;
      setState(() {});
      _scheduleExpiry();
    });
  }

  @override
  Widget build(BuildContext context) {
    // MA85: listen directly so the picker is never stale
    // outside SpacesHome's AnimatedBuilder.
    return AnimatedBuilder(
      animation: c,
      builder: (context, _) {
        final bangla = context.appLanguage.usesBanglaChrome;
        final mine =
            c.availability[c.me]?.effectiveAt(c.clock()) ??
            AvailabilityStatus.hidden;
        final summary = c.availabilitySummary();
        final reducedMotion = MediaQuery.disableAnimationsOf(context);
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Semantics(
              container: true,
              header: true,
              child: Text(
                chrome(context, 'My status', 'আমার অবস্থা'),
                style: const TextStyle(fontWeight: FontWeight.w700),
              ),
            ),
            const SizedBox(height: 6),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final s in AvailabilityStatus.values)
                  ConstrainedBox(
                    // MA89: >=48dp in both dimensions even with a
                    // narrow font/short label (MA85 padding alone
                    // only guaranteed the height).
                    constraints: const BoxConstraints(
                      minWidth: 48,
                      minHeight: 48,
                    ),
                    child: ChoiceChip(
                      label: Text(s.labelFor(bangla: bangla)),
                      padding: const EdgeInsets.symmetric(
                        horizontal: 8,
                        vertical: 12,
                      ),
                      materialTapTargetSize: MaterialTapTargetSize.padded,
                      showCheckmark: !reducedMotion,
                      selected: mine == s,
                      onSelected: (_) => c.setMyAvailability(s),
                    ),
                  ),
              ],
            ),
            const SizedBox(height: 6),
            Text(
              // MA85: BN chrome + honest preview/local scope at the
              // picker (synthetic transport; nothing is shared yet).
              chrome(
                context,
                'Preview only — this status stays on this phone and '
                    'is not shared yet. Expires after 2 hours. '
                    'Hidden is never shown to friends, and expired '
                    'statuses drop off too. A status without a '
                    'bounded expiry is not shown.',
                'শুধু প্রিভিউ — এই অবস্থা এই ফোনেই থাকবে, এখনো '
                    'শেয়ার হয়নি। ২ ঘণ্টা পর মেয়াদ শেষ হয়। '
                    'লুকানো অবস্থা বন্ধুদের কখনো দেখানো হয় না, '
                    'মেয়াদ শেষ হলেও নয়। নির্দিষ্ট মেয়াদ ছাড়া '
                    'কোনো অবস্থা দেখানো হয় না।',
              ),
              style: const TextStyle(fontSize: 12),
            ),
            if (c.availabilitySyncFailed)
              Text(
                chrome(
                  context,
                  'Could not sync — this status stays on this '
                      'phone and will expire.',
                  'সিঙ্ক করা যায়নি — এই অবস্থা এই ফোনেই থাকবে '
                      'এবং মেয়াদ শেষ হয়ে যাবে।',
                ),
                style: TextStyle(
                  fontSize: 12,
                  color: Theme.of(context).colorScheme.error,
                ),
              ),
            const SizedBox(height: 6),
            if (summary.isEmpty)
              Text(
                chrome(
                  context,
                  'No friend availability to show yet.',
                  'বন্ধুদের উপস্থিতি এখনো দেখানোর মতো নেই।',
                ),
                style: const TextStyle(fontSize: 12),
              )
            else ...[
              // MA89: friend rows are preview data, never a live
              // presence claim; say so at the list itself.
              Semantics(
                container: true,
                header: true,
                child: Text(
                  chrome(
                    context,
                    'Friend status (preview — not live):',
                    'বন্ধুদের অবস্থা (প্রিভিউ — লাইভ নয়):',
                  ),
                  style: const TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ),
              for (final e in summary.entries)
                // MA99: one semantics stop per status row with
                // the full "Status: names" label; visible text
                // excluded so it is not read twice.
                // MA101: capped rows say "+N more" (EN/BN,
                // localized digits) in both visible text and
                // semantics — never imply the subset is all.
                Builder(
                  builder: (context) {
                    final extra = c.availabilitySummaryOverflow()[e.key] ?? 0;
                    final suffix = extra == 0
                        ? ''
                        : chrome(
                            context,
                            ', +$extra more',
                            ', আরও +${localizedDigits(context, extra)} জন',
                          );
                    final line =
                        '${e.key.labelFor(bangla: bangla)}: '
                        '${e.value.map(c.nameOf).join(', ')}$suffix';
                    return Semantics(
                      container: true,
                      label: line,
                      child: ExcludeSemantics(child: Text(line)),
                    );
                  },
                ),
            ],
          ],
        );
      },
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
    final bangla = context.appLanguage.usesBanglaChrome;
    String digits(Object v) => localizedDigits(context, v);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Semantics(
              container: true,
              header: true,
              child: Text(
                p.question,
                style: const TextStyle(fontWeight: FontWeight.w800),
              ),
            ),
            Text(
              bangla
                  ? '${digits(p.voterCount)} জন ভোট দিয়েছেন'
                        '${p.multiChoice ? ' · একাধিক পছন্দ' : ''}'
                        '${p.anonymous ? ' · বেনামি (ব্যাকএন্ড প্রয়োজন)' : ''}'
                        '${p.closed ? ' · বন্ধ' : ''}'
                  : '${p.voterCount} voted'
                        '${p.multiChoice ? ' · multiple choice' : ''}'
                        '${p.anonymous ? ' · anonymous (needs backend)' : ''}'
                        '${p.closed ? ' · Closed' : ''}',
              style: const TextStyle(fontSize: 12),
            ),
            const SizedBox(height: 8),
            for (var i = 0; i < p.options.length && i < 6; i++) ...[
              Semantics(
                button: true,
                selected: p.votes[c.me]?.contains(i) ?? false,
                label: bangla
                    ? '${p.options[i]}, ${digits(p.votesFor(i))}টি ভোট, '
                          '${digits((p.percentFor(i) * 100).round())} শতাংশ'
                    : '${p.options[i]}, ${p.votesFor(i)} votes, '
                          '${(p.percentFor(i) * 100).round()} percent',
                child: InkWell(
                  onTap: p.closed ? null : () => c.vote(p, i),
                  child: ConstrainedBox(
                    // MA85: vote row is a real >=48dp target.
                    constraints: const BoxConstraints(minHeight: 48),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 6),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        mainAxisAlignment: MainAxisAlignment.center,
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
                                '${digits(p.votesFor(i))} · '
                                '${digits((p.percentFor(i) * 100).round())}%',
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
              ),
            ],
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                if (!p.closed)
                  TextButton(
                    onPressed: () => c.closePoll(p),
                    style: TextButton.styleFrom(
                      minimumSize: const Size(48, 48),
                    ),
                    child: Text(chrome(context, 'Close poll', 'পোল বন্ধ করুন')),
                  ),
                FilledButton.tonal(
                  onPressed: () {
                    final MeetupPlan m;
                    try {
                      m = c.convertPollToMeetup(
                        p,
                        startsAtUtc: c.clock().add(const Duration(days: 3)),
                      );
                    } on ArgumentError {
                      ScaffoldMessenger.of(context).showSnackBar(
                        SnackBar(
                          content: Text(
                            chrome(
                              context,
                              'Meetup was not created from this poll.',
                              'এই পোল থেকে মিটআপ তৈরি হয়নি।',
                            ),
                          ),
                        ),
                      );
                      return;
                    }
                    Navigator.push(
                      context,
                      MaterialPageRoute<void>(
                        builder: (_) =>
                            MeetupDetailScreen(controller: c, meetup: m),
                      ),
                    );
                  },
                  style: FilledButton.styleFrom(
                    minimumSize: const Size(48, 48),
                  ),
                  child: Text(
                    chrome(
                      context,
                      'Make meetup from winner',
                      'বিজয়ী পছন্দ থেকে মিটআপ করুন',
                    ),
                  ),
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
              chrome(
                context,
                'Preview only — this space stays on this phone '
                    'and is not shared yet.',
                'শুধু প্রিভিউ — এই স্পেস এই ফোনেই থাকবে, '
                    'এখনো শেয়ার হয়নি।',
              ),
              style: const TextStyle(fontSize: 12),
            ),
            const SizedBox(height: 8),
            Text(
              chrome(
                context,
                'You are ${s.roleOf(c.me) == SpaceRole.owner ? 'the owner' : 'a member'}',
                s.roleOf(c.me) == SpaceRole.owner
                    ? 'আপনি মালিক'
                    : 'আপনি একজন সদস্য',
              ),
            ),
            const SizedBox(height: 12),
            Semantics(
              container: true,
              header: true,
              child: Text(
                chrome(context, 'Members', 'সদস্যরা'),
                style: const TextStyle(fontWeight: FontWeight.w800),
              ),
            ),
            // MA107: rendered members are deduped/capped with
            // an honest remainder label.
            for (final id
                in s.memberIds
                    .where(_spaceIdOk)
                    .toSet()
                    .take(SpacesController.maxRenderedPeople))
              ListTile(
                minTileHeight: 48,
                contentPadding: EdgeInsets.zero,
                leading: AddaAvatar(name: c.nameOf(id)),
                title: Text(
                  id == c.me
                      ? '${c.nameOf(id)} (${chrome(context, 'You', 'আপনি')})'
                      : c.nameOf(id),
                ),
                subtitle: Text(
                  s.roleOf(id) == SpaceRole.owner
                      ? chrome(context, 'Owner', 'মালিক')
                      : chrome(context, 'Member', 'সদস্য'),
                ),
              ),
            if (s.memberIds.where(_spaceIdOk).toSet().length >
                SpacesController.maxRenderedPeople)
              Text(
                chrome(
                  context,
                  'Showing first 100 members.',
                  'প্রথম ১০০ জন সদস্য দেখানো হচ্ছে।',
                ),
                style: const TextStyle(fontSize: 12),
              ),
            if (s.chatRoomId != null && onOpenChat != null)
              FilledButton.icon(
                onPressed: () => onOpenChat!(s.chatRoomId!),
                style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
                icon: const Icon(Icons.forum_outlined),
                label: Text(
                  chrome(context, 'Open space chat', 'স্পেসের চ্যাট খুলুন'),
                ),
              ),
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                OutlinedButton(
                  onPressed: () {
                    c.archiveSpace(s);
                    Navigator.pop(context);
                  },
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(48, 48),
                  ),
                  child: Text(
                    chrome(
                      context,
                      'Archive space',
                      'স্পেস সংরক্ষণাগারে রাখুন',
                    ),
                  ),
                ),
                OutlinedButton(
                  onPressed: () {
                    c.leaveSpace(s);
                    Navigator.pop(context);
                  },
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(48, 48),
                  ),
                  child: Text(
                    chrome(context, 'Leave space', 'স্পেস ছেড়ে যান'),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Text(
              chrome(
                context,
                'Ownership transfer needs a backend op; leaving as '
                    'owner archives the space locally.',
                'মালিকানা হস্তান্তরে ব্যাকএন্ড প্রয়োজন; মালিক হিসেবে '
                    'ছেড়ে গেলে স্পেসটি স্থানীয়ভাবে সংরক্ষণাগারে যায়।',
              ),
              style: const TextStyle(fontSize: 12),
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

  /// MA85: stored history entries are English; map the known
  /// shapes at display time, pass anything else through.
  String _historyLabel(BuildContext context, String h) {
    if (!context.appLanguage.usesBanglaChrome) return h;
    if (h == 'Created') return 'তৈরি করা হয়েছে';
    if (h == 'Confirmed by organizer') return 'আয়োজক নিশ্চিত করেছেন';
    if (h.startsWith('Rescheduled to ')) {
      var when = h.substring('Rescheduled to '.length);
      const bnMonths = {
        'Jan': 'জানু',
        'Feb': 'ফেব্রু',
        'Mar': 'মার্চ',
        'Apr': 'এপ্রিল',
        'May': 'মে',
        'Jun': 'জুন',
        'Jul': 'জুলাই',
        'Aug': 'আগস্ট',
        'Sep': 'সেপ্টে',
        'Oct': 'অক্টো',
        'Nov': 'নভে',
        'Dec': 'ডিসে',
        'AM': 'পূর্বাহ্ণ',
        'PM': 'অপরাহ্ণ',
        '(Dhaka)': '(ঢাকা)',
      };
      bnMonths.forEach((en, bn) => when = when.replaceAll(en, bn));
      return 'সময় বদলে ${bnDigits(when)} করা হয়েছে';
    }
    if (h == 'Cancelled') return 'বাতিল করা হয়েছে';
    if (h.startsWith('Cancelled: ')) {
      return 'বাতিল করা হয়েছে: ${h.substring('Cancelled: '.length)}';
    }
    return h;
  }

  String _calendarLabel(BuildContext context, String label) => switch (label) {
    'Synthetic calendar — no event is created' => chrome(
      context,
      label,
      'কৃত্রিম ক্যালেন্ডার — কোনো ইভেন্ট তৈরি হয়নি',
    ),
    'Device calendar' => chrome(context, label, 'ডিভাইসের ক্যালেন্ডার'),
    _ => label,
  };

  @override
  Widget build(BuildContext context) {
    final c = controller, m = meetup;
    String rsvpLabel(RsvpState state) => switch (state) {
      RsvpState.going => chrome(context, 'Going', 'যাচ্ছি'),
      RsvpState.maybe => chrome(context, 'Maybe', 'হয়তো'),
      RsvpState.cant => chrome(context, "Can't go", 'যেতে পারব না'),
      RsvpState.waitlist => chrome(context, 'Waitlist', 'অপেক্ষা তালিকা'),
      RsvpState.none => chrome(context, 'No reply yet', 'এখনো উত্তর নেই'),
    };
    return Scaffold(
      appBar: AppBar(title: Text(chrome(context, 'Meetup', 'মিটআপ'))),
      body: AnimatedBuilder(
        animation: c,
        builder: (context, _) {
          final mine = m.rsvps[c.me] ?? RsvpState.none;
          final bangla = context.appLanguage.usesBanglaChrome;
          String digits(Object v) => localizedDigits(context, v);
          return ListView(
            padding: const EdgeInsets.all(16),
            children: [
              Semantics(
                container: true,
                header: true,
                child: Text(
                  m.title,
                  style: const TextStyle(
                    fontSize: 24,
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ),
              const SizedBox(height: 6),
              Text(
                chrome(
                  context,
                  'Preview only — this meetup stays on this phone; '
                      'no invite is sent yet.',
                  'শুধু প্রিভিউ — এই মিটআপ এই ফোনেই থাকবে; '
                      'এখনো কোনো আমন্ত্রণ পাঠানো হয়নি।',
                ),
                style: const TextStyle(fontSize: 12),
              ),
              const SizedBox(height: 6),
              Text('${dhakaLabel(m.startsAtUtc, bangla: bangla)} · ${m.place}'),
              Text(
                chrome(
                  context,
                  'Times shown in Asia/Dhaka; stored in UTC.',
                  'সময় Asia/Dhaka অনুযায়ী দেখানো হয়; UTC-তে সংরক্ষিত।',
                ),
                style: const TextStyle(fontSize: 12),
              ),
              if (m.description.isNotEmpty) ...[
                const SizedBox(height: 8),
                Text(m.description),
              ],
              if (m.cancelled)
                Card(
                  child: ListTile(
                    leading: const Icon(Icons.event_busy_outlined),
                    title: Text(chrome(context, 'Cancelled', 'বাতিল')),
                    subtitle: Text(
                      m.cancelReason ??
                          chrome(
                            context,
                            'No reason given',
                            'কারণ দেওয়া হয়নি',
                          ),
                    ),
                  ),
                ),
              if (m.needsReconfirm.contains(c.me))
                Card(
                  child: ListTile(
                    leading: const Icon(Icons.schedule_outlined),
                    title: Text(
                      chrome(
                        context,
                        'Time changed — please re-confirm',
                        'সময় বদলেছে — আবার নিশ্চিত করুন',
                      ),
                    ),
                  ),
                ),
              const SizedBox(height: 14),
              Semantics(
                container: true,
                header: true,
                child: Text(
                  chrome(context, 'Your RSVP', 'আপনার উত্তর'),
                  style: const TextStyle(fontWeight: FontWeight.w800),
                ),
              ),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  for (final state in [
                    RsvpState.going,
                    RsvpState.maybe,
                    RsvpState.cant,
                  ])
                    ChoiceChip(
                      label: Text(rsvpLabel(state)),
                      padding: const EdgeInsets.symmetric(
                        horizontal: 8,
                        vertical: 12,
                      ),
                      materialTapTargetSize: MaterialTapTargetSize.padded,
                      selected: mine == state,
                      onSelected: m.cancelled
                          ? null
                          : (_) => c.setRsvp(m, state),
                    ),
                ],
              ),
              if (mine == RsvpState.waitlist)
                Text(
                  chrome(
                    context,
                    'You are on the waitlist (meetup is full).',
                    'আপনি অপেক্ষা তালিকায় আছেন (মিটআপ পূর্ণ)।',
                  ),
                ),
              const SizedBox(height: 14),
              Semantics(
                container: true,
                header: true,
                child: Text(
                  bangla
                      ? 'অংশগ্রহণকারী · ${digits(m.count(RsvpState.going))} জন যাচ্ছেন, '
                            '${digits(m.count(RsvpState.maybe))} জন হয়তো, '
                            '${digits(m.count(RsvpState.cant))} জন পারবেন না, '
                            '${digits(m.count(RsvpState.waitlist))} জন অপেক্ষায়'
                            '${m.capacity == null ? '' : ' · ধারণক্ষমতা ${digits(m.capacity!)}'}'
                      : 'Attendees · ${m.count(RsvpState.going)} going, '
                            '${m.count(RsvpState.maybe)} maybe, '
                            '${m.count(RsvpState.cant)} can\'t, '
                            '${m.count(RsvpState.waitlist)} waitlist'
                            '${m.capacity == null ? '' : ' · capacity ${m.capacity}'}',
                  style: const TextStyle(fontWeight: FontWeight.w800),
                ),
              ),
              for (final id in {
                ...m.inviteeIds,
                ...m.rsvps.keys,
              }.where(_spaceIdOk).take(SpacesController.maxRenderedPeople))
                ListTile(
                  minTileHeight: 48,
                  contentPadding: EdgeInsets.zero,
                  leading: AddaAvatar(name: c.nameOf(id)),
                  title: Text(
                    id == c.me
                        ? '${c.nameOf(id)} (${chrome(context, 'You', 'আপনি')})'
                        : c.nameOf(id),
                  ),
                  subtitle: Text(rsvpLabel(m.rsvps[id] ?? RsvpState.none)),
                ),
              if ({...m.inviteeIds, ...m.rsvps.keys}.where(_spaceIdOk).length >
                  SpacesController.maxRenderedPeople)
                Text(
                  chrome(
                    context,
                    'Showing first 100 attendees.',
                    'প্রথম ১০০ জন অংশগ্রহণকারী দেখানো হচ্ছে।',
                  ),
                  style: const TextStyle(fontSize: 12),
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
                                  ? _calendarLabel(context, c.calendar.label)
                                  : chrome(
                                      context,
                                      'Calendar unavailable in this build',
                                      'এই সংস্করণে ক্যালেন্ডার পাওয়া যাচ্ছে না',
                                    ),
                            ),
                          ),
                        );
                      }
                    },
                    style: OutlinedButton.styleFrom(
                      minimumSize: const Size(48, 48),
                    ),
                    icon: const Icon(Icons.calendar_month_outlined),
                    label: Text(
                      chrome(
                        context,
                        'Add to calendar',
                        'ক্যালেন্ডারে যোগ করুন',
                      ),
                    ),
                  ),
                  OutlinedButton.icon(
                    onPressed: () => _showIcs(context),
                    style: OutlinedButton.styleFrom(
                      minimumSize: const Size(48, 48),
                    ),
                    icon: const Icon(Icons.ios_share_outlined),
                    label: Text(chrome(context, 'Export .ics', '.ics রপ্তানি')),
                  ),
                  if (m.organizerId == c.me && !m.confirmed && !m.cancelled)
                    FilledButton(
                      onPressed: () => c.confirmMeetup(m),
                      style: FilledButton.styleFrom(
                        minimumSize: const Size(48, 48),
                      ),
                      child: Text(
                        chrome(context, 'Confirm meetup', 'মিটআপ নিশ্চিত করুন'),
                      ),
                    ),
                  if (m.organizerId == c.me && !m.cancelled) ...[
                    OutlinedButton(
                      onPressed: () => c.reschedule(
                        m,
                        m.startsAtUtc.add(const Duration(days: 1)),
                      ),
                      style: OutlinedButton.styleFrom(
                        minimumSize: const Size(48, 48),
                      ),
                      child: Text(
                        chrome(context, 'Move +1 day', '১ দিন পিছিয়ে দিন'),
                      ),
                    ),
                    OutlinedButton(
                      onPressed: () => _cancel(context),
                      style: OutlinedButton.styleFrom(
                        minimumSize: const Size(48, 48),
                      ),
                      child: Text(
                        chrome(context, 'Cancel meetup', 'মিটআপ বাতিল করুন'),
                      ),
                    ),
                  ],
                ],
              ),
              const SizedBox(height: 10),
              Text(
                '${chrome(context, 'Reminder', 'রিমাইন্ডার')}: '
                '${c.reminderPrefs.labelFor(bangla: bangla)}. '
                '${chrome(context, bestEffortReminderLabel, 'সাধ্যমতো রিমাইন্ডার — পৌঁছানোর নিশ্চয়তা নেই')}',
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
              Semantics(
                container: true,
                header: true,
                child: Text(
                  chrome(context, 'History', 'ইতিহাস'),
                  style: const TextStyle(fontWeight: FontWeight.w800),
                ),
              ),
              if (m.history.length > 50)
                Text(
                  chrome(
                    context,
                    '${m.history.length - 50} earlier history '
                        'entries not shown.',
                    'আগের ${localizedDigits(context, m.history.length - 50)}টি '
                        'ইতিহাস দেখানো হয়নি।',
                  ),
                  style: const TextStyle(fontSize: 12),
                ),
              for (final h in m.history.skip(
                m.history.length > 50 ? m.history.length - 50 : 0,
              ))
                Text('· ${_historyLabel(context, h)}'),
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
        title: Text(
          chrome(d, 'Calendar file (.ics)', 'ক্যালেন্ডার ফাইল (.ics)'),
        ),
        content: SingleChildScrollView(child: SelectableText(ics)),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(d),
            style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
            child: Text(chrome(d, 'Close', 'বন্ধ করুন')),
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
        title: Text(chrome(d, 'Cancel meetup?', 'মিটআপ বাতিল করবেন?')),
        content: TextField(
          controller: reason,
          decoration: InputDecoration(
            labelText: chrome(d, 'Reason (optional)', 'কারণ (ঐচ্ছিক)'),
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(d),
            style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
            child: Text(chrome(d, 'Keep', 'রেখে দিন')),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(d, true),
            style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
            child: Text(chrome(d, 'Cancel meetup', 'মিটআপ বাতিল করুন')),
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

  /// MA85: validation errors are stored English; map the known
  /// shapes at display time so Bangla chrome stays Bangla.
  String _errorLabel(BuildContext context, String e) => switch (e) {
    'Give the meetup a title.' => chrome(
      context,
      e,
      'মিটআপের একটি শিরোনাম দিন।',
    ),
    'Add a place.' => chrome(context, e, 'একটি জায়গা যোগ করুন।'),
    'Pick a time in the future.' => chrome(
      context,
      e,
      'ভবিষ্যতের একটি সময় বেছে নিন।',
    ),
    'Meetup title is too long (120 characters max).' => chrome(
      context,
      e,
      'মিটআপের শিরোনাম বেশি লম্বা (সর্বোচ্চ ১২০ অক্ষর)।',
    ),
    'Meetup place is too long (200 characters max).' => chrome(
      context,
      e,
      'মিটআপের জায়গা বেশি লম্বা (সর্বোচ্চ ২০০ অক্ষর)।',
    ),
    'Meetup description is too long (1000 characters max).' => chrome(
      context,
      e,
      'মিটআপের বিবরণ বেশি লম্বা (সর্বোচ্চ ১,০০০ অক্ষর)।',
    ),
    _ => e,
  };

  @override
  Widget build(BuildContext context) {
    final c = widget.controller;
    final allFriendIds = c.names.keys
        .where((k) => k != c.me && _spaceIdOk(k))
        .toList();
    final friendIds = allFriendIds
        .take(SpacesController.maxRenderedPeople)
        .toList();
    return Scaffold(
      appBar: AppBar(
        title: Text(
          emptyStateCopy(
            EmptyKind.meetups,
            bangla: context.appLanguage.usesBanglaChrome,
          ).action!,
        ),
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Text(
            // MA85: honest scope at the create point, matching
            // the MA74 empty-state hint (local, no invite sent).
            chrome(
              context,
              'Preview only — this meetup stays on this phone; '
                  'no invite is sent yet.',
              'শুধু প্রিভিউ — এই মিটআপ এই ফোনেই থাকবে; '
                  'এখনো কোনো আমন্ত্রণ পাঠানো হয়নি।',
            ),
          ),
          TextField(
            controller: title,
            maxLength: 120,
            decoration: InputDecoration(
              counterText: '',
              labelText: chrome(context, 'Title', 'শিরোনাম'),
            ),
          ),
          TextField(
            controller: place,
            maxLength: 200,
            decoration: InputDecoration(
              counterText: '',
              labelText: chrome(context, 'Place', 'জায়গা'),
              helperText: chrome(
                context,
                'Text only — no map is attached.',
                'শুধু লেখা — কোনো মানচিত্র যুক্ত নেই।',
              ),
            ),
          ),
          TextField(
            controller: description,
            maxLength: 1000,
            decoration: InputDecoration(
              counterText: '',
              labelText: chrome(
                context,
                'Description (optional)',
                'বিবরণ (ঐচ্ছিক)',
              ),
            ),
            maxLines: 3,
          ),
          const SizedBox(height: 12),
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.schedule_outlined),
            title: Text(
              dhakaLabel(whenUtc, bangla: context.appLanguage.usesBanglaChrome),
            ),
            subtitle: Text(
              chrome(
                context,
                'Asia/Dhaka · stored in UTC',
                'Asia/Dhaka · UTC-তে সংরক্ষিত',
              ),
            ),
            trailing: TextButton(
              onPressed: _pickTime,
              style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
              child: Text(chrome(context, 'Change', 'বদলান')),
            ),
          ),
          Semantics(
            container: true,
            header: true,
            child: Text(
              chrome(context, 'Invite friends', 'বন্ধুদের আমন্ত্রণ জানান'),
              style: const TextStyle(fontWeight: FontWeight.w800),
            ),
          ),
          if (allFriendIds.length > friendIds.length)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(
                chrome(
                  context,
                  'Showing first 100 friends to invite.',
                  'আমন্ত্রণের জন্য প্রথম ১০০ জন বন্ধু দেখানো হচ্ছে।',
                ),
                style: const TextStyle(fontSize: 12),
              ),
            ),
          if (friendIds.isEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(
                chrome(
                  context,
                  'No friends to invite yet — you can still '
                      'create the meetup for yourself.',
                  'আমন্ত্রণ জানানোর মতো বন্ধু এখনো নেই — তবু নিজের '
                      'জন্য মিটআপ তৈরি করতে পারেন।',
                ),
              ),
            ),
          for (final id in friendIds)
            CheckboxListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(c.nameOf(id)),
              value: invitees.contains(id),
              onChanged: (v) => setState(
                () => v == true ? invitees.add(id) : invitees.remove(id),
              ),
            ),
          if (error != null)
            Semantics(
              liveRegion: true,
              child: Text(
                _errorLabel(context, error!),
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
            ),
          const SizedBox(height: 12),
          FilledButton(
            onPressed: () {
              final err = c.validateMeetup(
                title: title.text,
                place: place.text,
                startsAtUtc: whenUtc,
                description: description.text,
              );
              if (err != null) {
                setState(() => error = err);
                return;
              }
              final MeetupPlan m;
              try {
                m = c.createMeetup(
                  title: title.text,
                  place: place.text,
                  startsAtUtc: whenUtc,
                  description: description.text,
                  invitees: invitees.toList(),
                );
              } on ArgumentError catch (e) {
                setState(() => error = '${e.message}');
                return;
              }
              Navigator.pushReplacement(
                context,
                MaterialPageRoute<void>(
                  builder: (_) => MeetupDetailScreen(controller: c, meetup: m),
                ),
              );
            },
            style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
            child: Text(chrome(context, 'Create meetup', 'মিটআপ তৈরি করুন')),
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
      helpText: chrome(context, 'Meetup date', 'মিটআপের তারিখ'),
    );
    if (date == null || !mounted) return;
    final time = await showTimePicker(
      context: context,
      initialTime: TimeOfDay.fromDateTime(local),
      helpText: chrome(context, 'Meetup time', 'মিটআপের সময়'),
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

  /// MA85: createPoll errors are stored English; map known
  /// shapes at display time.
  String _errorLabel(BuildContext context, String e) => switch (e) {
    'Add a question.' => chrome(context, e, 'একটি প্রশ্ন যোগ করুন।'),
    'Polls need 2–6 options.' => chrome(context, e, 'পোলে ২–৬টি বিকল্প লাগবে।'),
    'Poll question is too long (200 characters max).' => chrome(
      context,
      e,
      'পোলের প্রশ্ন বেশি লম্বা (সর্বোচ্চ ২০০ অক্ষর)।',
    ),
    'Poll options must be distinct and short.' => chrome(
      context,
      e,
      'পোলের বিকল্প আলাদা ও ছোট হতে হবে।',
    ),
    _ => e,
  };

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: Text(
          emptyStateCopy(
            EmptyKind.polls,
            bangla: context.appLanguage.usesBanglaChrome,
          ).action!,
        ),
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Text(
            // MA85: honest scope at the create point, matching
            // the MA74 empty-state hint (local, not shared).
            chrome(
              context,
              'Preview only — this poll stays on this phone '
                  'and is not shared yet.',
              'শুধু প্রিভিউ — এই পোল এই ফোনেই থাকবে, '
                  'এখনো শেয়ার হয়নি।',
            ),
          ),
          TextField(
            controller: question,
            maxLength: 200,
            decoration: InputDecoration(
              counterText: '',
              labelText: chrome(context, 'Question', 'প্রশ্ন'),
            ),
          ),
          for (var i = 0; i < options.length; i++)
            TextField(
              controller: options[i],
              maxLength: 100,
              decoration: InputDecoration(
                counterText: '',
                labelText: chrome(
                  context,
                  'Option ${i + 1}',
                  'বিকল্প ${localizedDigits(context, i + 1)}',
                ),
              ),
            ),
          if (options.length < 6)
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton.icon(
                onPressed: () =>
                    setState(() => options.add(TextEditingController())),
                style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
                icon: const Icon(Icons.add),
                label: Text(chrome(context, 'Add option', 'বিকল্প যোগ করুন')),
              ),
            ),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(chrome(context, 'Multiple choice', 'একাধিক পছন্দ')),
            value: multi,
            onChanged: (v) => setState(() => multi = v),
          ),
          SwitchListTile(
            contentPadding: EdgeInsets.zero,
            title: Text(chrome(context, 'Anonymous voting', 'বেনামি ভোট')),
            subtitle: Text(
              chrome(
                context,
                'Needs backend support — votes are visible in this build.',
                'ব্যাকএন্ড সহায়তা প্রয়োজন — এই সংস্করণে ভোট দেখা যায়।',
              ),
            ),
            value: anonymous,
            onChanged: (v) => setState(() => anonymous = v),
          ),
          if (error != null)
            Semantics(
              liveRegion: true,
              child: Text(
                _errorLabel(context, error!),
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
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
            style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
            child: Text(chrome(context, 'Create poll', 'পোল তৈরি করুন')),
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
    final bangla = context.appLanguage.usesBanglaChrome;
    return Scaffold(
      appBar: AppBar(
        title: Text(
          chrome(context, 'Quiet hours & reminders', 'নীরব সময় ও রিমাইন্ডার'),
        ),
      ),
      body: AnimatedBuilder(
        animation: c,
        builder: (context, _) {
          final q = c.quietHours;
          String startLabel() =>
              '${chrome(context, 'Starts', 'শুরু')} '
              '${bangla ? bnClockLabel(QuietHours._fmt(q.startMinute)) : QuietHours._fmt(q.startMinute)}';
          String endLabel() =>
              '${chrome(context, 'Ends', 'শেষ')} '
              '${bangla ? bnClockLabel(QuietHours._fmt(q.endMinute)) : QuietHours._fmt(q.endMinute)}';
          return ListView(
            padding: const EdgeInsets.all(16),
            children: [
              SwitchListTile(
                key: const Key('quiet-hours-switch'),
                contentPadding: EdgeInsets.zero,
                title: Text(chrome(context, 'Quiet hours', 'নীরব সময়')),
                subtitle: Text(q.summary(bangla: bangla)),
                value: q.enabled,
                onChanged: (v) {
                  q.enabled = v;
                  c.persistReminders();
                  c.refresh();
                },
              ),
              // MA73 honest scope: this is a local preference.
              // decideNotification (notifications.dart) holds
              // message/reminder notifications during the
              // window and lets calls ring through quiet hours
              // (still subject to notifications-off, permission
              // and mute). No push provider is active, so this
              // must not read as silencing server push.
              Padding(
                padding: const EdgeInsets.only(bottom: 12),
                child: Text(
                  chrome(
                    context,
                    'Local preference on this phone only: message '
                        'and reminder notifications are held back '
                        'here; calls still ring through quiet hours '
                        'unless notifications are off, permission '
                        'is denied, or the chat is muted. Push '
                        'delivery is not active yet.',
                    'শুধু এই ফোনের স্থানীয় পছন্দ: বার্তা ও '
                        'রিমাইন্ডারের বিজ্ঞপ্তি এখানে আটকে রাখা হয়; '
                        'বিজ্ঞপ্তি বন্ধ, অনুমতি না থাকা বা চ্যাট নীরব '
                        'করা না থাকলে কল নীরব সময়েও বাজে। পুশ '
                        'ডেলিভারি এখনো চালু হয়নি।',
                  ),
                ),
              ),
              if (!q.hasValidWindow)
                Semantics(
                  liveRegion: true,
                  child: Padding(
                    key: const Key('quiet-hours-invalid'),
                    padding: const EdgeInsets.only(bottom: 12),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Icon(
                          Icons.warning_amber_outlined,
                          color: Theme.of(context).colorScheme.error,
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            q.invalidMessage(bangla: bangla),
                            style: TextStyle(
                              color: Theme.of(context).colorScheme.error,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  OutlinedButton(
                    key: const Key('quiet-hours-start'),
                    style: OutlinedButton.styleFrom(
                      minimumSize: const Size(48, 48),
                      tapTargetSize: MaterialTapTargetSize.padded,
                    ),
                    onPressed: () => _pickMinute(context, true),
                    child: Text(startLabel()),
                  ),
                  OutlinedButton(
                    key: const Key('quiet-hours-end'),
                    style: OutlinedButton.styleFrom(
                      minimumSize: const Size(48, 48),
                      tapTargetSize: MaterialTapTargetSize.padded,
                    ),
                    onPressed: () => _pickMinute(context, false),
                    child: Text(endLabel()),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              Semantics(
                header: true,
                child: Text(
                  chrome(context, 'Days', 'দিন'),
                  style: const TextStyle(fontWeight: FontWeight.w800),
                ),
              ),
              const SizedBox(height: 6),
              Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  for (final (day, en, bn) in [
                    (1, 'Mon', 'সোম'),
                    (2, 'Tue', 'মঙ্গল'),
                    (3, 'Wed', 'বুধ'),
                    (4, 'Thu', 'বৃহঃ'),
                    (5, 'Fri', 'শুক্র'),
                    (6, 'Sat', 'শনি'),
                    (7, 'Sun', 'রবি'),
                  ])
                    FilterChip(
                      key: Key('quiet-hours-day-$day'),
                      label: Text(bangla ? bn : en),
                      padding: const EdgeInsets.symmetric(
                        horizontal: 8,
                        vertical: 12,
                      ),
                      materialTapTargetSize: MaterialTapTargetSize.padded,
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
                key: const Key('quiet-hours-meetup-exception'),
                contentPadding: EdgeInsets.zero,
                title: Text(
                  chrome(
                    context,
                    'Allow meetup reminders in quiet hours',
                    'নীরব সময়ে মিটআপ রিমাইন্ডার আসতে দিন',
                  ),
                ),
                subtitle: Text(
                  chrome(
                    context,
                    'Meetup reminders can still appear during the '
                        'quiet window; messages stay held back.',
                    'নীরব সময়েও মিটআপ রিমাইন্ডার দেখা যেতে পারে; '
                        'বার্তা আটকে থাকবে।',
                  ),
                ),
                value: q.meetupException,
                onChanged: (v) {
                  q.meetupException = v;
                  c.persistReminders();
                  c.refresh();
                },
              ),
              const Divider(height: 32),
              Semantics(
                header: true,
                child: Text(
                  chrome(context, 'Meetup reminder', 'মিটআপ রিমাইন্ডার'),
                  style: const TextStyle(fontWeight: FontWeight.w800),
                ),
              ),
              const SizedBox(height: 6),
              Wrap(
                spacing: 8,
                runSpacing: 6,
                children: [
                  for (final offset in ReminderOffset.values)
                    ChoiceChip(
                      key: Key('quiet-reminder-${offset.name}'),
                      label: Text(
                        offset == ReminderOffset.custom
                            ? chrome(
                                context,
                                'Custom (${c.reminderPrefs.customMinutes} min)',
                                'নিজের মতো (${bnDigits('${c.reminderPrefs.customMinutes}')} মিনিট)',
                              )
                            : ReminderPrefs(
                                offset: offset,
                              ).labelFor(bangla: bangla),
                      ),
                      padding: const EdgeInsets.symmetric(
                        horizontal: 8,
                        vertical: 12,
                      ),
                      materialTapTargetSize: MaterialTapTargetSize.padded,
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
                  title: Text(
                    chrome(
                      context,
                      'Exact alarm permission',
                      'সঠিক সময়ের অ্যালার্মের অনুমতি',
                    ),
                  ),
                  subtitle: Text(switch (snap.data) {
                    AlarmPermission.granted => chrome(
                      context,
                      'Granted',
                      'অনুমতি দেওয়া হয়েছে',
                    ),
                    AlarmPermission.denied => chrome(
                      context,
                      'Denied — reminders may arrive late or not at all. '
                          'Allow exact alarms in system settings.',
                      'অনুমতি নেই — রিমাইন্ডার দেরিতে আসতে পারে বা '
                          'নাও আসতে পারে। সিস্টেম সেটিংসে সঠিক সময়ের '
                          'অ্যালার্মের অনুমতি দিন।',
                    ),
                    AlarmPermission.notRequired => chrome(
                      context,
                      'Not required',
                      'প্রয়োজন নেই',
                    ),
                    _ => chrome(
                      context,
                      'Unknown in this build',
                      'এই সংস্করণে জানা নেই',
                    ),
                  }),
                ),
              ),
              Text(_schedulerLabel(context, c.scheduler.label)),
              Text(
                chrome(
                  context,
                  bestEffortReminderLabel,
                  'সাধ্যমতো রিমাইন্ডার — পৌঁছানোর নিশ্চয়তা নেই',
                ),
              ),
              Text(
                chrome(
                  context,
                  'Reminders are re-registered after reboot from the '
                      'saved registry; the OS may still delay them.',
                  'ফোন আবার চালু হলে সংরক্ষিত তালিকা থেকে রিমাইন্ডার '
                      'আবার নিবন্ধন করা হয়; অপারেটিং সিস্টেম তবু '
                      'দেরি করাতে পারে।',
                ),
              ),
            ],
          );
        },
      ),
    );
  }

  /// Known scheduler labels in Bangla; unknown labels pass
  /// through unchanged rather than inventing a translation.
  String _schedulerLabel(BuildContext context, String label) => switch (label) {
    'Synthetic reminders — nothing is scheduled on device' => chrome(
      context,
      label,
      'কৃত্রিম রিমাইন্ডার — ডিভাইসে কিছু নির্ধারণ করা হয়নি',
    ),
    'Device reminders (best effort)' => chrome(
      context,
      label,
      'ডিভাইসের রিমাইন্ডার (সাধ্যমতো)',
    ),
    _ => label,
  };

  Future<void> _pickMinute(BuildContext context, bool start) async {
    final c = controller;
    final raw = start ? c.quietHours.startMinute : c.quietHours.endMinute;
    // MA73: an invalid saved minute must not seed the picker
    // with an out-of-range TimeOfDay; fall back to the default.
    final current = (raw >= 0 && raw <= 1439)
        ? raw
        : (start ? 22 * 60 : 7 * 60);
    final picked = await showTimePicker(
      context: context,
      initialTime: TimeOfDay(hour: current ~/ 60, minute: current % 60),
      helpText: chrome(
        context,
        start ? 'Quiet hours start' : 'Quiet hours end',
        start ? 'নীরব সময়ের শুরু' : 'নীরব সময়ের শেষ',
      ),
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
