import '../chrome_l10n.dart' show chromeFor;
import '../core/search_text.dart';
import '../store.dart' show Message;

/// MA18 message lifecycle (brief §11, MB14 delivery semantics).
///
/// States are distinct and never conflated:
/// * [draft] — composer text only, nothing queued.
/// * [queued] — durably in the local outbox, not yet submitted.
/// * [sending] — submission in flight.
/// * [accepted] — server accepted and ordered the event (`send` 200).
///   This is NOT recipient delivery (MB14 normative).
/// * [delivered] — only from a sync receipt signal; the current RPC
///   contract has no separate delivered signal, so nothing produces
///   this state yet and none is invented.
/// * [read] — only from PUBLIC, privacy-enforced read receipts.
///   Private unread progress never becomes [read].
/// * [failed] — submission failed or needs review; text/clientId kept
///   so retry is idempotent on `(sender, clientId)`.
/// * [deleted] — tombstone event; content is gone for everyone.
/// * [localPreview] — no server at all; never Sent/Delivered/Read.
enum MessageLifecycle {
  draft,
  queued,
  sending,
  accepted,
  delivered,
  read,
  failed,
  deleted,
  localPreview,
}

/// Honest short label per state. [MessageLifecycle.accepted] reads
/// "Sent" (server accepted) — semantics text must say it is not yet
/// delivered; see [lifecycleSemantics].
String lifecycleLabel(MessageLifecycle state, {int publicReadCount = 0}) =>
    switch (state) {
      MessageLifecycle.draft => 'Draft',
      MessageLifecycle.queued => 'Queued',
      MessageLifecycle.sending => 'Sending…',
      MessageLifecycle.accepted => 'Sent',
      MessageLifecycle.delivered => 'Delivered',
      MessageLifecycle.read =>
        publicReadCount > 0 ? 'Read by $publicReadCount' : 'Read',
      MessageLifecycle.failed => 'Not sent',
      MessageLifecycle.deleted => 'Deleted',
      MessageLifecycle.localPreview => 'Local preview',
    };

/// Screen-reader / tooltip wording that keeps accepted ≠ delivered.
String lifecycleSemantics(MessageLifecycle state) => switch (state) {
  MessageLifecycle.accepted =>
    'Accepted by server. Not yet confirmed delivered.',
  MessageLifecycle.delivered => 'Delivered to recipient device.',
  MessageLifecycle.read => 'Read (public receipt).',
  MessageLifecycle.queued => 'Queued on this device, not yet sent.',
  MessageLifecycle.sending => 'Sending now.',
  MessageLifecycle.failed => 'Not sent. Retry keeps the same message id.',
  MessageLifecycle.deleted => 'Deleted for everyone.',
  MessageLifecycle.draft => 'Draft, not queued.',
  MessageLifecycle.localPreview => 'Local preview only, no server.',
};

/// Legal forward transitions. Delivered/read are unreachable from
/// optimistic states without a receipt signal; deleted is terminal.
bool canTransition(MessageLifecycle from, MessageLifecycle to) {
  if (from == to) return true;
  return switch (from) {
    MessageLifecycle.draft => to == MessageLifecycle.queued,
    MessageLifecycle.queued =>
      to == MessageLifecycle.sending || to == MessageLifecycle.failed,
    MessageLifecycle.sending =>
      to == MessageLifecycle.accepted ||
          to == MessageLifecycle.queued ||
          to == MessageLifecycle.failed,
    MessageLifecycle.failed =>
      to == MessageLifecycle.queued || to == MessageLifecycle.deleted,
    MessageLifecycle.accepted =>
      to == MessageLifecycle.delivered ||
          to == MessageLifecycle.read ||
          to == MessageLifecycle.deleted,
    MessageLifecycle.delivered =>
      to == MessageLifecycle.read || to == MessageLifecycle.deleted,
    MessageLifecycle.read => to == MessageLifecycle.deleted,
    MessageLifecycle.deleted => false,
    MessageLifecycle.localPreview => to == MessageLifecycle.deleted,
  };
}

/// Derive lifecycle for one of my messages from projection signals.
/// [delivery] is the store's delivery string; [publicReadCount] must
/// come from public receipts only (0 when unknown/private).
MessageLifecycle lifecycleFor({
  required bool connected,
  String? delivery,
  bool queued = false,
  bool sending = false,
  bool deleted = false,
  int publicReadCount = 0,
}) {
  if (deleted) return MessageLifecycle.deleted;
  if (!connected) return MessageLifecycle.localPreview;
  if (sending) return MessageLifecycle.sending;
  if (queued || delivery == 'Queued') return MessageLifecycle.queued;
  if (delivery == 'Review required' || delivery == 'Failed') {
    return MessageLifecycle.failed;
  }
  if (publicReadCount > 0 || (delivery?.startsWith('Read by ') ?? false)) {
    return MessageLifecycle.read;
  }
  // Server event exists (projection includes it): accepted, not
  // delivered — no delivered signal exists in the contract.
  return MessageLifecycle.accepted;
}

