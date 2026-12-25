import 'diagnostics.dart' show redactText;

/// MA39 — synthetic two-phone runbook support (prep only).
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
    'APK SHA-256 verified before install; unknown-apps off after',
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
    'gated-features',
    'Gated features',
    'b01/b03/b05/b06/b07/a07/a05 work in lab or labelled preview; '
        'no fake success',
  ),
  RunbookItem(
    'call-timeout',
    'Gated features',
    'Signalling only; timeout-ended clears busy UI, offers re-call',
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
    ..writeln('APK SHA-256 verified: ${f('apkSha256')}')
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
