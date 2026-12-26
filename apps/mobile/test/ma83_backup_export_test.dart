// MA83 — backup/export/deletion/diagnostics-export honesty.
//
// Pins: backup + export are preview-only (counts only, no
// file, no cloud copy, no server export, nothing restorable),
// account deletion is unavailable and deletes nothing, local
// purge is never account deletion/server erasure (and a failed
// purge never claims success), summary keys cannot smuggle
// text/identifiers into the counts preview, diagnostics copy
// is gated by a redaction warning and copies exactly the
// previewed redacted text, EN+BN copy, and >=48dp targets /
// semantics / no overflow at 360x720 with 2.5x text.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/diagnostics.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/m04/settings.dart';
import 'package:orbit/m04/storage.dart';

void _phone(WidgetTester t) {
  t.view.physicalSize = const Size(360, 720);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
}

Widget _app(Widget child, {AppLanguage language = AppLanguage.english}) =>
    MaterialApp(
      key: ValueKey('ma83-$language'),
      locale: language.locale,
      supportedLocales: const [Locale('en'), Locale('bn')],
      localizationsDelegates: const [
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
      builder: (context, page) => AddaStringsScope(
        language: language,
        child: MediaQuery(
          data: MediaQuery.of(
            context,
          ).copyWith(textScaler: const TextScaler.linear(2.5)),
          child: page!,
        ),
      ),
      home: child,
    );

void _expect48(WidgetTester t, Finder finder, String reason) {
  expect(finder, findsWidgets, reason: reason);
  for (final e in finder.evaluate()) {
    final size = t.getSize(find.byWidget(e.widget));
    expect(size.height, greaterThanOrEqualTo(48), reason: reason);
    expect(size.width, greaterThanOrEqualTo(48), reason: reason);
  }
}

Future<void> _tapVisible(WidgetTester t, Finder finder) async {
  await t.scrollUntilVisible(
    finder,
    200,
    scrollable: find.byType(Scrollable).first,
  );
  await t.pumpAndSettle();
  await t.tap(finder);
  await t.pumpAndSettle();
}

class _FailingDeleteBackend extends InMemoryStorageBackend {
  @override
  Future<void> delete(String key) async => throw StateError('no delete');
}

void main() {
  test('audit: backup/export preview, deletion unavailable', () {
    final backup = auditEntry('backup');
    expect(backup.capability, SettingCapability.unavailable);
    expect(backup.honestLabel, contains('not available yet'));
    expect(backup.honestLabel, contains('no backup file or cloud copy'));
    expect(backup.honestLabel, contains('nothing can be restored'));
    final export = auditEntry('export');
    expect(export.capability, SettingCapability.previewOnly);
    expect(export.honestLabel, contains('no file is created'));
    expect(export.honestLabel, contains('no server export'));
    expect(
      auditEntry('deleteAccount').capability,
      SettingCapability.unavailable,
    );
    expect(
      auditEntry('diagnostics').honestLabel,
      contains('nothing sent automatically'),
    );
  });

  testWidgets('EN data controls: preview-only, counts sanitized, '
      'deletion deletes nothing, purge != erasure', (t) async {
    _phone(t);
    final semantics = t.ensureSemantics();
    var localDeletes = 0;
    await t.pumpWidget(
      _app(
        DataControlsScreen(
          localSummary: () => {
            'Conversations': 2,
            'secret message text +8801712345678': -5,
          },
          onDeleteLocalData: () async => localDeletes++,
        ),
      ),
    );
    await t.pumpAndSettle();
    expect(t.takeException(), isNull);
    _expect48(t, find.byType(ListTile), 'data rows >=48dp');
    expect(find.bySemanticsLabel(RegExp('Backup')), findsWidgets);
    expect(find.textContaining('no backup file or cloud copy'), findsOneWidget);

    await _tapVisible(t, find.text('Backup (preview)'));
    expect(find.textContaining('nothing is uploaded'), findsOneWidget);
    expect(find.textContaining('nothing to restore'), findsOneWidget);
    _expect48(t, find.widgetWithText(TextButton, 'Done'), 'done >=48dp');
    await t.tap(find.text('Done'));
    await t.pumpAndSettle();

    await _tapVisible(t, find.text('Export summary (preview)'));
    expect(find.textContaining('Conversations: 2'), findsOneWidget);
    // Hostile key never renders; negative count clamps to 0.
    expect(find.textContaining('secret message'), findsNothing);
    expect(find.textContaining('8801712345678'), findsNothing);
    expect(find.textContaining('Other count: 0'), findsOneWidget);
    expect(find.textContaining('creates no file'), findsOneWidget);
    expect(find.textContaining('no message text'), findsOneWidget);
    expect(
      find.textContaining('Server export is not available yet'),
      findsOneWidget,
    );
    await t.tap(find.text('Done'));
    await t.pumpAndSettle();

    await _tapVisible(t, find.text('Delete account'));
    expect(find.textContaining('deletes nothing'), findsOneWidget);
    _expect48(
      t,
      find.widgetWithText(FilledButton, 'I understand'),
      'confirm >=48dp',
    );
    await t.tap(find.text('I understand'));
    await t.pumpAndSettle();
    expect(find.textContaining('Nothing was deleted'), findsOneWidget);
    expect(localDeletes, 0);
    await t.pump(const Duration(seconds: 10));
    await t.pumpAndSettle();

    await _tapVisible(t, find.text('Delete data on this device'));
    expect(
      find.textContaining('does not delete your account or erase'),
      findsOneWidget,
    );
    await t.tap(find.text('Delete local data'));
    await t.pumpAndSettle();
    expect(localDeletes, 1);
    expect(
      find.textContaining('Local data deleted from this device'),
      findsOneWidget,
    );
    expect(find.textContaining('Account deleted'), findsNothing);
    expect(t.takeException(), isNull);
    semantics.dispose();
  });

  testWidgets('BN data controls render Bangla honesty copy', (t) async {
    _phone(t);
    await t.pumpWidget(
      _app(
        DataControlsScreen(
          localSummary: () => {'Conversations': 3},
          onDeleteLocalData: () async {},
        ),
        language: AppLanguage.bangla,
      ),
    );
    await t.pumpAndSettle();
    expect(t.takeException(), isNull);
    expect(find.text('ব্যাকআপ (প্রিভিউ)'), findsOneWidget);
    expect(find.textContaining('কোনো ব্যাকআপ ফাইল'), findsWidgets);
    expect(find.text('Export summary (preview)'), findsNothing);
    expect(find.text('Delete account'), findsNothing);

    await _tapVisible(t, find.text('রপ্তানি সারাংশ (প্রিভিউ)'));
    expect(find.textContaining('কথোপকথন: ৩'), findsOneWidget);
    expect(find.textContaining('কোনো ফাইল তৈরি করে না'), findsOneWidget);
    expect(find.textContaining('সার্ভার রপ্তানি এখনো'), findsWidgets);
    await t.tap(find.text('সম্পন্ন'));
    await t.pumpAndSettle();

    await _tapVisible(t, find.text('অ্যাকাউন্ট মুছুন'));
    expect(find.textContaining('কিছুই মোছা হবে না'), findsOneWidget);
    await t.tap(find.text('আমি বুঝেছি'));
    await t.pumpAndSettle();
    expect(find.textContaining('কিছু মোছা হয়নি'), findsOneWidget);
    expect(t.takeException(), isNull);
  });

  testWidgets('diagnostics copy is warning-gated and exact; BN chrome', (
    t,
  ) async {
    _phone(t);
    final semantics = t.ensureSemantics();
    String? clipboard;
    t.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'Clipboard.setData') {
          clipboard = (call.arguments as Map)['text'] as String?;
        }
        return null;
      },
    );
    addTearDown(
      () => t.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        null,
      ),
    );
    final snapshot = DiagnosticsSnapshot(
      appVersion: '0.1.0+1',
      generatedAt: DateTime.utc(2026, 12, 26),
      connectionState: 'preview',
      environment: 'lab',
      counts: const {'conversations': 2},
      events: const [],
    );
    await t.pumpWidget(
      _app(DiagnosticsScreen(snapshotBuilder: () => snapshot)),
    );
    await t.pumpAndSettle();
    expect(t.takeException(), isNull);
    expect(find.text('Check before sharing'), findsOneWidget);
    expect(
      find.textContaining('Nothing is sent automatically'),
      findsOneWidget,
    );

    await _tapVisible(t, find.text('Copy diagnostics'));
    // Warning first: nothing copied yet.
    expect(clipboard, isNull);
    expect(
      find.textContaining('anyone you paste it to can read'),
      findsOneWidget,
    );
    expect(find.textContaining('Copying sends nothing'), findsOneWidget);
    _expect48(t, find.byType(FilledButton), 'copy confirm >=48dp');
    await t.tap(find.text('Cancel'));
    await t.pumpAndSettle();
    expect(clipboard, isNull);

    await _tapVisible(t, find.text('Copy diagnostics'));
    await t.tap(find.widgetWithText(FilledButton, 'Copy diagnostics'));
    await t.pumpAndSettle();
    expect(clipboard, snapshot.exportText());
    expect(clipboard, contains('no message text'));
    expect(clipboard, isNot(contains('8801712345678')));
    expect(find.text('Diagnostics copied'), findsOneWidget);
    expect(find.bySemanticsLabel(RegExp('Clear events')), findsWidgets);
    expect(t.takeException(), isNull);
    semantics.dispose();

    // Bangla chrome; exported JSON stays codes/counts only.
    await t.pumpWidget(
      _app(
        DiagnosticsScreen(snapshotBuilder: () => snapshot),
        language: AppLanguage.bangla,
      ),
    );
    await t.pumpAndSettle();
    expect(find.text('ডায়াগনস্টিকস'), findsWidgets);
    expect(find.textContaining('শেয়ার করার আগে দেখুন'), findsWidgets);
    expect(find.text('Copy diagnostics'), findsNothing);
    await _tapVisible(t, find.text('ডায়াগনস্টিকস কপি করুন'));
    expect(find.textContaining('কপি করলে কিছু পাঠানো হয় না'), findsOneWidget);
    await t.tap(find.text('বাতিল'));
    await t.pumpAndSettle();
    expect(t.takeException(), isNull);
  });

  testWidgets('storage clear: failure never claims cleared; '
      'success is device-only, not erasure (EN+BN)', (t) async {
    _phone(t);
    await t.pumpWidget(
      _app(
        Scaffold(
          body: StorageSettingsScreen(
            store: AccountLocalStore(_FailingDeleteBackend()),
            accountId: 'me',
          ),
        ),
      ),
    );
    await t.pumpAndSettle();
    expect(t.takeException(), isNull);
    await _tapVisible(t, find.text('Clear local data'));
    expect(find.textContaining('does not delete your account'), findsOneWidget);
    _expect48(t, find.widgetWithText(FilledButton, 'Clear'), '>=48dp');
    await t.tap(find.widgetWithText(FilledButton, 'Clear'));
    await t.pumpAndSettle();
    expect(find.text('Clearing local data did not finish'), findsOneWidget);
    expect(find.textContaining('may still be on this device'), findsOneWidget);
    expect(find.text('Local data cleared for all accounts'), findsNothing);

    await t.pumpWidget(
      _app(
        Scaffold(
          body: StorageSettingsScreen(
            store: AccountLocalStore(InMemoryStorageBackend()),
            accountId: 'me',
          ),
        ),
        language: AppLanguage.bangla,
      ),
    );
    await t.pumpAndSettle();
    expect(find.textContaining('এনক্রিপ্ট করা নয়'), findsOneWidget);
    await _tapVisible(t, find.text('লোকাল ডেটা মুছুন'));
    expect(find.textContaining('সার্ভারে কিছু মুছে ফেলে না'), findsOneWidget);
    await t.tap(find.widgetWithText(FilledButton, 'মুছুন'));
    await t.pumpAndSettle();
    expect(find.text('সব অ্যাকাউন্টের লোকাল ডেটা মোছা হয়েছে'), findsOneWidget);
    expect(find.textContaining('অ্যাকাউন্ট মোছা হয়নি'), findsOneWidget);
    expect(t.takeException(), isNull);
  });
}
