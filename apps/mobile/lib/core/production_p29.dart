import 'search_text.dart';

/// P29–P32 messaging-experience logic. Pure, fail-closed,
/// flags off. Local state only: nothing here claims a server
/// accepted, stored, or forwarded anything.

/// P29 — composer draft rules shared by every compose surface.
class ComposerDraft {
  const ComposerDraft({
    this.text = '',
    this.attachmentCount = 0,
    this.replyToId,
    this.editingId,
  });

  static const maxRunes = 4000;
  static const maxAttachments = 10;
  static const maxMentions = 20;

  final String text;
  final int attachmentCount;
  final String? replyToId;
  final String? editingId;

  int get runeCount => text.runes.length;
  bool get overLimit => runeCount > maxRunes;
  bool get attachmentsOverLimit =>
      attachmentCount < 0 || attachmentCount > maxAttachments;

  /// Reply and edit are mutually exclusive modes; a draft in
  /// both at once is a caller bug and must not send.
  bool get modeConflict => replyToId != null && editingId != null;

  bool get canSend =>
      !overLimit &&
      !attachmentsOverLimit &&
      !modeConflict &&
      (text.trim().isNotEmpty || attachmentCount > 0);

  int get remainingRunes => maxRunes - runeCount;

  /// Bounded, de-duplicated @handles in first-seen order.
  /// Handles are [a-z0-9_] of length 2–30 after the '@'; an
  /// email-like 'a@b' is not a mention because the '@' must
  /// start a word.
  List<String> get mentions {
    final seen = <String>{};
    final out = <String>[];
    for (final match in RegExp(
      r'(?:^|\s)@([a-zA-Z0-9_]{2,30})\b',
    ).allMatches(text)) {
      final handle = match.group(1)!.toLowerCase();
      if (seen.add(handle)) {
        out.add(handle);
        if (out.length >= maxMentions) break;
      }
    }
    return List.unmodifiable(out);
  }

  String label({bool bn = false}) {
    if (overLimit) {
      return bn ? 'বার্তা অনেক লম্বা' : 'Message is too long';
    }
    if (attachmentsOverLimit) {
      return bn ? 'সংযুক্তি অনেক বেশি' : 'Too many attachments';
    }
    return bn ? 'খসড়া এই ডিভাইসেই আছে' : 'Draft stays on this device';
  }
}

/// P30 — reaction ledger for one message. One reaction per
/// user; tapping the same reaction removes it, tapping a
/// different one replaces it. Counts can never go negative
/// because they are derived from the per-user map.
class ReactionLedger {
  ReactionLedger({this.maxDistinct = 8});

  final int maxDistinct;
  final _byUser = <String, String>{};

  static const allowed = {'❤️', '👍', '😂', '😮', '😢', '🙏', '🔥', '👏'};

  /// Returns true when state changed. Unknown reactions,
  /// empty users, and a new distinct reaction past the cap
  /// are rejected without mutating state.
  bool toggle(String userId, String reaction) {
    if (userId.isEmpty || !allowed.contains(reaction)) return false;
    if (_byUser[userId] == reaction) {
      _byUser.remove(userId);
      return true;
    }
    final distinct = _byUser.values.toSet();
    if (!distinct.contains(reaction) && distinct.length >= maxDistinct) {
      return false;
    }
    _byUser[userId] = reaction;
    return true;
  }

  Map<String, int> get counts {
    final out = <String, int>{};
    for (final r in _byUser.values) {
      out[r] = (out[r] ?? 0) + 1;
    }
    return Map.unmodifiable(out);
  }

  String? reactionOf(String userId) => _byUser[userId];
  int get total => _byUser.length;
}

/// P31 — per-member seen-sequence tracking for one room.
/// Sequences only move forward; a stale or replayed receipt
/// can never un-see a message or inflate unread counts.
class SeenTracker {
  final _lastSeenSeq = <String, int>{};

  static const maxMembers = 1024;

  /// Records [seq] for [memberId]. Returns false for invalid
  /// input, a member past the cap, or a non-advancing seq.
  bool record(String memberId, int seq) {
    if (memberId.isEmpty || seq < 0) return false;
    final current = _lastSeenSeq[memberId];
    if (current == null && _lastSeenSeq.length >= maxMembers) {
      return false;
    }
    if (current != null && seq <= current) return false;
    _lastSeenSeq[memberId] = seq;
    return true;
  }

  int lastSeenSeq(String memberId) => _lastSeenSeq[memberId] ?? -1;

  /// Members (excluding the sender) who have seen [seq].
  List<String> seenBy(int seq, {required String senderId}) {
    final out = [
      for (final e in _lastSeenSeq.entries)
        if (e.key != senderId && e.value >= seq) e.key,
    ]..sort();
    return List.unmodifiable(out);
  }

  /// Unread count for [memberId] given the room head seq.
  int unread(String memberId, int headSeq) {
    if (headSeq < 0) return 0;
    final seen = lastSeenSeq(memberId);
    final n = headSeq - seen;
    return n < 0 ? 0 : n;
  }

  void forget(String memberId) => _lastSeenSeq.remove(memberId);
}

/// P32 — on-device message search. Query tokens must all
/// match (AND), comparison goes through the shared Bangla /
/// Latin normalization, results are newest-first and capped.
/// Local only; no server search is claimed.
class LocalMessageSearch {
  const LocalMessageSearch({this.cap = 50});

  final int cap;

  List<String> search(
    List<({String id, String body, int seq})> messages,
    String query,
  ) {
    final tokens = normalizeForSearch(
      query,
    ).split(' ').where((t) => t.isNotEmpty).toList();
    if (tokens.isEmpty) return const [];
    final hits = <({String id, int seq})>[];
    final seen = <String>{};
    for (final m in messages) {
      if (m.id.isEmpty || !seen.add(m.id)) continue;
      final body = normalizeForSearch(m.body);
      if (tokens.every(body.contains)) {
        hits.add((id: m.id, seq: m.seq));
      }
    }
    hits.sort((a, b) => b.seq.compareTo(a.seq));
    return List.unmodifiable(hits.take(cap.clamp(1, 200)).map((h) => h.id));
  }

  String label({bool bn = false}) =>
      bn ? 'খোঁজ শুধু এই ফোনে' : 'Search stays on this phone';
}
