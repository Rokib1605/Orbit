import 'package:flutter/material.dart';

/// Immutable domain models for the CP01 fixture preview.
/// All data is synthetic; nothing here talks to a backend.

@immutable
class Person {
  const Person({required this.id, required this.name, required this.color});
  final String id;
  final String name;
  final Color color;
}

@immutable
class Room {
  const Room({required this.id, required this.name, required this.memberIds});
  final String id;

  /// Empty name means a direct chat with the other member.
  final String name;
  final List<String> memberIds;

  bool get isGroup => memberIds.length > 2;

  /// Display title from [personaId]'s point of view.
  String titleFor(String personaId, Map<String, Person> people) {
    if (name.isNotEmpty) return name;
    final other = memberIds.firstWhere(
      (id) => id != personaId,
      orElse: () => memberIds.first,
    );
    return people[other]?.name ?? other;
  }

  String? otherMember(String personaId) {
    for (final id in memberIds) {
      if (id != personaId) return id;
    }
    return null;
  }
}

@immutable
class Message {
  const Message({
    required this.id,
    required this.roomId,
    required this.senderId,
    required this.text,
    required this.sentAt,
    this.replyToId,
    this.art,
  });
  final String id;
  final String roomId;
  final String senderId;
  final String text;
  final DateTime sentAt;
  final String? replyToId;

  /// Optional fixture artwork key (e.g. "lake"). Rendered locally, no media
  /// is downloaded in CP01.
  final String? art;
}

enum Rsvp { undecided, going, maybe, cant }

@immutable
class Plan {
  const Plan({
    required this.id,
    required this.roomId,
    required this.title,
    required this.detail,
    required this.startsAt,
  });
  final String id;
  final String roomId;
  final String title;
  final String detail;
  final DateTime startsAt;
}

enum RequestState { incoming, accepted, declined }

@immutable
class FriendRequest {
  const FriendRequest({required this.fromId, required this.state});
  final String fromId;
  final RequestState state;
  FriendRequest copyWith({RequestState? state}) =>
      FriendRequest(fromId: fromId, state: state ?? this.state);
}

@immutable
class SampleSession {
  const SampleSession({
    required this.id,
    required this.label,
    required this.detail,
    required this.revoked,
  });
  final String id;
  final String label;
  final String detail;
  final bool revoked;
  SampleSession copyWith({bool? revoked}) => SampleSession(
    id: id,
    label: label,
    detail: detail,
    revoked: revoked ?? this.revoked,
  );
}

/// Whole local app state. Every mutation produces a new instance.
@immutable
class OrbitState {
  const OrbitState({
    required this.people,
    required this.rooms,
    required this.messages,
    required this.plans,
    this.drafts = const {},
    this.mutedRoomIds = const {},
    this.savedMessageIds = const {},
    this.unreadByRoom = const {},
    this.blockedIds = const {},
    this.requests = const [],
    this.sessions = const [],
    this.rsvpByPlan = const {},
    this.nextLocalId = 1,
  });

  final Map<String, Person> people;
  final List<Room> rooms;
  final List<Message> messages;
  final List<Plan> plans;
  final Map<String, String> drafts;
  final Set<String> mutedRoomIds;
  final Set<String> savedMessageIds;
  final Map<String, int> unreadByRoom;
  final Set<String> blockedIds;
  final List<FriendRequest> requests;
  final List<SampleSession> sessions;
  final Map<String, Rsvp> rsvpByPlan;
  final int nextLocalId;

  List<Message> messagesIn(String roomId) =>
      messages.where((m) => m.roomId == roomId).toList()
        ..sort((a, b) => a.sentAt.compareTo(b.sentAt));

  Message? lastMessageIn(String roomId) {
    final list = messagesIn(roomId);
    return list.isEmpty ? null : list.last;
  }

  int unreadIn(String roomId) => unreadByRoom[roomId] ?? 0;

  OrbitState copyWith({
    List<Message>? messages,
    Map<String, String>? drafts,
    Set<String>? mutedRoomIds,
    Set<String>? savedMessageIds,
    Map<String, int>? unreadByRoom,
    Set<String>? blockedIds,
    List<FriendRequest>? requests,
    List<SampleSession>? sessions,
    Map<String, Rsvp>? rsvpByPlan,
    int? nextLocalId,
  }) {
    return OrbitState(
      people: people,
      rooms: rooms,
      messages: messages ?? this.messages,
      plans: plans,
      drafts: drafts ?? this.drafts,
      mutedRoomIds: mutedRoomIds ?? this.mutedRoomIds,
      savedMessageIds: savedMessageIds ?? this.savedMessageIds,
      unreadByRoom: unreadByRoom ?? this.unreadByRoom,
      blockedIds: blockedIds ?? this.blockedIds,
      requests: requests ?? this.requests,
      sessions: sessions ?? this.sessions,
      rsvpByPlan: rsvpByPlan ?? this.rsvpByPlan,
      nextLocalId: nextLocalId ?? this.nextLocalId,
    );
  }
}
