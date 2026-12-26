// MA66 — Muse 1 decisions on audit N1/N5:
//  * b05 unavailable identical: meetups and polls share one
//    staging synthetic-ack rule; server `unavailable` is
//    indistinguishable and final.
//  * FlagMirror is never authority: unknown flag = off, and
//    the mirror cannot widen a server `unavailable`.
//  * ORBIT_USB never widens production/approved builds.
// Fake transports only; every flag stays off by default.
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/feature_flags.dart';
import 'package:orbit/core/network.dart';
import 'package:orbit/main.dart' show usbLab;
import 'package:orbit/m04/meetup_backend.dart';
import 'package:orbit/m04/poll_backend.dart';

void main() {
  final now = DateTime.utc(2026, 12, 26, 12);
  final start = now.add(const Duration(days: 2));
  const pollId = '123e4567-e89b-42d3-a456-426614174000';
  const roomId = '123e4567-e89b-42d3-a456-426614174001';

  AddaRpcGateway gateway(
    Future<dynamic> Function(String, Map<String, dynamic>) t,
  ) => AddaRpcGateway(t, sleep: (_) async {});

  Map<String, dynamic> meetupJson() => {
    'id': 'm1',
    'room': 'room-1',
    'title': null,
    'location': 'Secret place',
    'startsAt': start.toIso8601String(),
    'createdBy': 'host',
    'cancelledAt': null,
    'going': 0,
    'myRsvp': null,
  };

  group('b05 one rule: meetup == poll == mirror', () {
    test('defaults: syntheticAck false, everything off', () {
      expect(const MeetupBackendFlags().syntheticAck, isFalse);
      expect(const PollBackendFlags().syntheticAck, isFalse);
      expect(const MeetupBackendFlags().effectiveBackendMeetups, isFalse);
      expect(const PollBackendFlags().effectiveBackendPolls, isFalse);
    });

    test('full env x requested x ack matrix is identical', () {
      for (final env in AddaEnvironment.values) {
        for (final requested in [false, true]) {
          for (final ack in [false, true]) {
            final meetup = MeetupBackendFlags(
              backendMeetups: requested,
              environment: env,
              syntheticAck: ack,
            ).effectiveBackendMeetups;
            final poll = PollBackendFlags(
              backendPolls: requested,
              environment: env,
              syntheticAck: ack,
            ).effectiveBackendPolls;
            final mirror = FlagMirror(
              environment: env,
              requested: requested ? {BackendFlag.b05} : const {},
              syntheticAck: ack,
            ).effective(BackendFlag.b05);
            final expected =
                requested &&
                env != AddaEnvironment.production &&
                (env != AddaEnvironment.staging || ack);
            expect(meetup, expected, reason: 'meetup $env $requested $ack');
            expect(poll, expected, reason: 'poll $env $requested $ack');
            expect(mirror, expected, reason: 'mirror $env $requested $ack');
          }
        }
      }
    });

    test('forEnvironment carries staging ack (default off)', () {
      final staging = EnvironmentConfig.parse({
        'ADDA_ENV': 'staging',
        'ADDA_API_URL': 'https://api.example.com',
      });
      expect(
        MeetupBackendFlags.forEnvironment(
          staging,
          requested: true,
        ).effectiveBackendMeetups,
        isFalse,
      );
      expect(
        MeetupBackendFlags.forEnvironment(
          staging,
          requested: true,
          syntheticAck: true,
        ).effectiveBackendMeetups,
        isTrue,
      );
    });
  });

  group('repository gate identical (no transport while off)', () {
    test('meetup repo: default/staging-no-ack/production throw', () async {
      for (final flags in [
        const MeetupBackendFlags(),
        const MeetupBackendFlags(
          backendMeetups: true,
          environment: AddaEnvironment.staging,
        ),
        const MeetupBackendFlags(
          backendMeetups: true,
          environment: AddaEnvironment.production,
          syntheticAck: true,
        ),
      ]) {
        var calls = 0;
        final repo = BackendMeetupRepository(
          gateway((op, data) async {
            calls++;
            return [];
          }),
          flags: flags,
          clock: () => now,
        );
        await expectLater(
          repo.list('room-1'),
          throwsA(
            isA<MeetupBackendUnavailable>().having(
              (e) => e.message,
              'message',
              syntheticMeetupBackendLabel,
            ),
          ),
        );
        await expectLater(
          repo.create(room: 'room-1', startsAtUtc: start),
          throwsA(isA<MeetupBackendUnavailable>()),
        );
        await expectLater(
          repo.rsvp('m1', going: true),
          throwsA(isA<MeetupBackendUnavailable>()),
        );
        await expectLater(
          repo.cancel('m1', room: 'room-1'),
          throwsA(isA<MeetupBackendUnavailable>()),
        );
        expect(calls, 0, reason: '$flags');
      }
    });

    test('poll repo: staging-no-ack throws off label, no transport', () async {
      var calls = 0;
      final repo = BackendPollRepository(
        gateway((op, data) async {
          calls++;
          return null;
        }),
        flags: const PollBackendFlags(
          backendPolls: true,
          environment: AddaEnvironment.staging,
        ),
        clock: () => now,
      );
      await expectLater(
        repo.get(pollId),
        throwsA(
          isA<PollBackendUnavailable>().having(
            (e) => e.message,
            'message',
            pollBackendOffLabel,
          ),
        ),
      );
      expect(calls, 0);
    });

    test('meetup staging + ack reaches transport', () async {
      var calls = 0;
      final repo = BackendMeetupRepository(
        gateway((op, data) async {
          calls++;
          return [meetupJson()];
        }),
        flags: const MeetupBackendFlags(
          backendMeetups: true,
          environment: AddaEnvironment.staging,
          syntheticAck: true,
        ),
        clock: () => now,
      );
      expect(await repo.list('room-1'), hasLength(1));
      expect(calls, 1);
    });
  });

  group('controller: staging-no-ack disabled, no RPC', () {
    test('disabled + synthetic label; ack enables', () async {
      var calls = 0;
      BackendMeetupRepository repo(MeetupBackendFlags flags) =>
          BackendMeetupRepository(
            gateway((op, data) async {
              calls++;
              return [meetupJson()];
            }),
            flags: flags,
            clock: () => now,
          );
      const noAck = MeetupBackendFlags(
        backendMeetups: true,
        environment: AddaEnvironment.staging,
      );
      final off = MeetupBackendController(
        me: 'me',
        flags: noAck,
        repository: repo(noAck),
        clock: () => now,
      );
      expect(off.enabled, isFalse);
      expect(off.state, MeetupBackendState.disabled);
      expect(off.statusLabel, syntheticMeetupBackendLabel);
      expect(await off.refresh('room-1'), isFalse);
      expect(await off.create(roomId: 'room-1', startsAtUtc: start), isNull);
      expect(calls, 0);

      const ack = MeetupBackendFlags(
        backendMeetups: true,
        environment: AddaEnvironment.staging,
        syntheticAck: true,
      );
      final on = MeetupBackendController(
        me: 'me',
        flags: ack,
        repository: repo(ack),
        clock: () => now,
      );
      expect(on.enabled, isTrue);
      expect(await on.refresh('room-1'), isTrue);
      expect(on.meetups, hasLength(1));
    });
  });

  group('mirror never authority; server unavailable wins', () {
    test('unknown flag id is off in every environment', () {
      for (final env in AddaEnvironment.values) {
        final mirror = FlagMirror(
          environment: env,
          requested: BackendFlag.values.toSet(),
          syntheticAck: true,
        );
        for (final unknown in ['', 'b02', 'B05', ' b05', 'b05 ', 'usb']) {
          expect(mirror.effectiveById(unknown), isFalse, reason: unknown);
        }
        // Known ids resolve exactly like effective().
        for (final f in BackendFlag.values) {
          expect(mirror.effectiveById(f.id), mirror.effective(f));
        }
      }
      expect(() => parseFlagSpec('b99:on'), throwsFormatException);
    });

    test('mirror b05 on + server unavailable: meetup and poll', () async {
      const mirror = FlagMirror(requested: {BackendFlag.b05});
      expect(mirror.effective(BackendFlag.b05), isTrue);
      final meetupRepo = BackendMeetupRepository(
        gateway((op, data) async => throw ApiException.fromCode('unavailable')),
        flags: const MeetupBackendFlags(backendMeetups: true),
        clock: () => now,
      );
      await expectLater(
        meetupRepo.list('room-1'),
        throwsA(
          isA<ApiException>().having((e) => e.code, 'code', 'unavailable'),
        ),
      );
      final pollRepo = BackendPollRepository(
        gateway((op, data) async => throw ApiException.fromCode('unavailable')),
        flags: const PollBackendFlags(backendPolls: true),
        clock: () => now,
      );
      await expectLater(
        pollRepo.get(roomId.replaceAll('4001', '4000')),
        throwsA(
          isA<ApiException>().having((e) => e.code, 'code', 'unavailable'),
        ),
      );
    });

    test('controller unavailable: one label, stale list cleared', () async {
      var fail = false;
      const flags = MeetupBackendFlags(backendMeetups: true);
      final c = MeetupBackendController(
        me: 'me',
        flags: flags,
        repository: BackendMeetupRepository(
          gateway((op, data) async {
            if (fail) throw ApiException.fromCode('unavailable');
            return [meetupJson()];
          }),
          flags: flags,
          clock: () => now,
        ),
        clock: () => now,
      );
      expect(await c.refresh('room-1'), isTrue);
      expect(c.meetups, hasLength(1));

      fail = true;
      expect(await c.refresh('room-1'), isFalse);
      expect(c.state, MeetupBackendState.unavailable);
      expect(c.statusLabel, meetupBackendUnavailableLabel);
      expect(c.meetups, isEmpty);
      expect(c.error, isNull);

      // Create under unavailable: same label, nothing fabricated.
      expect(await c.create(roomId: 'room-1', startsAtUtc: start), isNull);
      expect(c.error, meetupBackendUnavailableLabel);
      expect(c.meetups, isEmpty);
    });
  });

  group('ORBIT_USB guard (N5 High)', () {
    test('not requested is always off', () {
      for (final env in ['lab', 'debug', 'staging', 'production', '']) {
        expect(
          usbAlphaEnabled(usbRequested: false, environmentName: env),
          isFalse,
          reason: env,
        );
      }
    });

    test('lab/debug only; production/staging/unknown fail closed', () {
      expect(usbAlphaEnabled(usbRequested: true), isTrue);
      expect(
        usbAlphaEnabled(usbRequested: true, environmentName: 'debug'),
        isTrue,
      );
      expect(
        usbAlphaEnabled(usbRequested: true, environmentName: ' LAB '),
        isTrue,
      );
      for (final env in [
        'production',
        'prod',
        'staging',
        '',
        'prod-ish',
        'lab2',
      ]) {
        expect(
          usbAlphaEnabled(usbRequested: true, environmentName: env),
          isFalse,
          reason: env,
        );
      }
    });

    test('production-approved build can never select alpha UI', () {
      for (final approved in ['true', ' TRUE ', 'True']) {
        expect(
          usbAlphaEnabled(
            usbRequested: true,
            environmentName: 'lab',
            productionApproved: approved,
          ),
          isFalse,
          reason: approved,
        );
      }
      expect(
        usbAlphaEnabled(
          usbRequested: true,
          environmentName: 'lab',
          productionApproved: 'false',
        ),
        isTrue,
      );
    });

    test('shipped default (no defines) is normal UI', () {
      expect(usbLab, isFalse);
    });
  });
}
