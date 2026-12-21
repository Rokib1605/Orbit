# MA06 Integration — Spaces, meetups, polls, reminders

Android side is complete against injectable interfaces with
labelled synthetic fakes. Nothing below is live until Muse 1
(backend) and the shell owner (native Android) land their parts.

## Existing backend ops reused (network_dart, read-only here)

- `availability_set` (status, ttlMinutes, quietStart, quietEnd)
  and `availability_friends` — Android mirrors these in
  `SpacesTransport.setAvailability`. Quiet minutes are minutes
  after local midnight; server must not widen presence beyond
  the opt-in/hidden rules from MA01/MA07.
- Poll ops exist in the B05 prototype surface; Android expects
  vote with poll id, option set, and a monotonic rev.

## Ops Muse 1 must add (meetup/RSVP)

- `space_list`, `space_create`, `space_leave`, `space_archive`,
  `space_transfer_owner` (owner leave currently archives
  locally rather than faking transfer).
- `meetup_create` (spaceId?, title, place, startsAtUtc,
  description, inviteeIds, capacity?), `meetup_list`,
  `meetup_rsvp` (going/maybe/cant; server enforces capacity
  and waitlist promotion), `meetup_confirm`,
  `meetup_reschedule` (bumps rev, flags going attendees
  needsReconfirm), `meetup_cancel` (reason), `meetup_history`.
- Conflict rule Android assumes: last-write-wins per RSVP/vote
  guarded by rev; stale-rev writes rejected with current rev so
  the offline queue can reconcile instead of silently winning.
- Anonymous polls: server must not return voter identities for
  anonymous polls; until then Android labels anonymity as
  backend-dependent and votes are visible in this build.
- Reminder dispatch (A08/CP05): durable server-side reminder
  claims with current plan/attendee validation, Dhaka time,
  30- and 10-minute windows, cancellation/reschedule handling,
  quiet-hours suppression, deduplication. OS delivery remains
  best effort; do not market guaranteed reminders.

## Native Android spec (shell owner; no android/ in snapshot)

- Channel `adda/reminders`: `permission` ->
  granted|denied|notRequired|unknown (SCHEDULE_EXACT_ALARM on
  Android 12+; request via Settings.ACTION_REQUEST_SCHEDULE_
  EXACT_ALARM with rationale), `schedule` (id, meetupId,
  fireAt ISO-8601 UTC, offset minutes) -> bool, `cancel` (id).
  Use AlarmManager.setExactAndAllowWhileIdle only when granted;
  fall back to inexact window + WorkManager otherwise, and
  report honestly which path was taken.
- BOOT_COMPLETED receiver re-registers from the persisted
  registry Android already maintains (`adda.ma06.reminders`);
  drop past reminders, never fire stale ones in a burst.
- Notification channel for meetup reminders, content-free by
  default (MA05 rule); tap routes to the meetup detail.
- Channel `adda/calendar`: `addEvent` (title, place, startsAt,
  description) -> bool via ACTION_INSERT intent; Android also
  generates .ics locally for share/export.
- Physical-device checks: exact-alarm denial flow, reboot
  rescheduling, Doze/battery-saver delay, timezone travel
  (Dhaka label vs device zone), quiet-hours suppression.

## Honesty boundaries kept in Android

- Synthetic Spaces data labelled; meetup sync not live.
- Best-effort reminder copy everywhere; no guaranteed delivery.
- Place is text only; no fake maps or location sharing.
- Hidden/expired availability never shown to friends.
