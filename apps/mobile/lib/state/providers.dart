import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../data/repository.dart';
import '../models/models.dart';

/// Injected clock. Tests override this with a fixed reading so fixture
/// minutes map to deterministic timestamps.
final clockProvider = Provider<DateTime Function()>((ref) => DateTime.now);

final repositoryProvider = Provider<OrbitRepository>((ref) {
  return FixtureOrbitRepository(clock: ref.watch(clockProvider));
});

/// Identity state, deliberately separate from navigation state.
/// This is a fictional persona switcher for the fixture preview only;
/// it is not authentication.
final personaProvider = StateProvider<String>((ref) => 'rokib');

/// Navigation state, deliberately separate from identity state.
final shellIndexProvider = StateProvider<int>((ref) => 0);
final openRoomProvider = StateProvider<String?>((ref) => null);

enum ChatFilter { all, groups, direct, unread }

final chatFilterProvider = StateProvider<ChatFilter>((ref) => ChatFilter.all);
final chatSearchProvider = StateProvider<String>((ref) => '');

final orbitStateProvider = AsyncNotifierProvider<OrbitNotifier, OrbitState>(
  OrbitNotifier.new,
);

class OrbitNotifier extends AsyncNotifier<OrbitState> {
  @override
  Future<OrbitState> build() => ref.watch(repositoryProvider).load();

  OrbitState get _state => state.requireValue;
  void _set(OrbitState next) => state = AsyncData(next);

  /// Send a text message. Returns false (and keeps the draft) when the
  /// send is denied, e.g. a blocked direct contact. Shared groups stay
  /// intact and writable when a member is blocked.
  bool sendMessage({
    required String roomId,
    required String senderId,
    required String text,
    String? replyToId,
  }) {
    final trimmed = text.trim();
    if (trimmed.isEmpty) return false;
    final room = _state.rooms.firstWhere((r) => r.id == roomId);
    if (!room.isGroup) {
      final other = room.otherMember(senderId);
      if (other != null && _state.blockedIds.contains(other)) {
        return false; // denied: caller keeps the text visible
      }
    }
    final message = Message(
      id: 'local-${_state.nextLocalId}',
      roomId: roomId,
      senderId: senderId,
      text: trimmed,
      sentAt: ref.read(clockProvider)(),
      replyToId: replyToId,
    );
    final drafts = Map<String, String>.of(_state.drafts)..remove(roomId);
    _set(
      _state.copyWith(
        messages: [..._state.messages, message],
        drafts: drafts,
        nextLocalId: _state.nextLocalId + 1,
      ),
    );
    return true;
  }

  void setDraft(String roomId, String text) {
    final drafts = Map<String, String>.of(_state.drafts);
    if (text.isEmpty) {
      drafts.remove(roomId);
    } else {
      drafts[roomId] = text;
    }
    _set(_state.copyWith(drafts: drafts));
  }

  void markRead(String roomId) {
    if ((_state.unreadByRoom[roomId] ?? 0) == 0) return;
    final unread = Map<String, int>.of(_state.unreadByRoom)..remove(roomId);
    _set(_state.copyWith(unreadByRoom: unread));
  }

  void toggleMute(String roomId) {
    final muted = Set<String>.of(_state.mutedRoomIds);
    muted.contains(roomId) ? muted.remove(roomId) : muted.add(roomId);
    _set(_state.copyWith(mutedRoomIds: muted));
  }

  void toggleSaved(String messageId) {
    final saved = Set<String>.of(_state.savedMessageIds);
    saved.contains(messageId) ? saved.remove(messageId) : saved.add(messageId);
    _set(_state.copyWith(savedMessageIds: saved));
  }

  void setRsvp(String planId, Rsvp rsvp) {
    final map = Map<String, Rsvp>.of(_state.rsvpByPlan)..[planId] = rsvp;
    _set(_state.copyWith(rsvpByPlan: map));
  }

  void respondToRequest(String fromId, {required bool accept}) {
    _set(
      _state.copyWith(
        requests: [
          for (final r in _state.requests)
            if (r.fromId == fromId)
              r.copyWith(
                state: accept ? RequestState.accepted : RequestState.declined,
              )
            else
              r,
        ],
      ),
    );
  }

  void setBlocked(String personId, bool blocked) {
    final set = Set<String>.of(_state.blockedIds);
    blocked ? set.add(personId) : set.remove(personId);
    _set(_state.copyWith(blockedIds: set));
  }

  void revokeSession(String sessionId) {
    _set(
      _state.copyWith(
        sessions: [
          for (final s in _state.sessions)
            if (s.id == sessionId) s.copyWith(revoked: true) else s,
        ],
      ),
    );
  }
}

/// Switching persona clears navigation state so one fictional identity
/// never inherits another's place in the app.
void switchPersona(WidgetRef ref, String personaId) {
  ref.read(personaProvider.notifier).state = personaId;
  ref.read(shellIndexProvider.notifier).state = 0;
  ref.read(openRoomProvider.notifier).state = null;
  ref.read(chatFilterProvider.notifier).state = ChatFilter.all;
  ref.read(chatSearchProvider.notifier).state = '';
}
