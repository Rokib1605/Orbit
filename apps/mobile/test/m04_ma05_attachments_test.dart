import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m03/components/design.dart' show orbitTheme;
import 'package:orbit/m04/attachments.dart';
import 'package:orbit/m04/storage.dart' show InMemoryStorageBackend;

AttachmentManifest photo({int size = 1000, String mime = 'image/jpeg'}) =>
    AttachmentManifest(
      kind: AttachmentKind.photo,
      name: 'sample.jpg',
      mimeType: mime,
      sizeBytes: size,
      width: 800,
      height: 600,
    );

AttachmentTransfer transfer(
  String id,
  String room, {
  TransferDirection direction = TransferDirection.upload,
}) => AttachmentTransfer(
  clientId: id,
  room: room,
  direction: direction,
  manifest: photo(),
  createdAt: DateTime.utc(2026, 12, 22),
);

void main() {
  setUpAll(() async {
    final flutterRoot = Platform.environment['FLUTTER_ROOT'];
    if (flutterRoot != null) {
      for (final (family, path) in [
        ('Roboto', 'bin/cache/artifacts/material_fonts/Roboto-Regular.ttf'),
        (
          'MaterialIcons',
          'bin/cache/artifacts/material_fonts/MaterialIcons-Regular.otf',
        ),
      ]) {
        final file = File('$flutterRoot/$path');
        if (file.existsSync()) {
          final loader = FontLoader(family)
            ..addFont(
              Future.value(ByteData.sublistView(file.readAsBytesSync())),
            );
          await loader.load();
        }
      }
    }
  });

  group('manifest validation', () {
    test('valid photo/video/file manifests pass', () {
      expect(photo().isValid, isTrue);
      expect(FakeAttachmentPicker.sample(AttachmentKind.video).isValid, isTrue);
      expect(FakeAttachmentPicker.sample(AttachmentKind.file).isValid, isTrue);
      expect(photo().encryptionState.label, contains('Not encrypted'));
    });

    test('oversize, bad mime, traversal name, bad checksum rejected', () {
      expect(
        photo(size: AttachmentManifest.maxPhotoBytes + 1).validate(),
        contains(contains('Too large')),
      );
      expect(photo(mime: 'image/gif').validate(), isNotEmpty);
      expect(
        const AttachmentManifest(
          kind: AttachmentKind.file,
          name: '../secret.pdf',
          mimeType: 'application/pdf',
          sizeBytes: 10,
        ).validate(),
        contains('Invalid file name'),
      );
      expect(
        AttachmentManifest(
          kind: AttachmentKind.photo,
          name: 'a.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 10,
          checksumSha256: 'XYZ',
        ).validate(),
        contains('Checksum must be sha256 hex'),
      );
      expect(photo(size: 0).validate(), contains('File is empty'));
    });
  });

  group('picker', () {
    test('grant, cancel and denial are distinct results', () async {
      final picker = FakeAttachmentPicker([
        Picked(photo(), 'synthetic://x'),
        const PickCancelled(),
        const PickDenied(permanently: true),
      ]);
      expect(await picker.pick(AttachmentKind.photo), isA<Picked>());
      expect(await picker.pick(AttachmentKind.photo), isA<PickCancelled>());
      final denied = await picker.pick(AttachmentKind.photo);
      expect(denied, isA<PickDenied>());
      expect((denied as PickDenied).permanently, isTrue);
      expect(picker.label, contains('Synthetic'));
    });

    test('platform picker fails honestly without native side', () async {
      TestWidgetsFlutterBinding.ensureInitialized();
      await expectLater(
        const PlatformChannelAttachmentPicker().pick(AttachmentKind.photo),
        throwsA(isA<AttachmentUnavailable>()),
      );
    });
  });

  group('transfer queue', () {
    test('progress, completion label never claims upload', () async {
      final q = AttachmentQueue(accountId: 'me');
      final t = q.enqueue(transfer('a1', 'r1'));
      await q.drain('r1');
      expect(t.state, TransferState.completed);
      expect(t.progress, 1);
      expect(t.stateLabel, contains('not uploaded'));
    });

    test('dedupe by clientId and per-room ordering', () async {
      final q = AttachmentQueue(accountId: 'me');
      final first = q.enqueue(transfer('a1', 'r1'));
      expect(q.enqueue(transfer('a1', 'r1')), same(first));
      final second = q.enqueue(transfer('a2', 'r1'));
      q.pause('a1');
      // Paused head blocks the room: second never overtakes.
      expect(await q.processNext('r1'), isNull);
      expect(second.state, TransferState.queued);
      q.resume('a1');
      await q.drain('r1');
      expect(first.state, TransferState.completed);
      expect(second.state, TransferState.completed);
      expect(q.entries.length, 2);
    });

    test('failure then retry reuses clientId; cancel is terminal', () async {
      final transport = SyntheticTransferTransport()..failNext = true;
      final q = AttachmentQueue(accountId: 'me', transport: transport);
      final t = q.enqueue(transfer('a1', 'r1'));
      await q.processNext('r1');
      expect(t.state, TransferState.failed);
      expect(t.attempts, 1);
      q.retry('a1');
      expect(t.state, TransferState.queued);
      await q.drain('r1');
      expect(t.state, TransferState.completed);

      final other = q.enqueue(transfer('a2', 'r1'));
      await q.cancel('a2');
      expect(other.state, TransferState.cancelled);
    });

    test('restart persistence: active restores as queued', () async {
      final backend = InMemoryStorageBackend();
      final q = AttachmentQueue(accountId: 'me', backend: backend);
      final t = q.enqueue(transfer('a1', 'r1'));
      await q.processNext('r1'); // active, partial progress
      expect(t.state, TransferState.active);
      // Simulate shutdown mid-transfer.
      final q2 = AttachmentQueue(accountId: 'me', backend: backend);
      expect(await q2.restore(), isTrue);
      expect(q2.entries.single.state, TransferState.queued);
      expect(q2.entries.single.progress, greaterThan(0));
      await q2.drain('r1');
      expect(q2.entries.single.state, TransferState.completed);
      // Another account sees nothing.
      final q3 = AttachmentQueue(accountId: 'other', backend: backend);
      await q3.restore();
      expect(q3.entries, isEmpty);
    });

    test('invalid manifest cannot enqueue', () {
      final q = AttachmentQueue(accountId: 'me');
      expect(
        () => q.enqueue(
          AttachmentTransfer(
            clientId: 'bad',
            room: 'r1',
            direction: TransferDirection.upload,
            manifest: photo(mime: 'image/gif'),
            createdAt: DateTime.utc(2026),
          ),
        ),
        throwsArgumentError,
      );
    });

    test('download creates temp ref; cancel/wipe cleans up', () async {
      final temp = InMemoryTempFileStore();
      final q = AttachmentQueue(accountId: 'me', tempFiles: temp);
      final t = q.enqueue(
        transfer('d1', 'r1', direction: TransferDirection.download),
      );
      await q.drain('r1');
      expect(t.state, TransferState.completed);
      expect(t.tempRef, isNotNull);
      expect(temp.refs, contains(t.tempRef));
      expect(t.stateLabel, contains('no file was fetched'));

      final t2 = q.enqueue(
        transfer('d2', 'r1', direction: TransferDirection.download),
      );
      t2.tempRef = await temp.create('d2', 'sample.jpg');
      await q.cancel('d2');
      expect(t2.tempRef, isNull);

      await q.wipe(); // logout/revocation
      expect(q.entries, isEmpty);
      expect(temp.refs, isEmpty);
    });
  });

  group('notifications', () {
    test('permission states via fake gateway', () async {
      final gw = FakeNotificationPermissionGateway(
        onRequest: NotificationPermissionState.denied,
      );
      expect(await gw.status(), NotificationPermissionState.unknown);
      expect(await gw.request(), NotificationPermissionState.denied);
      gw.onRequest = NotificationPermissionState.permanentlyDenied;
      expect(await gw.request(), NotificationPermissionState.permanentlyDenied);
      await gw.openSettings();
      expect(gw.settingsOpened, isTrue);
      expect(gw.label, contains('Synthetic'));
    });

    test('content-free by default; preview is explicit opt-in', () {
      final prefs = NotificationPrefs();
      expect(prefs.contentPreview, isFalse);
      expect(
        prefs.notificationText(sender: 'Nila', text: 'secret plan'),
        'New message in Adda',
      );
      prefs.contentPreview = true;
      expect(
        prefs.notificationText(sender: 'Nila', text: 'hello'),
        'Nila: hello',
      );
    });

    test('mute/archive/enabled gate; badge excludes muted/archived', () {
      final prefs = NotificationPrefs()..mutedRooms.add('muted-room');
      expect(prefs.shouldNotify('muted-room'), isFalse);
      expect(prefs.shouldNotify('open-room'), isTrue);
      expect(prefs.shouldNotify('open-room', archived: true), isFalse);
      prefs.enabled = false;
      expect(prefs.shouldNotify('open-room'), isFalse);
      expect(
        notificationBadgeCount([
          (unread: 3, muted: false, archived: false),
          (unread: 5, muted: true, archived: false),
          (unread: 7, muted: false, archived: true),
        ]),
        3,
      );
    });

    test('grouping summaries stay content-free without opt-in', () {
      final prefs = NotificationPrefs();
      final summaries = groupNotificationSummaries([
        const PendingNotification('r1', 'Nila', 2),
        const PendingNotification('r1', 'Nila', 1),
        const PendingNotification('r2', 'Family', 1),
      ], prefs);
      expect(summaries, ['3 new messages in Adda', '1 new message in Adda']);
      prefs.contentPreview = true;
      expect(
        groupNotificationSummaries([
          const PendingNotification('r1', 'Nila', 2),
        ], prefs),
        ['2 new messages in Nila'],
      );
    });

    test('push token lifecycle: register, rotate, unregister', () async {
      final tokens = FakePushTokenRegistry();
      final first = await tokens.register('me');
      expect(first, contains('synthetic-token'));
      expect(await tokens.register('me'), first); // stable
      final rotated = await tokens.rotate('me');
      expect(rotated, isNot(first));
      await tokens.unregister('me'); // logout
      expect(tokens.tokenFor('me'), isNull);
      expect(tokens.isSynthetic, isTrue);
      expect(tokens.label, contains('no delivery'));
    });

    test('tap routing: valid routes, malformed/sensitive rejected', () {
      final ok = parseNotificationRoute({'type': 'message', 'room': 'r-1_A'});
      expect(ok.route?.room, 'r-1_A');
      expect(parseNotificationRoute(null).route, isNull);
      expect(
        parseNotificationRoute({'type': 'call', 'room': 'r1'}).route,
        isNull,
      );
      expect(
        parseNotificationRoute({'type': 'message', 'room': '../etc'}).route,
        isNull,
      );
      expect(
        parseNotificationRoute({
          'type': 'message',
          'room': 'r1',
          'text': 'leaked content',
        }).error,
        contains('sensitive'),
      );
    });
  });

  group('widgets', () {
    Widget wrap(Widget child, Brightness b) => MaterialApp(
      theme: orbitTheme(b),
      home: Scaffold(body: child),
    );

    testWidgets('attachment card states + actions 360dp dark/light', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(360, 720);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      for (final b in Brightness.values) {
        final q = AttachmentQueue(accountId: 'me');
        final t = q.enqueue(transfer('a1', 'r1'));
        await tester.pumpWidget(wrap(AttachmentCard(transfer: t, queue: q), b));
        expect(find.textContaining('Synthetic transfer'), findsOneWidget);
        expect(find.textContaining('Not encrypted'), findsOneWidget);
        expect(find.text('Pause'), findsOneWidget);
        await tester.tap(find.text('Pause'));
        await tester.pump();
        expect(t.state, TransferState.paused);
        expect(find.text('Resume'), findsOneWidget);
      }
    });

    testWidgets('preview sheet caption/remove/replace/send', (tester) async {
      tester.view.physicalSize = const Size(360, 720);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      String? sent;
      var removed = false;
      await tester.pumpWidget(
        wrap(
          AttachmentPreviewSheet(
            picked: Picked(photo(), 'synthetic://x'),
            onRemove: () => removed = true,
            onReplace: () {},
            onSendSynthetic: (c) => sent = c,
          ),
          Brightness.dark,
        ),
      );
      expect(find.text('Queue synthetic send'), findsOneWidget);
      await tester.enterText(find.byType(TextField), 'Eid photo');
      await tester.tap(find.text('Queue synthetic send'));
      expect(sent, 'Eid photo');
      await tester.tap(find.text('Remove'));
      expect(removed, isTrue);
    });

    testWidgets('notification settings: content-free default, token flow', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(360, 720);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final prefs = NotificationPrefs();
      final tokens = FakePushTokenRegistry();
      await tester.pumpWidget(
        wrap(
          NotificationSettingsScreen(
            gateway: FakeNotificationPermissionGateway(),
            prefs: prefs,
            tokens: tokens,
            accountId: 'me',
          ),
          Brightness.light,
        ),
      );
      await tester.pump();
      expect(find.textContaining('content-free by default'), findsOneWidget);
      expect(find.textContaining('not active in this build'), findsOneWidget);
      expect(prefs.contentPreview, isFalse);
      await tester.tap(find.text('Request permission'));
      await tester.pump();
      expect(find.textContaining('Allowed (synthetic)'), findsOneWidget);
      await tester.scrollUntilVisible(find.text('Register'), 120);
      await tester.ensureVisible(find.text('Register'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Register'));
      await tester.pump();
      // MA73: longer quiet-hours tile pushes the notice down.
      await tester.scrollUntilVisible(find.textContaining('No push'), 120);
      await tester.pump();
      expect(find.textContaining('No push'), findsOneWidget);
      await tester.scrollUntilVisible(find.text('Unregister'), 120);
      await tester.ensureVisible(find.text('Unregister'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Unregister'));
      await tester.pump();
      expect(tokens.tokenFor('me'), isNull);
    });

    testWidgets('attach flow queues synthetic transfer', (tester) async {
      tester.view.physicalSize = const Size(360, 720);
      tester.view.devicePixelRatio = 1;
      addTearDown(tester.view.reset);
      final q = AttachmentQueue(accountId: 'me');
      await tester.pumpWidget(
        wrap(
          Builder(
            builder: (context) => FilledButton(
              onPressed: () => showAttachmentFlow(
                context,
                room: 'r1',
                picker: FakeAttachmentPicker(),
                queue: q,
              ),
              child: const Text('Attach'),
            ),
          ),
          Brightness.dark,
        ),
      );
      await tester.tap(find.text('Attach'));
      await tester.pumpAndSettle();
      expect(find.text('Attach (synthetic)'), findsOneWidget);
      await tester.tap(find.text('Photo'));
      await tester.pumpAndSettle();
      expect(find.text('adda-sample-photo.jpg'), findsOneWidget);
      await tester.tap(find.text('Queue synthetic send'));
      await tester.pumpAndSettle();
      expect(q.forRoom('r1').single.state, TransferState.queued);
      expect(find.textContaining('not uploaded'), findsWidgets);
    });
  });

  // Screenshot tests: golden-guarded like the rest of the suite.
  for (final name in ['attachments', 'notifications']) {
    testWidgets(
      'screenshot ma05 $name',
      (tester) async {
        tester.view.physicalSize = const Size(360, 720);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        final q = AttachmentQueue(accountId: 'me');
        final up = q.enqueue(
          AttachmentTransfer(
            clientId: 'a1',
            room: 'r1',
            direction: TransferDirection.upload,
            manifest: FakeAttachmentPicker.sample(AttachmentKind.photo),
            caption: 'Eid at home (fictional)',
            createdAt: DateTime.utc(2026, 12, 22),
          ),
        );
        await q.processNext('r1');
        final down = q.enqueue(
          AttachmentTransfer(
            clientId: 'd1',
            room: 'r1',
            direction: TransferDirection.download,
            manifest: FakeAttachmentPicker.sample(AttachmentKind.file),
            createdAt: DateTime.utc(2026, 12, 22),
          ),
        );
        down.state = TransferState.failed;
        await tester.pumpWidget(
          MaterialApp(
            theme: orbitTheme(Brightness.dark),
            home: Scaffold(
              appBar: AppBar(
                title: Text(
                  name == 'attachments' ? 'Attachments' : 'Notifications',
                ),
              ),
              body: name == 'attachments'
                  ? ListView(
                      padding: const EdgeInsets.all(16),
                      children: [
                        const Text(
                          'Synthetic transfers only — nothing is '
                          'uploaded or downloaded in this build.',
                        ),
                        AttachmentCard(transfer: up, queue: q),
                        AttachmentCard(transfer: down, queue: q),
                      ],
                    )
                  : NotificationSettingsScreen(
                      gateway: FakeNotificationPermissionGateway(
                        state: NotificationPermissionState.granted,
                      ),
                      prefs: NotificationPrefs(),
                      tokens: FakePushTokenRegistry(),
                      accountId: 'me',
                    ),
            ),
          ),
        );
        await tester.pump();
        await expectLater(
          find.byType(MaterialApp),
          matchesGoldenFile('goldens/m04_ma05_$name.png'),
        );
      },
      skip: !File('test/goldens/m04_ma05_attachments.png').existsSync(),
    );
  }
}
