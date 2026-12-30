import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m03/onboarding/onboarding.dart';
import 'package:orbit/m03/profile/profile.dart';
import 'package:orbit/m04/advanced_chat.dart';
import 'package:orbit/m04/settings.dart';

Future<void> pump(WidgetTester tester, Widget home) async {
  tester.view.physicalSize = const Size(360, 900);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(MaterialApp(home: home));
  await tester.pump();
}

void main() {
  test('audit classifies every control; nothing overclaims', () {
    final ids = settingsAudit.map((e) => e.id).toSet();
    expect(ids.length, settingsAudit.length);
    for (final id in [
      'appearance',
      'language',
      'notifications',
      'privacy',
      'previews',
      'blocked',
      'storage',
      'devices',
      'export',
      'deleteAccount',
      'appLock',
      'encryption',
    ]) {
      expect(ids, contains(id), reason: id);
    }
    // Blocked capabilities must say so in their label.
    expect(
      auditEntry('deleteAccount').capability,
      SettingCapability.unavailable,
    );
    expect(auditEntry('deleteAccount').honestLabel, contains('not available'));
    expect(auditEntry('encryption').honestLabel, contains('not active'));
    expect(
      auditEntry('language').capability,
      SettingCapability.workingLocal,
    ); // MA26 chrome localised
    expect(
      auditEntry('notifications').honestLabel,
      contains('push delivery not active'),
    );
    expect(auditEntry('storage').honestLabel, contains('not encrypted'));
  });

  testWidgets('privacy defaults hidden: last seen nobody', (tester) async {
    await pump(tester, const AdvancedPrivacyScreen());
    expect(find.text('Nobody'), findsOneWidget);
    expect(find.textContaining('hidden in preview'), findsOneWidget);
  });

  testWidgets('blocked list unblocks only after confirm', (tester) async {
    final blocked = {'rahim': 'Rahim'};
    await pump(
      tester,
      BlockedUsersScreen(
        blockedNames: () => blocked,
        onUnblock: blocked.remove,
      ),
    );
    expect(find.textContaining('Blocked on this device'), findsOneWidget);
    await tester.tap(find.text('Unblock'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(blocked, isNotEmpty);
    await tester.tap(find.text('Unblock'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Unblock'));
    await tester.pumpAndSettle();
    expect(blocked, isEmpty);
    expect(find.text('No one is blocked'), findsOneWidget);
  });

  testWidgets('export is counts-only; delete account deletes nothing', (
    tester,
  ) async {
    await pump(
      tester,
      DataControlsScreen(localSummary: () => {'Conversations': 3}),
    );
    await tester.tap(find.text('Export summary (preview)'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Conversations: 3'), findsOneWidget);
    expect(find.textContaining('no message text'), findsOneWidget);
    expect(find.textContaining('creates no file'), findsOneWidget);
    await tester.tap(find.text('Done'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Delete account'));
    await tester.pumpAndSettle();
    expect(find.textContaining('deletes nothing'), findsOneWidget);
    await tester.tap(find.text('I understand'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Nothing was deleted'), findsOneWidget);
    // Local wipe unavailable here is labelled, not tappable-fake.
    expect(
      find.textContaining('Not available from this screen'),
      findsOneWidget,
    );
  });

  testWidgets('help/about states version + honest status', (tester) async {
    await pump(tester, const HelpAboutScreen());
    expect(find.textContaining('Version 0.1.0+1'), findsOneWidget);
    expect(find.textContaining('not verified identity'), findsOneWidget);
    expect(find.textContaining('not active yet'), findsWidgets);
  });

  testWidgets('settings rows wired + honest subtitles', (tester) async {
    var privacy = 0, blocked = 0, data = 0, help = 0;
    await pump(
      tester,
      Scaffold(
        body: SettingsScreen(
          prefs: AppearancePrefs(),
          onPrivacy: () => privacy++,
          onBlocked: () => blocked++,
          onDataControls: () => data++,
          onHelpAbout: () => help++,
        ),
      ),
    );
    expect(find.textContaining('push delivery not active'), findsOneWidget);
    expect(find.textContaining('some screens still English'), findsOneWidget);
    await tester.scrollUntilVisible(find.text('Privacy'), 200);
    await tester.tap(find.text('Privacy'));
    await tester.scrollUntilVisible(find.text('Blocked accounts'), 200);
    await tester.tap(find.text('Blocked accounts'));
    await tester.scrollUntilVisible(find.text('Your data'), 200);
    await tester.tap(find.text('Your data'));
    await tester.scrollUntilVisible(find.text('Help & about'), 200);
    await tester.tap(find.text('Help & about'));
    expect([privacy, blocked, data, help], [1, 1, 1, 1]);
  });
}
