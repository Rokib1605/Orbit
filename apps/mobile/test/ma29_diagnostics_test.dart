import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/diagnostics.dart';
import 'package:orbit/m04/settings.dart';

void main() {
  group('MA29 diagnostics', () {
    test('codes and correlation ids are allowlist-sanitized', () {
      final log = DiagnosticsLog(now: () => DateTime.utc(2026, 12, 22));
      log.record(
        DiagnosticCategory.network,
        'rate_limited',
        correlationId: 'req-3-x7k2',
      );
      // A token or message passed as a "code" never reaches the log.
      log.record(DiagnosticCategory.error, 'Bearer abc.def.ghi');
      log.record(
        DiagnosticCategory.error,
        'hello this is a private message',
        correlationId: 'eyJhbGciOiJIUzI1NiJ9.payload.signature',
      );
      expect(log.events[0].code, 'rate_limited');
      expect(log.events[0].correlationId, 'req-3-x7k2');
      expect(log.events[1].code, 'redacted_code');
      expect(log.events[2].code, 'redacted_code');
      expect(log.events[2].correlationId, isNull);
    });

    test('ring is bounded and clearable (account switch hygiene)', () {
      final log = DiagnosticsLog(capacity: 3);
      for (var i = 0; i < 5; i++) {
        log.record(DiagnosticCategory.sync, 'sync_$i');
      }
      expect(log.events.map((e) => e.code), ['sync_2', 'sync_3', 'sync_4']);
      log.clear();
      expect(log.events, isEmpty);
    });

    test('redactText scrubs seeded secrets of every kind', () {
      const seeded = '''
Authorization: Bearer sk-live-1234567890abcdef
access_token=tok_abcdef123456 refresh_token: ref_987654321
push_token=fcm:APA91bExamplePushTokenValue1234567890
jwt eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIn0.signaturepart
private_key=-----BEGIN
location 23.810331, 90.412521 near home
contact rokib@example.com
blob aGVsbG8tdGhpcy1pcy1hLXZlcnktbG9uZy1ibG9iLXZhbHVlLTEyMzQ1Njc4OTA=
''';
      final out = redactText(seeded);
      for (final secret in [
        'sk-live-1234567890abcdef',
        'tok_abcdef123456',
        'ref_987654321',
        'APA91bExamplePushTokenValue1234567890',
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
        '23.810331',
        '90.412521',
        'rokib@example.com',
        'aGVsbG8tdGhpcy1pcy1hLXZlcnktbG9uZy1ibG9iLXZhbHVlLTEyMzQ1Njc4OTA',
      ]) {
        expect(out, isNot(contains(secret)), reason: secret);
      }
      expect(out, contains('[redacted]'));
    });

    test('export contains codes/counts only, seeded secrets absent', () {
      final log = DiagnosticsLog(now: () => DateTime.utc(2026, 12, 22, 10));
      log.recordError('rate_limited', correlationId: 'req-9-zz11');
      log.recordError('rate_limited', correlationId: 'req-10-zz12');
      log.record(DiagnosticCategory.sync, 'outbox_queued', count: 4);
      final snapshot = DiagnosticsSnapshot(
        appVersion: '0.1.0+1',
        generatedAt: DateTime.utc(2026, 12, 22, 10, 5),
        connectionState: 'offline',
        environment: 'lab',
        counts: const {'conversations': 12, 'unread': 3, 'outboxQueued': 4},
        events: log.events,
        lastSyncAgeSeconds: 300,
      );
      final text = snapshot.exportText();
      expect(text, contains('"appVersion": "0.1.0+1"'));
      expect(text, contains('"connectionState": "offline"'));
      expect(text, contains('"rate_limited": 2'));
      expect(text, contains('req-9-zz11'));
      expect(text, contains('no message text'));
      // Nothing resembling a credential or identifier is present.
      expect(text.toLowerCase(), isNot(contains('bearer')));
      expect(text, isNot(contains('@')));
    });

    test('crash reporter records type only, sends nothing', () {
      final log = DiagnosticsLog();
      final reporter = LocalOnlyCrashReporter(log);
      expect(reporter.isEnabled, isFalse);
      reporter.report(
        StateError('secret message text with token abc'),
        StackTrace.current,
      );
      expect(log.events.single.code, 'uncaught_stateerror');
      expect(log.events.single.toJson().toString(), isNot(contains('secret')));
    });

    testWidgets('screen previews exact export, copy + honest support', (
      tester,
    ) async {
      final snapshot = DiagnosticsSnapshot(
        appVersion: '0.1.0+1',
        generatedAt: DateTime.utc(2026, 12, 22),
        connectionState: 'preview',
        environment: 'lab',
        counts: const {'conversations': 2},
        events: const [],
      );
      await tester.pumpWidget(
        MaterialApp(home: DiagnosticsScreen(snapshotBuilder: () => snapshot)),
      );
      expect(find.text('Check before sharing'), findsOneWidget);
      expect(
        find.textContaining('Nothing is sent automatically'),
        findsOneWidget,
      );
      expect(find.textContaining('"conversations": 2'), findsOneWidget);
      expect(find.text('Copy diagnostics'), findsOneWidget);
      expect(find.textContaining('Crash reporting'), findsOneWidget);
      await tester.drag(find.byType(ListView), const Offset(0, -600));
      await tester.pumpAndSettle();
      expect(find.textContaining('Not available yet'), findsOneWidget);
    });

    testWidgets('help screen wires diagnostics only when provided', (
      tester,
    ) async {
      var opened = false;
      await tester.pumpWidget(
        MaterialApp(home: HelpAboutScreen(onDiagnostics: () => opened = true)),
      );
      await tester.tap(find.text('Diagnostics'));
      expect(opened, isTrue);
      await tester.pumpWidget(const MaterialApp(home: HelpAboutScreen()));
      expect(find.text('Diagnostics'), findsNothing);
      expect(
        auditEntry('diagnostics').capability,
        SettingCapability.workingLocal,
      );
      expect(
        auditEntry('diagnostics').honestLabel,
        contains('nothing sent automatically'),
      );
    });
  });
}
