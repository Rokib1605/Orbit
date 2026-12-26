// MA79 — media honesty labels (attachments / media / voice /
// avatar / moments), EN + BN.
//
// Pins: no upload/E2EE/delivery/sync claims while flags are
// off; synthetic/local/not-encrypted labels render in Bangla
// (they were English-only constants, and voice/file viewer
// states had no synthetic label at all); blocked media
// reasons + validation errors render in Bangla with the
// queue action disabled; the Saved & Moments footer no
// longer claims sync applies on reconnect (fake transport);
// semantics (completed attachment card is a named button,
// speed control names itself, decorative avatars/icons
// excluded, headers) and >=48dp targets at 360dp with large
// (2x) text. Blocked/hidden-sender exclusion from Moments
// itself is pinned by MA70 (store.bookmarks); avatar has no
// upload affordance or photo claim (generated initials /
// portrait, local-preview bio, preview edit).
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/chrome_l10n.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/m03/components/design.dart' show orbitTheme;
import 'package:orbit/m03/components/sections.dart';
import 'package:orbit/m03/profile/profile.dart';
import 'package:orbit/m04/advanced_chat.dart';
import 'package:orbit/m04/attachments.dart';
import 'package:orbit/m04/design_tokens.dart' show AddaAvatar;
import 'package:orbit/m04/media.dart';
import 'package:orbit/m04/voice.dart';

void _phone(WidgetTester t) {
  t.view.physicalSize = const Size(360, 720);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
}

Widget _app(Widget child, {AppLanguage language = AppLanguage.bangla}) =>
    MaterialApp(
      theme: orbitTheme(Brightness.light),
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
          ).copyWith(textScaler: const TextScaler.linear(2)),
          child: page!,
        ),
      ),
      home: Scaffold(body: SafeArea(child: child)),
    );

void _expect48(WidgetTester t, Finder finder, String reason) {
  expect(finder, findsWidgets, reason: reason);
  for (final e in finder.evaluate()) {
    final size = t.getSize(find.byWidget(e.widget));
    expect(size.height, greaterThanOrEqualTo(48), reason: reason);
    expect(size.width, greaterThanOrEqualTo(48), reason: reason);
  }
}

AttachmentManifest _manifest({
  AttachmentKind kind = AttachmentKind.photo,
  String name = 'sample.jpg',
  String mime = 'image/jpeg',
}) => AttachmentManifest(
  kind: kind,
  name: name,
  mimeType: mime,
  sizeBytes: 1000,
  width: kind == AttachmentKind.photo ? 800 : null,
  height: kind == AttachmentKind.photo ? 600 : null,
  duration: kind == AttachmentKind.voice ? const Duration(seconds: 12) : null,
);

AttachmentTransfer _transfer({
  TransferState state = TransferState.completed,
  TransferDirection direction = TransferDirection.upload,
}) => AttachmentTransfer(
  clientId: 'a1',
  room: 'r1',
  direction: direction,
  manifest: _manifest(),
  state: state,
  createdAt: DateTime.utc(2026, 12, 26),
);

