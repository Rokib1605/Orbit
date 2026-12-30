import 'attachments.dart' show NotificationPermissionState, NotificationPrefs;
import 'notifications.dart'
    show NotificationDecision, NotificationKind, decideNotification;
import 'spaces.dart' show QuietHours;

/// MA24 — scheduled messages and reminders (brief §17).
///
/// CONTRACT: backend `muse/adda-backend-next` 3cd1b583 lists
/// `schedule/reschedule/cancel/list` (20/min) but publishes no
/// payload schema; the existing typed client shape
/// {room, clientId, envelope, sendAt UTC ISO, reply?} is used
/// unchanged and no fields are invented. Envelopes are base64,
/// not encryption. Server dispatch is atomic-claim per audit;
/// client-side caps below mirror the audit's P3 finding (no
/// server cap/horizon yet).
///
/// HONESTY: a passed send time is NEVER "delivered". Only a
/// server-reported terminal status confirms dispatch, and even
/// that is not recipient delivery (MB14). Local-preview jobs
/// never send. Offline intents are queued on this phone only
/// and do not exist on the server until retry succeeds.

const maxPendingScheduled = 50;

/// REV-01 cap: 366 days (leap-year-safe one year).
const maxScheduleHorizon = Duration(days: 366);
const minScheduleLead = Duration(minutes: 1);

enum ScheduleTimeError { past, tooSoon, tooFar }

ScheduleTimeError? validateScheduleTime(DateTime sendAt, DateTime now) {
  if (!sendAt.isAfter(now)) return ScheduleTimeError.past;
  if (sendAt.isBefore(now.add(minScheduleLead))) {
    return ScheduleTimeError.tooSoon;
  }
  if (sendAt.isAfter(now.add(maxScheduleHorizon))) {
    return ScheduleTimeError.tooFar;
  }
  return null;
}

String scheduleTimeErrorMessage(ScheduleTimeError e) => switch (e) {
  ScheduleTimeError.past => 'Choose a future time for the scheduled message.',
  ScheduleTimeError.tooSoon =>
    'Schedule at least 1 minute ahead so it can be registered in time.',
  ScheduleTimeError.tooFar => 'Scheduled messages can be at most 1 year ahead.',
};

/// Fixed-offset zone for display/conversion. Device local time
/// (with its DST rules) comes from [DateTime.toLocal]; this
/// type makes UTC storage <-> wall-time display explicit and
/// testable for any offset (e.g. Asia/Dhaka UTC+06:00).
class ScheduleZone {
  final String label;
  final Duration offset;
  const ScheduleZone(this.label, this.offset);
  static const dhaka = ScheduleZone(
    'Asia/Dhaka (UTC+06:00)',
    Duration(hours: 6),
  );
  static const utc = ScheduleZone('UTC', Duration.zero);

  /// Wall-clock fields in this zone -> UTC instant stored/sent.
  DateTime utcFromWall(int y, int mo, int d, int h, int mi) =>
      DateTime.utc(y, mo, d, h, mi).subtract(offset);

  /// UTC instant -> wall-clock fields in this zone (as UTC
  /// DateTime carrying local fields, for formatting only).
  DateTime wallFromUtc(DateTime instant) => instant.toUtc().add(offset);
}

enum ScheduledState {
  pending, // on the server; NOT sent yet
  dueAwaitingDispatch, // time passed; NOT delivered
  dispatchedConfirmed, // server terminal status only
  failed,
  cancelled,
  localPreviewPending, // on this phone only; will never send
  localPreviewDue, // passed, will never send
  queuedOffline, // intent on this phone only
  unknown, // unrecognised server status; never a sent claim
}

ScheduledState deriveScheduledState({
  required String status,
  required DateTime sendAt,
  required DateTime now,
  bool localPreview = false,
  bool queuedOffline = false,
}) {
  if (queuedOffline) return ScheduledState.queuedOffline;
  // MA86: exact/prefix terminal states only. Substring matching
  // claimed "cancelled — will not send" for e.g.
  // `cancellation_pending` and "failed" for `failed_to_cancel`,
  // and any unrecognised status fell through to "Scheduled".
  final s = status.trim().toLowerCase();
  bool terminal(String word) => s == word || s.startsWith('${word}_');
  if (terminal('cancelled') || terminal('canceled')) {
    return ScheduledState.cancelled;
  }
  // `failed_to_cancel` must not read as a failed send, so the
  // failure words are exact-only; cancelled_by_user is clear.
  if (s == 'failed' || s == 'rejected' || s == 'expired') {
    return ScheduledState.failed;
  }
  if (s == 'sent' || s == 'dispatched' || s == 'delivered_to_room') {
    return ScheduledState.dispatchedConfirmed;
  }
  final pendingish =
      s == 'pending' ||
      s == 'scheduled' ||
      s.startsWith('pending ') ||
      s.startsWith('pending_') ||
      s.startsWith('scheduled_');
  if (!pendingish) return ScheduledState.unknown;
  if (!sendAt.isAfter(now)) {
    return localPreview
        ? ScheduledState.localPreviewDue
        : ScheduledState.dueAwaitingDispatch;
  }
  return localPreview
      ? ScheduledState.localPreviewPending
      : ScheduledState.pending;
}

