// MA71 — composer resilience audit.
//
// Draft persistence/restore at the 4000-rune cap, honest
// attachment/voice placeholders (no fake upload/recording/
// send), send disabled while empty, rapid send / double tap,
// offline queue capture, and Bangla input/chrome. Bugs fixed:
// preview type() persisted oversized drafts that restore then
// dropped whole; connected maxLength truncated by UTF-16
// units; connected send cleared text typed in flight, was
// enabled while empty, and edit/reply cancel destroyed the
// draft; offline-queued sends looked like failures inviting
// duplicate resends; attachment/voice double taps enqueued
// duplicates; oversized captions were accepted then dropped
// on restore; voice hold-release during async start left
// recording stuck; connected composer chrome was English-only.
import 'dart:async';
import 'dart:io';

import 'dart:ui' show Tristate;

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/m02/composer.dart';
import 'package:orbit/m04/attachments.dart';
import 'package:orbit/m04/connected.dart';
import 'package:orbit/m04/connected_conversation.dart';
import 'package:orbit/m04/voice.dart';
import 'package:orbit/store.dart' hide Json;

class _FakeRpc {
  final List<String> calls = [];
  final Map<String, List<Json>> events = {'g1': [], 'g2': []};
  int _seq = 0;
  bool failSend = false;
  Completer<void>? sendGate;

  int get sendCalls => calls.where((c) => c == 'send').length;

  Future<dynamic> call(String op, Json data) async {
    calls.add(op);
    switch (op) {
      case 'inbox':
        return {
          'rooms': [
            for (final room in ['g1', 'g2'])
              {
                'room': room,
                'kind': 'group',
                'owner': 'me',
                'rev': 1,
                'seq': events[room]!.length,
                'floor': 0,
                'members': ['me', 'nila'],
                'unread': 0,
                'pinned': false,
                'archived': false,
                'muteUntil': null,
                'lastMessage': null,
              },
          ],
          'nextCursor': null,
        };
      case 'sync_all':
        return {
          'rooms': {
            for (final room in ['g1', 'g2'])
              room: {
                'rev': 1,
                'floor': 0,
                'events': events[room],
                'next': events[room]!.length,
                'receipts': <dynamic>[],
                'more': false,
              },
          },
          'waitedMs': 0,
        };
      case 'send':
      case 'edit':
        if (sendGate != null) await sendGate!.future;
        if (failSend) throw const ConnectedFailure('network_unavailable');
        final room = data['room'] as String;
        final event = <String, dynamic>{
          'id': 'e${++_seq}',
          'room': room,
          'seq': events[room]!.length + 1,
          'kind': op == 'send' ? 'message' : 'edit',
          'sender': 'me',
          'envelope': data['envelope'],
          'clientId': data['clientId'],
          if (data['target'] != null) 'target': data['target'],
          if (data['reply'] != null) 'reply': data['reply'],
        };
        events[room]!.add(event);
        return {'event': event, 'duplicate': false};
      case 'read':
        return {'ok': true};
      default:
        return <String, dynamic>{};
    }
  }
}

// Scope via builder, mirroring main.dart, so modal sheets
// (Navigator overlay) inherit the language too.
Widget _scoped({required bool bangla, required Widget child}) => MaterialApp(
  builder: (context, navigatorChild) => AddaStringsScope(
    language: bangla ? AppLanguage.bangla : AppLanguage.english,
    child: navigatorChild!,
  ),
  home: child,
);

void _phone(WidgetTester t) {
  t.view.physicalSize = const Size(720, 1440);
  t.view.devicePixelRatio = 2;
  addTearDown(t.view.reset);
}

class _GatedMic implements MicPermissionGateway {
  final gate = Completer<MicPermissionState>();
  @override
  String get label => 'Synthetic permission — no system prompt';
  @override
  bool get isSynthetic => true;
  @override
  Future<MicPermissionState> state() => gate.future;
  @override
  Future<MicPermissionState> request() async => MicPermissionState.granted;
}

