// MA63 — flag surface audit, exhaustive matrix.
// Fake/synthetic only; no flag is enabled in the shipped
// build by this test. See FLAG_SURFACE_AUDIT_MA63.md.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/feature_flags.dart';
import 'package:orbit/core/mls.dart';
import 'package:orbit/core/network.dart';
import 'package:orbit/m04/account.dart';
import 'package:orbit/m04/history_backend.dart';
import 'package:orbit/m04/meetup_backend.dart';
import 'package:orbit/m04/poll_backend.dart';
import 'package:orbit/m04/push_backend.dart';

EnvironmentConfig envConfig(AddaEnvironment env) => EnvironmentConfig.parse({
  'ADDA_ENV': env.name,
  if (env != AddaEnvironment.lab) 'ADDA_API_URL': 'https://api.example.com',
  if (env == AddaEnvironment.production) 'ADDA_PRODUCTION_APPROVED': 'true',
});

void main() {
  group('BackendFlag catalogue', () {
    test('exactly the 8 contract flags, unique ids/labels', () {
      expect(BackendFlag.values.length, 8);
      expect(BackendFlag.values.map((f) => f.id).toSet(), {
        'b01',
        'b03',
        'b05',
        'b06',
        'b07',
        'a07',
        'a05',
        'core',
      });
      expect(
        BackendFlag.values.map((f) => f.label).toSet().length,
        BackendFlag.values.length,
      );
      for (final f in BackendFlag.values) {
        expect(f.label, isNotEmpty, reason: f.id);
        expect(BackendFlag.byId(f.id), f, reason: f.id);
      }
    });

    test('byId fails closed: unknown/case/space/empty', () {
      for (final bad in ['', 'B05', ' b05', 'b05 ', 'b02', 'a05x', 'cor']) {
        expect(BackendFlag.byId(bad), isNull, reason: bad);
      }
    });
  });

  group('FlagMirror exhaustive matrix', () {
    // flag x env x requested x syntheticAck = 8*3*2*2 cells.
    test('every cell matches the contract formula', () {
      var cells = 0;
      for (final flag in BackendFlag.values) {
        for (final env in AddaEnvironment.values) {
          for (final requested in [false, true]) {
            for (final ack in [false, true]) {
              cells++;
              final mirror = FlagMirror(
                environment: env,
                requested: requested ? {flag} : const {},
                syntheticAck: ack,
              );
              final expected =
                  requested &&
                  env != AddaEnvironment.production &&
                  !(flag == BackendFlag.a05 && env != AddaEnvironment.lab) &&
                  // MA66: b05 shares core's staging ack rule.
                  !((flag == BackendFlag.core || flag == BackendFlag.b05) &&
                      env == AddaEnvironment.staging &&
                      !ack);
              expect(
                mirror.effective(flag),
                expected,
                reason: '${flag.id} $env requested=$requested ack=$ack',
              );
            }
          }
        }
      }
      expect(cells, 96);
    });

    test('defaults: lab, nothing requested, every flag off', () {
      expect(FlagMirror.defaults.environment, AddaEnvironment.lab);
      expect(FlagMirror.defaults.requested, isEmpty);
      expect(FlagMirror.defaults.syntheticAck, isFalse);
      expect(FlagMirror.defaults.coreEnabled, isFalse);
      for (final f in BackendFlag.values) {
        expect(FlagMirror.defaults.effective(f), isFalse, reason: f.id);
      }
    });

    test('production forced off even all-requested + ack', () {
      const prod = FlagMirror(
        environment: AddaEnvironment.production,
        requested: {
          BackendFlag.b01,
          BackendFlag.b03,
          BackendFlag.b05,
          BackendFlag.b06,
          BackendFlag.b07,
          BackendFlag.a07,
          BackendFlag.a05,
          BackendFlag.core,
        },
        syntheticAck: true,
      );
      for (final f in BackendFlag.values) {
        expect(prod.effective(f), isFalse, reason: f.id);
      }
      expect(prod.coreGateBlocksContent, isTrue);
    });

    test('requesting one flag never enables another', () {
      for (final on in BackendFlag.values) {
        final mirror = FlagMirror(requested: {on}, syntheticAck: true);
        for (final f in BackendFlag.values) {
          expect(mirror.effective(f), f == on, reason: '${on.id}->${f.id}');
        }
      }
    });

    test('coreGateBlocksContent truth table', () {
      bool blocks(AddaEnvironment env, bool ack, bool core) => FlagMirror(
        environment: env,
        requested: core ? {BackendFlag.core} : const {},
        syntheticAck: ack,
      ).coreGateBlocksContent;
      // Lab never blocks (unavailable keeps access-loss meaning).
      expect(blocks(AddaEnvironment.lab, false, false), isFalse);
      expect(blocks(AddaEnvironment.lab, true, true), isFalse);
      // Staging blocks only without the synthetic ack.
      expect(blocks(AddaEnvironment.staging, false, true), isTrue);
      expect(blocks(AddaEnvironment.staging, false, false), isTrue);
      expect(blocks(AddaEnvironment.staging, true, true), isFalse);
      expect(blocks(AddaEnvironment.staging, true, false), isFalse);
      // Production always blocks.
      expect(blocks(AddaEnvironment.production, true, true), isTrue);
      expect(blocks(AddaEnvironment.production, false, false), isTrue);
    });

    test('labels: preview always, never an availability/E2EE claim', () {
      for (final f in BackendFlag.values) {
        final off = FlagMirror.defaults.labelFor(f);
        expect(off, contains(f.label), reason: f.id);
        expect(off, contains('preview'), reason: f.id);
        expect(off, contains('not available yet'), reason: f.id);
        final on = FlagMirror(requested: {f}, syntheticAck: true).labelFor(f);
        expect(on, contains('preview (synthetic/lab only)'), reason: f.id);
        for (final label in [off, on]) {
          expect(label.toLowerCase(), isNot(contains('end-to-end encrypted')));
          expect(label.toLowerCase(), isNot(contains('delivered')));
        }
        // Production label is the off label even when requested.
        final prod = FlagMirror(
          environment: AddaEnvironment.production,
          requested: {f},
          syntheticAck: true,
        ).labelFor(f);
        expect(prod, off, reason: f.id);
      }
      final coreOn = const FlagMirror(
        requested: {BackendFlag.core},
      ).coreGateLabel;
      expect(coreOn, contains('preview (synthetic/lab only)'));
      expect(coreOn, contains('Not end-to-end encrypted yet'));
      final coreOff = FlagMirror.defaults.coreGateLabel;
      expect(coreOff, contains('preview'));
      expect(coreOff, contains('not available'));
      expect(coreOff, contains('stay on this device'));
      expect(coreOff, contains('Account settings still work'));
    });
  });

  group('CoreGate classification', () {
    test('exact lists, disjoint, no duplicates possible (sets)', () {
      expect(CoreGate.contentOps, {
        'send',
        'edit',
        'delete',
        'heart',
        'sync',
        'sync_all',
        'history',
        'inbox',
        'read',
        'create',
        'add_member',
        'remove',
        'transfer_owner',
        'rooms',
      });
      expect(CoreGate.accountOps.length, 12);
      expect(CoreGate.contentOps.intersection(CoreGate.accountOps), isEmpty);
    });

    test('account never gated; content iff core off; unknown gated', () {
      final mirrors = [
        FlagMirror.defaults,
        const FlagMirror(requested: {BackendFlag.core}),
        const FlagMirror(
          environment: AddaEnvironment.staging,
          requested: {BackendFlag.core},
          syntheticAck: true,
        ),
        const FlagMirror(
          environment: AddaEnvironment.production,
          requested: {BackendFlag.core},
          syntheticAck: true,
        ),
      ];
      for (final m in mirrors) {
        for (final op in CoreGate.accountOps) {
          expect(CoreGate.isGated(op, m), isFalse, reason: op);
          expect(CoreGate.isAccountOp(op), isTrue, reason: op);
        }
        for (final op in CoreGate.contentOps) {
          expect(CoreGate.isGated(op, m), !m.coreEnabled, reason: op);
          expect(CoreGate.isContentOp(op), isTrue, reason: op);
        }
        // Flag-owned and future ops fail closed under core gate.
        for (final op in [
          'meetup_list',
          'poll_get',
          'push_register',
          'attachment_list',
          'call_signal',
          'schedule_list',
          'chat_pref_list',
          'presence_set',
          'mls_state',
          'some_future_op',
          '',
        ]) {
          expect(CoreGate.isGated(op, m), isTrue, reason: op);
        }
      }
    });
  });

  group('parseFlagSpec strict parser', () {
    test('empty/whitespace is the empty (all-off) set', () {
      expect(parseFlagSpec(''), isEmpty);
      expect(parseFlagSpec('   '), isEmpty);
    });

    test('each flag, all flags, off entries, last-wins', () {
      for (final f in BackendFlag.values) {
        expect(parseFlagSpec('${f.id}:on'), {f}, reason: f.id);
        expect(parseFlagSpec('${f.id}:off'), isEmpty, reason: f.id);
      }
      expect(
        parseFlagSpec(
          'b01:on,b03:on,b05:on,b06:on,b07:on,a07:on,'
          'a05:on,core:on',
        ),
        BackendFlag.values.toSet(),
      );
      expect(parseFlagSpec('b05:on,b05:off'), isEmpty);
      expect(parseFlagSpec('b05:off,b05:on'), {BackendFlag.b05});
      // Spaces around entries and the name are tolerated.
      expect(parseFlagSpec(' b05 :on , core:on '), {
        BackendFlag.b05,
        BackendFlag.core,
      });
    });

    test('malformed/unknown/case/trailing comma fail closed', () {
      for (final bad in [
        'zz9:on',
        'B05:on',
        'b05:ON',
        'b05:yes',
        'b05:true',
        'b05',
        'b05:',
        ':on',
        'b05:on:extra',
        'b05:on,',
        ',b05:on',
        'b05:on,,core:on',
        'b05: on', // value is not trimmed: fail closed
        'b05:on core:on',
      ]) {
        expect(() => parseFlagSpec(bad), throwsFormatException, reason: bad);
      }
    });

    test('bounded length; error never echoes the input', () {
      expect(() => parseFlagSpec('b05:on,' * 60), throwsFormatException);
      expect(parseFlagSpec('b05:on,' * 30 + 'b05:on'), {BackendFlag.b05});
      try {
        parseFlagSpec('secret-material-here:on');
        fail('must throw');
      } on FormatException catch (e) {
        expect(e.message, isNot(contains('secret-material')));
      }
    });
  });

  group('PrototypeFlagResolver / prototypeEnabled', () {
    test('env x requested matrix', () {
      for (final env in AddaEnvironment.values) {
        for (final requested in [false, true]) {
          final expected = requested && env != AddaEnvironment.production;
          expect(prototypeEnabled(env, requested), expected);
          expect(
            PrototypeFlagResolver(envConfig(env)).resolve(requested),
            expected,
            reason: '$env $requested',
          );
        }
      }
    });

    test('MA63: resolveIn cannot widen a production resolver', () {
      final prod = PrototypeFlagResolver(envConfig(AddaEnvironment.production));
      for (final env in AddaEnvironment.values) {
        expect(prod.resolveIn(env, true), isFalse, reason: '$env');
      }
      final lab = PrototypeFlagResolver(envConfig(AddaEnvironment.lab));
      expect(lab.resolveIn(AddaEnvironment.lab, true), isTrue);
      expect(lab.resolveIn(AddaEnvironment.staging, true), isTrue);
      expect(lab.resolveIn(AddaEnvironment.production, true), isFalse);
      expect(lab.resolveIn(AddaEnvironment.lab, false), isFalse);
    });
  });

  group('per-feature flag classes', () {
    test('defaults off (lab, nothing requested)', () {
      expect(const MeetupBackendFlags().effectiveBackendMeetups, isFalse);
      expect(const HistoryBackendFlags().effectiveBackendHistory, isFalse);
      expect(const PushBackendFlags().effectiveBackendPush, isFalse);
      expect(const PollBackendFlags().effectiveBackendPolls, isFalse);
      expect(const MlsFeatureGate().effectiveEnabled, isFalse);
      expect(MlsFeatureGate.off.effectiveEnabled, isFalse);
      expect(const AccountFlags().effectiveVerifiedProvider, isFalse);
      expect(const AccountFlags().effectivePasskeys, isFalse);
      expect(const AccountFlags().effectiveRecovery, isFalse);
      expect(const AccountFlags().effectiveDeviceApprovalLab, isFalse);
    });

    test('lab opt-in works for every feature flag', () {
      expect(
        const MeetupBackendFlags(backendMeetups: true).effectiveBackendMeetups,
        isTrue,
      );
      expect(
        const HistoryBackendFlags(backendHistory: true).effectiveBackendHistory,
        isTrue,
      );
      expect(
        const PushBackendFlags(backendPush: true).effectiveBackendPush,
        isTrue,
      );
      expect(
        const PollBackendFlags(backendPolls: true).effectiveBackendPolls,
        isTrue,
      );
      expect(MlsFeatureGate.lab.effectiveEnabled, isTrue);
      expect(MlsFeatureGate.lab.effectiveLabSynthetic, isTrue);
      const account = AccountFlags(
        verifiedProvider: true,
        passkeys: true,
        recovery: true,
        deviceApprovalLab: true,
      );
      expect(account.effectiveVerifiedProvider, isTrue);
      expect(account.effectivePasskeys, isTrue);
      expect(account.effectiveRecovery, isTrue);
      expect(account.effectiveDeviceApprovalLab, isTrue);
    });

    test('production forces every feature flag off (ctor + factory)', () {
      const prod = AddaEnvironment.production;
      expect(
        const MeetupBackendFlags(
          backendMeetups: true,
          environment: prod,
        ).effectiveBackendMeetups,
        isFalse,
      );
      expect(
        const HistoryBackendFlags(
          backendHistory: true,
          environment: prod,
          syntheticAck: true,
        ).effectiveBackendHistory,
        isFalse,
      );
      expect(
        const PushBackendFlags(
          backendPush: true,
          environment: prod,
        ).effectiveBackendPush,
        isFalse,
      );
      expect(
        const PollBackendFlags(
          backendPolls: true,
          environment: prod,
          syntheticAck: true,
        ).effectiveBackendPolls,
        isFalse,
      );
      expect(
        const MlsFeatureGate(
          enabled: true,
          labSynthetic: true,
          environment: prod,
        ).effectiveEnabled,
        isFalse,
      );
      const account = AccountFlags(
        verifiedProvider: true,
        passkeys: true,
        recovery: true,
        deviceApprovalLab: true,
        environment: prod,
      );
      expect(account.effectiveVerifiedProvider, isFalse);
      expect(account.effectivePasskeys, isFalse);
      expect(account.effectiveRecovery, isFalse);
      expect(account.effectiveDeviceApprovalLab, isFalse);
      // Factories carry the environment through.
      final cfg = envConfig(prod);
      expect(
        MeetupBackendFlags.forEnvironment(
          cfg,
          requested: true,
        ).effectiveBackendMeetups,
        isFalse,
      );
      expect(
        HistoryBackendFlags.forEnvironment(
          cfg,
          requested: true,
          syntheticAck: true,
        ).effectiveBackendHistory,
        isFalse,
      );
      expect(
        PushBackendFlags.forEnvironment(
          cfg,
          requested: true,
        ).effectiveBackendPush,
        isFalse,
      );
      expect(
        PollBackendFlags.forEnvironment(
          cfg,
          requested: true,
          syntheticAck: true,
        ).effectiveBackendPolls,
        isFalse,
      );
      expect(
        MlsFeatureGate.forEnvironment(
          cfg,
          requested: true,
          labSynthetic: true,
        ).effectiveEnabled,
        isFalse,
      );
      final accountFactory = AccountFlags.forEnvironment(
        cfg,
        verifiedProvider: true,
        passkeys: true,
        recovery: true,
        deviceApprovalLab: true,
      );
      expect(accountFactory.effectiveVerifiedProvider, isFalse);
      expect(accountFactory.effectivePasskeys, isFalse);
      expect(accountFactory.effectiveRecovery, isFalse);
      expect(accountFactory.effectiveDeviceApprovalLab, isFalse);
    });

    test('staging: ack-gated vs opt-in vs lab-only (current contract)', () {
      const staging = AddaEnvironment.staging;
      // b05 polls + core history: staging needs synthetic ack.
      expect(
        const PollBackendFlags(
          backendPolls: true,
          environment: staging,
        ).effectiveBackendPolls,
        isFalse,
      );
      expect(
        const PollBackendFlags(
          backendPolls: true,
          environment: staging,
          syntheticAck: true,
        ).effectiveBackendPolls,
        isTrue,
      );
      expect(
        const HistoryBackendFlags(
          backendHistory: true,
          environment: staging,
        ).effectiveBackendHistory,
        isFalse,
        reason: 'MA63: history is a core content op',
      );
      expect(
        const HistoryBackendFlags(
          backendHistory: true,
          environment: staging,
          syntheticAck: true,
        ).effectiveBackendHistory,
        isTrue,
      );
      // a05 MLS: lab only, staging off even requested+synthetic.
      expect(
        const MlsFeatureGate(
          enabled: true,
          labSynthetic: true,
          environment: staging,
        ).effectiveEnabled,
        isFalse,
        reason: 'MA63: a05 lab only',
      );
      expect(
        const MlsFeatureGate(
          enabled: true,
          labSynthetic: true,
          environment: staging,
        ).effectiveLabSynthetic,
        isFalse,
      );
      // MA66: meetups (b05) now share the poll staging ack
      // rule — no ack, off; ack, on. Push (a07) and account
      // identity flags remain staging opt-in.
      expect(
        const MeetupBackendFlags(
          backendMeetups: true,
          environment: staging,
        ).effectiveBackendMeetups,
        isFalse,
      );
      expect(
        const MeetupBackendFlags(
          backendMeetups: true,
          environment: staging,
          syntheticAck: true,
        ).effectiveBackendMeetups,
        isTrue,
      );
      expect(
        const PushBackendFlags(
          backendPush: true,
          environment: staging,
        ).effectiveBackendPush,
        isTrue,
      );
      const account = AccountFlags(
        verifiedProvider: true,
        passkeys: true,
        recovery: true,
        deviceApprovalLab: true,
        environment: staging,
      );
      expect(account.effectiveVerifiedProvider, isTrue);
      expect(account.effectivePasskeys, isTrue);
      expect(account.effectiveRecovery, isTrue);
      expect(account.effectiveDeviceApprovalLab, isTrue);
    });

    test('MLS synthetic engine gate needs both bools, lab only', () {
      expect(
        const MlsFeatureGate(enabled: true).effectiveLabSynthetic,
        isFalse,
      );
      expect(
        const MlsFeatureGate(labSynthetic: true).effectiveEnabled,
        isFalse,
      );
      expect(
        () => const MlsFeatureGate(
          enabled: true,
          environment: AddaEnvironment.staging,
        ).assertEnabled(),
        throwsA(isA<MlsUnavailable>()),
      );
      expect(
        () => MlsFeatureGate.off.assertEnabled(),
        throwsA(isA<MlsUnavailable>()),
      );
      MlsFeatureGate.lab.assertEnabled(); // must not throw
    });

    test('forEnvironment defaults requested=false in every env', () {
      for (final env in AddaEnvironment.values) {
        final cfg = envConfig(env);
        expect(
          MeetupBackendFlags.forEnvironment(cfg).effectiveBackendMeetups,
          isFalse,
          reason: '$env',
        );
        expect(
          HistoryBackendFlags.forEnvironment(cfg).effectiveBackendHistory,
          isFalse,
          reason: '$env',
        );
        expect(
          PushBackendFlags.forEnvironment(cfg).effectiveBackendPush,
          isFalse,
          reason: '$env',
        );
        expect(
          PollBackendFlags.forEnvironment(cfg).effectiveBackendPolls,
          isFalse,
          reason: '$env',
        );
        expect(
          MlsFeatureGate.forEnvironment(cfg).effectiveEnabled,
          isFalse,
          reason: '$env',
        );
        expect(
          AccountFlags.forEnvironment(cfg).effectiveDeviceApprovalLab,
          isFalse,
          reason: '$env',
        );
      }
    });
  });

  group('honest UI labels (flag-owned copy)', () {
    test('off/preview labels never claim delivery or E2EE', () {
      expect(syntheticMeetupBackendLabel, contains('synthetic'));
      expect(syntheticMeetupBackendLabel, contains('off in this build'));
      expect(meetupBackendUnavailableLabel, contains('nothing was sent'));
      expect(pollBackendOffLabel, contains('off in this build'));
      expect(pollBackendPreviewLabel, contains('preview (synthetic/lab'));
      expect(pollBackendPreviewLabel, contains('not end-to-end encrypted'));
      expect(pushBackendOffLabel, contains('off in this build'));
      expect(pushBackendOffLabel, contains('no notifications'));
      expect(pushRegisteredNoDispatchLabel, contains('will not arrive'));
      expect(localHistoryLabel, contains('off in this build'));
      expect(backendHistoryLabel, contains('lab/synthetic'));
      expect(historyHiddenStubLabel, 'Message unavailable');
    });
  });

  group('EnvironmentConfig gate (flag environment source)', () {
    test('default is lab loopback; unknown env fails closed', () {
      final lab = EnvironmentConfig.parse(const {});
      expect(lab.environment, AddaEnvironment.lab);
      expect(lab.endpoint.host, '127.0.0.1');
      expect(
        () => EnvironmentConfig.parse(const {'ADDA_ENV': 'prod-ish'}),
        throwsFormatException,
      );
      expect(
        () => EnvironmentConfig.parse(const {
          'ADDA_ENV': 'lab',
          'ADDA_API_URL': 'https://api.example.com',
        }),
        throwsFormatException,
      );
    });

    test('staging/production require https + prod approval', () {
      expect(
        () => EnvironmentConfig.parse(const {'ADDA_ENV': 'staging'}),
        throwsFormatException,
      );
      expect(
        () => EnvironmentConfig.parse(const {
          'ADDA_ENV': 'staging',
          'ADDA_API_URL': 'http://api.example.com',
        }),
        throwsFormatException,
      );
      expect(
        () => EnvironmentConfig.parse(const {
          'ADDA_ENV': 'production',
          'ADDA_API_URL': 'https://api.example.com',
        }),
        throwsFormatException,
        reason: 'no ADDA_PRODUCTION_APPROVED',
      );
      final prod = envConfig(AddaEnvironment.production);
      expect(prod.environment, AddaEnvironment.production);
      expect(prod.isExperimental, isFalse);
      expect(prod.canUseCredential(AddaEnvironment.lab), isFalse);
      expect(prod.canUseCredential(AddaEnvironment.production), isTrue);
    });
  });

  testWidgets('account UI: production forces identity labels off', (t) async {
    t.view.physicalSize = const Size(720, 2880);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    await t.pumpWidget(
      const MaterialApp(
        home: Scaffold(
          body: AccountScreen(
            flags: AccountFlags(
              verifiedProvider: true,
              passkeys: true,
              recovery: true,
              deviceApprovalLab: true,
              environment: AddaEnvironment.production,
            ),
          ),
        ),
      ),
    );
    await t.pumpAndSettle();
    expect(find.textContaining('Not configured in this build'), findsOneWidget);
    expect(
      find.textContaining('Prototype (feature-flagged off)'),
      findsOneWidget,
    );
    final continueButton = t.widget<FilledButton>(
      find.widgetWithText(FilledButton, 'Continue'),
    );
    expect(continueButton.onPressed, isNull);
    await t.scrollUntilVisible(
      find.text('Start enrollment (synthetic lab)'),
      200,
      scrollable: find
          .descendant(
            of: find.byType(ListView).first,
            matching: find.byType(Scrollable),
          )
          .first,
    );
    // FilledButton.icon is a FilledButton subtype; match by predicate.
    final enrollButton = t.widget<FilledButton>(
      find.ancestor(
        of: find.text('Start enrollment (synthetic lab)'),
        matching: find.byWidgetPredicate((w) => w is FilledButton),
      ),
    );
    expect(enrollButton.onPressed, isNull);
    await t.scrollUntilVisible(
      find.textContaining('Recovery is feature-flagged off'),
      200,
      scrollable: find
          .descendant(
            of: find.byType(ListView).first,
            matching: find.byType(Scrollable),
          )
          .first,
    );
    expect(
      find.textContaining('Recovery is feature-flagged off'),
      findsOneWidget,
    );
  });
}
