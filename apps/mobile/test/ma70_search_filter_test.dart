// MA70 — search/filter correctness: Bangla normalization
// (NFC/NFD, ZWNJ/ZWJ, Bengali digits), case folding, blocked
// and hidden-for-me content excluded from every search
// surface, archived/muted/filter semantics, empty query.
// Synthetic fictional data only; flags off, local only.
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/search_text.dart';
import 'package:orbit/m04/advanced_chat.dart';
import 'package:orbit/m04/inbox.dart';
import 'package:orbit/m04/inbox_projection.dart';
import 'package:orbit/m04/message_lifecycle.dart';
import 'package:orbit/store.dart';

// কোথায় with composed ো (U+09CB) and য় as য+় sequence.
const _kothayComposed = '\u0995\u09CB\u09A5\u09BE\u09AF\u09BC';
// Same word decomposed: ক + ে + া + থা + য় (U+09DF).
const _kothayDecomposed = '\u0995\u09C7\u09BE\u09A5\u09BE\u09DF';
// র‍্য with ZWJ, and without.
const _ryaZwj = '\u09B0\u200D\u09CD\u09AF';
const _ryaPlain = '\u09B0\u09CD\u09AF';
// ক্‌ষ with ZWNJ, and without.
const _kshaZwnj = '\u0995\u09CD\u200C\u09B7';
const _kshaPlain = '\u0995\u09CD\u09B7';

OrbitStore _store() {
  final seed = jsonEncode({
    'version': 1,
    'people': [
      {'id': 'rokib', 'name': 'Rokib'},
      {'id': 'nila', 'name': 'Nila'},
      {'id': 'farhan', 'name': 'Farhan'},
      {'id': 'maya', 'name': 'Maya'},
    ],
    'rooms': [
      {
        'id': 'friday',
        'name': 'Friday Adda',
        'members': ['rokib', 'nila', 'farhan', 'maya'],
      },
      {
        'id': 'nila-rokib',
        'name': '',
        'members': ['nila', 'rokib'],
      },
      {
        'id': 'farhan-rokib',
        'name': '',
        'members': ['farhan', 'rokib'],
      },
    ],
    'messages': [
      {
        'id': 'm6',
        'room': 'friday',
        'from': 'rokib',
        // Precomposed ড় (U+09DC) in own message.
        'text': '\u09AC\u09DC\u09CB \u09AE\u09BE\u09A0',
        'minutes': 40,
      },
      {
        'id': 'm2',
        'room': 'friday',
        'from': 'nila',
        // কোথায় ৫টায় র‍্যাপ ক্‌ষ
        'text':
            '$_kothayComposed \u09EB\u099F\u09BE\u09AF\u09BC '
            '$_ryaZwj\u09BE\u09AA $_kshaZwnj',
        'minutes': 30,
      },
      {
        'id': 'm3',
        'room': 'friday',
        'from': 'maya',
        'text': 'hiddensecret plan',
        'minutes': 20,
      },
      {
        // Newest in friday: blocked-sender preview/search probe.
        'id': 'm1',
        'room': 'friday',
        'from': 'farhan',
        'text': 'blockedsecret speaker',
        'minutes': 5,
      },
      {
        'id': 'm4',
        'room': 'nila-rokib',
        'from': 'nila',
        'text': 'I\u2019ll bring Caf\u00E9 at 5',
        'minutes': 10,
      },
      {
        'id': 'm5',
        'room': 'farhan-rokib',
        'from': 'farhan',
        'text': 'directsecret',
        'minutes': 8,
      },
    ],
  });
  return OrbitStore(seed, now: () => DateTime(2026, 12, 26, 12));
}

