import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/draft_vault.dart';
import 'package:orbit/m04/connected.dart' as legacy show DraftVault;

void main() {
  group('MA11 DraftStore', () {
    test('bounded: evicts least recently written beyond cap', () {
      final store = DraftStore(maxEntries: 3);
      store.set('a', 'r1', 'one');
      store.set('a', 'r2', 'two');
      store.set('a', 'r3', 'three');
      store.set('a', 'r4', 'four');
      expect(store.length, 3);
      expect(store.get('a', 'r1'), isEmpty);
      expect(store.get('a', 'r4'), 'four');
    });

    test('rewriting a draft refreshes its eviction order', () {
      final store = DraftStore(maxEntries: 2);
      store.set('a', 'r1', 'one');
      store.set('a', 'r2', 'two');
      store.set('a', 'r1', 'one v2');
      store.set('a', 'r3', 'three');
      expect(store.get('a', 'r2'), isEmpty);
      expect(store.get('a', 'r1'), 'one v2');
    });

    test('empty text removes the draft', () {
      final store = DraftStore();
      store.set('a', 'r1', 'x');
      store.set('a', 'r1', '');
      expect(store.length, 0);
    });

    test('account ids containing separators cannot collide or leak', () {
      final store = DraftStore();
      store.set('a|b', 'r', 'first');
      store.set('a', 'b|r', 'second');
      expect(store.get('a|b', 'r'), 'first');
      expect(store.get('a', 'b|r'), 'second');
      store.clearAccount('a');
      expect(store.get('a', 'b|r'), isEmpty);
      expect(store.get('a|b', 'r'), 'first');
    });

    test('instances are isolated from each other', () {
      final one = DraftStore();
      final two = DraftStore();
      one.set('a', 'r', 'only in one');
      expect(two.get('a', 'r'), isEmpty);
    });

    test('legacy DraftVault facade keeps working via connected export', () {
      legacy.DraftVault.clearAll();
      legacy.DraftVault.set('acct', 'room', 'draft');
      expect(legacy.DraftVault.get('acct', 'room'), 'draft');
      legacy.DraftVault.clearAccount('acct');
      expect(legacy.DraftVault.get('acct', 'room'), isEmpty);
    });
  });
}
