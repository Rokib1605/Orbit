// MA113 — network_ui scheduled direct-assignment bounds.
// scheduledJobs/scheduledIntents cap, dedupe and shape-
// filter on every assignment (MA107 pattern) and are
// unmodifiable to readers, so .add cannot bypass the
// setter. Scheduled send stays experimental/local or
// offline-queued exactly as before; nothing here claims
// server scheduling or delivery.
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m04/scheduled.dart' show ScheduledIntent;
import 'package:orbit/network_ui.dart';

void main() {
  final when = DateTime.utc(2026, 12, 27, 12);

  ScheduledJob job(
    String id, {
    String room = 'r1',
    DateTime? sendAt,
    String status = 'pending',
    String? text,
  }) => ScheduledJob(
    id: id,
    room: room,
    sendAt: sendAt ?? when,
    status: status,
    text: text,
  );

  ScheduledIntent intent(
    String id, {
    String room = 'r1',
    String text = 'hello',
    DateTime? sendAtUtc,
    String? reply,
    int attempts = 0,
  }) => ScheduledIntent(
    clientId: id,
    room: room,
    text: text,
    sendAtUtc: sendAtUtc ?? when,
    reply: reply,
    attempts: attempts,
  );

  group('MA113 scheduledJobs assignment', () {
    test('valid jobs kept in order, including local preview', () {
      final c = NetworkUiController();
      addTearDown(c.dispose);
      c.scheduledJobs = [
        job('j2', status: 'pending (local preview)', text: 'hi\nthere'),
        job('j1'),
      ];
      expect(c.scheduledJobs.map((j) => j.id), ['j2', 'j1']);
    });

    test('duplicates deduped first-seen; malformed dropped', () {
      final c = NetworkUiController();
      addTearDown(c.dispose);
      c.scheduledJobs = [
        job('j1', text: 'first'),
        job('j1', text: 'dupe'),
        job(''),
        job(' bad'),
        job('j2', room: 'bad\u0007room'),
        job('j3', sendAt: DateTime.utc(1999)),
        job('j4', sendAt: DateTime.utc(2101)),
        job('j5', status: 'PENDING!!'),
        job('j6', status: 'pending (local preview) extra'),
        job('j7', text: '   '),
        job('j8', text: 'bad\u0007text'),
        job('j9', text: 'a' * 4001),
        job('ok'),
      ];
      expect(c.scheduledJobs.map((j) => j.id), ['j1', 'ok']);
      expect(c.scheduledJobs.first.text, 'first');
    });

    test('capped at maxScheduledJobsListed', () {
      final c = NetworkUiController();
      addTearDown(c.dispose);
      c.scheduledJobs = [
        for (var i = 0; i < maxScheduledJobsListed + 100; i++) job('j$i'),
      ];
      expect(c.scheduledJobs, hasLength(maxScheduledJobsListed));
      expect(c.scheduledJobs.last.id, 'j${maxScheduledJobsListed - 1}');
    });

    test('getter is unmodifiable; source list mutation does not leak', () {
      final c = NetworkUiController();
      addTearDown(c.dispose);
      final source = [job('j1')];
      c.scheduledJobs = source;
      source.add(job('injected'));
      expect(c.scheduledJobs.map((j) => j.id), ['j1']);
      expect(() => c.scheduledJobs.add(job('x')), throwsUnsupportedError);
      expect(() => c.scheduledJobs.clear(), throwsUnsupportedError);
    });
  });

  group('MA113 scheduledIntents assignment', () {
    test('valid intents kept; duplicates/malformed dropped', () {
      final c = NetworkUiController();
      addTearDown(c.dispose);
      c.scheduledIntents = [
        intent('c1', text: 'first'),
        intent('c1', text: 'dupe'),
        intent(''),
        intent('c2', room: 'bad\u0007room'),
        intent('c3', text: ''),
        intent('c4', text: 'a' * 4001),
        intent('c5', sendAtUtc: DateTime.utc(1999)),
        intent('c6', reply: ' bad'),
        intent('c7', attempts: -1),
        intent('ok', reply: 'm1', attempts: 3),
      ];
      expect(c.scheduledIntents.map((i) => i.clientId), ['c1', 'ok']);
      expect(c.scheduledIntents.first.text, 'first');
    });

    test('capped at maxScheduledIntentsListed', () {
      final c = NetworkUiController();
      addTearDown(c.dispose);
      c.scheduledIntents = [
        for (var i = 0; i < maxScheduledIntentsListed + 20; i++) intent('c$i'),
      ];
      expect(c.scheduledIntents, hasLength(maxScheduledIntentsListed));
    });

    test('getter is unmodifiable; source mutation does not leak', () {
      final c = NetworkUiController();
      addTearDown(c.dispose);
      final source = [intent('c1')];
      c.scheduledIntents = source;
      source.add(intent('injected'));
      expect(c.scheduledIntents.map((i) => i.clientId), ['c1']);
      expect(() => c.scheduledIntents.add(intent('x')), throwsUnsupportedError);
    });

    test('clearSessionState still empties both lists', () {
      final c = NetworkUiController();
      addTearDown(c.dispose);
      c.scheduledJobs = [job('j1', text: 'private')];
      c.scheduledIntents = [intent('c1')];
      c.clearSessionState();
      expect(c.scheduledJobs, isEmpty);
      expect(c.scheduledIntents, isEmpty);
    });
  });
}
