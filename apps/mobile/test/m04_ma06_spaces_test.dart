import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m03/components/design.dart' show orbitTheme;
import 'package:orbit/m04/spaces.dart';
import 'package:orbit/m04/storage.dart' show InMemoryStorageBackend;

final now = DateTime.utc(2026, 12, 22, 10);

SpacesController controller({
  FakeSpacesTransport? transport,
  FakeReminderScheduler? scheduler,
  InMemoryStorageBackend? backend,
}) => SpacesController(
  me: 'rokib',
  names: const {
    'rokib': 'Rokib',
    'nila': 'Nila',
    'maya': 'Maya',
    'arif': 'Arif',
  },
  transport: transport ?? FakeSpacesTransport(),
  scheduler: scheduler ?? FakeReminderScheduler(),
  backend: backend,
  clock: () => now,
);

MeetupPlan meetup(SpacesController c, {int? capacity}) => c.createMeetup(
  title: 'Lake picnic',
  place: 'Chikli Lake',
  startsAtUtc: now.add(const Duration(days: 2)),
  invitees: const ['nila', 'maya'],
  capacity: capacity,
);

void main() {
  setUpAll(() async {
    final flutterRoot = Platform.environment['FLUTTER_ROOT'];
    if (flutterRoot != null) {
      for (final (family, path) in [
        ('Roboto', 'bin/cache/artifacts/material_fonts/Roboto-Regular.ttf'),
        (
          'MaterialIcons',
          'bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf',
        ),
      ]) {
        final file = File('$flutterRoot/$path');
        if (file.existsSync()) {
          final loader = FontLoader(family)
            ..addFont(
              Future.value(ByteData.view(file.readAsBytesSync().buffer)),
            );
          await loader.load();
        }
      }
    }
  });

  group('meetup validation + spaces', () {
    test('rejects missing title/place and past time', () {
      final c = controller();
      expect(
        c.validateMeetup(
          title: ' ',
          place: 'X',
          startsAtUtc: now.add(const Duration(days: 1)),
        ),
        contains('title'),
      );
      expect(
        c.validateMeetup(
          title: 'T',
          place: '',
          startsAtUtc: now.add(const Duration(days: 1)),
        ),
        contains('place'),
      );
      expect(
        c.validateMeetup(title: 'T', place: 'X', startsAtUtc: now),
        contains('future'),
      );
      expect(
        () => c.createMeetup(title: 'T', place: 'X', startsAtUtc: now),
        throwsArgumentError,
      );
    });

    test('space roles, archive and leave-as-owner', () {
      final c = controller();
      final s = c.createSpace('Friday Adda', 'weekly', ['nila']);
      expect(s.roleOf('rokib'), SpaceRole.owner);
      expect(s.roleOf('nila'), SpaceRole.member);
      c.leaveSpace(s);
      expect(s.memberIds, isNot(contains('rokib')));
      expect(s.archived, isTrue); // no fake ownership transfer
      expect(c.activeSpaces, isEmpty);
    });

    test('agenda groups by Dhaka day, cancelled excluded', () async {
      final c = controller();
      final a = meetup(c);
      c.createMeetup(
        title: 'Tea',
        place: 'Stall',
        startsAtUtc: now.add(const Duration(days: 2, hours: 2)),
      );
      await c.cancelMeetup(a, 'rain');
      final agenda = c.agendaByDay();
      expect(agenda.values.expand((e) => e).map((m) => m.title), ['Tea']);
    });
  });

  group('polls', () {
    test('vote, change vote, results, close', () async {
      final c = controller();
      final p = c.createPoll(question: 'Where?', options: ['Lake', 'Roof']);
      await c.vote(p, 0);
      expect(p.votesFor(0), 1);
      await c.vote(p, 1); // change
      expect(p.votesFor(0), 0);
      expect(p.percentFor(1), 1);
      c.closePoll(p);
      await c.vote(p, 0);
      expect(p.votesFor(1), 1); // closed ignores votes
    });

    test('multi-choice toggles; option count validated', () async {
      final c = controller();
      expect(
        () => c.createPoll(question: 'Q', options: ['only']),
        throwsArgumentError,
      );
      expect(
        () => c.createPoll(
          question: 'Q',
          options: List.generate(7, (i) => 'o$i'),
        ),
        throwsArgumentError,
      );
      final p = c.createPoll(
        question: 'Snacks?',
        options: ['A', 'B', 'C'],
        multiChoice: true,
      );
      await c.vote(p, 0);
      await c.vote(p, 2);
      expect(p.votes['rokib'], {0, 2});
      await c.vote(p, 0);
      expect(p.votes['rokib'], {2});
    });

    test('poll converts to meetup from winner', () async {
      final c = controller();
      final p = c.createPoll(question: 'Where?', options: ['Lake', 'Roof']);
      p.votes['nila'] = {0};
      p.votes['maya'] = {0};
      await c.vote(p, 1);
      final m = c.convertPollToMeetup(
        p,
        startsAtUtc: now.add(const Duration(days: 3)),
      );
      expect(m.title, 'Lake');
      expect(m.description, contains('Where?'));
    });
  });

  group('rsvp / reschedule / cancel', () {
    test('rsvp change, capacity waitlist, counts', () async {
      final c = controller();
      final m = meetup(c, capacity: 1);
      m.rsvps['nila'] = RsvpState.going;
      await c.setRsvp(m, RsvpState.going);
      expect(m.rsvps['rokib'], RsvpState.waitlist);
      await c.setRsvp(m, RsvpState.maybe);
      expect(m.count(RsvpState.maybe), 1);
      expect(m.count(RsvpState.going), 1);
    });

    test('reschedule marks going attendees for re-confirm', () async {
      final c = controller();
      final m = meetup(c);
      m.rsvps['nila'] = RsvpState.going;
      await c.setRsvp(m, RsvpState.going);
      await c.reschedule(m, now.add(const Duration(days: 4)));
      expect(m.needsReconfirm, contains('nila'));
      expect(m.history.last, contains('Rescheduled'));
      c.confirmMeetup(m);
      expect(m.confirmed, isTrue);
    });

    test('cancel records reason, clears reminder', () async {
      final scheduler = FakeReminderScheduler();
      final c = controller(scheduler: scheduler);
      final m = meetup(c);
      await c.setRsvp(m, RsvpState.going);
      expect(scheduler.scheduled, isNotEmpty);
      await c.cancelMeetup(m, 'rain');
      expect(m.cancelled, isTrue);
      expect(m.cancelReason, 'rain');
      expect(scheduler.scheduled, isEmpty);
      expect(c.upcoming, isEmpty);
    });
  });

  group('availability + quiet hours', () {
    test('expiry and hidden never appear in summary', () async {
      final c = controller();
      c.availability['nila'] = Availability(
        'nila',
        AvailabilityStatus.available,
        expiresAtUtc: now.subtract(const Duration(minutes: 1)),
      );
      c.availability['maya'] = Availability('maya', AvailabilityStatus.hidden);
      // MA98: bounded expiry required — a no-expiry status
      // previously read Busy forever and is now hidden.
      c.availability['arif'] = Availability(
        'arif',
        AvailabilityStatus.busy,
        expiresAtUtc: now.add(const Duration(hours: 1)),
      );
      final summary = c.availabilitySummary();
      expect(summary.keys, [AvailabilityStatus.busy]);
      await c.setMyAvailability(AvailabilityStatus.quiet, ttlMinutes: 30);
      expect(
        c.availability['rokib']!.effectiveAt(now.add(const Duration(hours: 1))),
        AvailabilityStatus.hidden,
      );
    });

    test('quiet boundaries: start inclusive, end exclusive, overnight', () {
      final q = QuietHours(enabled: true); // 22:00-07:00 daily
      expect(q.isQuiet(DateTime(2026, 12, 22, 21, 59)), isFalse);
      expect(q.isQuiet(DateTime(2026, 12, 22, 22, 0)), isTrue);
      expect(q.isQuiet(DateTime(2026, 12, 23, 6, 59)), isTrue);
      expect(q.isQuiet(DateTime(2026, 12, 23, 7, 0)), isFalse);
      expect(q.isQuiet(DateTime(2026, 12, 23, 12, 0)), isFalse);
    });

    test('quiet days + meetup exception + same-day window', () {
      // 2026-12-22 is a Tuesday (weekday 2).
      final q = QuietHours(
        enabled: true,
        startMinute: 13 * 60,
        endMinute: 14 * 60,
        days: {2},
        meetupException: true,
      );
      expect(q.isQuiet(DateTime(2026, 12, 22, 13, 30)), isTrue);
      expect(
        q.isQuiet(DateTime(2026, 12, 22, 13, 30), isMeetupReminder: true),
        isFalse,
      );
      expect(q.isQuiet(DateTime(2026, 12, 23, 13, 30)), isFalse);
      // Overnight belonging to start day only.
      final night = QuietHours(enabled: true, days: {2});
      expect(night.isQuiet(DateTime(2026, 12, 22, 23)), isTrue);
      expect(night.isQuiet(DateTime(2026, 12, 23, 3)), isTrue);
      expect(night.isQuiet(DateTime(2026, 12, 23, 23)), isFalse);
      expect(night.isQuiet(DateTime(2026, 12, 24, 3)), isFalse);
    });
  });

  group('reminders + ics + offline', () {
    test('registry persists, restores after reboot, drops past', () async {
      final backend = InMemoryStorageBackend();
      final c = controller(backend: backend);
      final m = meetup(c);
      await c.setRsvp(m, RsvpState.going);
      expect(c.reminderRegistry, isNotEmpty);
      // Simulate reboot: new controller + scheduler, same backend.
      final scheduler2 = FakeReminderScheduler();
      final c2 = controller(backend: backend, scheduler: scheduler2);
      expect(await c2.restoreReminders(), 1);
      expect(scheduler2.scheduled.values.single.meetupId, m.id);
    });

    test('denied exact-alarm permission schedules nothing', () async {
      final scheduler = FakeReminderScheduler(state: AlarmPermission.denied);
      final c = controller(scheduler: scheduler);
      final m = meetup(c);
      await c.setRsvp(m, RsvpState.going);
      expect(scheduler.scheduled, isEmpty);
      expect(c.reminderRegistry, isEmpty);
      expect(await scheduler.permission(), AlarmPermission.denied);
    });

    test('ics generation escapes and marks cancelled', () async {
      final c = controller();
      final m = c.createMeetup(
        title: 'Picnic, lake; fun',
        place: 'Gate, north',
        startsAtUtc: DateTime.utc(2026, 12, 25, 11),
        description: 'Line1\nLine2',
      );
      final ics = buildIcs(m, nowUtc: now);
      expect(ics, contains('BEGIN:VCALENDAR'));
      expect(ics, contains('DTSTART:20261225T110000Z'));
      expect(ics, contains(r'SUMMARY:Picnic\, lake\; fun'));
      expect(ics, contains(r'DESCRIPTION:Line1\nLine2'));
      expect(ics, contains('STATUS:CONFIRMED'));
      await c.cancelMeetup(m, 'rain');
      expect(buildIcs(m, nowUtc: now), contains('STATUS:CANCELLED'));
    });

    test('offline rsvp/vote queue then flush', () async {
      final transport = FakeSpacesTransport()..online = false;
      final c = controller(transport: transport);
      final m = meetup(c);
      final p = c.createPoll(question: 'Q?', options: ['A', 'B']);
      await c.setRsvp(m, RsvpState.going);
      await c.vote(p, 1);
      expect(c.offlineQueue.length, 2);
      expect(await c.flushOfflineQueue(), 0); // still offline
      transport.online = true;
      expect(await c.flushOfflineQueue(), 2);
      expect(c.offlineQueue, isEmpty);
      expect(transport.sent.length, 2);
    });

    test('dhaka label converts UTC+6', () {
      expect(dhakaLabel(DateTime.utc(2026, 12, 22, 11)), contains('5:00 PM'));
      expect(dhakaLabel(DateTime.utc(2026, 12, 22, 11)), contains('Dhaka'));
    });
  });

  group('widgets', () {
    for (final brightness in [Brightness.dark, Brightness.light]) {
      testWidgets('spaces home + meetup rsvp 360dp $brightness', (
        tester,
      ) async {
        tester.view.physicalSize = const Size(360, 720);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        final c = controller()..seedDemo();
        await tester.pumpWidget(
          MaterialApp(
            theme: orbitTheme(brightness),
            home: Scaffold(
              appBar: AppBar(title: const Text('Spaces')),
              body: ListView(
                padding: const EdgeInsets.all(16),
                children: [SpacesHome(controller: c)],
              ),
            ),
          ),
        );
        await tester.pump();
        expect(find.textContaining('Synthetic Spaces data'), findsOneWidget);
        expect(find.text('Agenda'), findsOneWidget);
        expect(find.text('Chikli Lake picnic'), findsOneWidget);
        await tester.tap(find.text('Chikli Lake picnic'));
        await tester.pumpAndSettle();
        expect(find.text('Your RSVP'), findsOneWidget);
        await tester.tap(find.widgetWithText(ChoiceChip, 'Going'));
        await tester.pumpAndSettle();
        expect(c.meetups.single.rsvps['rokib'], RsvpState.going);
        await tester.scrollUntilVisible(
          find.textContaining('Best-effort'),
          200,
          scrollable: find.byType(Scrollable).last,
        );
        expect(find.textContaining('Best-effort'), findsWidgets);
      });
    }

    testWidgets('poll vote + quiet hours screen', (tester) async {
      tester.view.physicalSize = const Size(360, 720);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final c = controller()..seedDemo();
      await tester.pumpWidget(
        MaterialApp(
          theme: orbitTheme(Brightness.dark),
          home: Scaffold(
            body: ListView(
              padding: const EdgeInsets.all(16),
              children: [PollCard(controller: c, poll: c.polls.single)],
            ),
          ),
        ),
      );
      await tester.tap(find.text('Rooftop'));
      await tester.pumpAndSettle();
      expect(c.polls.single.votes['rokib'], {1});
      await tester.pumpWidget(
        MaterialApp(
          theme: orbitTheme(Brightness.dark),
          home: QuietHoursScreen(controller: c),
        ),
      );
      await tester.pump();
      expect(find.text('Quiet hours'), findsWidgets);
      // MA73: honest copy + >=48dp chips lengthen the screen;
      // scroll to the reminder honesty lines.
      await tester.scrollUntilVisible(
        find.textContaining('not guaranteed'),
        120,
      );
      await tester.pump();
      expect(find.textContaining('not guaranteed'), findsOneWidget);
      expect(find.text('Exact alarm permission'), findsOneWidget);
    });
  });

  for (final name in ['spaces', 'meetup', 'quiet']) {
    testWidgets(
      'screenshot ma06 $name',
      (tester) async {
        tester.view.physicalSize = const Size(360, 720);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        final c = controller()..seedDemo();
        c.quietHours.enabled = true;
        await tester.pumpWidget(
          MaterialApp(
            theme: orbitTheme(Brightness.dark),
            home: switch (name) {
              'meetup' => MeetupDetailScreen(
                controller: c,
                meetup: c.meetups.single,
              ),
              'quiet' => QuietHoursScreen(controller: c),
              _ => Scaffold(
                appBar: AppBar(title: const Text('Spaces')),
                body: ListView(
                  padding: const EdgeInsets.all(16),
                  children: [SpacesHome(controller: c)],
                ),
              ),
            },
          ),
        );
        await tester.pump();
        await expectLater(
          find.byType(MaterialApp),
          matchesGoldenFile('goldens/m04_ma06_$name.png'),
        );
      },
      skip: !File('test/goldens/m04_ma06_spaces.png').existsSync(),
    );
  }
}
