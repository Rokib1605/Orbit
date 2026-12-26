import 'diagnostics.dart' show redactText;

/// MA39, refreshed MA54 — synthetic two-phone runbook
/// support (prep only). MA54 state: CI green at 8ab173b1
/// (ORBIT-Alpha-USB artifact zip digest fabcb74f…,
/// emulator 1 pass / 1 fail); MA50–MA52+poll local only
/// (763/37/0), not landed, pending owner approval, so
/// REV-04/poll items are blocked (gate: landing) on that
/// artifact. Overall 80/100. Flags off.
///
/// This is preparation for the owner's two-phone acceptance,
/// NOT acceptance itself. Synthetic/fictional data only.
/// The results template is redacted by construction: it asks
/// for branch/SHA, device model/Android version, pass/fail/
/// blocked per item and gate names — never tokens, message
/// content, phone numbers, IMEI/serial or exact location.
/// [buildResultsTemplate] still runs the finished text
/// through [redactText] as defence in depth.

enum RunbookResult { pass, fail, blocked, notRun }

class RunbookItem {
  const RunbookItem(this.id, this.section, this.check);
  final String id;
  final String section;
  final String check;
}

/// Checklist mirroring TWO_PHONE_RUNBOOK.md. Keep ids stable
/// so reports stay comparable across runs.
const List<RunbookItem> twoPhoneChecklist = [
  RunbookItem(
    'install-digest',
    'Install',
    'Artifact zip digest + APK SHA-256 verified before install; '
        'unknown-apps off after; record whether MA50–MA52+poll '
        'is in the build (not in the 8ab173b1 artifact)',
  ),
  RunbookItem(
    'synthetic-labelling',
    'Install',
    'Preview/synthetic labelling visible; no verified-identity, '
        'E2EE, real-call or delivery claim',
  ),
  RunbookItem(
    'bangla-english',
    'Install',
    'Bangla + English render correctly on both phones',
  ),
  RunbookItem(
    'sessions-devices',
    'Account ops',
    'Sessions/devices list own entries only; rename round-trips',
  ),
  RunbookItem(
    'last-device',
    'Account ops',
    'Last-device revoke explains second device/recovery, no retry loop',
  ),
  RunbookItem(
    'logout-all',
    'Account ops',
    'Logout-all ends sessions on both phones; no delivery claim',
  ),
  RunbookItem(
    'session-cap',
    'Account ops',
    'REV-04 session cap copy: 5 live families/device, sixth '
        'ends oldest, stated honestly',
  ),
  RunbookItem(
    'account-purge',
    'Account ops',
    'Switch purges previous account local data; logout purges '
        'all; purged account re-login starts empty',
  ),
  RunbookItem(
    'core-gate-label',
    'Core messaging',
    'Core gate off: preview label, drafts/outbox preserved, '
        'account settings work',
  ),
  RunbookItem(
    'send-once',
    'Core messaging',
    'Lab core on: fictional message A→B exactly once; '
        'reply/edit/delete/heart',
  ),
  RunbookItem(
    'draft-outbox',
    'Core messaging',
    'Draft survives restart; offline queue sends once, same clientId',
  ),
  RunbookItem(
    'trio-leave',
    'Core messaging',
    'Group 3→2 stays open; history/sync keep working',
  ),
  RunbookItem(
    'history-redaction',
    'Core messaging',
    'Older history loads; no pre-join content; hidden = placeholder',
  ),
  RunbookItem(
    'history-hidden-stub',
    'Core messaging',
    'REV-04 hidden stub: unattributed "Message unavailable" only; '
        'blocked-sender heart indistinguishable; absent receipt '
        'is not read/reaction evidence',
  ),
  RunbookItem(
    'meetup-idempotent',
    'Meetups and polls',
    'REV-04 meetup retry of unchanged draft reuses clientId, '
        'no duplicate; edit makes new draft; list dedupes',
  ),
  RunbookItem(
    'poll-backend',
    'Meetups and polls',
    'b05 off: honest off/preview label, nothing sent, local '
        'synthetic polls unchanged, never E2EE; lab on: '
        'create/vote/close/get consistent, close idempotent, '
        'minimized closed poll shows no totals',
  ),
  RunbookItem(
    'poll-convert',
    'Meetups and polls',
    'Lab only: closed-poll convert creates one meetup; '
        'identical retry reports duplicate, no second meetup',
  ),
  RunbookItem(
    'gated-features',
    'Gated features',
    'b01/b03/b06/b07/a07/a05 work in lab or labelled preview; '
        'no fake success; MLS hidden-roster/reset fails closed, '
        'never membership/E2EE claim',
  ),
  RunbookItem(
    'call-timeout',
    'Gated features',
    'Signalling only, no media claim; binds accepting device; '
        'timeout/end clears busy UI + signal state, offers '
        're-call; late poll after end changes nothing',
  ),
  RunbookItem(
    'comfort',
    'Comfort',
    'Large text, reduced motion, screen-reader labels, '
        'two taps inbox-to-compose',
  ),
];

const String twoPhonePrepOnlyLabel =
    'Two-phone runbook: preparation only — not acceptance. '
    'Synthetic data only.';

/// Fill-in results template. [fields] values are tester
/// input; the result is redacted before it is shown/copied.
String buildResultsTemplate({
  Map<String, String> fields = const {},
  Map<String, RunbookResult> results = const {},
}) {
  String f(String key) => fields[key]?.trim().isNotEmpty == true
      ? fields[key]!.trim()
      : '<fill in>';
  final b = StringBuffer()
    ..writeln(
      'Adda synthetic two-phone run — results (prep only, '
      'NOT acceptance)',
    )
    ..writeln('Date/time (Asia/Dhaka): ${f('dateTime')}')
    ..writeln('Tester initials: ${f('tester')}')
    ..writeln('Branch + commit SHA: ${f('branchSha')}')
    ..writeln('Artifact name + zip digest: ${f('artifact')}')
    ..writeln('APK SHA-256 verified: ${f('apkSha256')}')
    ..writeln(
      'Build contains MA50–MA52+poll (local, not landed '
      'until owner approval): ${f('localBatchInBuild')}',
    )
    ..writeln('Environment label in app: ${f('environment')}')
    ..writeln('Phone A model / Android: ${f('phoneA')}')
    ..writeln('Phone B model / Android: ${f('phoneB')}')
    ..writeln('Network per phone: ${f('network')}')
    ..writeln('Synthetic data only confirmed: ${f('syntheticOnly')}')
    ..writeln()
    ..writeln('Checklist (pass/fail/blocked/not-run):');
  for (final item in twoPhoneChecklist) {
    final r = results[item.id] ?? RunbookResult.notRun;
    b.writeln(
      '- [${r.name}] ${item.id} (${item.section}): '
      '${item.check}',
    );
  }
  b
    ..writeln()
    ..writeln('Blocked items and gate names: ${f('blocked')}')
    ..writeln(
      'Diagnostics export attached (redacted): '
      '${f('diagnosticsAttached')}',
    )
    ..writeln(
      'Notes (fictional content only, no tokens/PII): '
      '${f('notes')}',
    )
    ..writeln()
    ..writeln(
      'Acceptance: NOT decided by this run. Owner '
      'two-phone acceptance remains pending.',
    );
  return redactText(b.toString());
}
