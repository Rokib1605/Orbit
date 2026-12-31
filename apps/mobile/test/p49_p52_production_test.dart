import 'package:orbit/core/production_p49.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  final t0 = DateTime.utc(2026, 12, 29, 12);

  test('P49 notifications coalesce per room', () {
    final c = NotificationCoalescer();
    expect(c.note('r1', t0), 1);
    expect(c.note('r1', t0.add(const Duration(seconds: 30))), 2);
    expect(c.note('r2', t0), 1);
    expect(c.note('r1', t0.add(const Duration(minutes: 5))), 1);
    expect(c.note('', t0), isNull);
  });

  test('P50 background sync budget caps runs and gap', () {
    final b = BackgroundSyncBudget();
    expect(b.mayRun(t0, charging: false, unmetered: false), isTrue);
    b.record(t0);
    expect(
      b.mayRun(
        t0.add(const Duration(minutes: 5)),
        charging: false,
        unmetered: false,
      ),
      isFalse,
    );
    expect(
      b.mayRun(
        t0.add(const Duration(minutes: 5)),
        charging: true,
        unmetered: true,
      ),
      isTrue,
    );
    for (var i = 0; i < 10; i++) {
      b.record(t0.add(Duration(minutes: 11 + i)));
    }
    expect(
      b.mayRun(
        t0.add(const Duration(minutes: 30)),
        charging: true,
        unmetered: true,
      ),
      isFalse,
    );
  });

  test('P51 cleanup evicts oldest, never pinned', () {
    final entries = [
      CacheEntry(id: 'old', bytes: 100, lastUsedAt: t0),
      CacheEntry(
        id: 'new',
        bytes: 100,
        lastUsedAt: t0.add(const Duration(days: 1)),
      ),
      CacheEntry(id: 'pin', bytes: 100, lastUsedAt: t0, pinned: true),
    ];
    final plan = StorageCleanupPlanner.plan(entries: entries, budgetBytes: 200);
    expect(plan.evict, ['old']);
    expect(plan.stillOverBudget, isFalse);
    final tight = StorageCleanupPlanner.plan(entries: entries, budgetBytes: 50);
    expect(tight.evict, containsAll(['old', 'new']));
    expect(tight.evict, isNot(contains('pin')));
    expect(tight.stillOverBudget, isTrue);
  });

  test('P52 announcements dedupe, assertive jumps and rate-limits', () {
    final q = AnnouncementQueue();
    expect(q.enqueue('one', AnnouncePriority.polite, t0), isTrue);
    expect(q.enqueue('one', AnnouncePriority.polite, t0), isFalse);
    expect(q.enqueue('urgent', AnnouncePriority.assertive, t0), isTrue);
    expect(
      q.enqueue(
        'urgent2',
        AnnouncePriority.assertive,
        t0.add(const Duration(seconds: 1)),
      ),
      isFalse,
    );
    expect(q.next(), 'urgent');
    expect(q.next(), 'one');
    expect(q.next(), isNull);
  });
}
