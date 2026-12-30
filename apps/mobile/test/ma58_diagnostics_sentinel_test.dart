import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/diagnostics.dart';

/// MA58 — diagnostics redaction sentinel tests.
///
/// Unique sentinel secrets are pushed through every channel that
/// can reach a diagnostics export — redactText free text, the
/// DiagnosticsLog code/correlation allowlists, every
/// DiagnosticsSnapshot caller-supplied string, the crash
/// reporter, and the rendered DiagnosticsScreen preview — and
/// must never appear in the output. Message content is tested
/// through the structured channels (the API accepts no free
/// text; redactText is defence in depth for secret-shaped
/// strings, not a message scrubber).
///
/// Two known gaps are encoded as skipped tests at the bottom
/// (local-format phone numbers; direct DiagnosticEvent
/// construction bypassing the log sanitizers). They are bugs to
/// fix in lib, not behaviour to bless here.
void main() {
  // Unique sentinels; none is a real credential or identifier.
  const bearerSentinel = 'SENTINEL58bearerTokenValue';
  const accessSentinel = 'SENTINEL58accessValue';
  const refreshSentinel = 'SENTINEL58refreshValue';
  const pushSentinel = 'SENTINEL58pushValue';
  const passwordSentinel = 'SENTINEL58passwordValue';
  const apiKeySentinel = 'SENTINEL58apiKeyValue';
  const jwtSentinel =
      'eyJSENTINEL58headerpart.SENTINEL58payload.SENTINEL58signature';
  const emailSentinel = 'sentinel58.private+tag@sub.example.com';
  const phoneIntlSentinel = '+8801712345678';
  const phoneDashedSentinel = '017-1234-5678';
  const blobSentinel =
      'U0VOVElORUw1OGJsb2JWYWx1ZVRoYXRJc1ZlcnlMvbmcxMjM0NTY3ODkw';
  const messageSentinel = 'SENTINEL58 meet at the secret place tonight';
  const coordSentinel = '23.810331, 90.412521';

  const allSentinels = [
    bearerSentinel,
    accessSentinel,
    refreshSentinel,
    pushSentinel,
    passwordSentinel,
    apiKeySentinel,
    jwtSentinel,
    'SENTINEL58payload',
    emailSentinel,
    phoneIntlSentinel,
    phoneDashedSentinel,
    blobSentinel,
    messageSentinel,
    'secret place',
    '23.810331',
    '90.412521',
  ];

  void expectNoSentinels(String output, {String? reason}) {
    for (final sentinel in allSentinels) {
      expect(
        output,
        isNot(contains(sentinel)),
        reason: '${reason ?? 'output'} leaked: $sentinel',
      );
    }
  }

  group('MA58 redactText sentinels', () {
    test('every secret shape is scrubbed individually', () {
      final cases = <String, String>{
        'Authorization: Bearer $bearerSentinel': bearerSentinel,
        'bearer $bearerSentinel': bearerSentinel,
        'access_token=$accessSentinel': accessSentinel,
        'accessToken: $accessSentinel': accessSentinel,
        '"accessToken": "$accessSentinel"': accessSentinel,
        "'refresh-token' = '$refreshSentinel'": refreshSentinel,
        'push_token=$pushSentinel': pushSentinel,
        'password: $passwordSentinel': passwordSentinel,
        '{"password":"$passwordSentinel"}': passwordSentinel,
        'api_key=$apiKeySentinel': apiKeySentinel,
        '{"apiKey":"$apiKeySentinel"}': apiKeySentinel,
        'client_secret=$apiKeySentinel': apiKeySentinel,
        'token=$accessSentinel, next': accessSentinel,
        'jwt $jwtSentinel end': 'SENTINEL58payload',
        'mail $emailSentinel end': emailSentinel,
        'call $phoneIntlSentinel end': phoneIntlSentinel,
        'call $phoneDashedSentinel end': phoneDashedSentinel,
        'blob $blobSentinel end': blobSentinel,
        'at $coordSentinel end': '23.810331',
      };
      cases.forEach((input, sentinel) {
        final out = redactText(input);
        expect(out, isNot(contains(sentinel)), reason: input);
        expect(out, contains('redacted'), reason: input);
      });
    });

    test('combined hostile dump leaks no sentinel, keeps safe context', () {
      final dump =
          '''
rate_limited req-12-ab34 count 3
Authorization: Bearer $bearerSentinel
access_token=$accessSentinel refresh_token: $refreshSentinel
push_token=$pushSentinel password=$passwordSentinel
apiKey: $apiKeySentinel
jwt $jwtSentinel
contact $emailSentinel or $phoneIntlSentinel or $phoneDashedSentinel
location $coordSentinel
blob $blobSentinel
''';
      final out = redactText(dump);
      expectNoSentinels(out, reason: 'combined dump');
      // Legitimate diagnostics vocabulary survives untouched.
      expect(out, contains('rate_limited'));
      expect(out, contains('req-12-ab34'));
      expect(out, contains('count 3'));
    });

    test('redaction is idempotent and benign text is unchanged', () {
      const benign = 'sync ok req-1-a count 3 version 0.1.0+1 offline';
      expect(redactText(benign), benign);
      final once = redactText(
        'Bearer $bearerSentinel mail $emailSentinel '
        'access_token=$accessSentinel call $phoneIntlSentinel',
      );
      expect(redactText(once), once);
      expectNoSentinels(once, reason: 'idempotent output');
    });
  });

  group('MA58 log channel sentinels', () {
    test('sentinels passed as code/correlation never reach the log', () {
      final log = DiagnosticsLog(now: () => DateTime.utc(2026, 12, 26));
      // Message content, credentials and identifiers in the code slot.
      log.record(DiagnosticCategory.error, messageSentinel);
      log.record(DiagnosticCategory.error, 'Bearer $bearerSentinel');
      log.record(DiagnosticCategory.error, emailSentinel);
      log.record(DiagnosticCategory.error, phoneIntlSentinel);
      log.record(DiagnosticCategory.error, jwtSentinel);
      log.record(DiagnosticCategory.error, accessSentinel.toUpperCase());
      // Sentinels in the correlation slot.
      log.record(
        DiagnosticCategory.network,
        'rate_limited',
        correlationId: messageSentinel,
      );
      log.record(
        DiagnosticCategory.network,
        'rate_limited',
        correlationId: emailSentinel,
      );
      log.record(
        DiagnosticCategory.network,
        'rate_limited',
        correlationId: 'req-1-$bearerSentinel',
      );
      // One fully legitimate event survives verbatim.
      log.record(
        DiagnosticCategory.sync,
        'outbox_queued',
        correlationId: 'req-42-zz99',
        count: 4,
      );

      final serialized = jsonEncode([for (final e in log.events) e.toJson()]);
      expectNoSentinels(serialized, reason: 'log events');
      expectNoSentinels(log.codeHistogram.keys.join(','), reason: 'histogram');
      expect(log.events.where((e) => e.code == 'redacted_code').length, 6);
      expect(
        log.events
            .where((e) => e.code == 'rate_limited')
            .every((e) => e.correlationId == null),
        isTrue,
      );
      final legit = log.events.last;
      expect(legit.code, 'outbox_queued');
      expect(legit.correlationId, 'req-42-zz99');
      expect(legit.count, 4);
    });

    test('sanitizers accept machine shapes, reject everything else', () {
      expect(sanitizeDiagnosticCode('rate_limited'), 'rate_limited');
      expect(sanitizeDiagnosticCode('sync.v2-retry'), 'sync.v2-retry');
      expect(sanitizeDiagnosticCode(messageSentinel), 'redacted_code');
      expect(sanitizeDiagnosticCode(''), 'redacted_code');
      expect(sanitizeDiagnosticCode('a' * 65), 'redacted_code');
      expect(sanitizeCorrelationId('req-3-x7k2'), 'req-3-x7k2');
      expect(sanitizeCorrelationId(null), isNull);
      expect(sanitizeCorrelationId(messageSentinel), isNull);
      expect(sanitizeCorrelationId('req-3'), isNull);
      expect(sanitizeCorrelationId('req-x-abc'), isNull);
    });
  });

  group('MA58 snapshot channel sentinels', () {
    DiagnosticsSnapshot hostileSnapshot(DiagnosticsLog log) =>
        DiagnosticsSnapshot(
          // Every caller-supplied string carries a sentinel.
          appVersion: messageSentinel,
          generatedAt: DateTime.utc(2026, 12, 26, 10),
          connectionState: 'Bearer $bearerSentinel',
          environment: emailSentinel,
          counts: const {
            'conversations': 12,
            messageSentinel: 1,
            emailSentinel: 2,
            phoneIntlSentinel: 3,
          },
          events: log.events,
          lastSyncAgeSeconds: 60,
        );

    test('exportText and toJson contain no sentinel, keep safe fields', () {
      final log = DiagnosticsLog(now: () => DateTime.utc(2026, 12, 26));
      log.recordError(messageSentinel, correlationId: emailSentinel);
      log.recordError('rate_limited', correlationId: 'req-9-zz11');
      final snapshot = hostileSnapshot(log);

      final text = snapshot.exportText();
      expectNoSentinels(text, reason: 'exportText');
      expectNoSentinels(jsonEncode(snapshot.toJson()), reason: 'toJson');
      expect(text, contains('"app": "Adda"'));
      expect(text, contains('"appVersion": "redacted"'));
      expect(text, contains('"connectionState": "redacted_code"'));
      expect(text, contains('"environment": "redacted_code"'));
      expect(text, contains('"conversations": 12'));
      expect(text, contains('redacted_count_'));
      expect(text, contains('"rate_limited": 1'));
      expect(text, contains('req-9-zz11'));
      expect(text, contains('no message text'));
    });

    test('crash reporter: sentinel error message/stack never recorded', () {
      final log = DiagnosticsLog(now: () => DateTime.utc(2026, 12, 26));
      final reporter = LocalOnlyCrashReporter(log);
      reporter.report(
        StateError('$messageSentinel token=$accessSentinel'),
        StackTrace.fromString('frame $emailSentinel $phoneIntlSentinel'),
      );
      reporter.report(
        FormatException(messageSentinel),
        StackTrace.fromString(jwtSentinel),
      );
      expect(reporter.isEnabled, isFalse);
      expect(log.events.map((e) => e.code), [
        'uncaught_stateerror',
        'uncaught_formatexception',
      ]);
      final snapshot = DiagnosticsSnapshot(
        appVersion: '0.1.0+1',
        generatedAt: DateTime.utc(2026, 12, 26),
        connectionState: 'offline',
        environment: 'lab',
        counts: const {},
        events: log.events,
      );
      expectNoSentinels(snapshot.exportText(), reason: 'crash export');
    });

    testWidgets('screen preview is sentinel-free and equals export', (
      tester,
    ) async {
      final log = DiagnosticsLog(now: () => DateTime.utc(2026, 12, 26));
      log.recordError(messageSentinel, correlationId: bearerSentinel);
      final snapshot = hostileSnapshot(log);
      await tester.pumpWidget(
        MaterialApp(home: DiagnosticsScreen(snapshotBuilder: () => snapshot)),
      );
      final preview = tester.widget<SelectableText>(
        find.byType(SelectableText),
      );
      expect(preview.data, snapshot.exportText());
      expectNoSentinels(preview.data!, reason: 'screen preview');
      expect(find.textContaining('SENTINEL58'), findsNothing);
      expect(find.textContaining('secret place'), findsNothing);
    });
  });

  group('MA58 known gaps (bugs, not blessed behaviour)', () {
    // BUG: _phonePattern only matches contiguous international
    // (+8801…) and 3-3/4-4 dashed forms. The local Bangladeshi
    // formats users actually write — 01712345678, 01712-345678,
    // +880 1712-345678 — pass through redactText untouched.
    // Un-skip once the pattern covers them.
    test('local-format phone numbers are redacted', () {
      for (final phone in [
        '01712345678',
        '01712-345678',
        '01712 345678',
        '+880 1712-345678',
      ]) {
        expect(
          redactText('call $phone end'),
          isNot(contains(phone)),
          reason: phone,
        );
      }
    });

    // BUG: DiagnosticsSnapshot.toJson re-sanitizes appVersion,
    // connectionState, environment and count keys, but trusts
    // event code/correlationId as-is. Events normally come from
    // DiagnosticsLog (sanitized), yet DiagnosticEvent's public
    // const constructor lets any caller inject free text that
    // redactText will not scrub (plain message words).
    // Un-skip once snapshot export re-sanitizes events.
    test('directly constructed events are re-sanitized on export', () {
      final snapshot = DiagnosticsSnapshot(
        appVersion: '0.1.0+1',
        generatedAt: DateTime.utc(2026, 12, 26),
        connectionState: 'offline',
        environment: 'lab',
        counts: const {},
        events: [
          DiagnosticEvent(
            at: DateTime.utc(2026, 12, 26),
            category: DiagnosticCategory.error,
            code: messageSentinel,
            correlationId: emailSentinel,
          ),
        ],
      );
      expectNoSentinels(snapshot.exportText(), reason: 'direct event export');
    });
  });
}
