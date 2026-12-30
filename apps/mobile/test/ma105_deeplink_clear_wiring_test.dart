// MA105 — deep-link clearPending wiring. Every existing
// account switch / logout / revoke / purge primitive now
// fires onClearPendingDeepLinks first (fail-closed: a
// throwing callback never blocks the purge), and
// PendingDeepLinkRegistry clears every registered gate even
// if one throws. No production router instance exists yet;
// registration remains the integrator's one line.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/auth_session.dart';
import 'package:orbit/core/network.dart' show InMemoryCredentialProvider;
import 'package:orbit/core/secure_storage.dart';
import 'package:orbit/m04/account.dart';
import 'package:orbit/m04/connected.dart';
import 'package:orbit/m04/notifications.dart';
import 'package:orbit/m04/storage.dart';
import 'package:orbit/store.dart';

class _ThrowingGate implements PendingDeepLinkGate {
  @override
  bool get hasPending => true;
  @override
  void clearPending() => throw StateError('boom');
}

DeviceSession _session(String id, {bool current = false}) => DeviceSession(
  id: id,
  deviceName: 'Synthetic',
  platform: 'Android',
  createdAt: DateTime.utc(2026, 12, 22),
  lastActiveAt: DateTime.utc(2026, 12, 22),
  current: current,
);

void main() {
  group('MA105 registry', () {
    test('clearAll clears every gate, throwing gate included', () {
      var signedIn = false;
      final routed = <AddaRoute>[];
      final router = LockSafeRouter(
        isSignedIn: () => signedIn,
        currentAccountId: () => 'acct-a',
        onRoute: routed.add,
      );
      addTearDown(router.dispose);
      expect(
        router.route(
          const AddaRoute(AddaRouteKind.chat, id: 'r1'),
          forAccountId: 'acct-a',
        ),
        isFalse,
      );
      expect(router.hasPending, isTrue);
      final registry = PendingDeepLinkRegistry()
        ..register(_ThrowingGate())
        ..register(router);
      expect(registry.hasPending, isTrue);
      registry.clearAll(); // must not throw
      expect(router.hasPending, isFalse);
      signedIn = true;
      router.onAuthChanged();
      expect(routed, isEmpty);
      registry.unregister(router);
    });
  });

  group('MA105 SessionController call sites', () {
    SessionController make(void Function() onClear) => SessionController(
      accountId: 'acct-a',
      seed: {
        'acct-a': [_session('s-current', current: true), _session('s-other')],
        'acct-b': [_session('s-b', current: true)],
      },
      onClearPendingDeepLinks: onClear,
    );

    test('switch/logout/revoke-current clear; other-session does not', () {
      var clears = 0;
      final c = make(() => clears++);
      addTearDown(c.dispose);
      c.switchAccount('acct-a'); // no-op while signed in
      expect(clears, 0);
      c.revokeSession('s-other');
      c.revokeOtherSessions();
      expect(clears, 0);
      c.switchAccount('acct-b');
      expect(clears, 1);
      c.logout();
      expect(clears, 2);
      // Re-sign-in as same account after logout clears again.
      c.switchAccount('acct-b');
      expect(clears, 3);
      c.handleRevoked();
      expect(clears, 4);
    });

    test('revoking current session clears; throwing callback safe', () {
      final c = make(() => throw StateError('boom'));
      addTearDown(c.dispose);
      c.revokeSession('s-current');
      expect(c.state, AccountSessionState.revoked);
      c.logout(); // still completes
      expect(c.state, AccountSessionState.signedOut);
    });
  });

  group('MA105 MultiRoom/Auth/Store/SecureCleanup call sites', () {
    test('multi-room switch/logout/revoke clear first', () async {
      var clears = 0;
      final c = MultiRoomController(
        rpc: (op, data) async => null,
        accountId: 'acct-a',
        onClearPendingDeepLinks: () => clears++,
      );
      addTearDown(c.dispose);
      await c.switchAccount('acct-a'); // no-op
      expect(clears, 0);
      await c.switchAccount('acct-b');
      expect(clears, 1);
      await c.logoutLocal();
      expect(clears, 2);
      await c.clearLocalData();
      expect(clears, 3);
      await c.handleRevoked();
      expect(clears, 4);
      await c.handleRevoked(); // repeat still clears
      expect(clears, 5);
    });

    test('auth logout/revoke/preview clear; throwing safe', () async {
      var clears = 0;
      final c = AuthSessionController(
        credentials: InMemoryCredentialProvider('tok'),
        onClearPendingDeepLinks: () => clears++,
      );
      addTearDown(c.dispose);
      await c.logout();
      expect(clears, 1);
      await c.handleRevoked();
      expect(clears, 2);
      c.markPreviewOnly();
      expect(clears, 3);

      final throwing = AuthSessionController(
        credentials: InMemoryCredentialProvider('tok'),
        onClearPendingDeepLinks: () => throw StateError('boom'),
      );
      addTearDown(throwing.dispose);
      await throwing.logout();
      expect(throwing.phase, AuthSessionPhase.signedOut);
    });

    test('orbit store purge clears; throwing safe', () async {
      var clears = 0;
      final s = OrbitStore(File('assets/pilot.json').readAsStringSync());
      addTearDown(s.dispose);
      s.onClearPendingDeepLinks = () => clears++;
      await s.purge();
      expect(clears, 1);
      expect(s.purged, isTrue);
      s.onClearPendingDeepLinks = () => throw StateError('boom');
      await s.purge();
      expect(s.purged, isTrue);
    });

    test('secure cleanup wipe clears even when a step fails', () async {
      var clears = 0;
      final cleanup = SecureCleanup(
        vault: FakeSecretVault(),
        localStore: AccountLocalStore(InMemoryStorageBackend()),
        clearDrafts: (_) async => throw StateError('drafts failed'),
        onClearPendingDeepLinks: () => clears++,
      );
      await expectLater(cleanup.wipeAccount('acct-a'), throwsStateError);
      expect(clears, 1);
      await expectLater(cleanup.wipeDevice(['acct-a']), throwsStateError);
      expect(clears, 2);
    });
  });
}
