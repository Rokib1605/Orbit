import 'dart:convert';

import 'package:flutter/services.dart';

import '../models/models.dart';

/// Replaceable data boundary. CP01 ships an in-memory fixture repository;
/// a real encrypted client replaces this interface later without UI changes.
/// Implementations must never log message content.
abstract interface class OrbitRepository {
  Future<OrbitState> load();
}

Color _parseColor(String hex) {
  final value = int.parse(hex.replaceFirst('#', ''), radix: 16);
  return Color(0xFF000000 | value);
}

/// Parses the shared pilot fixture. Message `minutes` values are mapped to
/// timestamps relative to a single injected [clock] reading, so every
/// client and test sees the same relative timeline.
OrbitState parsePilotFixture(String jsonText, DateTime clock) {
  final root = jsonDecode(jsonText) as Map<String, dynamic>;
  final people = <String, Person>{};
  for (final raw in root['people'] as List<dynamic>) {
    final p = raw as Map<String, dynamic>;
    people[p['id'] as String] = Person(
      id: p['id'] as String,
      name: p['name'] as String,
      color: _parseColor(p['color'] as String),
    );
  }
  final rooms = <Room>[
    for (final raw in root['rooms'] as List<dynamic>)
      Room(
        id: (raw as Map<String, dynamic>)['id'] as String,
        name: raw['name'] as String,
        memberIds: (raw['members'] as List<dynamic>).cast<String>(),
      ),
  ];
  final messages = <Message>[
    for (final raw in root['messages'] as List<dynamic>)
      Message(
        id: (raw as Map<String, dynamic>)['id'] as String,
        roomId: raw['room'] as String,
        senderId: raw['from'] as String,
        text: raw['text'] as String,
        art: raw['art'] as String?,
        sentAt: clock.subtract(Duration(minutes: raw['minutes'] as int)),
      ),
  ];

  // Local-only preview extras layered on the shared fixture. These are not
  // part of the shared contract: unread counts, one plan, one incoming
  // request and sample sessions for the Profile surface.
  final friday = clock.add(const Duration(hours: 3));
  return OrbitState(
    people: people,
    rooms: rooms,
    messages: messages,
    plans: [
      Plan(
        id: 'sunset-meetup',
        roomId: 'friday',
        title: 'Sunset at Chikli Lake',
        detail: 'Meet at the campus gate · Friday Adda',
        startsAt: DateTime(friday.year, friday.month, friday.day, 17),
      ),
    ],
    unreadByRoom: const {'friday': 2, 'nila-rokib': 1, 'campus': 1},
    requests: const [
      FriendRequest(fromId: 'ayan', state: RequestState.incoming),
    ],
    sessions: const [
      SampleSession(
        id: 'this-phone',
        label: 'This phone',
        detail: 'Sample session · local preview only',
        revoked: false,
      ),
      SampleSession(
        id: 'old-phone',
        label: 'Old phone',
        detail: 'Sample session · last seen in fixture',
        revoked: false,
      ),
    ],
  );
}

class FixtureOrbitRepository implements OrbitRepository {
  FixtureOrbitRepository({
    required this.clock,
    this.assetPath = 'assets/pilot.json',
  });

  /// Injected clock: one reading anchors the whole fixture timeline.
  final DateTime Function() clock;
  final String assetPath;

  @override
  Future<OrbitState> load() async {
    final text = await rootBundle.loadString(assetPath);
    return parsePilotFixture(text, clock());
  }
}

/// Test repository: same parser, fixture text supplied directly.
class InlineFixtureRepository implements OrbitRepository {
  InlineFixtureRepository(this.jsonText, {required this.clock});
  final String jsonText;
  final DateTime Function() clock;

  @override
  Future<OrbitState> load() async => parsePilotFixture(jsonText, clock());
}
