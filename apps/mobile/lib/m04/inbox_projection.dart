import '../chrome_l10n.dart'
    show inboxDeliveryLabel, inboxDeliverySemanticsLabel;
import '../store.dart';
import 'inbox_state.dart' show formatInboxTime;

/// MA17 — inbox projection: one immutable entry per conversation,
/// built in a single pass over the (already indexed) store so a
/// 500-conversation inbox does not rescan message history per row.
///
/// Privacy: when [OrbitStore.showPreviews] is false, message and
/// draft text are masked here — the single place previews are
/// produced — so inbox rows and search snippets cannot leak text
/// the user asked to hide. Title, time, unread and draft *state*
/// remain visible. Presence is never invented here.
class InboxEntry {
  final Room room;
  final String title;
  final String preview;
  final String timeLabel;
  final DateTime? lastActivity;
  final int unread;
  final bool pinned;
  final bool muted;
  final bool archived;
  final bool isDraft;
  final String? deliveryLabel;

  /// MA81: TalkBack wording for [deliveryLabel] (Sent keeps
  /// the not-yet-delivered boundary); null with no label.
  final String? deliverySemanticsLabel;

  const InboxEntry({
    required this.room,
    required this.title,
    required this.preview,
    required this.timeLabel,
    required this.lastActivity,
    required this.unread,
    required this.pinned,
    required this.muted,
    required this.archived,
    required this.isDraft,
    required this.deliveryLabel,
    this.deliverySemanticsLabel,
  });

  String get id => room.id;
  bool get group => room.group;
}

/// Masked preview copy (also used for search snippets).
const hiddenPreview = 'Preview hidden';
const hiddenPreviewBn = 'প্রিভিউ লুকানো';

/// Build entries for [rooms] (already filtered/sorted by the
/// store) honouring the preview-privacy setting.
List<InboxEntry> buildInboxEntries(
  OrbitStore s,
  List<Room> rooms, {
  bool bangla = false,
}) {
  final now = s.clock();
  return [
    for (final r in rooms)
      () {
        final m = s.lastMessage(r.id);
        final draft = s.draft(r.id);
        final isDraft = draft.isNotEmpty;
        final String preview;
        // MA70: a blocked sender's group message must not leak
        // through the inbox preview (search already excludes
        // it); mask it like a hidden preview. Own draft is the
        // user's own text and stays governed by showPreviews.
        if (!isDraft && m != null && !s.searchable(m)) {
          preview = bangla ? hiddenPreviewBn : hiddenPreview;
        } else if (!s.showPreviews) {
          preview = isDraft
              ? (bangla ? hiddenPreviewBn : hiddenPreview)
              : m == null
              ? (bangla ? 'কথোপকথন শুরু করুন' : 'Start a conversation')
              : (bangla ? hiddenPreviewBn : hiddenPreview);
        } else if (isDraft) {
          preview = draft;
        } else if (m == null) {
          // MA81: was English-only when previews were shown
          // (the hidden-preview branch already localized it).
          preview = bangla ? 'কথোপকথন শুরু করুন' : 'Start a conversation';
        } else {
          final who = m.from == s.me
              ? (bangla ? 'আপনি: ' : 'You: ')
              : r.group
              ? '${s.names[m.from] ?? m.from}: '
              : '';
          preview = '$who${m.text}';
        }
        return InboxEntry(
          room: r,
          title: s.title(r),
          preview: preview,
          timeLabel: m == null
              ? ''
              : formatInboxTime(m.time, now, bangla: bangla),
          lastActivity: m?.time,
          unread: s.unread(r.id),
          pinned: s.pinned(r.id),
          muted: s.muted(r.id),
          archived: s.archived(r.id),
          isDraft: isDraft,
          // MA81: allowlisted + localized (unknown store
          // strings render no claim), and suppressed beside a
          // draft preview — the previous message's Sent/Queued
          // state must not read as the draft's state.
          deliveryLabel: m == null || isDraft
              ? null
              : inboxDeliveryLabel(s.delivery[m.id], bangla: bangla),
          deliverySemanticsLabel: m == null || isDraft
              ? null
              : inboxDeliverySemanticsLabel(s.delivery[m.id], bangla: bangla),
        );
      }(),
  ];
}

/// Pagination window over the inbox: render the first [pageSize]
/// conversations, grow on scroll/button. Pure logic, unit-tested;
/// the list itself is a builder sliver so off-screen rows in the
/// window are still not built.
class InboxPager {
  InboxPager({this.pageSize = 50});

  final int pageSize;
  int _visible = 50;
  String _key = '';

  int get visible => _visible;

  /// Reset the window when the query/filter/account changes so a
  /// new result set starts at the top page.
  void syncKey(String key) {
    if (key == _key) return;
    _key = key;
    _visible = pageSize;
  }

  bool hasMore(int total) => _visible < total;

  /// Grow by one page; returns true if the window changed.
  bool grow(int total) {
    if (!hasMore(total)) return false;
    _visible = (_visible + pageSize).clamp(0, total);
    return true;
  }

  List<T> window<T>(List<T> items) =>
      items.length <= _visible ? items : items.sublist(0, _visible);
}
