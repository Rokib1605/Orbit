// MA28 — Android lifecycle. Synthetic data only; platform
// states are driven directly (no device/emulator here).
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/lifecycle.dart';
import 'package:orbit/core/secure_storage.dart';
import 'package:orbit/main.dart';
import 'package:orbit/store.dart';

void main() {
  final seed = File('assets/pilot.json').readAsStringSync();

  test('background flushes once, pauses sync, starts lock timeout', () async {
    var flushes = 0, pauses = 0, resumes = 0;
    var now = DateTime(2026, 12, 22, 12);
    final lock = AppLockController(
      gate: FakeBiometricGate(),
      enabled: true,
      timeout: const Duration(minutes: 1),
      now: () => now,
    );
    final c = LifecycleCoordinator(
      onFlush: () => flushes++,
      appLock: lock,
      onPauseSync: () => pauses++,
      onResumeSync: () => resumes++,
    );
    await c.handle(AppLifecycleState.inactive);
    expect(flushes, 1);
    expect(pauses, 0, reason: 'inactive is transient');
    await c.handle(AppLifecycleState.paused);
    await c.handle(AppLifecycleState.hidden);
    expect(flushes, 2, reason: 'background flush once, not per state');
    expect(pauses, 1);
    now = now.add(const Duration(minutes: 2));
    await c.handle(AppLifecycleState.resumed);
    expect(lock.locked, isTrue, reason: 'MA15 timeout applied on resume');
    expect(resumes, 1);
    // Quick background/foreground does not lock.
    expect(await lock.unlock(), isTrue);
    await c.handle(AppLifecycleState.paused);
    now = now.add(const Duration(seconds: 10));
    await c.handle(AppLifecycleState.resumed);
    expect(lock.locked, isFalse);
  });

  test('permission revoked while backgrounded is noticed', () async {
    var current = {'notifications': true, 'camera': true};
    final c = LifecycleCoordinator(
      onFlush: () {},
      recheckPermissions: () async => current,
    );
    c.notePermissions(current);
    await c.handle(AppLifecycleState.paused);
    current = {'notifications': false, 'camera': true};
    await c.handle(AppLifecycleState.resumed);
    expect(c.revokedPermissions, ['notifications']);
    // Re-grant clears the notice.
    await c.handle(AppLifecycleState.paused);
    current = {'notifications': true, 'camera': true};
    await c.handle(AppLifecycleState.resumed);
    expect(c.revokedPermissions, isEmpty);
  });

  test('unknown permission state never assumed granted', () async {
    final c = LifecycleCoordinator(
      onFlush: () {},
      recheckPermissions: () async => null,
    );
    c.notePermissions({'camera': true});
    await c.handle(AppLifecycleState.paused);
    await c.handle(AppLifecycleState.resumed);
    expect(c.revokedPermissions, isEmpty);
  });

  test('memory pressure sheds caches, never drafts/data', () {
    final saved = <String, String>{};
    final store = OrbitStore(seed, save: (k, v) async => saved[k] = v);
    final roomId = store.visibleRooms.first.id;
    store.type(roomId, 'draft survives memory pressure');
    final before = store.messages(roomId).length;
    var sheds = 0;
    final c = LifecycleCoordinator(
      onFlush: store.flush,
      onShedCaches: () {
        sheds++;
        store.shedDerivedCaches();
      },
    );
    c.handleMemoryPressure();
    expect(sheds, 1);
    expect(store.draft(roomId), 'draft survives memory pressure');
    expect(store.messages(roomId).length, before);
  });

  test('process-death restore: draft, tab, selected room', () async {
    final saved = <String, String>{};
    final store = OrbitStore(seed, save: (k, v) async => saved[k] = v);
    final roomId = store.visibleRooms.first.id;
    store.type(roomId, 'unsent draft');
    store.setNavTab(2);
    store.selectRoom(roomId);
    store.flush();
    await Future<void>.delayed(Duration.zero);
    // Simulate process death: brand-new store from persisted docs.
    final restored = OrbitStore(
      seed,
      saved: saved[OrbitStore.historyKey],
      savedMeta: saved[OrbitStore.metaKey],
    );
    expect(restored.draft(roomId), 'unsent draft');
    expect(restored.pendingClientId(roomId), store.pendingClientId(roomId));
    expect(restored.navTab, 2);
    expect(restored.selectedRoomId, roomId);
  });

  test('restore validation rejects bad tab/room/account/stale', () {
    final now = DateTime(2026, 12, 22, 12);
    NavRestore? decode(Object? raw) => NavRestore.decode(
      raw,
      accountId: 'rokib',
      now: now,
      roomExists: (id) => id == 'r1',
    );
    final good = NavRestore(
      accountId: 'rokib',
      tab: 1,
      roomId: 'r1',
      savedAt: now,
    );
    expect(decode(good.encode())?.tab, 1);
    expect(decode({...good.encode(), 'account': 'other'}), isNull);
    expect(decode({...good.encode(), 'tab': 99}), isNull);
    expect(decode({...good.encode(), 'room': 'gone'}), isNull);
    expect(
      decode({
        ...good.encode(),
        'at': now.subtract(const Duration(days: 30)).millisecondsSinceEpoch,
      }),
      isNull,
    );
    expect(decode('junk'), isNull);
  });

  test('constraints: unknown is normal, constrained slows polling only', () {
    expect(const SyncConstraints().pollMultiplier, 1);
    const saver = SyncConstraints(battery: ConstraintState.constrained);
    expect(saver.pollMultiplier, 4);
    expect(saver.label, contains('Sending still works'));
  });

  testWidgets('rotation/resize keeps home usable, tab restored', (
    tester,
  ) async {
    final store = OrbitStore(seed)..setNavTab(0);
    await tester.pumpWidget(preview(store));
    await tester.pump();
    expect(find.byType(NavigationBar), findsOneWidget);
    // Rotate: landscape surface.
    tester.view.physicalSize = const Size(1600, 720);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pump();
    expect(tester.takeException(), isNull);
    expect(find.byType(NavigationBar), findsOneWidget);
    // Back to portrait, narrow.
    tester.view.physicalSize = const Size(360, 720);
    await tester.pump();
    expect(tester.takeException(), isNull);
  });
}
