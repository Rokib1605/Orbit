import 'package:flutter/material.dart';

import '../chrome_l10n.dart';
import '../core/search_text.dart';
import '../core/l10n.dart';
import '../m03/components/design.dart';
import '../store.dart';
import 'inbox_state.dart';

export 'inbox_state.dart';

/// M04 Checkpoint 1 — connected inbox widgets and local search.
///
/// Everything here reads the existing [OrbitStore] projection
/// (direct + group rooms, unread counts, pin/mute/archive flags).
/// Search covers conversation titles and locally available
/// messages only; it does not claim server-side search.

/// One locally available message matching a search query.
class MessageSearchHit {
  final Room room;
  final Message message;
  const MessageSearchHit(this.room, this.message);
}

/// Messages (newest first) whose text or sender name matches
/// [query], restricted to rooms the current profile can see.
/// Archived rooms are included and labelled in the UI so a hit is
/// never silently hidden; blocked direct chats stay hidden via
/// [OrbitStore.canSee].
///
/// MA70: matching is normalized (Bangla NFC/NFD, ZWJ/ZWNJ,
/// Bengali digits, case — see [normalizeForSearch]); a query
/// that normalizes to empty matches nothing. Hidden-for-me
/// messages and messages from senders blocked by me (shared
/// groups included) are never returned, by text or by sender
/// name. [roomFilter], when given, additionally restricts hits
/// to rooms passing it — the inbox passes its active chip
/// filter so Groups/Direct/Unread/Archived apply to the
/// Messages section exactly as to the conversation list.
List<MessageSearchHit> searchLocalMessages(
  OrbitStore store,
  String query, {
  int limit = 50,
  bool Function(Room room)? roomFilter,
}) {
  final q = normalizeForSearch(query);
  if (q.isEmpty || limit <= 0) return const [];
  // MA27: bounded top-[limit] newest hits instead of collecting
  // and sorting every match (a common word can match most of a
  // 10k-message history); sender-name matching is cached per
  // search instead of recomputed per message.
  final nameCache = <String, bool>{};
  bool nameMatches(String uid) => nameCache.putIfAbsent(
    uid,
    () => searchContains(store.names[uid] ?? '', q),
  );
  final hits = <MessageSearchHit>[];
  for (final room in store.visibleRooms) {
    if (roomFilter != null && !roomFilter(room)) continue;
    for (final m in store.messages(room.id)) {
      if (!store.searchable(m)) continue;
      if (!searchContains(m.text, q) && !nameMatches(m.from)) {
        continue;
      }
      // Insert keeping newest-first order, capped at [limit].
      var at = hits.length;
      while (at > 0 && hits[at - 1].message.time.isBefore(m.time)) {
        at--;
      }
      if (at >= limit) continue;
      hits.insert(at, MessageSearchHit(room, m));
      if (hits.length > limit) hits.removeLast();
    }
  }
  return hits;
}

/// Total unread across non-archived, non-muted conversations —
/// the count shown on the Chats tab badge. Muted/archived unread
/// still shows on its own row (greyed), it just does not badge
/// the tab.
int totalUnread(OrbitStore store) {
  var total = 0;
  for (final room in store.visibleRooms) {
    if (store.archived(room.id) || store.muted(room.id)) continue;
    total += store.unread(room.id);
  }
  return total;
}

/// Offline / error banner with an explicit retry action. The copy
/// is honest about what is shown: cached/local rows stay visible
/// underneath, nothing is claimed to have synced.
class InboxStateBanner extends StatelessWidget {
  final InboxLoadState state;
  final bool connected;
  final VoidCallback? onRetry;
  const InboxStateBanner({
    super.key,
    required this.state,
    required this.connected,
    this.onRetry,
  });

