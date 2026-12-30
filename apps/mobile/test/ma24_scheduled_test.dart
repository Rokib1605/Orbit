import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m04/attachments.dart'
    show NotificationPermissionState, NotificationPrefs;
import 'package:orbit/m04/notifications.dart' show NotificationSuppression;
import 'package:orbit/m04/scheduled.dart';
import 'package:orbit/m04/spaces.dart' show QuietHours;
import 'package:orbit/network_ui.dart';

void main() {
  final now = DateTime.utc(2026, 12, 22, 6); // 12:00 Dhaka

  group('timezone conversion (UTC storage, local display)', () {
    test('Dhaka wall time converts to UTC and back', () {
      final utc = ScheduleZone.dhaka.utcFromWall(2026, 12, 25, 9, 0);
      expect(utc, DateTime.utc(2026, 12, 25, 3, 0));
      expect(utc.toIso8601String(), '2026-12-25T03:00:00.000Z');
      final wall = ScheduleZone.dhaka.wallFromUtc(utc);
      expect((wall.hour, wall.minute), (9, 0));
    });
    test('negative offset zone round-trips', () {
      const ny = ScheduleZone('UTC-05:00', Duration(hours: -5));
      final utc = ny.utcFromWall(2026, 1, 1, 9, 0);
      expect(utc, DateTime.utc(2026, 1, 1, 14, 0));
      expect(ny.wallFromUtc(utc).hour, 9);
    });
  });

  group('validation', () {
    test('past, too-soon and too-far rejected', () {
      expect(validateScheduleTime(now, now), ScheduleTimeError.past);
      expect(
        validateScheduleTime(now.add(const Duration(seconds: 30)), now),
        ScheduleTimeError.tooSoon,
      );
      // REV-01 cap is 366 days: 366 allowed, 367 rejected.
      expect(
        validateScheduleTime(now.add(const Duration(days: 366)), now),
        isNull,
      );
      expect(
        validateScheduleTime(now.add(const Duration(days: 367)), now),
        ScheduleTimeError.tooFar,
      );
      expect(
        validateScheduleTime(now.add(const Duration(hours: 1)), now),
        isNull,
      );
    });
  });

  group('passed time is not delivered', () {
    test('due server job awaits dispatch', () {
      final s = deriveScheduledState(
        status: 'pending',
        sendAt: now.subtract(const Duration(minutes: 5)),
        now: now,
      );
      expect(s, ScheduledState.dueAwaitingDispatch);
      expect(scheduledStateLabel(s), contains('not yet delivered'));
    });
    test('only server terminal status confirms dispatch', () {
      expect(
        deriveScheduledState(status: 'sent', sendAt: now, now: now),
        ScheduledState.dispatchedConfirmed,
      );
      expect(
        deriveScheduledState(
          status: 'pending (local preview)',
          sendAt: now.subtract(const Duration(hours: 1)),
          now: now,
          localPreview: true,
        ),
        ScheduledState.localPreviewDue,
      );
      expect(
        deriveScheduledState(status: 'cancelled', sendAt: now, now: now),
        ScheduledState.cancelled,
      );
    });
  });

  group('controller local preview', () {
    test('schedule, edit text/time, cancel', () async {
      final c = NetworkUiController(clock: () => now);
      expect(
        await c.scheduleMessage(
          room: 'r1',
          text: 'hello',
          sendAt: now.add(const Duration(hours: 2)),
        ),
        isTrue,
      );
      final id = c.scheduledJobs.single.id;
      expect(
        await c.editScheduledJob(
          id,
          text: 'edited',
          sendAt: now.add(const Duration(hours: 3)),
        ),
        isTrue,
      );
      expect(c.scheduledJobs.single.text, 'edited');
      expect(await c.cancelScheduledJob(id), isTrue);
      expect(c.scheduledJobs, isEmpty);
    });
    test('past time and cap rejected honestly', () async {
      final c = NetworkUiController(clock: () => now);
      expect(
        await c.scheduleMessage(room: 'r', text: 'x', sendAt: now),
        isFalse,
      );
      expect(c.error, contains('future'));
      for (var i = 0; i < maxPendingScheduled; i++) {
        c.scheduledJobs = [
          ...c.scheduledJobs,
          ScheduledJob(
            id: 'j$i',
            room: 'r',
            sendAt: now.add(const Duration(days: 1)),
            status: 'pending',
          ),
        ];
      }
      expect(
        await c.scheduleMessage(
          room: 'r',
          text: 'x',
          sendAt: now.add(const Duration(hours: 1)),
        ),
        isFalse,
      );
      expect(c.error, contains('Cancel one first'));
    });
  });

  group('offline intents', () {
    test('stale intent never fires late; clientId stable', () {
      final intent = ScheduledIntent(
        clientId: 'abc',
        room: 'r',
        text: 'hi',
        sendAtUtc: now.subtract(const Duration(minutes: 1)),
      );
      expect(intent.isStale(now), isTrue);
      expect(intent.clientId, 'abc');
      expect(
        scheduledStateLabel(ScheduledState.queuedOffline),
        contains('will not send while offline'),
      );
    });
  });

  group('reminders', () {
    test('due, missed, snooze, done states', () {
      final r = ReminderItem(
        id: '1',
        kind: ReminderKind.custom,
        atUtc: now.subtract(const Duration(minutes: 10)),
      );
      expect(r.stateAt(now), ReminderState.due);
      final old = ReminderItem(
        id: '2',
        kind: ReminderKind.message,
        atUtc: now.subtract(const Duration(hours: 5)),
        room: 'r',
      );
      expect(old.stateAt(now), ReminderState.missed);
      final snoozed = r.snooze(now, const Duration(minutes: 10));
      expect(snoozed.stateAt(now), ReminderState.snoozed);
      expect(snoozed.snoozeCount, 1);
      expect(r.copyWith(done: true).stateAt(now), ReminderState.done);
    });
    test('quiet hours suppress reminder via MA22 engine, content-free', () {
      final prefs = NotificationPrefs();
      final quiet = QuietHours(enabled: true);
      final r = ReminderItem(id: '1', kind: ReminderKind.custom, atUtc: now);
      final suppressed = decideReminder(
        reminder: r,
        prefs: prefs,
        permission: NotificationPermissionState.granted,
        quietHours: quiet,
        now: DateTime(2026, 12, 22, 23, 30),
      );
      expect(suppressed.show, isFalse);
      expect(suppressed.suppression, NotificationSuppression.quietHours);
      final shown = decideReminder(
        reminder: r,
        prefs: prefs,
        permission: NotificationPermissionState.granted,
        quietHours: quiet,
        now: DateTime(2026, 12, 22, 12, 0),
      );
      expect(shown.show, isTrue);
      expect(shown.text, 'Reminder from Adda');
    });
  });
}
