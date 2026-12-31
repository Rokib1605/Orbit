import 'package:orbit/core/production_p29.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('P29 composer', () {
    test('canSend bounds and modes', () {
      expect(const ComposerDraft(text: '  ').canSend, isFalse);
      expect(const ComposerDraft(text: 'hi').canSend, isTrue);
      expect(const ComposerDraft(attachmentCount: 1).canSend, isTrue);
      expect(
        const ComposerDraft(text: 'hi', attachmentCount: 11).canSend,
        isFalse,
      );
      expect(
        const ComposerDraft(text: 'hi', replyToId: 'a', editingId: 'b').canSend,
        isFalse,
      );
      expect(ComposerDraft(text: 'x' * 4001).overLimit, isTrue);
      expect(ComposerDraft(text: 'x' * 4001).remainingRunes, -1);
    });
    test('mentions bounded, deduped, email excluded', () {
      const d = ComposerDraft(
        text: 'hi @Rahim and @rahim, mail a@b.com, cc @sara_2',
      );
      expect(d.mentions, ['rahim', 'sara_2']);
      final many = ComposerDraft(
        text: [for (var i = 0; i < 30; i++) '@user$i'].join(' '),
      );
      expect(many.mentions.length, ComposerDraft.maxMentions);
    });
  });

  group('P30 reactions', () {
    test('toggle, replace, counts derived', () {
      final ledger = ReactionLedger();
      expect(ledger.toggle('u1', '❤️'), isTrue);
      expect(ledger.toggle('u2', '❤️'), isTrue);
      expect(ledger.counts['❤️'], 2);
      expect(ledger.toggle('u1', '👍'), isTrue);
      expect(ledger.counts['❤️'], 1);
      expect(ledger.toggle('u1', '👍'), isTrue);
      expect(ledger.reactionOf('u1'), isNull);
      expect(ledger.total, 1);
    });
    test('unknown reaction and empty user rejected', () {
      final ledger = ReactionLedger();
      expect(ledger.toggle('u1', '💩'), isFalse);
      expect(ledger.toggle('', '❤️'), isFalse);
      expect(ledger.total, 0);
    });
  });

  group('P31 seen tracker', () {
    test('monotonic, seenBy excludes sender, unread', () {
      final seen = SeenTracker();
      expect(seen.record('a', 5), isTrue);
      expect(seen.record('a', 3), isFalse);
      expect(seen.record('a', 5), isFalse);
      expect(seen.record('b', 7), isTrue);
      expect(seen.seenBy(5, senderId: 'b'), ['a']);
      expect(seen.seenBy(6, senderId: 'x'), ['b']);
      expect(seen.unread('a', 7), 2);
      expect(seen.unread('a', 3), 0);
      expect(seen.unread('new', 4), 5);
      seen.forget('a');
      expect(seen.lastSeenSeq('a'), -1);
    });
  });

  group('P32 local search', () {
    test('AND tokens, newest first, dedupe, cap', () {
      const search = LocalMessageSearch(cap: 2);
      final messages = [
        (id: '1', body: 'Dhaka picnic tomorrow', seq: 1),
        (id: '2', body: 'picnic in Dhaka park', seq: 3),
        (id: '2', body: 'picnic Dhaka dup', seq: 9),
        (id: '3', body: 'picnic only', seq: 8),
        (id: '4', body: 'DHAKA PICNIC again', seq: 2),
      ];
      expect(search.search(messages, 'dhaka picnic'), ['2', '4']);
      expect(search.search(messages, '   '), isEmpty);
      expect(search.search(messages, 'missing'), isEmpty);
    });
    test('bangla digit folding matches', () {
      const search = LocalMessageSearch();
      final messages = [(id: '1', body: '৫টা বই', seq: 1)];
      expect(search.search(messages, '5টা'), ['1']);
    });
  });
}