  @override
  Widget build(BuildContext context) {
    final offline = state == InboxLoadState.offline;
    final revoked = state == InboxLoadState.revoked;
    final label = revoked
        ? chrome(
            context,
            'Session ended — this device is no longer signed in. '
                'Sign in again to reconnect. Nothing is live.',
            'সেশন শেষ — এই ডিভাইস আর সাইন ইন করা নেই। '
                'আবার সংযোগ করতে সাইন ইন করুন। কিছুই লাইভ নয়।',
          )
        : offline
        ? connected
              ? chrome(
                  context,
                  'Offline — showing chats already on this phone. '
                      'New messages will appear after reconnecting.',
                  'অফলাইন — এই ফোনে থাকা চ্যাট দেখানো হচ্ছে। '
                      'আবার সংযোগ হলে নতুন বার্তা আসবে।',
                )
              : chrome(
                  context,
                  'Offline (local preview) — showing sample chats '
                      'stored on this phone.',
                  'অফলাইন (লোকাল প্রিভিউ) — এই ফোনে থাকা '
                      'নমুনা চ্যাট দেখানো হচ্ছে।',
                )
        : chrome(
            context,
            'Could not refresh chats. Showing what is already '
                'on this phone.',
            'চ্যাট রিফ্রেশ করা যায়নি। ফোনে যা আছে তাই দেখানো হচ্ছে।',
          );
    // MA67: container live region; the visible copy is
    // excluded so it is not merged in and read twice. The
    // Retry button remains its own stop.
    return Semantics(
      container: true,
      liveRegion: true,
      label: label,
      child: Container(
        width: double.infinity,
        margin: const EdgeInsets.only(bottom: 10),
        padding: const EdgeInsets.fromLTRB(14, 10, 6, 10),
        decoration: BoxDecoration(
          color: OrbitColors.coral.withValues(alpha: .16),
          borderRadius: BorderRadius.circular(14),
        ),
        // MA61: retry stacks below the message so Bangla copy at
        // large text scale cannot overflow the row (360dp).
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            ExcludeSemantics(
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(
                    revoked
                        ? Icons.lock_outline
                        : offline
                        ? Icons.cloud_off_outlined
                        : Icons.error_outline,
                    size: 19,
                    color: OrbitColors.coral,
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Text(label, style: const TextStyle(fontSize: 13)),
                  ),
                ],
              ),
            ),
            if (onRetry != null)
              Align(
                alignment: Alignment.centerRight,
                child: TextButton.icon(
                  onPressed: onRetry,
                  style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
                  icon: const Icon(Icons.refresh, size: 17),
                  label: Text(chrome(context, 'Retry', 'আবার চেষ্টা করুন')),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// Loading state: skeleton rows with an accessible label.
class InboxLoadingList extends StatelessWidget {
  const InboxLoadingList({super.key});

  @override
  Widget build(BuildContext context) => Semantics(
    container: true,
    liveRegion: true,
    label: chrome(context, 'Loading conversations', 'কথোপকথন লোড হচ্ছে'),
    child: const ExcludeSemantics(
      child: Column(
        children: [
          OrbitSkeletonRow(),
          OrbitSkeletonRow(),
          OrbitSkeletonRow(),
          OrbitSkeletonRow(),
          OrbitSkeletonRow(),
        ],
      ),
    ),
  );
}

/// One message search result: room title, sender, snippet and
/// timestamp. Tapping opens that conversation.
class MessageHitRow extends StatelessWidget {
  final String roomTitle;
  final String senderName;
  final String snippet;
  final String timeLabel;
  final bool archived;
  final VoidCallback onTap;
  const MessageHitRow({
    super.key,
    required this.roomTitle,
    required this.senderName,
    required this.snippet,
    required this.timeLabel,
    this.archived = false,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final mutedColor = Theme.of(context).colorScheme.onSurfaceVariant;
    // MA67: container + excluded visual subtree so room,
    // time and snippet are not read again after the label.
    return Semantics(
      container: true,
      button: true,
      onTap: onTap,
      label: context.appLanguage.usesBanglaChrome
          ? '$roomTitle-এ $senderName-এর বার্তা: $snippet, $timeLabel'
                '${archived ? ', আর্কাইভ করা চ্যাট' : ''}'
          : 'Message in $roomTitle from $senderName: $snippet, $timeLabel'
                '${archived ? ', archived chat' : ''}',
      child: ExcludeSemantics(
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(14),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 12, horizontal: 4),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Padding(
                  padding: const EdgeInsets.only(top: 2),
                  child: Icon(
                    Icons.chat_bubble_outline,
                    size: 18,
                    color: mutedColor,
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      // MA81: archived + time beside the title
                      // overflowed 360dp at 2.5x text (both
                      // languages); at large text they stack
                      // under the title instead.
                      if (MediaQuery.textScalerOf(context).scale(1) > 1.6) ...[
                        Text(
                          roomTitle,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontWeight: FontWeight.w700,
                            fontSize: 14.5,
                          ),
                        ),
                        Text(
                          archived
                              ? '${context.tr('archived')} · $timeLabel'
                              : timeLabel,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontSize: 12, color: mutedColor),
                        ),
                      ] else
                        Row(
                          children: [
                            Expanded(
                              child: Text(
                                roomTitle,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                  fontWeight: FontWeight.w700,
                                  fontSize: 14.5,
                                ),
                              ),
                            ),
                            if (archived)
                              Padding(
                                padding: const EdgeInsets.only(right: 6),
                                child: Text(
                                  context.tr('archived'),
                                  style: TextStyle(
                                    fontSize: 11,
                                    color: mutedColor,
                                  ),
                                ),
                              ),
                            Text(
                              timeLabel,
                              style: TextStyle(fontSize: 12, color: mutedColor),
                            ),
                          ],
                        ),
                      const SizedBox(height: 2),
                      Text(
                        '$senderName: $snippet',
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 13.5, color: mutedColor),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
