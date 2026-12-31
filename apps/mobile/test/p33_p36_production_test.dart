import 'package:orbit/core/production_p33.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  final now = DateTime.utc(2026, 12, 29);

  group('P33 friend request machine', () {
    test('legal transitions only', () {
      final m = FriendRequestMachine();
      expect(m.accept(now), isFalse);
      expect(m.send(now), isTrue);
      expect(m.send(now), isFalse);
      expect(m.canMessage, isFalse);
      expect(m.accept(now), isTrue);
      expect(m.canMessage, isTrue);
      expect(m.decline(now), isFalse);
    });
    test('decline allows resend, block stops messaging', () {
      final m = FriendRequestMachine();
      m.send(now);
      expect(m.decline(now), isTrue);
      expect(m.send(now), isTrue);
      m.accept(now);
      expect(m.block(), isTrue);
      expect(m.canMessage, isFalse);
      expect(m.send(now), isFalse);
      expect(m.unblock(), isTrue);
      expect(m.send(now), isTrue);
    });
    test('pending expires', () {
      final m = FriendRequestMachine();
      m.send(now);
      final later = now.add(const Duration(days: 31));
      expect(m.stateAt(later), FriendRequestState.none);
      expect(m.accept(later), isFalse);
      expect(m.send(later), isTrue);
    });
  });

  group('P34 block/mute', () {
    test('block stronger than mute, self rejected', () {
      final lists = BlockMuteLists(selfId: 'me');
      expect(lists.block('me'), isFalse);
      expect(lists.mute('peer'), isTrue);
      expect(lists.shouldAlert('peer'), isFalse);
      expect(lists.canContact('peer'), isTrue);
      expect(lists.block('peer'), isTrue);
      expect(lists.isMuted('peer'), isFalse);
      expect(lists.canContact('peer'), isFalse);
      expect(lists.mute('peer'), isFalse);
      expect(lists.unblock('peer'), isTrue);
      expect(lists.canContact('peer'), isTrue);
    });
  });

  group('P35 report draft', () {
    test('validity and evidence cleaning', () {
      expect(const ReportDraft(category: ReportCategory.spam).isValid, isFalse);
      expect(
        const ReportDraft(category: ReportCategory.spam, details: 'x').isValid,
        isTrue,
      );
      final d = ReportDraft(
        category: ReportCategory.unsafe,
        evidenceIds: ['a', 'a', '', 'b'],
      );
      expect(d.cleanEvidence, ['a', 'b']);
      expect(d.isValid, isTrue);
      expect(d.label(), contains('not sent'));
      expect(
        ReportDraft(
          category: ReportCategory.other,
          details: 'x' * 1001,
        ).isValid,
        isFalse,
      );
    });
  });

  group('P36 scheduled planner', () {
    test('lead bounds, reschedule later only, due listing', () {
      final planner = ScheduledSendPlanner();
      expect(
        planner.plan('r', 'p1', now.add(const Duration(seconds: 30)), now),
        isFalse,
      );
      expect(
        planner.plan('r', 'p1', now.add(const Duration(days: 31)), now),
        isFalse,
      );
      final at = now.add(const Duration(hours: 2));
      expect(planner.plan('r', 'p1', at, now), isTrue);
      expect(planner.plan('r', 'p1', at, now), isFalse);
      expect(
        planner.plan('r', 'p1', at.add(const Duration(hours: 1)), now),
        isTrue,
      );
      expect(planner.due('r', at), isEmpty);
      expect(planner.due('r', at.add(const Duration(hours: 1))), ['p1']);
      expect(planner.cancel('r', 'p1'), isTrue);
      expect(planner.countFor('r'), 0);
    });
    test('per-room cap', () {
      final planner = ScheduledSendPlanner(perRoomCap: 1);
      final at = now.add(const Duration(hours: 1));
      expect(planner.plan('r', 'a', at, now), isTrue);
      expect(planner.plan('r', 'b', at, now), isFalse);
      expect(planner.plan('other', 'b', at, now), isTrue);
    });
  });
}
