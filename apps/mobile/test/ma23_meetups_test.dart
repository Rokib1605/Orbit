import 'package:orbit/m04/attachments.dart'
    show NotificationPermissionState, NotificationPrefs;
import 'package:orbit/m04/meetups.dart';
import 'package:orbit/m04/spaces.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  final now = DateTime.utc(2026, 12, 22, 10);
  MeetupPlan meetup({int? capacity = 1, String organizer = 'me'}) => MeetupPlan(
    id: 'm1',
    title: 'Picnic',
    place: 'Gate 3, Chikli Lake',
    startsAtUtc: now.add(const Duration(days: 1)),
    organizerId: organizer,
    inviteeIds: ['a', 'b', 'c'],
    capacity: capacity,
  );

  test('exact place only for host + confirmed attendees', () {
    final m = meetup()..rsvps['a'] = RsvpState.going;
    final sharing = PlaceSharing(
      precision: LocationPrecision.exact,
      areaLabel: 'Chikli area',
    );
    expect(visiblePlace(m: m, sharing: sharing, viewerId: 'me'), m.place);
    expect(visiblePlace(m: m, sharing: sharing, viewerId: 'a'), m.place);
    expect(visiblePlace(m: m, sharing: sharing, viewerId: 'b'), 'Chikli area');
    expect(
      visiblePlace(m: m, sharing: sharing, viewerId: 'a', blockedByHost: {'a'}),
      isNull,
    );
    final hidden = PlaceSharing(precision: LocationPrecision.hidden);
    expect(visiblePlace(m: m, sharing: hidden, viewerId: 'me'), isNull);
  });

  test('private ics never leaks hidden/exact place to non-attendee', () {
    final m = meetup();
    final hidden = buildPrivateIcs(
      m,
      sharing: PlaceSharing(precision: LocationPrecision.hidden),
      viewerId: 'b',
      nowUtc: now,
    );
    expect(hidden, isNot(contains('LOCATION')));
    expect(hidden, isNot(contains('Gate 3')));
    final approx = buildPrivateIcs(
      m,
      sharing: PlaceSharing(
        precision: LocationPrecision.exact,
        areaLabel: 'Chikli area',
      ),
      viewerId: 'b',
      nowUtc: now,
    );
    expect(approx, contains('LOCATION:Chikli area'));
    expect(approx, isNot(contains('Gate 3')));
  });

  test('one-time share expires, capped ttl, no continuous API', () {
    var clock = now;
    final c = MeetupCommunityController(me: 'me', clock: () => clock);
    final m = meetup();
    c.shareLocationOnce(m, 'Near Chikli');
    expect(c.liveShares(m), hasLength(1));
    clock = now.add(const Duration(minutes: 31));
    expect(c.liveShares(m), isEmpty);
    expect(
      () => c.shareLocationOnce(m, 'x', ttl: const Duration(hours: 3)),
      throwsArgumentError,
    );
    expect(() => c.shareLocationOnce(m, '  '), throwsArgumentError);
  });

  test('waitlist FIFO promotion on cancel, capacity, removal', () {
    final c = MeetupCommunityController(me: 'me', clock: () => now);
    final m = meetup(capacity: 1);
    c.applyRsvp(m, 'a', RsvpState.going);
    c.applyRsvp(m, 'b', RsvpState.going);
    c.applyRsvp(m, 'c', RsvpState.going);
    expect(m.rsvps['b'], RsvpState.waitlist);
    expect(c.waitlist.queueFor(m.id), ['b', 'c']);
    final promoted = c.applyRsvp(m, 'a', RsvpState.cant);
    expect(promoted, ['b']);
    expect(m.rsvps['b'], RsvpState.going);
    expect(c.setCapacity(m, 2), ['c']);
    expect(() => c.setCapacity(m, 1), throwsArgumentError);
    c.removeAttendee(m, 'b');
    expect(m.rsvps.containsKey('b'), isFalse);
  });

  test('host controls are host-only; rsvp lock enforced', () {
    final guest = MeetupCommunityController(me: 'a', clock: () => now);
    final m = meetup();
    expect(() => guest.setCapacity(m, 5), throwsStateError);
    expect(() => guest.removeAttendee(m, 'b'), throwsStateError);
    expect(
      () => guest.setPlaceSharing(m, precision: LocationPrecision.hidden),
      throwsStateError,
    );
    final host = MeetupCommunityController(me: 'me', clock: () => now);
    host.setRsvpLocked(m, true);
    expect(() => host.applyRsvp(m, 'a', RsvpState.going), throwsStateError);
  });

  test('community join requests, moderators, public preview limits', () {
    final c = MeetupCommunityController(me: 'me', clock: () => now);
    final s = Space(
      id: 's1',
      name: 'Friday Adda',
      description: 'Hangouts',
      ownerId: 'me',
      memberIds: ['me', 'a'],
    );
    expect(() => c.publicPreview(s), throwsStateError);
    c.setVisibility(s, CommunityVisibility.publicPreview);
    final preview = c.publicPreview(s);
    expect(preview.keys, {'name', 'description', 'memberCount'});
    final r = c.requestJoin(s, 'b');
    expect(c.requestJoin(s, 'b'), same(r)); // dedupe pending
    c.decideJoin(s, r, approve: true);
    expect(s.memberIds, contains('b'));
    expect(() => c.decideJoin(s, r, approve: true), throwsStateError);
    // Moderator can remove, cannot remove owner.
    c.setModerator(s, 'a', true);
    final mod = MeetupCommunityController(me: 'a', clock: () => now)
      ..moderators.addAll(c.moderators);
    mod.removeMember(s, 'b');
    expect(s.memberIds, isNot(contains('b')));
    expect(() => mod.removeMember(s, 'me'), throwsArgumentError);
  });

  test('report/block synthetic, blocked cannot rsvp/join, hidden', () {
    final c = MeetupCommunityController(me: 'me', clock: () => now);
    final m = meetup(organizer: 'x');
    final r = c.report('x', ReportReason.unsafeMeetup, meetupId: m.id);
    expect(r.synthetic, isTrue);
    expect(() => c.report('me', ReportReason.spam), throwsArgumentError);
    c.block('x');
    expect(c.meetupVisibleToMe(m), isFalse);
    expect(() => c.applyRsvp(m, 'x', RsvpState.going), throwsStateError);
    final s = Space(id: 's', name: 'S', ownerId: 'x', memberIds: ['x']);
    expect(c.spaceVisibleToMe(s), isFalse);
    expect(() => c.requestJoin(s, 'x'), throwsStateError);
    c.unblock('x');
    expect(c.meetupVisibleToMe(m), isTrue);
  });

  test('reminder decision via MA22: quiet/mute/content-free', () {
    final c = MeetupCommunityController(me: 'me', clock: () => now);
    final m = meetup();
    final prefs = NotificationPrefs();
    final quiet = QuietHours(enabled: true, startMinute: 0, endMinute: 1439);
    final suppressed = c.reminderDecision(
      m,
      prefs: prefs,
      permission: NotificationPermissionState.granted,
      previewsAllowed: false,
      quietHours: quiet,
      now: DateTime(2026, 12, 22, 12),
    );
    expect(suppressed.show, isFalse);
    final shown = c.reminderDecision(
      m,
      prefs: prefs,
      permission: NotificationPermissionState.granted,
      previewsAllowed: false,
      now: DateTime(2026, 12, 22, 12),
    );
    expect(shown.show, isTrue);
    expect(shown.text, isNot(contains('Gate 3')));
    final muted = c.reminderDecision(
      m,
      prefs: prefs,
      permission: NotificationPermissionState.granted,
      previewsAllowed: true,
      muted: true,
    );
    expect(muted.show, isFalse);
  });

  testWidgets('safety panel: host precision + guest report/block', (
    tester,
  ) async {
    final host = MeetupCommunityController(me: 'me', clock: () => now);
    final m = meetup();
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: MeetupSafetyPanel(
            controller: host,
            meetup: m,
            nameOf: (id) => id,
          ),
        ),
      ),
    );
    expect(find.textContaining('never tracks continuous'), findsOneWidget);
    await tester.tap(find.text('Hidden'));
    await tester.pump();
    expect(find.text('Place hidden'), findsOneWidget);

    final guest = MeetupCommunityController(me: 'a', clock: () => now);
    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: MeetupSafetyPanel(
            controller: guest,
            meetup: m,
            nameOf: (id) => id,
          ),
        ),
      ),
    );
    expect(find.text('Report host'), findsOneWidget);
    await tester.tap(find.text('Block host'));
    await tester.pump();
    expect(guest.blockedIds, contains('me'));
    expect(find.text('Unblock host'), findsOneWidget);
  });
}