void main() {
  group('MA79 label helpers', () {
    test('English byte-identical to existing constants/getters', () {
      expect(mediaSyntheticLabel(), syntheticTransferLabel);
      expect(mediaSyntheticLabel(download: true), syntheticDownloadLabel);
      expect(
        mediaEncryptionLabel(),
        AttachmentEncryptionState.syntheticUnencrypted.label,
      );
      expect(syntheticVoiceLabelFor(), syntheticVoiceLabel);
      expect(attachmentKindLabel('voice'), 'Voice note (synthetic)');
      for (final state in TransferState.values) {
        for (final download in [false, true]) {
          final t = _transfer(
            state: state,
            direction: download
                ? TransferDirection.download
                : TransferDirection.upload,
          )..progress = 0.4;
          expect(
            transferStateLabel(state.name, download: download, percent: 40),
            t.stateLabel,
            reason: '$state/$download',
          );
        }
      }
    });

    test('Bangla labels say synthetic/not uploaded/not encrypted', () {
      expect(mediaSyntheticLabel(bangla: true), contains('আপলোড হয়নি'));
      expect(
        mediaSyntheticLabel(bangla: true, download: true),
        contains('কোনো ফাইল আনা হয়নি'),
      );
      expect(mediaEncryptionLabel(bangla: true), contains('এনক্রিপ্ট করা নয়'));
      expect(syntheticVoiceLabelFor(bangla: true), contains('কৃত্রিম'));
      expect(syntheticPlaybackLabelFor(bangla: true), contains('কৃত্রিম'));
      expect(
        transferStateLabel('completed', bangla: true),
        contains('আপলোড হয়নি'),
      );
      expect(
        transferStateLabel('active', bangla: true, percent: 40),
        contains('৪০%'),
      );
      // Unknown state fails honest, never to a claim.
      expect(
        transferStateLabel('bogus', bangla: true),
        mediaSyntheticLabel(bangla: true),
      );
      for (final kind in ['photo', 'video', 'file', 'voice']) {
        expect(
          attachmentKindLabel(kind, bangla: true),
          isNot(attachmentKindLabel(kind)),
          reason: kind,
        );
      }
    });

    test('blocked safety reasons carry codes and render in Bangla', () {
      final blocked = assessMediaSafety(
        _manifest(name: 'evil.apk', mime: 'application/pdf'),
      );
      expect(blocked.level, MediaSafetyLevel.blocked);
      expect(blocked.reasonCodes, contains('dangerous_ext:.apk'));
      final bn = mediaSafetyReasonLabel(
        blocked.reasonCodes.first,
        blocked.reasons.first,
        bangla: true,
      );
      expect(bn, contains('পাঠানো যাবে না'));
      expect(bn, isNot(contains('cannot be sent')));
      // English and unknown codes keep the exact reason.
      expect(
        mediaSafetyReasonLabel('dangerous_ext:.apk', blocked.reasons.first),
        blocked.reasons.first,
      );
      expect(
        mediaSafetyReasonLabel('new_code', 'New reason', bangla: true),
        'New reason',
      );
      final archive = assessMediaSafety(
        _manifest(
          kind: AttachmentKind.file,
          name: 'notes.zip',
          mime: 'application/zip',
        ),
      );
      expect(archive.reasonCodes, ['archive']);
    });

    test('validation errors and voice notices render in Bangla', () {
      expect(
        localizedManifestError('File is empty', bangla: true),
        'ফাইলটি খালি',
      );
      expect(
        localizedManifestError(
          'Too large for the server: 30 MB (server limit 25 MB)',
          bangla: true,
        ),
        contains('সার্ভারের সীমা 25 MB'),
      );
      expect(localizedManifestError('File is empty'), 'File is empty');
      expect(
        localizedVoiceNotice('Voice note cancelled.', bangla: true),
        'ভয়েস নোট বাতিল করা হয়েছে।',
      );
      // Unknown gateway notice: generic honest BN, no raw EN.
      final unknown = localizedVoiceNotice(
        'Native recorder exploded',
        bangla: true,
      );
      expect(unknown, contains('কিছু রেকর্ড বা আপলোড হয়নি'));
      expect(unknown, isNot(contains('exploded')));
    });

    test('moments empty hint is local-only in both languages', () {
      expect(
        emptyStateCopy(EmptyKind.moments).hint,
        contains('on this phone only — not shared or uploaded'),
      );
      expect(
        emptyStateCopy(EmptyKind.moments, bangla: true).hint,
        contains('শুধু এই ফোনে'),
      );
    });

    test('source audit: old claim/English-only copy is gone', () {
      final advanced = File('lib/m04/advanced_chat.dart').readAsStringSync();
      expect(advanced, isNot(contains('Saved sync is queued')));
      expect(advanced, contains('nothing is synced, shared or'));
      final media = File('lib/m04/media.dart').readAsStringSync();
      expect(media, isNot(contains("'File preview unavailable'")));
      expect(media, contains('no audio fetched or played'));
      for (final path in [
        'lib/m04/attachments.dart',
        'lib/m04/media.dart',
        'lib/m04/voice.dart',
        'lib/m04/advanced_chat.dart',
        'lib/chrome_l10n.dart',
      ]) {
        final src = File(path).readAsStringSync().toLowerCase();
        // E2EE may only appear negated / as a gated boundary.
        expect(src, isNot(contains('end-to-end encrypted')), reason: path);
        expect(src, isNot(contains('delivered successfully')), reason: path);
        expect(src, isNot(contains('uploaded successfully')), reason: path);
      }
    });
  });

  group('MA79 widgets 360dp large text', () {
    testWidgets('BN attachment card: labels, button semantics, viewer', (
      t,
    ) async {
      final handle = t.ensureSemantics();
      _phone(t);
      await t.pumpWidget(
        _app(ListView(children: [AttachmentCard(transfer: _transfer())])),
      );
      await t.pumpAndSettle();
      expect(find.textContaining('কৃত্রিম আউটবক্সে'), findsOneWidget);
      expect(find.textContaining('আপলোড হয়নি'), findsWidgets);
      expect(find.textContaining('এনক্রিপ্ট করা নয়'), findsOneWidget);
      expect(find.textContaining('Not encrypted'), findsNothing);
      final card = t.getSemantics(
        find.bySemanticsLabel(RegExp('ছবি সংযুক্তি sample.jpg')),
      );
      expect(card.flagsCollection.isButton, isTrue);
      await t.tap(find.byType(AttachmentCard));
      await t.pumpAndSettle();
      // Viewer placeholder is synthetic/not-fetched in Bangla.
      expect(find.textContaining('কোনো ছবি আনা হয়নি'), findsOneWidget);
      expect(find.textContaining('এনক্রিপ্ট করা নয়'), findsOneWidget);
      expect(t.takeException(), isNull);
      handle.dispose();
    });

    testWidgets('BN paused card actions are Bangla and >=48dp', (t) async {
      _phone(t);
      final q = AttachmentQueue(accountId: 'me');
      final transfer = q.enqueue(_transfer(state: TransferState.paused));
      expect(transfer.state, TransferState.paused);
      await t.pumpWidget(
        _app(
          ListView(
            children: [AttachmentCard(transfer: transfer, queue: q)],
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('থামানো আছে'), findsOneWidget);
      _expect48(
        t,
        find.ancestor(
          of: find.text('আবার শুরু করুন'),
          matching: find.byWidgetPredicate((w) => w is ButtonStyleButton),
        ),
        'resume',
      );
      _expect48(
        t,
        find.ancestor(
          of: find.text('বাতিল করুন'),
          matching: find.byWidgetPredicate((w) => w is ButtonStyleButton),
        ),
        'cancel',
      );
      expect(t.takeException(), isNull);
    });

    testWidgets('BN preview sheet blocks dangerous file in Bangla', (t) async {
      _phone(t);
      await t.pumpWidget(
        _app(
          ListView(
            children: [
              AttachmentPreviewSheet(
                picked: Picked(
                  _manifest(name: 'evil.apk', mime: 'application/pdf'),
                  'synthetic://x',
                ),
                onRemove: () {},
                onReplace: () {},
                onSendSynthetic: (_) {},
              ),
            ],
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.textContaining('পাঠানো যাবে না'), findsWidgets);
      expect(find.textContaining('cannot be sent'), findsNothing);
      expect(find.textContaining('এনক্রিপ্ট করা নয়'), findsOneWidget);
      final queue = t.widget<FilledButton>(
        find.widgetWithText(FilledButton, 'কৃত্রিম পাঠানো সারিতে রাখুন'),
      );
      expect(queue.onPressed, isNull);
      _expect48(
        t,
        find.ancestor(
          of: find.text('সরান'),
          matching: find.byWidgetPredicate((w) => w is ButtonStyleButton),
        ),
        'remove',
      );
      expect(t.takeException(), isNull);
    });

    testWidgets('BN media viewer voice/file + storage panel', (t) async {
      _phone(t);
      await t.pumpWidget(
        _app(
          MediaViewerScreen(
            manifest: _manifest(
              kind: AttachmentKind.voice,
              name: 'note.ogg',
              mime: 'audio/ogg',
            ),
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(
        find.textContaining('কোনো অডিও আনা বা চালানো হয়নি'),
        findsOneWidget,
      );
      expect(t.takeException(), isNull);

      final q = AttachmentQueue(accountId: 'a1');
      q.enqueue(_transfer(direction: TransferDirection.download));
      await t.pumpWidget(
        _app(ListView(children: [MediaStoragePanel(queue: q)])),
      );
      await t.pumpAndSettle();
      expect(find.textContaining('মিডিয়া ক্যাশ (কৃত্রিম)'), findsOneWidget);
      expect(find.textContaining('আসল ফাইল সংরক্ষিত হয় না'), findsOneWidget);
      _expect48(
        t,
        find.ancestor(
          of: find.text('ডাউনলোড করা মিডিয়া ক্যাশ মুছুন'),
          matching: find.byWidgetPredicate((w) => w is ButtonStyleButton),
        ),
        'clear cache',
      );
      expect(t.takeException(), isNull);
    });

    testWidgets('BN voice bubble: tooltips, speed semantics, 48dp', (t) async {
      final handle = t.ensureSemantics();
      _phone(t);
      final player = VoicePlayerController();
      await t.pumpWidget(
        _app(
          ListView(
            children: [
              VoiceBubble(
                clip: VoiceClip(
                  id: 'w1',
                  duration: const Duration(seconds: 12),
                  waveform: syntheticWaveform(seed: 3),
                  sizeBytes: 49152,
                ),
                player: player,
                senderName: 'Rahim',
              ),
            ],
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('শুধু কৃত্রিম প্লেব্যাক'), findsOneWidget);
      expect(find.byTooltip('ভয়েস নোট চালান'), findsOneWidget);
      expect(
        find.bySemanticsLabel(RegExp('Rahim.*ভয়েস বার্তা')),
        findsOneWidget,
      );
      expect(find.bySemanticsLabel(RegExp('প্লেব্যাকের গতি')), findsOneWidget);
      _expect48(t, find.byType(IconButton), 'voice icon buttons');
      expect(
        t.getSize(find.byType(VoiceWaveform)).height,
        greaterThanOrEqualTo(48),
      );
      expect(t.takeException(), isNull);
      handle.dispose();
    });

    testWidgets('BN voice panel: synthetic record to preview labels', (
      t,
    ) async {
      _phone(t);
      final c = VoiceRecorderController();
      await t.pumpWidget(
        _app(
          ListView(
            children: [
              VoiceNotePanel(
                room: 'r1',
                controller: c,
                player: VoicePlayerController(),
                queue: AttachmentQueue(accountId: 'test'),
              ),
            ],
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('ভয়েস নোট'), findsOneWidget);
      expect(find.textContaining('মাইক্রোফোনে রেকর্ড হয় না'), findsOneWidget);
      _expect48(
        t,
        find.ancestor(
          of: find.text('রেকর্ড করুন (কৃত্রিম)'),
          matching: find.byWidgetPredicate((w) => w is ButtonStyleButton),
        ),
        'record',
      );
      await t.tap(find.text('রেকর্ড করুন (কৃত্রিম)'));
      await t.pump();
      await c.tick(const Duration(seconds: 4));
      await t.pump();
      expect(find.textContaining('লক করা'), findsWidgets);
      expect(find.byTooltip('রেকর্ডিং মুছুন'), findsOneWidget);
      await t.tap(find.text('প্রিভিউ'));
      await t.pumpAndSettle();
      expect(find.text('ভয়েস নোটের প্রিভিউ'), findsOneWidget);
      expect(find.textContaining('আপলোড হয়নি'), findsWidgets);
      expect(find.textContaining('এনক্রিপ্ট করা নয়'), findsOneWidget);
      expect(find.byTooltip('ভয়েস নোট মুছুন'), findsOneWidget);
      expect(t.takeException(), isNull);
    });

    testWidgets('BN saved moments: local footer, menu, subtitle', (t) async {
      _phone(t);
      final c = SavedMomentsController();
      await c.save(
        SavedItem(
          id: 'm1',
          room: 'friday',
          roomTitle: 'Friday Adda',
          sender: 'nila',
          senderName: 'Nila',
          text: 'Lake at five',
          time: DateTime(2026, 12, 26, 10),
          hearted: true,
        ),
      );
      await t.pumpWidget(_app(SavedMomentsScreen(controller: c)));
      await t.pumpAndSettle();
      expect(find.textContaining('এই ফোনেই থাকে'), findsOneWidget);
      expect(
        find.textContaining('কিছু সিঙ্ক, শেয়ার বা আপলোড হয় না'),
        findsOneWidget,
      );
      expect(find.textContaining('Saved sync'), findsNothing);
      expect(find.textContaining('· মুহূর্ত'), findsOneWidget);
      _expect48(t, find.byType(PopupMenuButton<String>), 'saved actions');
      await t.tap(find.byTooltip('সংরক্ষিত বার্তার কাজ'));
      await t.pumpAndSettle();
      expect(find.text('মূল বার্তায় যান'), findsOneWidget);
      expect(find.text('সংরক্ষিত থেকে সরান'), findsOneWidget);
      expect(t.takeException(), isNull);
    });

    testWidgets('EN saved moments footer makes no sync claim', (t) async {
      _phone(t);
      await t.pumpWidget(
        _app(
          SavedMomentsScreen(controller: SavedMomentsController()),
          language: AppLanguage.english,
        ),
      );
      await t.pumpAndSettle();
      expect(
        find.textContaining('nothing is synced, shared or uploaded'),
        findsOneWidget,
      );
      expect(find.textContaining('applied on reconnect'), findsNothing);
      expect(t.takeException(), isNull);
    });

    testWidgets('BN moment card + avatar: local label, no photo claim', (
      t,
    ) async {
      final handle = t.ensureSemantics();
      _phone(t);
      await t.pumpWidget(
        _app(
          ListView(
            children: [
              MomentCard(
                text: 'Lake at five',
                conversation: 'Friday Adda',
                sender: 'Nila',
                avatar: const AddaAvatar(name: 'Nila'),
                onOpen: () {},
                onRemove: () {},
              ),
              ProfileHeader(
                avatar: const AddaAvatar(name: 'Rokib', size: 72),
                displayName: 'Rokib',
                username: 'rokib',
                bio: 'লোকাল প্রিভিউ প্রোফাইল',
                onEdit: () {},
              ),
            ],
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(
        find.bySemanticsLabel(RegExp('শুধু এই ফোনে সংরক্ষিত')),
        findsOneWidget,
      );
      _expect48(t, find.byTooltip('Nila-এর বুকমার্ক সরান'), 'remove bookmark');
      // Avatar is generated initials in a local-preview
      // profile: no upload/photo affordance or claim.
      expect(find.textContaining('লোকাল প্রিভিউ প্রোফাইল'), findsOneWidget);
      expect(find.textContaining('আপলোড'), findsNothing);
      expect(find.byTooltip('প্রোফাইল সম্পাদনা করুন'), findsOneWidget);
      _expect48(t, find.byType(IconButton), 'moment/profile icons');
      expect(t.takeException(), isNull);
      handle.dispose();
    });
  });
}