/// Window over a long thread: newest [size] messages render first,
/// older slices load on demand. Scroll position is retained by the
/// reversed list; growing the window never reorders messages.
class ThreadWindow {
  ThreadWindow({this.pageSize = 50}) : size = pageSize;
  final int pageSize;
  int size;

  bool hasOlder(int total) => total > size;
  int visibleCount(int total) => total < size ? total : size;

  /// Grow by one page; returns true if the window changed.
  bool loadOlder(int total) {
    if (!hasOlder(total)) return false;
    size += pageSize;
    return true;
  }

  /// Expand so [indexFromNewest] (0 = newest) is inside the window,
  /// e.g. after a search jump. Returns true if it grew.
  bool ensureVisible(int indexFromNewest) {
    if (indexFromNewest < size) return false;
    size = indexFromNewest + 1;
    return true;
  }

  void reset() => size = pageSize;
}

/// In-thread search over loaded messages, newest first. Deleted /
/// hidden / blocked-sender messages are excluded by the caller
/// passing searchable ones (MA70). Matching is normalized
/// (Bangla NFC/NFD, ZWJ/ZWNJ, Bengali digits, case); a query
/// that normalizes to empty matches nothing.
/// MA107: in-thread search result cap (newest first). The
/// thread sheet labels the cap instead of implying the
/// capped list is every match.
const maxThreadSearchResults = 100;

List<Message> searchMessages(
  List<Message> messages,
  String query, {
  int limit = maxThreadSearchResults,
}) {
  if (limit <= 0) return const [];
  final cappedLimit = limit > maxThreadSearchResults
      ? maxThreadSearchResults
      : limit;
  final boundedQuery = query.runes.length > 256
      ? String.fromCharCodes(query.runes.take(256))
      : query;
  final q = normalizeForSearch(boundedQuery);
  if (q.isEmpty) return const [];
  final out = <Message>[];
  final seen = <String>{};
  for (final m in messages.reversed) {
    if (out.length >= cappedLimit) break;
    // A duplicated message id is one result, not two.
    if (!seen.add(m.id)) continue;
    if (searchContains(m.text, q)) out.add(m);
  }
  return out;
}

/// Group roles as reflected by the client. The backend enforces
/// authorization; the client only hides/disables what the contract
/// says this role cannot do, and surfaces server denials honestly.
class GroupPermissions {
  const GroupPermissions({required this.isOwner, required this.isMember});
  final bool isOwner;
  final bool isMember;

  bool get canSend => isMember;
  bool get canAddMember => isOwner;
  bool get canRemoveOthers => isOwner;
  bool get canTransferOwner => isOwner;
  bool get canLeave => isMember && !isOwner;

  bool canRemove(String memberId, String me, String? ownerId) =>
      memberId != ownerId && (memberId == me || isOwner);
}

/// Honest user copy for backend authorization / roster denials.
/// Never claim the change happened.
String groupAuthzMessage(String? code, {bool bangla = false}) => switch (code) {
  'roster_changed' => chromeFor(
    bangla,
    'The group changed before this finished. Check members and try again.',
    'এটি শেষ হওয়ার আগেই গ্রুপ বদলে গেছে। সদস্যদের দেখে আবার চেষ্টা করুন।',
  ),
  // Surface-specific English: here `unavailable` is a group
  // permission denial, not the generic feature-off copy.
  'unavailable' => chromeFor(
    bangla,
    'You do not have permission for that in this group.',
    'এই গ্রুপে এর অনুমতি আপনার নেই।',
  ),
  'room_full' => chromeFor(bangla, 'This group is full.', 'এই গ্রুপটি পূর্ণ।'),
  'rate_limited' => chromeFor(
    bangla,
    'Too many changes just now. Wait and try again.',
    'এখন অনেক পরিবর্তন হয়েছে। একটু অপেক্ষা করে আবার চেষ্টা করুন।',
  ),
  _ => chromeFor(
    bangla,
    'Could not confirm the change. Check the group again.',
    'পরিবর্তনটি নিশ্চিত করা যায়নি। গ্রুপটি আবার দেখুন।',
  ),
};
