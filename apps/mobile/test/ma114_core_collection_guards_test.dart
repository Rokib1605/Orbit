// MA114 — public mutable collection injection guards in
// lib/core. Returned collections are unmodifiable views;
// assignable controller state copies on assignment, so a
// retained reference cannot inject/remove entries behind
// the owner. Const value types keep const constructors
// (callers pass const collections); the view still blocks
// mutation through the object. No gated capability
// (IdP/MLS/Keystore/...) is claimed or exercised.
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/auth_session.dart';
import 'package:orbit/core/diagnostics.dart';
import 'package:orbit/core/feature_flags.dart';
import 'package:orbit/core/idp_prep.dart';
import 'package:orbit/core/lifecycle.dart';
import 'package:orbit/core/mls.dart';

void main() {
  group('MA114 auth session controller copies on assignment', () {
    BackendSession session(String id) => BackendSession(
      id: id,
      deviceId: 'd1',
      createdAt: DateTime.utc(2026, 12, 26),
      accessUntil: DateTime.utc(2026, 12, 26, 1),
      expiresAt: DateTime.utc(2026, 12, 27),
      current: true,
    );

    test('sessions/devices unmodifiable, source mutation isolated', () {
      final c = AuthSessionController();
      addTearDown(c.dispose);
      final source = [session('s1')];
      c.sessions = source;
      source.add(session('injected'));
      expect(c.sessions.map((s) => s.id), ['s1']);
      expect(() => c.sessions.add(session('x')), throwsUnsupportedError);
      expect(() => c.sessions.clear(), throwsUnsupportedError);

      final devices = [const BackendDevice(id: 'd1')];
      c.devices = devices;
      devices.add(const BackendDevice(id: 'injected'));
      expect(c.devices.map((d) => d.id), ['d1']);
      expect(
        () => c.devices.add(const BackendDevice(id: 'x')),
        throwsUnsupportedError,
      );
    });
  });

  group('MA114 const value types expose unmodifiable views', () {
    test('FlagMirror.requested cannot be widened via getter', () {
      const mirror = FlagMirror(requested: {BackendFlag.core});
      expect(mirror.requested, {BackendFlag.core});
      expect(
        () => mirror.requested.add(BackendFlag.a05),
        throwsUnsupportedError,
      );
      expect(mirror.effective(BackendFlag.a05), isFalse);
    });

    test('ZitadelOidcConfig.scopes / IdpConfigValidation.issues', () {
      const config = ZitadelOidcConfig(
        issuer: 'https://id.example.com',
        clientId: 'synthetic',
        redirectUri: 'adda://auth/callback',
      );
      expect(config.scopes, ['openid', 'profile', 'email']);
      expect(() => config.scopes.add('admin'), throwsUnsupportedError);

      const validation = IdpConfigValidation([IdpConfigIssue.scopesInvalid]);
      expect(validation.isValid, isFalse);
      expect(() => validation.issues.clear(), throwsUnsupportedError);
      expect(validation.isValid, isFalse);
    });

    test('DiagnosticsSnapshot counts/events', () {
      final snapshot = DiagnosticsSnapshot(
        appVersion: '0.1.0',
        generatedAt: DateTime.utc(2026, 12, 26),
        connectionState: 'preview',
        environment: 'lab',
        counts: const {'rooms': 2},
        events: const [],
      );
      expect(snapshot.counts, {'rooms': 2});
      expect(() => snapshot.counts['rooms'] = 99, throwsUnsupportedError);
      expect(
        () => snapshot.events.add(
          DiagnosticEvent(
            at: DateTime.utc(2026),
            category: DiagnosticCategory.error,
            code: 'x',
          ),
        ),
        throwsUnsupportedError,
      );
    });

    test('MLS commit welcomes / group roster / readiness blockers', () {
      const commit = MlsCommitResult(
        'blob',
        welcomesByDevice: {'d1': 'welcome'},
      );
      expect(commit.welcomesByDevice, {'d1': 'welcome'});
      expect(
        () => commit.welcomesByDevice['d2'] = 'injected',
        throwsUnsupportedError,
      );

      const group = MlsGroupState(
        room: 'r1',
        epoch: 1,
        rosterHash: 'hash',
        suspended: false,
        memberDeviceIds: ['d1'],
        pendingRekeys: 0,
      );
      expect(() => group.memberDeviceIds.add('d2'), throwsUnsupportedError);

      const readiness = MlsPrepReadiness([
        MlsReadinessBlocker.reviewedEngineMissing,
      ]);
      expect(readiness.isReady, isFalse);
      expect(() => readiness.blockers.clear(), throwsUnsupportedError);
      expect(readiness.isReady, isFalse);
    });
  });

  group('MA114 controller/fake state views', () {
    test('LifecycleCoordinator.revokedPermissions', () {
      final c = LifecycleCoordinator(onFlush: () {});
      addTearDown(c.dispose);
      expect(c.revokedPermissions, isEmpty);
      expect(
        () => c.revokedPermissions.add('notifications'),
        throwsUnsupportedError,
      );
    });

    test('FakeMlsEngine groups/epochs change only via operations', () async {
      final engine = FakeMlsEngine();
      await engine.createGroup('r1');
      expect(engine.groups, {'r1'});
      expect(engine.epochs, {'r1': 0});
      expect(() => engine.groups.add('injected'), throwsUnsupportedError);
      expect(() => engine.epochs['r1'] = 99, throwsUnsupportedError);
      expect(engine.epochs['r1'], 0);
      await engine.wipeGroup('r1');
      expect(engine.groups, isEmpty);
    });

    test('MlsCoordinator.removedDevicesByRoom view is deep-unmodifiable', () {
      final c = MlsCoordinator(
        engine: FakeMlsEngine(),
        stateStore: FakeMlsStateStore(),
        rpc: (op, data) async => null,
        accountId: 'me',
        deviceId: 'd1',
        credentialThumbprint: 'a' * 43,
      );
      expect(c.removedDevicesByRoom, isEmpty);
      expect(
        () => c.removedDevicesByRoom['r1'] = ['d2'],
        throwsUnsupportedError,
      );
    });
  });
}