String scheduledStateLabel(ScheduledState s) => switch (s) {
  ScheduledState.pending => 'Scheduled on the server — not sent yet',
  ScheduledState.dueAwaitingDispatch =>
    'Time reached — awaiting server dispatch, not yet delivered',
  ScheduledState.dispatchedConfirmed =>
    'Dispatched by server (recipient delivery not confirmed)',
  ScheduledState.failed => 'Failed — not sent',
  ScheduledState.cancelled => 'Cancelled — will not send',
  ScheduledState.localPreviewPending =>
    'Local preview — on this phone only, not sent',
  ScheduledState.localPreviewDue =>
    'Local preview time reached — nothing was sent',
  ScheduledState.queuedOffline =>
    'Queued on this phone — not scheduled on the server yet; '
        'it will not send while offline',
  ScheduledState.unknown => 'Status unknown — not confirmed sent',
};

/// Offline schedule intent. [clientId] is reused on every
/// retry so the server dedupes (idempotent), like MA19 outbox.
class ScheduledIntent {
  final String clientId;
  final String room;
  final String text;
  final DateTime sendAtUtc;
  final String? reply;
  int attempts;
  ScheduledIntent({
    required this.clientId,
    required this.room,
    required this.text,
    required this.sendAtUtc,
    this.reply,
    this.attempts = 0,
  });

  /// An intent whose time passed while offline must not fire
  /// late silently: it needs the user to pick a new time.
  bool isStale(DateTime now) => !sendAtUtc.isAfter(now);
}

// ---------------------------------------------------------------------------
// Reminders (message / meetup / custom) with snooze
// ---------------------------------------------------------------------------

enum ReminderKind { message, meetup, custom }

enum ReminderState { pending, due, missed, snoozed, done, cancelled }

class ReminderItem {
  final String id;
  final ReminderKind kind;
  final DateTime atUtc;
  final String? room;
  final bool done;
  final bool cancelled;
  final int snoozeCount;
  const ReminderItem({
    required this.id,
    required this.kind,
    required this.atUtc,
    this.room,
    this.done = false,
    this.cancelled = false,
    this.snoozeCount = 0,
  });

  ReminderState stateAt(DateTime now) {
    if (cancelled) return ReminderState.cancelled;
    if (done) return ReminderState.done;
    if (atUtc.isAfter(now)) {
      return snoozeCount > 0 ? ReminderState.snoozed : ReminderState.pending;
    }
    // Due within the last hour; older = missed (device was off
    // or quiet hours suppressed it) — never shown as delivered.
    return now.difference(atUtc) <= const Duration(hours: 1)
        ? ReminderState.due
        : ReminderState.missed;
  }

  /// MA107: snoozing is bounded — at most [maxSnoozes]
  /// times, by at most 7 days, never into the past. Beyond
  /// the cap the item is unchanged (caller shows it as-is
  /// rather than pushing it forever).
  static const maxSnoozes = 10;
  static const maxSnoozeBy = Duration(days: 7);

  ReminderItem snooze(DateTime now, Duration by) {
    if (snoozeCount >= maxSnoozes || by <= Duration.zero) return this;
    final bounded = by > maxSnoozeBy ? maxSnoozeBy : by;
    return ReminderItem(
      id: id,
      kind: kind,
      atUtc: now.toUtc().add(bounded),
      room: room,
      snoozeCount: snoozeCount + 1,
    );
  }

  ReminderItem copyWith({bool? done, bool? cancelled}) => ReminderItem(
    id: id,
    kind: kind,
    atUtc: atUtc,
    room: room,
    done: done ?? this.done,
    cancelled: cancelled ?? this.cancelled,
    snoozeCount: snoozeCount,
  );
}

const snoozeOptions = <String, Duration>{
  '10 minutes': Duration(minutes: 10),
  '1 hour': Duration(hours: 1),
  'Tomorrow 9:00 AM': Duration(hours: 24), // refined by caller to local 9am
};

/// Reminder surfacing goes through the MA22 decision engine:
/// quiet hours / mute / permission / content-free all apply.
NotificationDecision decideReminder({
  required ReminderItem reminder,
  required NotificationPrefs prefs,
  required NotificationPermissionState permission,
  QuietHours? quietHours,
  bool muted = false,
  DateTime? now,
}) => decideNotification(
  kind: reminder.kind == ReminderKind.meetup
      ? NotificationKind.meetup
      : NotificationKind.reminder,
  prefs: prefs,
  permission: permission,
  previewsAllowed: false, // reminders never carry content
  quietHours: quietHours,
  muted: muted,
  now: now,
);
