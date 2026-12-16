// ORBIT Android QA — store-level reliability tests.
// Target: apps/mobile on codex/android-preview (PR #4), OrbitStore API.
// Run via qa/android/run_qa.sh, which copies these tests into a scratch
// copy of apps/mobile. Application source is never modified.
import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/store.dart';

void main() {
  final seed = File('assets/pilot.json').readAsStringSync();
  OrbitStore fresh({String? saved, Save? save}) {
    final s = OrbitStore(seed, saved: saved, save: save);
    addTearDown(s.dispose);
    return s;
  }

  group('individual and group messaging', () {
    test('direct send appends, trims, marks read, clears draft', () {
      final s = fresh();
      final id = s.direct('nila')!;
      s.type(id, '  hello  ');
      expect(s.send(id, '  hello  '), isTrue);
      final last = s.messages(id).last;
      expect(last.text, 'hello');
      expect(last.from, 'rokib');
      expect(s.draft(id), isEmpty);
      expect(s.unread(id), 0);
    });

    test('group send visible to other members', () {
      final s = fresh();
      expect(s.send('friday', 'see you there'), isTrue);
      s.switchTo('ayan');
      expect(s.messages('friday').last.text, 'see you there');
      expect(s.unread('friday'), greaterThan(0));
    });

    test('empty, whitespace and overlong messages are rejected', () {
      final s = fresh();
      expect(s.send('friday', ''), isFalse);
      expect(s.send('friday', '   \n\t '), isFalse);
      expect(s.send('friday', 'a' * 4001), isFalse);
      expect(s.send('friday', 'a' * 4000), isTrue);
    });

    test('unknown room send is rejected', () {
      final s = fresh();
      expect(s.send('no-such-room', 'hi'), isFalse);
      expect(s.room('no-such-room'), isNull);
      expect(s.messages('no-such-room'), isEmpty);
    });
  });

  group('friend requests, acceptance and blocking', () {
    test('request then accept creates a direct room for both sides', () {
      final s = fresh();
      expect(s.direct('ayan'), isNull);
      s.request('ayan');
      expect(s.sent('ayan'), isTrue);
      s.switchTo('ayan');
      expect(s.incoming('rokib'), isTrue);
      s.request('rokib'); // accept
      final id = s.direct('rokib');
      expect(id, isNotNull);
      expect(s.send(id!, 'hi Rokib'), isTrue);
      s.switchTo('rokib');
      expect(s.direct('ayan'), id);
      expect(s.messages(id).last.text, 'hi Rokib');
    });

    test('tapping request again withdraws it', () {
      final s = fresh();
      s.request('ayan');
      s.request('ayan');
      expect(s.sent('ayan'), isFalse);
      s.switchTo('ayan');
      expect(s.incoming('rokib'), isFalse);
    });

    test('request is a no-op for self, unknown and existing direct', () {
      final s = fresh();
      s.request('rokib');
      s.request('ghost');
      s.request('nila'); // direct already exists
      expect(s.sent('rokib'), isFalse);
      expect(s.sent('ghost'), isFalse);
      expect(s.sent('nila'), isFalse);
    });

    test('block hides direct chat both ways, groups stay usable', () {
      final s = fresh();
      final id = s.direct('nila')!;
      s.type(id, 'unsent draft');
      s.block('nila');
      expect(s.room(id), isNull);
      expect(s.send(id, 'hi'), isFalse);
      expect(s.draft(id), isEmpty, reason: 'own draft cleared on block');
      expect(s.send('friday', 'group still works'), isTrue);
      s.switchTo('nila');
      expect(s.room(id), isNull);
      expect(s.send(id, 'hi'), isFalse);
      expect(s.messages('friday').last.text, 'group still works');
    });

    test('unblock restores the direct chat with history', () {
      final s = fresh();
      final id = s.direct('nila')!;
      final before = s.messages(id).length;
      s.block('nila');
      s.block('nila'); // toggle = unblock
      expect(s.room(id), isNotNull);
      expect(s.messages(id).length, before);
      expect(s.send(id, 'back again'), isTrue);
    });

    test('blocked user cannot be re-requested', () {
      final s = fresh();
      s.request('ayan');
      s.switchTo('ayan');
      s.block('rokib');
      expect(s.incoming('rokib'), isFalse);
      s.switchTo('rokib');
      s.request('ayan');
      expect(s.sent('ayan'), isFalse);
    });
  });

  group('replies, editing and deletion', () {
    test('reply links to a message in the same room', () {
      final s = fresh();
      final target = s.messages('friday').last;
      expect(s.send('friday', 'replying', reply: target.id), isTrue);
      expect(s.messages('friday').last.reply, target.id);
    });

    test('reply to a message in another room is rejected', () {
      final s = fresh();
      final other = s.messages('campus').last;
      expect(s.send('friday', 'cross reply', reply: other.id), isFalse);
      expect(s.send('friday', 'ghost reply', reply: 'm9999'), isFalse);
    });

    test('edit own message only, marks edited, keeps time and reply', () {
      final s = fresh();
      final target = s.messages('friday').last;
      s.send('friday', 'frist', reply: target.id);
      final mine = s.messages('friday').last;
      expect(s.revise(mine.id, 'first'), isTrue);
      final edited = s.message(mine.id)!;
      expect(edited.text, 'first');
      expect(edited.edited, isTrue);
      expect(edited.time, mine.time);
      expect(edited.reply, target.id);
      expect(s.revise(target.id, 'hijack'), isFalse,
          reason: 'cannot edit someone else\'s message');
      expect(s.revise(mine.id, '   '), isFalse);
      expect(s.revise(mine.id, 'a' * 4001), isFalse);
    });

    test('delete own message only; saves and hearts are cleaned', () {
      final s = fresh();
      s.send('friday', 'delete me');
      final mine = s.messages('friday').last;
      s.bookmark(mine.id);
      s.react(mine.id);
      expect(s.saved(mine.id), isTrue);
      expect(s.hearts(mine.id), contains('rokib'));
      s.remove(mine.id);
      expect(s.message(mine.id), isNull);
      expect(s.saved(mine.id), isFalse);
      expect(s.hearts(mine.id), isEmpty);
      final theirs = s.messages('friday').last;
      s.remove(theirs.id);
      expect(s.message(theirs.id), isNotNull,
          reason: 'cannot delete someone else\'s message');
    });

    test('reply to a deleted message resolves to null (UI placeholder)',
        () {
      final s = fresh();
      s.send('friday', 'original');
      final original = s.messages('friday').last;
      s.switchTo('nila');
      s.send('friday', 'answer', reply: original.id);
      s.switchTo('rokib');
      s.remove(original.id);
      final answer = s.messages('friday').last;
      expect(s.message(answer.reply), isNull);
    });

    test('unread count stays correct after deletions', () {
      final s = fresh();
      s.mark('friday');
      s.switchTo('nila');
      s.send('friday', 'one');
      s.send('friday', 'two');
      s.switchTo('rokib');
      expect(s.unread('friday'), 2);
      s.switchTo('nila');
      final two = s.messages('friday').last;
      s.remove(two.id);
      s.switchTo('rokib');
      expect(s.unread('friday'), 1);
    });
  });

  group('reactions and saved messages', () {
    test('heart toggles per person and stacks across profiles', () {
      final s = fresh();
      final m = s.messages('friday').last;
      s.react(m.id);
      expect(s.hearts(m.id), ['rokib']);
      s.switchTo('farhan');
      s.react(m.id);
      expect(s.hearts(m.id).length, 2);
      s.react(m.id);
      expect(s.hearts(m.id), ['rokib']);
    });

    test('bookmarks are newest-first and toggle off', () {
      final s = fresh();
      final a = s.messages('friday').first;
      final b = s.messages('friday').last;
      s.bookmark(a.id);
      s.bookmark(b.id);
      expect(s.bookmarks.map((m) => m.id), [b.id, a.id]);
      s.bookmark(b.id);
      expect(s.bookmarks.map((m) => m.id), [a.id]);
    });

    test('saved message in a blocked direct chat is hidden', () {
      final s = fresh();
      final m = s.messages(s.direct('nila')!).last;
      s.bookmark(m.id);
      expect(s.bookmarks.length, 1);
      s.block('nila');
      expect(s.bookmarks, isEmpty);
    });
  });

  group('Bangla and English mixed typing', () {
    test('mixed Bangla/English/emoji round-trips through persistence', () {
      final s = fresh();
      const text = 'চলো! Friday-তে দেখা হবে, ইনশাআল্লাহ ✨ ঠিক আছে?';
      expect(s.send('friday', text), isTrue);
      final restored = fresh(saved: s.encode());
      expect(restored.messages('friday').last.text, text);
    });

    test('search matches Bangla text', () {
      final s = fresh();
      s.setSearch('চলো');
      expect(s.inbox.map((r) => r.id), contains('friday'));
    });
  });

  group('draft preservation after restarting', () {
    test('draft, messages, hearts and flags survive encode/decode', () {
      final s = fresh();
      final id = s.direct('farhan')!;
      s.type(id, 'draft after restart');
      s.send('friday', 'persisted');
      final m = s.messages('friday').last;
      s.react(m.id);
      s.bookmark(m.id);
      s.mute('campus');
      final restored = fresh(saved: s.encode());
      expect(restored.draft(id), 'draft after restart');
      expect(restored.messages('friday').last.text, 'persisted');
      expect(restored.hearts(m.id), contains('rokib'));
      expect(restored.saved(m.id), isTrue);
      expect(restored.muted('campus'), isTrue);
    });

    test('drafts are isolated per profile', () {
      final s = fresh();
      final id = s.direct('nila')!;
      s.type(id, 'rokib draft');
      s.switchTo('nila');
      expect(s.draft(id), isEmpty);
      s.type(id, 'nila draft');
      s.switchTo('rokib');
      expect(s.draft(id), 'rokib draft');
    });

    test('message ids do not collide after restart', () {
      final s = fresh();
      s.send('friday', 'first session');
      final restored = fresh(saved: s.encode());
      restored.send('friday', 'second session');
      final ids = restored.messages('friday').map((m) => m.id).toList();
      expect(ids.toSet().length, ids.length);
    });
  });

  group('group creation', () {
    test('creates a group with direct-contact friends', () {
      final s = fresh();
      final id = s.createGroup('  Tea club  ', {'nila', 'farhan'});
      expect(id, isNotNull);
      expect(s.room(id!)!.title, 'Tea club');
      expect(s.room(id)!.members, containsAll(['rokib', 'nila', 'farhan']));
      expect(s.send(id, 'first tea'), isTrue);
      s.switchTo('farhan');
      expect(s.messages(id).last.text, 'first tea');
    });

    test('rejects empty name, too few members, non-contacts, self', () {
      final s = fresh();
      expect(s.createGroup('   ', {'nila', 'farhan'}), isNull);
      expect(s.createGroup('Solo', {'nila'}), isNull);
      expect(s.createGroup('With Ayan', {'nila', 'ayan'}), isNull,
          reason: 'ayan has no direct chat with rokib yet');
      expect(s.createGroup('With self', {'rokib', 'nila'}), isNull);
      expect(s.createGroup('Ghosts', {'nila', 'ghost'}), isNull);
    });

    test('blocked friend cannot be added to a new group', () {
      final s = fresh();
      s.block('nila');
      expect(s.createGroup('Nope', {'nila', 'farhan'}), isNull);
    });
  });

  group('search and conversation filters', () {
    test('filters partition the inbox', () {
      final s = fresh();
      s.setFilter('Groups');
      expect(s.inbox.every((r) => r.group), isTrue);
      expect(s.inbox.length, 3);
      s.setFilter('Direct');
      expect(s.inbox.every((r) => !r.group), isTrue);
      expect(s.inbox.length, 3);
      s.setFilter('All');
      expect(s.inbox.length, 6);
    });

    test('unread filter and badges exclude own messages', () {
      final s = fresh();
      for (final r in s.inbox) {
        s.mark(r.id);
      }
      s.setFilter('Unread');
      expect(s.inbox, isEmpty);
      s.send('friday', 'my own message');
      expect(s.inbox, isEmpty, reason: 'own send must not look unread');
      s.switchTo('nila');
      s.send('friday', 'from nila');
      s.switchTo('rokib'); // profile switch resets filter by design
      s.setFilter('Unread');
      expect(s.inbox.map((r) => r.id), ['friday']);
      expect(s.unread('friday'), 1);
    });

    test('search matches titles and message text, case-insensitive', () {
      final s = fresh();
      s.setSearch('FRIDAY');
      expect(s.inbox.map((r) => r.id), contains('friday'));
      s.setSearch('popcorn');
      expect(s.inbox.map((r) => r.id), ['film']);
      s.setSearch('zzzz-no-match');
      expect(s.inbox, isEmpty);
    });

    test('search does not leak blocked direct chat content', () {
      final s = fresh();
      s.block('nila');
      s.setSearch('camera'); // only in the nila direct chat
      expect(s.inbox, isEmpty);
    });

    test('pinned chats sort first; mute flag toggles', () {
      final s = fresh();
      s.pin('campus');
      expect(s.inbox.first.id, 'campus');
      s.mute('campus');
      expect(s.muted('campus'), isTrue);
      s.mute('campus');
      expect(s.muted('campus'), isFalse);
    });
  });

  group('meetup RSVP', () {
    test('going list defaults and toggles per profile', () {
      final s = fresh();
      expect(s.going, containsAll(['nila', 'maya']));
      s.rsvp();
      expect(s.going, contains('rokib'));
      s.rsvp();
      expect(s.going, isNot(contains('rokib')));
      s.switchTo('ayan');
      s.rsvp();
      expect(s.going, contains('ayan'));
    });
  });

  group('multiple sample profiles', () {
    test('switching resets filter and search; unknown profile ignored', () {
      final s = fresh();
      s.setFilter('Groups');
      s.setSearch('tea');
      s.switchTo('maya');
      expect(s.me, 'maya');
      expect(s.filter, 'All');
      expect(s.search, isEmpty);
      s.switchTo('ghost');
      expect(s.me, 'maya');
    });

    test('each profile sees only its own rooms', () {
      final s = fresh();
      s.switchTo('ayan');
      final ids = s.inbox.map((r) => r.id).toSet();
      expect(ids, containsAll(['friday', 'film']));
      expect(ids, isNot(contains('campus')));
      expect(ids, isNot(contains('nila-rokib')));
    });

    test('session revoke is one-way and per profile', () {
      final s = fresh();
      expect(s.revoked, isFalse);
      s.revoke();
      expect(s.revoked, isTrue);
      s.revoke();
      expect(s.revoked, isTrue);
      s.switchTo('nila');
      expect(s.revoked, isFalse);
    });
  });

  group('offline behaviour and recovery (local storage)', () {
    test('corrupt saved data falls back to seed and flags failure', () {
      final s = fresh(saved: '{not json');
      expect(s.failed, isTrue);
      expect(s.inbox, isNotEmpty);
      expect(s.send('friday', 'still works'), isTrue);
    });

    test('save failure sets failed; next successful save recovers',
        () async {
      var fail = true;
      String? stored;
      final s = fresh(save: (v) async {
        if (fail) throw StateError('disk full');
        stored = v;
      });
      s.send('friday', 'while failing');
      await Future<void>.delayed(Duration.zero);
      expect(s.failed, isTrue);
      fail = false;
      s.send('friday', 'after recovery');
      await Future<void>.delayed(Duration.zero);
      expect(s.failed, isFalse);
      final restored = fresh(saved: stored);
      expect(restored.messages('friday').last.text, 'after recovery');
    });

    test('typing is debounced before it reaches storage', () async {
      var writes = 0;
      final s = fresh(save: (v) async => writes++);
      s.type('friday', 'd');
      s.type('friday', 'dr');
      s.type('friday', 'draft');
      expect(writes, 0, reason: 'no write inside the 220ms debounce');
      await Future<void>.delayed(const Duration(milliseconds: 300));
      expect(writes, 1);
    });

    test('reset restores the seed samples', () {
      final s = fresh();
      s.send('friday', 'extra');
      s.block('nila');
      s.reset();
      expect(s.messages('friday').last.text, contains('চলো'));
      expect(s.direct('nila'), isNotNull);
    });
  });

  group('duplicate message prevention', () {
    // QA-BUG-01: the store has no idempotency/client-id guard, so the
    // same logical send invoked twice creates two messages. The current
    // UI clears the field synchronously, which masks double-taps, but
    // any retry path (future network send, accessibility double-fire)
    // duplicates. Repro kept as a skipped test until fixed.
    test('same send invoked twice creates one message', () {
      final s = fresh();
      s.send('friday', 'hello once');
      s.send('friday', 'hello once');
      final copies =
          s.messages('friday').where((m) => m.text == 'hello once').length;
      expect(copies, 1);
    }, skip: 'QA-BUG-01 known defect, see BUG_REPORT.md');
  });

  group('unavailable or unauthorized conversations', () {
    test('non-member cannot read, send, react, save, edit or delete', () {
      final s = fresh();
      final id = s.direct('nila')!;
      final m = s.messages(id).last;
      s.switchTo('farhan'); // not a member of nila-rokib
      expect(s.room(id), isNull);
      expect(s.messages(id), isEmpty);
      expect(s.message(m.id), isNull);
      expect(s.send(id, 'intrude'), isFalse);
      s.react(m.id);
      s.bookmark(m.id);
      expect(s.revise(m.id, 'hijack'), isFalse);
      s.remove(m.id);
      s.switchTo('rokib');
      expect(s.message(m.id), isNotNull);
      expect(s.hearts(m.id), isEmpty);
      expect(s.saved(m.id), isFalse);
    });

    test('non-member group access is denied the same way', () {
      final s = fresh();
      s.switchTo('ayan'); // not in campus crew
      expect(s.room('campus'), isNull);
      expect(s.send('campus', 'let me in'), isFalse);
      expect(s.messages('campus'), isEmpty);
    });
  });

  group('corrupt persisted state robustness', () {
    Map<String, dynamic> mutated(void Function(Map<String, dynamic>) edit) {
      final s = fresh();
      final data = jsonDecode(s.encode()) as Map<String, dynamic>;
      edit(data);
      return data;
    }

    // QA-BUG-02: a direct room whose members are only [me] (or [me, me])
    // makes peer() throw StateError inside canSee(), crashing inbox
    // rendering instead of falling back. Repro kept skipped.
    test('direct room with only myself does not crash the inbox', () {
      final data = mutated((d) {
        (d['rooms'] as List).add({
          'id': 'solo',
          'name': '',
          'members': ['rokib'],
        });
      });
      final s = fresh(saved: jsonEncode(data));
      expect(() => s.inbox, returnsNormally);
    }, skip: 'QA-BUG-02 known defect, see BUG_REPORT.md');

    // QA-BUG-03: a negative persisted read count makes unread() throw
    // RangeError via Iterable.skip(-n). Repro kept skipped.
    test('negative read count does not crash unread()', () {
      final data = mutated((d) {
        (d['read'] as Map)['rokib:friday'] = -3;
      });
      final s = fresh(saved: jsonEncode(data));
      expect(() => s.unread('friday'), returnsNormally);
    }, skip: 'QA-BUG-03 known defect, see BUG_REPORT.md');

    test('message from unknown sender does not crash inbox', () {
      final data = mutated((d) {
        (d['messages'] as List).add({
          'id': 'mx',
          'room': 'friday',
          'from': 'ghost',
          'text': 'boo',
          'time': 0,
          'reply': null,
          'art': null,
          'edited': false,
        });
      });
      final s = fresh(saved: jsonEncode(data));
      expect(() => s.inbox, returnsNormally);
      expect(s.messages('friday').last.text, 'boo');
    });
  });
}
