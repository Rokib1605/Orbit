// MA97 — two-phone runbook update: MA50–MA93 pushed at
// 6df6eda4 (1215/37/0), combined sync/CI/APK still pending,
// 8ab173b1 artifact does NOT contain the batch, prep-only,
// synthetic only, stable checklist ids + MA97 additions,
// template yes/no field, redaction kept, MD mirror.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/two_phone_runbook.dart';

const _oldIds = [
  'install-digest',
  'synthetic-labelling',
  'bangla-english',
  'sessions-devices',
  'last-device',
  'logout-all',
  'session-cap',
  'account-purge',
  'core-gate-label',
  'send-once',
  'draft-outbox',
  'trio-leave',
  'history-redaction',
  'history-hidden-stub',
  'meetup-idempotent',
  'poll-backend',
  'poll-convert',
  'gated-features',
  'call-timeout',
  'comfort',
];

const _newIds = [
  'presence-freshness-unknown',
  'call-media-off',
  'backup-export-preview',
  'scheduled-honesty',
  'spaces-meetup-preview',
  'deeplink-clear-pending',
  'native-shell-keystore-absent',
  'zitadel-mls-gated',
];

void main() {
  group('MA97 checklist', () {
    test('existing ids stable and in order, MA97 ids appended', () {
      final ids = twoPhoneChecklist.map((i) => i.id).toList();
      expect(ids.sublist(0, _oldIds.length), _oldIds);
      expect(ids.sublist(_oldIds.length), _newIds);
      expect(ids.toSet().length, ids.length, reason: 'ids unique');
    });

    test('new items name their honesty gate', () {
      final byId = {for (final i in twoPhoneChecklist) i.id: i.check};
      expect(byId['presence-freshness-unknown'], contains('unknown'));
      expect(byId['presence-freshness-unknown'], contains('never Online'));
      expect(byId['call-media-off'], contains('mic/camera stay off'));
      expect(byId['call-media-off'], contains('signalling only'));
      expect(byId['backup-export-preview'], contains('preview only'));
      expect(byId['scheduled-honesty'], contains('not encryption'));
      expect(byId['spaces-meetup-preview'], contains('best-effort'));
      expect(byId['deeplink-clear-pending'], contains('clearPending'));
      expect(byId['deeplink-clear-pending'], contains('integrator'));
      expect(byId['native-shell-keystore-absent'], contains('Keystore absent'));
      expect(byId['zitadel-mls-gated'], contains('Zitadel'));
      expect(byId['zitadel-mls-gated'], contains('MLS/E2EE stay gated'));
      expect(byId['install-digest'], contains('MA50–MA93 (yes/no'));
      expect(byId['install-digest'], contains('8ab173b1'));
    });
  });

  group('MA97 template', () {
    test('current state, yes/no field, prep-only, redacted', () {
      final text = buildResultsTemplate(
        fields: {
          'branchSha': 'muse/adda-android-ci-fix 6df6eda4',
          'buildContainsMa50To93': 'no',
          'combinedCiApk': 'pending (GitHub 429)',
          'notes':
              'token=supersecretvalue Bearer abcdefghijklmnop '
              'mail tester@example.com at 23.8103, 90.4125',
        },
        results: {
          'install-digest': RunbookResult.pass,
          'presence-freshness-unknown': RunbookResult.blocked,
        },
      );
      expect(text, contains('NOT acceptance'));
      expect(text, contains('Synthetic data only'));
      expect(text, contains('MA50–MA93 pushed at 6df6eda4'));
      expect(text, contains('1215 passed / 37 skipped / 0 failed'));
      expect(text, contains('combined sync/CI/APK still pending'));
      expect(text, contains('GitHub 429'));
      expect(
        text,
        contains('the 8ab173b1 artifact does NOT contain MA50–MA93'),
      );
      expect(text, contains('Build contains MA50–MA93 (yes/no): no'));
      expect(
        text,
        contains('Combined sync/CI/APK status: pending (GitHub 429)'),
      );
      expect(text, contains('[pass] install-digest'));
      expect(text, contains('[blocked] presence-freshness-unknown'));
      for (final id in _newIds) {
        expect(text, contains(id), reason: id);
      }
      // Stale MA54 state is gone.
      expect(text, isNot(contains('763')));
      expect(text, isNot(contains('MA50–MA52+poll')));
      expect(text, isNot(contains('not landed')));
      expect(text, isNot(contains('local only')));
      // Redaction kept.
      expect(text, isNot(contains('supersecretvalue')));
      expect(text, isNot(contains('abcdefghijklmnop')));
      expect(text, isNot(contains('tester@example.com')));
      expect(text, isNot(contains('23.8103')));
      expect(twoPhonePrepOnlyLabel, contains('not acceptance'));
    });

    test('MA54 field key still renders as the yes/no answer', () {
      final text = buildResultsTemplate(fields: {'localBatchInBuild': 'yes'});
      expect(text, contains('Build contains MA50–MA93 (yes/no): yes'));
    });
  });

  group('MA97 TWO_PHONE_RUNBOOK.md mirror', () {
    test('same state and every checklist id present', () {
      final md = File('TWO_PHONE_RUNBOOK.md').readAsStringSync();
      expect(md, contains('MA97'));
      expect(md, contains('NOT acceptance'));
      expect(md, contains('6df6eda4'));
      expect(md, contains('1215 passed / 37 skipped / 0 failed'));
      expect(md, contains('Combined sync/CI/APK is still pending'));
      expect(md, contains('GitHub returned 429'));
      expect(md, contains('does **not**'));
      expect(md, contains('contain MA50–MA93'));
      expect(md, contains('contains MA50–MA93 (yes/no)'));
      expect(md, contains('Synthetic data only'));
      for (final id in [..._oldIds, ..._newIds]) {
        expect(md, contains('`$id`'), reason: id);
      }
      expect(md, isNot(contains('763')));
      expect(md, isNot(contains('MA50–MA52')));
      expect(md, isNot(contains('not landed')));
      expect(md, isNot(contains('locally only')));
    });
  });
}
