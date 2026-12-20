import 'dart:io';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/main.dart';
import 'package:orbit/store.dart';
import 'package:flutter/material.dart';

void main() {
  final seed = File('assets/pilot.json').readAsStringSync();
  test('uses the canonical pilot fixture', () {
    expect(
      seed,
      File('../../packages/contracts/pilot.json').readAsStringSync(),
    );
  });
  test('isolates direct chats, drafts and blocks', () {
    final s = OrbitStore(seed);
    addTearDown(s.dispose);
    final id = s.direct('nila')!;
    s.type(id, 'draft');
    s.switchTo('farhan');
    expect(s.send(id, 'hidden'), isFalse);
    s.switchTo('nila');
    expect(s.draft(id), isEmpty);
    s.block('rokib');
    expect(s.send(id, 'no'), isFalse);
    expect(s.send('friday', 'চলো!'), isTrue);
    s.switchTo('rokib');
    expect(s.send(id, 'no'), isFalse);
    expect(s.draft(id), 'draft');
  });
  testWidgets('small phone • type Bangla, return to a draft and send', (
    t,
  ) async {
    t.view.physicalSize = const Size(360, 720);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    await t.pumpWidget(preview(OrbitStore(seed)));
    await t.pumpAndSettle();
    await t.tap(find.text('Friday Adda'));
    await t.pumpAndSettle();
    const draft = 'চলো! শুক্রবারে দেখা হবে।';
    await t.enterText(find.byType(TextField), draft);
    t.view.viewInsets = const FakeViewPadding(bottom: 280);
    await t.pumpAndSettle();
    await t.binding.handlePopRoute();
    t.view.resetViewInsets();
    await t.pumpAndSettle();
    expect(find.text('Draft · $draft'), findsOneWidget);
    await t.tap(find.text('Friday Adda'));
    await t.pumpAndSettle();
    await t.tap(find.byTooltip('Send'));
    await t.pumpAndSettle();
    expect(find.text(draft), findsOneWidget);
    expect(t.takeException(), isNull);
  });
}
