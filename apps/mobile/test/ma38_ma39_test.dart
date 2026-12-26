// MA38 REV-03 core-gate + flag mirror; MA39 two-phone
// runbook template redaction. Fake transport only.
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/network.dart' show AddaEnvironment, ApiException;
import 'package:orbit/core/two_phone_runbook.dart';
import 'package:orbit/m04/account.dart' show formatKeyThumbprint;
import 'package:orbit/m04/connected.dart';
import 'package:orbit/m04/meetup_backend.dart' show BackendMeetup;

void main() {
  group('MA38 flag mirror', () {
    test('default off everywhere; production forced off', () {
      for (final flag in BackendFlag.values) {
        expect(FlagMirror.defaults.effective(flag), isFalse);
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
        expect(prod.effective(flag), isFalse, reason: flag.id);
      }
    });

    test('lab opt-in; a05 lab only; staging core needs ack', () {
      const lab = FlagMirror(
        requested: {BackendFlag.core, BackendFlag.a05, BackendFlag.b05},
      );
      expect(lab.coreEnabled, isTrue);
      expect(lab.effective(BackendFlag.a05), isTrue);
      expect(lab.effective(BackendFlag.b01), isFalse);
      const stagingNoAck = FlagMirror(
        environment: AddaEnvironment.staging,
        requested: {BackendFlag.core, BackendFlag.a05},
      );
      expect(stagingNoAck.coreEnabled, isFalse);
      expect(stagingNoAck.effective(BackendFlag.a05), isFalse);
      const stagingAck = FlagMirror(
        environment: AddaEnvironment.staging,
        requested: {BackendFlag.core},
        syntheticAck: true,
      );
      expect(stagingAck.coreEnabled, isTrue);
    });

    test('core gate classification: account ops never gated, '
        'unknown fails closed', () {
      const off = FlagMirror.defaults;
      for (final op in CoreGate.contentOps) {
        expect(CoreGate.isGated(op, off), isTrue, reason: op);
      }
      for (final op in CoreGate.accountOps) {
        expect(CoreGate.isGated(op, off), isFalse, reason: op);
      }
      expect(CoreGate.isGated('some_future_op', off), isTrue);
      const on = FlagMirror(requested: {BackendFlag.core});
      expect(CoreGate.isGated('send', on), isFalse);
      expect(off.coreGateLabel, contains('preview'));
      expect(off.coreGateLabel, contains('Account settings'));
    });

    test('last_device maps to conflict 409, not transient', () {
      final e = ApiException.fromCode('last_device');
      expect(e.status, 409);
      expect(e.isTransient, isFalse);
    });
  });

  group('MA38 core-gate preservation', () {
    test('inbox/sync unavailable while gated preserves room, '
        'draft and outbox', () async {
      var inboxCalls = 0;
      Future<dynamic> rpc(String op, Json data) async {
        switch (op) {
          case 'inbox':
            inboxCalls++;
            if (inboxCalls == 1) {
              return {
                'rooms': [
                  {
                    'room': 'r1',
                    'kind': 'direct',
                    'owner': 'me',
                    'rev': 1,
                    'seq': 0,
                    'floor': 0,
                    'members': ['me', 'peer'],
                    'unread': 0,
                    'pinned': false,
                    'archived': false,
                    'muteUntil': null,
                    'lastMessage': null,
                  },
                ],
                'nextCursor': null,
              };
            }
            throw const ConnectedFailure('unavailable');
          case 'sync_all':
            return {
              'rooms': {
                'r1': {'error': 'unavailable'},
              },
              'waitedMs': 0,
            };
          case 'send':
            throw const ConnectedFailure('unavailable');
          default:
            throw ConnectedFailure('unsupported_operation:$op');
        }
      }

      final mc = MultiRoomController(
        rpc: rpc,
        accountId: 'me',
        flagMirror: const FlagMirror(environment: AddaEnvironment.production),
      );
      addTearDown(mc.dispose);
      await mc.loadInbox(refresh: true);
      expect(mc.room('r1'), isNotNull);
      mc.setDraft('r1', 'fictional draft');
      final sent = await mc.sendMessage('r1', 'fictional hello');
      expect(sent, isFalse);
      expect(mc.isSendingPaused('r1'), isTrue);
      expect(mc.coreGateUnavailable, isTrue);
      expect(mc.queuedCount + mc.failedOutboxCount, greaterThan(0));

      // Gated inbox refresh must not forget the room.
      final rooms = await mc.loadInbox(refresh: true);
      expect(rooms.map((r) => r.room), contains('r1'));
      expect(mc.draftFor('r1'), 'fictional draft');

      // Gated per-room sync error preserves too.
      await mc.syncAll();
      expect(mc.room('r1'), isNotNull);
      expect(mc.roomError('r1'), 'unavailable');
      expect(mc.draftFor('r1'), 'fictional draft');
      expect(mc.outboxEntries, isNotEmpty);
    });
  });

  group('MA38 review defects', () {
    test('meetup exact view with null myRsvp parses; '
        'going is a count, not bool', () {
      final m = BackendMeetup.parse({
        'id': 'm1',
        'room': 'r1',
        'title': null,
        'location': null,
        'startsAt': '2027-01-01T10:00:00.000Z',
        'createdBy': 'a1',
        'cancelledAt': null,
        'going': 3,
        'myRsvp': null,
      }, room: 'r1');
      expect(m.goingCount, 3);
      expect(m.myRsvpGoing, isNull);
      expect(m.creatorId, 'a1');
      // Legacy/wrong shapes fail closed.
      expect(
        () => BackendMeetup.parse({
          'id': 'm1',
          'room': 'r1',
          'title': null,
          'location': null,
          'startsAt': '2027-01-01T10:00:00.000Z',
          'creator': 'a1',
          'cancelled': false,
          'goingCount': 3,
          'myRsvp': null,
        }, room: 'r1'),
        throwsA(anything),
      );
    });

    test('strict flag parser fails closed', () {
      expect(parseFlagSpec('b05:on,core:on,b05:off'), {BackendFlag.core});
      expect(parseFlagSpec(''), isEmpty);
      expect(() => parseFlagSpec('zz9:on'), throwsFormatException);
      expect(() => parseFlagSpec('b05:yes'), throwsFormatException);
      expect(() => parseFlagSpec('b05'), throwsFormatException);
    });

    test('RFC7638 thumbprint display: server value only', () {
      final tp = '${'a' * 42}A'; // canonical base64url tail (MA106)
      expect(formatKeyThumbprint(tp), contains('aaaa'));
      expect(formatKeyThumbprint('short'), isNull);
      expect(formatKeyThumbprint(null), isNull);
      expect(formatKeyThumbprint('!' * 43), isNull);
    });
  });

  group('MA39 two-phone runbook', () {
    test('template is prep-only, synthetic, redacted', () {
      final text = buildResultsTemplate(
        fields: {
          'branchSha': 'muse/adda-android-ci-fix abc1234',
          'notes':
              'token=supersecretvalue Bearer abcdefghijklmnop '
              'mail tester@example.com at 23.8103, 90.4125',
        },
        results: {'install-digest': RunbookResult.pass},
      );
      expect(text, contains('NOT acceptance'));
      expect(text, contains('Synthetic data only'));
      expect(text, contains('[pass] install-digest'));
      expect(text, contains('[notRun] core-gate-label'));
      expect(text, isNot(contains('supersecretvalue')));
      expect(text, isNot(contains('abcdefghijklmnop')));
      expect(text, isNot(contains('tester@example.com')));
      expect(text, isNot(contains('23.8103')));
      expect(twoPhoneChecklist.length, greaterThanOrEqualTo(12));
      expect(twoPhonePrepOnlyLabel, contains('not acceptance'));
      // MA54 refresh: REV-04/poll/purge items present, new
      // template fields, still no acceptance/delivery claim.
      final ids = twoPhoneChecklist.map((i) => i.id).toSet();
      expect(
        ids,
        containsAll([
          'core-gate-label',
          'history-hidden-stub',
          'meetup-idempotent',
          'poll-backend',
          'poll-convert',
          'account-purge',
          'session-cap',
        ]),
      );
      expect(text, contains('Artifact name + zip digest'));
      // MA97: template now asks about MA50–MA93 in the build.
      expect(text, contains('Build contains MA50–MA93 (yes/no)'));
      expect(text, contains('[notRun] poll-backend'));
      expect(text, isNot(contains('accepted')));
    });
  });
}
