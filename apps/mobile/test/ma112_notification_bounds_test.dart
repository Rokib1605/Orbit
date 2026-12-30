// MA112 — decideNotification sender/preview bounds.
// Even with both preview opt-ins, peer-controlled sender/
// preview must be bounded and shape-filtered before any
// lock-screen text is produced; malformed input fails
// closed to the content-free form. No push delivery is
// claimed or exercised here.
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m04/attachments.dart';
import 'package:orbit/m04/notifications.dart';

NotificationDecision decide(
  NotificationKind kind, {
  bool previews = true,
  String? sender,
  String? preview,
}) => decideNotification(
  kind: kind,
  prefs: NotificationPrefs(),
  permission: NotificationPermissionState.granted,
  previewsAllowed: previews,
  sender: sender,
  preview: preview,
  now: DateTime(2026, 12, 26, 12),
);

void main() {
  group('MA112 sender bounds', () {
    test('normal sender/preview unchanged with opt-in', () {
      expect(
        decide(
          NotificationKind.message,
          sender: 'Ayesha',
          preview: 'secret text',
        ).text,
        'Ayesha: secret text',
      );
      expect(
        decide(NotificationKind.call, sender: 'Ayesha').text,
        'Incoming call from Ayesha',
      );
    });

    test('sender is trimmed and rune-capped with ellipsis', () {
      final d = decide(
        NotificationKind.message,
        sender: '  ${'ক' * 100}  ',
        preview: 'hi',
      );
      expect(d.text, '${'ক' * maxNotificationSenderRunes}…: hi');
    });

    test('blank/control/bidi/oversized sender falls back to Someone', () {
      for (final bad in [
        '   ',
        'Ayesha\u0007',
        'Ayesha\nAdmin',
        '\u202eahseyA', // bidi override spoof
        'x' * 5000, // beyond raw-length scan cap
      ]) {
        expect(
          decide(NotificationKind.call, sender: bad).text,
          'Incoming call from Someone',
          reason: 'sender length ${bad.length}',
        );
        expect(
          decide(NotificationKind.message, sender: bad, preview: 'hi').text,
          'Someone: hi',
        );
      }
    });
  });

  group('MA112 preview bounds', () {
    test('preview is rune-capped with ellipsis', () {
      final d = decide(
        NotificationKind.message,
        sender: 'Ayesha',
        preview: 'a' * 500,
      );
      expect(d.text, 'Ayesha: ${'a' * maxNotificationPreviewRunes}…');
    });

    test('blank/control/bidi/oversized preview is content-free', () {
      for (final bad in [
        '   ',
        'hello\u0000world',
        'line1\nline2',
        'pay \u2066now\u2069',
        'a' * 20000, // beyond raw-length scan cap
      ]) {
        expect(
          decide(NotificationKind.message, sender: 'Ayesha', preview: bad).text,
          'Ayesha sent a message',
          reason: 'preview length ${bad.length}',
        );
        expect(
          decide(NotificationKind.meetup, preview: bad).text,
          'You have a meetup coming up in Adda',
        );
      }
    });

    test('meetup preview bounded the same way', () {
      expect(
        decide(NotificationKind.meetup, preview: 'b' * 300).text,
        'Meetup reminder: ${'b' * maxNotificationPreviewRunes}…',
      );
    });

    test('previews off stays content-free whatever the inputs', () {
      for (final kind in NotificationKind.values) {
        final d = decide(
          kind,
          previews: false,
          sender: 'Ayesha',
          preview: 'secret text',
        );
        expect(d.text, isNot(contains('Ayesha')), reason: '$kind');
        expect(d.text, isNot(contains('secret')), reason: '$kind');
      }
    });
  });
}
