import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/production_p17.dart';
import 'package:orbit/m04/storage.dart';

void main() {
  test('P17 wrapped records only, roundtrip, purge scoped', () async {
    final blobs = InMemoryStorageBackend();
    final store = SecureRecordStore(
      blobs,
      'acct1',
      wrap: (a, pt) async => 'wrapped:${pt.length}',
      unwrap: (a, b) async => '{"v":1,"rec":{"body":"hi"}}',
    );
    expect(store.isKeystoreBacked, isFalse);
    await store.put('messages', 'm1', {'body': 'hi'});
    final raw = await blobs.read('sdb1.acct1.messages.m1');
    expect(raw, isNot(contains('hi')));
    expect((await store.get('messages', 'm1'))?['body'], 'hi');
    expect(store.isKeystoreBacked, isTrue);
    await blobs.write('sdb1.other.messages.m1', 'x');
    expect(await store.purgeAccount(), 1);
    expect(await blobs.read('sdb1.other.messages.m1'), 'x');
  });
  test('P17 wrap failure never stores plaintext', () async {
    final blobs = InMemoryStorageBackend();
    final store = SecureRecordStore(
      blobs,
      'acct1',
      wrap: (a, pt) async => throw const SecureDbUnavailable('wrap'),
      unwrap: (a, b) async => '',
    );
    await expectLater(
      store.put('messages', 'm1', {'body': 'secret'}),
      throwsA(isA<SecureDbUnavailable>()),
    );
    expect(await blobs.keys(), isEmpty);
  });
  test('P18 synthetic MLS never activates', () {
    const g = MlsBindingGate(
      reviewedLibrary: true,
      interopVectorsPass: true,
      keystoreCustodyProven: true,
      independentReview: true,
      synthetic: true,
    );
    expect(g.canActivate, isFalse);
    expect(const MlsBindingGate().blockers.length, 4);
  });
  test('P19 offline wait, gap refetch before send, dedupe order', () {
    expect(
      OfflineSyncPlanner.plan(
        outbox: const [],
        online: false,
        localRev: 0,
        serverRev: 9,
        seenSeqs: const [],
      ).single.kind,
      'wait',
    );
    final a = OfflineSyncPlanner.plan(
      outbox: const [
        (clientId: 'b', queuedAtMs: 2, sending: false),
        (clientId: 'a', queuedAtMs: 1, sending: false),
        (clientId: 'a', queuedAtMs: 1, sending: false),
      ],
      online: true,
      localRev: 3,
      serverRev: 3,
      seenSeqs: const [1, 3],
    );
    expect(a.map((x) => '${x.kind}:${x.clientId ?? x.fromSeq}'), [
      'refetch:2',
      'send:a',
      'send:b',
    ]);
  });
  test('P20 voice no consent denied, labels honest', () async {
    final v = VoiceNoteController();
    expect(await v.start(micConsented: false), isFalse);
    expect(v.state, VoiceState.denied);
    expect(v.label(), contains('denied'));
    expect(v.label(bn: true), isNotEmpty);
  });
}