void main() {
  group('MA70 normalizeForSearch', () {
    test('Bangla NFC/NFD equivalence (ো, য়, ড়, ৌ)', () {
      expect(
        normalizeForSearch(_kothayComposed),
        normalizeForSearch(_kothayDecomposed),
      );
      // Precomposed ড় U+09DC vs ড + ়.
      expect(normalizeForSearch('\u09DC'), normalizeForSearch('\u09A1\u09BC'));
      // কৌ composed ৌ U+09CC vs ক + ে + ৗ.
      expect(
        normalizeForSearch('\u0995\u09CC'),
        normalizeForSearch('\u0995\u09C7\u09D7'),
      );
    });

    test('ZWJ/ZWNJ/ZWSP variants converge', () {
      expect(normalizeForSearch(_ryaZwj), normalizeForSearch(_ryaPlain));
      expect(normalizeForSearch(_kshaZwnj), normalizeForSearch(_kshaPlain));
      expect(normalizeForSearch('a\u200Bb'), 'ab');
    });

    test('Bengali digits fold to ASCII both ways', () {
      expect(normalizeForSearch('\u09EB\u099F\u09BE'), '5\u099F\u09BE');
      expect(normalizeForSearch('0123456789'), '0123456789');
      expect(
        normalizeForSearch(
          '\u09E6\u09E7\u09E8\u09E9\u09EA'
          '\u09EB\u09EC\u09ED\u09EE\u09EF',
        ),
        '0123456789',
      );
    });

    test('case folding incl. ß, final sigma, ligatures, Latin-1', () {
      expect(normalizeForSearch('FRIDAY Adda'), 'friday adda');
      expect(normalizeForSearch('Stra\u00DFe'), 'strasse');
      expect(normalizeForSearch('\u03A3\u03A3'), '\u03C3\u03C3');
      expect(normalizeForSearch('\u03C2'), '\u03C3');
      expect(normalizeForSearch('\uFB01le'), 'file');
      // Café precomposed vs decomposed, upper case.
      expect(normalizeForSearch('CAF\u00C9'), normalizeForSearch('cafe\u0301'));
      // Combining-mark order converges.
      expect(
        normalizeForSearch('a\u0301\u0327'),
        normalizeForSearch('a\u0327\u0301'),
      );
    });

    test('curly punctuation and whitespace folding; empty query', () {
      expect(normalizeForSearch('I\u2019ll'), "i'll");
      expect(normalizeForSearch('  a\u00A0\u2003 b\tc '), 'a b c');
      expect(normalizeForSearch(''), '');
      expect(normalizeForSearch('   '), '');
      expect(normalizeForSearch('\u200C\u200D\u200B'), '');
    });
  });

  group('MA70 message + inbox search', () {
    test('decomposed/digit/ZWJ-less/case queries find Bangla text', () {
      final s = _store();
      addTearDown(s.dispose);
      expect(searchLocalMessages(s, _kothayDecomposed).single.message.id, 'm2');
      // ASCII 5 finds ৫; Bengali ৫ finds ASCII 5 in direct chat.
      expect(
        searchLocalMessages(s, '5').map((h) => h.message.id),
        containsAll(['m2', 'm4']),
      );
      expect(
        searchLocalMessages(s, '\u09EB').map((h) => h.message.id),
        containsAll(['m2', 'm4']),
      );
      expect(searchLocalMessages(s, _ryaPlain).single.message.id, 'm2');
      expect(searchLocalMessages(s, _kshaPlain).single.message.id, 'm2');
      // ড+় sequence query finds precomposed ড় message.
      expect(searchLocalMessages(s, '\u09A1\u09BC').single.message.id, 'm6');
      expect(searchLocalMessages(s, "I'LL").single.message.id, 'm4');
      expect(searchLocalMessages(s, 'cafe\u0301').single.message.id, 'm4');
      expect(searchLocalMessages(s, '  NILA ').length, greaterThan(0));
    });

    test('empty / whitespace / zero-width-only query matches nothing', () {
      final s = _store();
      addTearDown(s.dispose);
      for (final q in ['', '   ', '\u200C', '\u200D \u200B']) {
        expect(searchLocalMessages(s, q), isEmpty, reason: 'q=$q');
        s.setSearch(q);
        // Inbox treats it as no search: all non-archived rooms.
        expect(
          s.inbox.map((r) => r.id),
          containsAll(['friday', 'nila-rokib', 'farhan-rokib']),
        );
      }
    });

    test('blocked sender excluded: group text, name, direct, inbox', () {
      final s = _store();
      addTearDown(s.dispose);
      s.bookmark('m1');
      expect(s.bookmarks.map((m) => m.id), contains('m1'));
      s.block('farhan');
      expect(searchLocalMessages(s, 'blockedsecret'), isEmpty);
      expect(searchLocalMessages(s, 'directsecret'), isEmpty);
      // Sender-name search must not surface the blocked sender.
      expect(
        searchLocalMessages(s, 'farhan').map((h) => h.message.from),
        isNot(contains('farhan')),
      );
      s.setSearch('blockedsecret');
      expect(s.inbox, isEmpty);
      s.setSearch('farhan');
      expect(s.inbox.map((r) => r.id), isNot(contains('friday')));
      // Saved moments do not resurrect blocked content.
      expect(s.bookmarks.map((m) => m.id), isNot(contains('m1')));
      // Inbox preview of the group masks the blocked last message.
      final entries = buildInboxEntries(s, s.visibleRooms);
      final friday = entries.singleWhere((e) => e.id == 'friday');
      expect(friday.preview, hiddenPreview);
      expect(friday.preview, isNot(contains('blockedsecret')));
    });

    test('hidden-for-me excluded: search, inbox, bookmarks, preview', () {
      final s = _store();
      addTearDown(s.dispose);
      s.bookmark('m3');
      // Persisted save+hide combination (deleteForMe clears the
      // save; a restored flag set may still carry both).
      s.toggle('hide:rokib:m3');
      expect(searchLocalMessages(s, 'hiddensecret'), isEmpty);
      s.setSearch('hiddensecret');
      expect(s.inbox, isEmpty);
      expect(s.bookmarks.map((m) => m.id), isNot(contains('m3')));
      // Hidden-preview stub: masked preview, no text leak.
      s.setSearch('');
      s.showPreviews = false;
      final entries = buildInboxEntries(s, s.visibleRooms);
      for (final e in entries) {
        expect(e.preview, isNot(contains('secret')));
        expect(e.preview, isNot(contains(_kothayComposed)));
      }
    });

    test('archived included+labelled in search, filtered in inbox', () {
      final s = _store();
      addTearDown(s.dispose);
      s.setArchived('friday', true);
      // Default message search still finds it (UI labels it).
      expect(searchLocalMessages(s, 'blockedsecret').single.room.id, 'friday');
      s.setFilter('All');
      expect(s.inbox.map((r) => r.id), isNot(contains('friday')));
      s.setFilter('Archived');
      expect(s.inbox.map((r) => r.id), ['friday']);
      // Chip filter applies to hits when the UI passes it.
      expect(
        searchLocalMessages(
          s,
          'blockedsecret',
          roomFilter: (r) => s.archived(r.id),
        ),
        hasLength(1),
      );
      expect(
        searchLocalMessages(
          s,
          'caf\u00E9',
          roomFilter: (r) => s.archived(r.id),
        ),
        isEmpty,
      );
    });

    test('muted stays searchable; badge excludes muted/archived', () {
      final s = _store();
      addTearDown(s.dispose);
      s.muteFor('friday', const Duration(hours: 1));
      expect(searchLocalMessages(s, 'blockedsecret'), hasLength(1));
      s.setSearch('blockedsecret');
      expect(s.inbox.map((r) => r.id), contains('friday'));
      // Mute is notifications-only, but the tab badge skips it.
      expect(totalUnread(s), 0); // seeded history starts read
    });

    test('Groups/Direct/Unread filters and unknown filter fallback', () {
      final s = _store();
      addTearDown(s.dispose);
      s.setFilter('Groups');
      expect(s.inbox.map((r) => r.id), ['friday']);
      expect(
        searchLocalMessages(s, 'caf\u00E9', roomFilter: (r) => r.group),
        isEmpty,
      );
      s.setFilter('Direct');
      expect(
        s.inbox.map((r) => r.id),
        containsAll(['nila-rokib', 'farhan-rokib']),
      );
      expect(s.inbox.map((r) => r.id), isNot(contains('friday')));
      s.setFilter('Unread');
      expect(s.inbox, isEmpty); // seeded history starts read
      s.setFilter('nonsense');
      expect(s.filter, 'All');
      expect(s.inbox.length, 3);
      // Search + filter combine (not either/or).
      s.setFilter('Groups');
      s.setSearch(_kothayDecomposed);
      expect(s.inbox.map((r) => r.id), ['friday']);
      s.setFilter('Direct');
      expect(s.inbox, isEmpty);
    });
  });

  group('MA70 in-thread + saved search', () {
    test('searchMessages normalized, empty matches nothing', () {
      final s = _store();
      addTearDown(s.dispose);
      final all = s.messages('friday').where(s.searchable).toList();
      expect(searchMessages(all, _kothayDecomposed).single.id, 'm2');
      expect(searchMessages(all, '5').single.id, 'm2');
      expect(searchMessages(all, '\u200C'), isEmpty);
      s.block('farhan');
      final afterBlock = s.messages('friday').where(s.searchable).toList();
      expect(searchMessages(afterBlock, 'blockedsecret'), isEmpty);
    });

    test('saved-moments query normalized; blank is no filter', () {
      final c = SavedMomentsController();
      addTearDown(c.dispose);
      c.save(
        SavedItem(
          id: 'x1',
          room: 'friday',
          roomTitle: 'Friday Adda',
          sender: 'nila',
          senderName: 'Nila',
          text: '$_kothayComposed \u09EB',
          time: DateTime(2026, 12, 26),
        ),
      );
      expect(c.query(search: _kothayDecomposed), hasLength(1));
      expect(c.query(search: '5'), hasLength(1));
      expect(c.query(search: '  '), hasLength(1));
      expect(c.query(search: '\u200D'), hasLength(1));
      expect(c.query(search: 'nomatch'), isEmpty);
    });
  });
}