void main() {
  group('draft cap 4000 persistence/restore', () {
    test('preview type rejects oversize, prior survives restart', () async {
      final seed = File('assets/pilot.json').readAsStringSync();
      final saved = <String, String>{};
      Future<void> save(String k, String v) async => saved[k] = v;
      final s = OrbitStore(seed, save: save);
      addTearDown(s.dispose);
      final id = s.direct('nila')!;
      expect(s.type(id, 'ক' * 4000), isTrue); // Bangla runes at cap
      expect(s.type(id, 'ক' * 4001), isFalse);
      expect(s.draft(id).runes.length, 4000);
      expect(s.type(id, 'আগের খসড়া'), isTrue);
      final pending = s.pendingClientId(id);
      expect(s.type(id, 'x' * 4001), isFalse);
      expect(s.draft(id), 'আগের খসড়া');
      expect(s.pendingClientId(id), pending);
      s.flush();
      await Future<void>.delayed(Duration.zero);
      final restored = OrbitStore(
        seed,
        saved: saved[OrbitStore.historyKey],
        savedMeta: saved[OrbitStore.metaKey],
      );
      addTearDown(restored.dispose);
      expect(restored.draft(id), 'আগের খসড়া');
      expect(restored.pendingClientId(id), pending);
      // Oversize from empty: no draft stored, but a stable
      // pending clientId exists for fix-and-retry.
      expect(s.type(id, ''), isTrue);
      expect(s.type(id, 'x' * 4001), isFalse);
      expect(s.draft(id), '');
      expect(s.pendingClientId(id), isNotNull);
    });

    test('connected draft cap keeps prior and surfaces notice', () async {
      DraftVault.clearAll();
      final rpc = _FakeRpc();
      final c = MultiRoomController(rpc: rpc.call, accountId: 'me');
      addTearDown(c.dispose);
      await c.loadInbox(refresh: true);
      expect(c.setDraft('g1', '😀' * 4000), isTrue); // runes, not units
      expect(c.setDraft('g1', 'ক' * 4001), isFalse);
      expect(c.draftFor('g1').runes.length, 4000);
      expect(c.draftNotice, isNotNull);
    });
  });

  group('connected send validation + offline queue', () {
    late _FakeRpc rpc;
    late MultiRoomController c;
    setUp(() async {
      DraftVault.clearAll();
      rpc = _FakeRpc();
      c = MultiRoomController(rpc: rpc.call, accountId: 'me');
      await c.loadInbox(refresh: true);
    });
    tearDown(() => c.dispose());

    test('empty/whitespace/oversize never queue or reach wire', () async {
      expect(await c.sendMessage('g1', ''), isFalse);
      expect(await c.sendMessage('g1', '   \n '), isFalse);
      expect(await c.sendMessage('g1', 'ক' * 4001), isFalse);
      expect(await c.editMessage('g1', 'e1', '  '), isFalse);
      expect(await c.editMessage('g1', 'e1', 'x' * 4001), isFalse);
      expect(rpc.sendCalls, 0);
      expect(c.pendingFor('g1'), isEmpty);
      expect(c.lastQueuedClientId, isNull);
      // Bangla at exactly the cap sends.
      expect(await c.sendMessage('g1', 'ক' * 4000), isTrue);
      expect(rpc.sendCalls, 1);
    });

    test('offline send is captured once, labelled queued', () async {
      rpc.failSend = true;
      expect(
        await c.sendMessage('g1', 'অফলাইন বার্তা', clientId: 'stable-71'),
        isFalse,
      );
      expect(c.lastQueuedClientId, 'stable-71');
      expect(c.pendingFor('g1').length, 1);
      // Same clientId retry-by-resend cannot duplicate the entry.
      expect(
        await c.sendMessage('g1', 'অফলাইন বার্তা', clientId: 'stable-71'),
        isFalse,
      );
      expect(c.pendingFor('g1').length, 1);
      expect(c.messagesFor('g1').single.pending, isTrue);
    });
  });

  group('OrbitComposer', () {
    testWidgets('send disabled empty/whitespace, Bangla enables', (t) async {
      _phone(t);
      final controller = TextEditingController(text: '   ');
      addTearDown(controller.dispose);
      var submits = 0;
      await t.pumpWidget(
        _scoped(
          bangla: true,
          child: Scaffold(
            body: OrbitComposer(
              controller: controller,
              focusNode: FocusNode(),
              onChanged: (_) {},
              onSubmit: () => submits++,
            ),
          ),
        ),
      );
      await t.pump();
      final button = t.widget<IconButton>(find.byType(IconButton));
      expect(button.onPressed, isNotNull); // touch guard, see semantics
      await t.tap(find.byType(IconButton));
      await t.pump();
      expect(submits, 0);
      expect(find.text('বার্তা লিখুন'), findsOneWidget);
      await t.enterText(find.byType(TextField), 'হ্যালো');
      await t.pump();
      await t.tap(find.byType(IconButton));
      await t.pump();
      expect(submits, 1);
    });

    testWidgets('counter counts raw runes incl padding, BN digits', (t) async {
      _phone(t);
      final controller = TextEditingController(
        text: '${' ' * 10}${'x' * 3595}',
      );
      addTearDown(controller.dispose);
      await t.pumpWidget(
        _scoped(
          bangla: true,
          child: Scaffold(
            body: OrbitComposer(
              controller: controller,
              focusNode: FocusNode(),
              onChanged: (_) {},
              onSubmit: () {},
            ),
          ),
        ),
      );
      await t.pump();
      // 3605 raw (trimmed would be 3595): padding counts vs cap.
      expect(find.text('৩৬০৫ / ৪০০০'), findsOneWidget);
    });
  });

  group('connected conversation composer', () {
    late _FakeRpc rpc;
    late MultiRoomController c;
    setUp(() async {
      DraftVault.clearAll();
      rpc = _FakeRpc();
      c = MultiRoomController(rpc: rpc.call, accountId: 'me');
      await c.loadInbox(refresh: true);
    });
    tearDown(() => c.dispose());

    Future<void> pumpRoom(WidgetTester t, String room, {bool bn = false}) =>
        t.pumpWidget(
          _scoped(
            bangla: bn,
            child: ConnectedConversationScreen(controller: c, room: room),
          ),
        );

    testWidgets('send disabled empty; Bangla input sends', (t) async {
      _phone(t);
      final handle = t.ensureSemantics();
      await pumpRoom(t, 'g1', bn: true);
      await t.pumpAndSettle();
      expect(find.text('বার্তা (কাল্পনিক পরীক্ষার লেখা)'), findsOneWidget);
      // Disabled state is real semantics; touch stays wired
      // (same-frame tap after typing) with an empty guard.
      bool sendEnabled() =>
          t
              .getSemantics(find.bySemanticsLabel('পাঠান'))
              .flagsCollection
              .isEnabled ==
          Tristate.isTrue;
      expect(sendEnabled(), isFalse);
      await t.tap(find.text('পাঠান'));
      await t.pump();
      expect(rpc.sendCalls, 0);
      await t.enterText(find.byType(TextField), '   ');
      await t.pump();
      expect(sendEnabled(), isFalse);
      await t.enterText(find.byType(TextField), 'আসসালামু আলাইকুম');
      await t.pump();
      expect(sendEnabled(), isTrue);
      expect(c.draftFor('g1'), 'আসসালামু আলাইকুম');
      await t.tap(find.text('পাঠান'));
      await t.pumpAndSettle();
      expect(rpc.sendCalls, 1);
      expect(c.draftFor('g1'), '');
      expect(find.text('আসসালামু আলাইকুম'), findsOneWidget);
      handle.dispose();
    });

    testWidgets('rapid double tap sends once; in-flight typing kept', (
      t,
    ) async {
      _phone(t);
      rpc.sendGate = Completer<void>();
      await pumpRoom(t, 'g1');
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextField), 'first');
      await t.pump();
      await t.tap(find.text('Send'));
      await t.tap(find.text('Send'));
      await t.pump();
      expect(rpc.sendCalls, 1);
      // Type the next message while the first is in flight.
      await t.enterText(find.byType(TextField), 'next draft');
      await t.pump();
      rpc.sendGate!.complete();
      rpc.sendGate = null;
      await t.pumpAndSettle();
      expect(rpc.sendCalls, 1);
      expect(
        t.widget<TextField>(find.byType(TextField)).controller!.text,
        'next draft',
      );
      expect(c.draftFor('g1'), 'next draft');
    });

    testWidgets('offline: composer clears, queued notice, no duplicate', (
      t,
    ) async {
      _phone(t);
      rpc.failSend = true;
      await pumpRoom(t, 'g1');
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextField), 'queued offline');
      await t.pump();
      await t.tap(find.text('Send'));
      await t.pumpAndSettle();
      expect(find.byKey(const Key('ma71-queued-notice')), findsOneWidget);
      expect(find.textContaining('Not delivered yet'), findsOneWidget);
      expect(t.widget<TextField>(find.byType(TextField)).controller!.text, '');
      expect(c.pendingFor('g1').length, 1);
      expect(rpc.sendCalls, 1);
    });

    testWidgets('draft restored per room; switch does not leak', (t) async {
      _phone(t);
      c.setDraft('g1', 'draft one');
      c.setDraft('g2', 'draft two');
      await pumpRoom(t, 'g1');
      await t.pumpAndSettle();
      expect(
        t.widget<TextField>(find.byType(TextField)).controller!.text,
        'draft one',
      );
      await pumpRoom(t, 'g2');
      await t.pumpAndSettle();
      expect(
        t.widget<TextField>(find.byType(TextField)).controller!.text,
        'draft two',
      );
    });

    testWidgets('emoji at rune cap not truncated; oversize notice shown', (
      t,
    ) async {
      _phone(t);
      await pumpRoom(t, 'g1');
      await t.pumpAndSettle();
      await t.enterText(find.byType(TextField), '😀' * 4000);
      await t.pump();
      expect(c.draftFor('g1').runes.length, 4000);
      await t.enterText(find.byType(TextField), 'ক' * 4001);
      await t.pump();
      expect(c.draftFor('g1').runes.length, 4000); // prior kept
      expect(find.byKey(const Key('ma71-draft-notice')), findsOneWidget);
    });

    testWidgets('edit cancel restores draft; reply cancel keeps text', (
      t,
    ) async {
      _phone(t);
      await c.sendMessage('g1', 'mine to edit');
      c.setDraft('g1', 'room draft');
      await pumpRoom(t, 'g1');
      await t.pumpAndSettle();
      await t.longPress(find.text('mine to edit'));
      await t.pumpAndSettle();
      await t.tap(find.text('Edit'));
      await t.pumpAndSettle();
      expect(
        t.widget<TextField>(find.byType(TextField)).controller!.text,
        'mine to edit',
      );
      await t.enterText(find.byType(TextField), 'edited text');
      await t.pump();
      expect(c.draftFor('g1'), 'room draft'); // edit text not draft
      await t.tap(find.byTooltip('Cancel'));
      await t.pumpAndSettle();
      expect(
        t.widget<TextField>(find.byType(TextField)).controller!.text,
        'room draft',
      );
      await t.longPress(find.text('mine to edit'));
      await t.pumpAndSettle();
      await t.tap(find.text('Reply'));
      await t.pumpAndSettle();
      await t.tap(find.byTooltip('Cancel'));
      await t.pumpAndSettle();
      expect(
        t.widget<TextField>(find.byType(TextField)).controller!.text,
        'room draft',
      );
    });
  });

  group('attachment placeholder honesty', () {
    test('oversized caption rejected by queue, not dropped later', () {
      final q = AttachmentQueue(accountId: 'me');
      addTearDown(q.dispose);
      expect(
        () => q.enqueue(
          AttachmentTransfer(
            clientId: 'att-71',
            room: 'g1',
            direction: TransferDirection.upload,
            manifest: FakeAttachmentPicker.sample(AttachmentKind.photo),
            caption: 'ক' * 4001,
            createdAt: DateTime(2026),
          ),
        ),
        throwsArgumentError,
      );
      expect(q.entries, isEmpty);
    });

    testWidgets('preview double tap queues once, synthetic labelled BN', (
      t,
    ) async {
      _phone(t);
      var sends = 0;
      await t.pumpWidget(
        _scoped(
          bangla: true,
          child: Scaffold(
            body: AttachmentPreviewSheet(
              picked: Picked(
                FakeAttachmentPicker.sample(AttachmentKind.photo),
                'synthetic://photo/sample',
              ),
              onRemove: () {},
              onReplace: () {},
              onSendSynthetic: (_) => sends++,
            ),
          ),
        ),
      );
      await t.pump();
      // MA79: synthetic label renders in Bangla now.
      expect(find.text('কৃত্রিম স্থানান্তর — আপলোড হয়নি'), findsOneWidget);
      await t.tap(find.text('কৃত্রিম পাঠানো সারিতে রাখুন'));
      await t.tap(find.text('কৃত্রিম পাঠানো সারিতে রাখুন'));
      await t.pump();
      expect(sends, 1);
    });

    testWidgets('attach flow Bangla: nothing uploaded', (t) async {
      _phone(t);
      final q = AttachmentQueue(accountId: 'me');
      addTearDown(q.dispose);
      await t.pumpWidget(
        _scoped(
          bangla: true,
          child: Scaffold(
            body: Builder(
              builder: (context) => FilledButton(
                onPressed: () =>
                    showAttachmentFlow(context, room: 'g1', queue: q),
                child: const Text('open'),
              ),
            ),
          ),
        ),
      );
      await t.tap(find.text('open'));
      await t.pumpAndSettle();
      expect(find.text('সংযুক্ত করুন (কৃত্রিম)'), findsOneWidget);
      expect(find.textContaining('কিছুই আপলোড হয় না'), findsOneWidget);
      expect(q.entries, isEmpty); // opening flow uploads/queues nothing
    });
  });

  group('voice placeholder honesty', () {
    test('concurrent start: only one recording starts', () async {
      final mic = _GatedMic();
      final recorder = VoiceRecorderController(permission: mic);
      addTearDown(recorder.dispose);
      final first = recorder.requestAndStart(locked: true);
      final second = recorder.requestAndStart(locked: true);
      mic.gate.complete(MicPermissionState.granted);
      expect(await first, isTrue);
      expect(await second, isFalse);
      expect(recorder.state, VoiceRecorderState.locked);
      expect(recorder.isSynthetic, isTrue);
      await recorder.cancel();
      expect(recorder.state, VoiceRecorderState.idle);
    });

    testWidgets('preview double tap sends once, synthetic labelled BN', (
      t,
    ) async {
      _phone(t);
      final recorder = VoiceRecorderController();
      final player = VoicePlayerController();
      addTearDown(recorder.dispose);
      addTearDown(player.dispose);
      expect(await recorder.requestAndStart(locked: true), isTrue);
      await recorder.tick(const Duration(seconds: 2));
      expect(await recorder.stopToPreview(), isTrue);
      var sends = 0;
      await t.pumpWidget(
        _scoped(
          bangla: true,
          child: Scaffold(
            body: VoicePreviewPanel(
              controller: recorder,
              player: player,
              onSendSynthetic: (_) => sends++,
              onReRecord: () {},
            ),
          ),
        ),
      );
      await t.pump();
      expect(
        find.textContaining('কৃত্রিম স্থানান্তর — আপলোড হয়নি'),
        findsOneWidget,
      );
      await t.tap(find.text('পাঠান (কৃত্রিম)'));
      await t.tap(find.text('পাঠান (কৃত্রিম)'));
      await t.pump();
      expect(sends, 1);
    });

    testWidgets('composer mic Bangla semantics: no recording claim', (t) async {
      _phone(t);
      final handle = t.ensureSemantics();
      final recorder = VoiceRecorderController();
      final player = VoicePlayerController();
      final q = AttachmentQueue(accountId: 'me');
      addTearDown(recorder.dispose);
      addTearDown(player.dispose);
      addTearDown(q.dispose);
      await t.pumpWidget(
        _scoped(
          bangla: true,
          child: Scaffold(
            body: VoiceComposerButton(
              room: 'g1',
              controller: recorder,
              player: player,
              queue: q,
            ),
          ),
        ),
      );
      await t.pump();
      expect(
        find.bySemanticsLabel(RegExp('মাইক্রোফোনে রেকর্ড হয় না')),
        findsOneWidget,
      );
      expect(recorder.state, VoiceRecorderState.idle);
      expect(q.entries, isEmpty);
      handle.dispose();
    });
  });
}
