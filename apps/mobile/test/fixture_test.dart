import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:orbit_mobile/data/repository.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('bundled pilot.json stays identical to the shared contract', () async {
    final bundled = await File('assets/pilot.json').readAsBytes();
    final shared = File('../../packages/contracts/pilot.json');
    expect(
      shared.existsSync(),
      isTrue,
      reason: 'shared contract must exist at packages/contracts/pilot.json',
    );
    expect(bundled, await shared.readAsBytes());
  });

  test('minutes map to timestamps relative to one injected clock', () async {
    final clock = DateTime(2026, 12, 18, 16, 0);
    final text = await File('assets/pilot.json').readAsString();
    final state = parsePilotFixture(text, clock);
    final last = state.messagesIn('friday').last;
    expect(last.id, 'm10');
    expect(last.sentAt, clock.subtract(const Duration(minutes: 2)));
    final first = state.messagesIn('film').single;
    expect(first.sentAt, clock.subtract(const Duration(minutes: 188)));
  });

  test('empty room name means a direct chat with the other member', () async {
    final text = await File('assets/pilot.json').readAsString();
    final state = parsePilotFixture(text, DateTime(2026, 12, 18));
    final direct = state.rooms.firstWhere((r) => r.id == 'nila-rokib');
    expect(direct.isGroup, isFalse);
    expect(direct.titleFor('rokib', state.people), 'Nila');
    expect(direct.titleFor('nila', state.people), 'Rokib');
    final group = state.rooms.firstWhere((r) => r.id == 'friday');
    expect(group.isGroup, isTrue);
    expect(group.titleFor('rokib', state.people), 'Friday Adda');
  });
}
