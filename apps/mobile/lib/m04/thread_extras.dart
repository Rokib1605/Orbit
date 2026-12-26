import 'package:flutter/material.dart';

import '../chrome_l10n.dart';
import '../m02/theme.dart';
import '../store.dart' show Message;

/// M04 CP2 messaging-screen extras: honest receipt states, message
/// selection bar, jump-to-latest, day separators and copy formatting.
///
/// Receipt honesty rules (MA01b: private unread vs public receipts):
/// * "Read by N" may ONLY come from PUBLIC receipts — the
///   `sync_all`/`sync` receipts the server publishes after enforcing
///   each reader's read-receipt privacy preference
///   (docs/ADDA_MULTIROOM_API.md @ 6b6f6b32).
/// * PRIVATE read progress (the per-account cursor that clears
///   unread on the reader's own devices) must never be displayed as
///   a public receipt. Disabling public receipts does not block
///   private unread clearing, and re-enabling them does not publish
///   old private progress.
/// * Projections that cannot distinguish the two (e.g. the USB
///   snapshot `people[].through`) are [ReceiptSource.unknownProjection]
///   and downgrade to the honest weaker state, `Sent`.
///   API NEED: the snapshot should expose public receipts
///   separately from private progress.
/// * There is no separate "delivered" signal in the current RPC
///   contract, so none is invented here.
/// * Local preview has no server at all, so own messages are
///   labelled "Local preview" — never Sent/Delivered/Read.
enum ReceiptState { queued, reviewRequired, sent, read, localPreview }

/// Where a read-through signal came from.
enum ReceiptSource {
  /// Server-published, privacy-enforced public receipts.
  publicSync,

  /// Private per-account read progress. Never displayable.
  privateProgress,

  /// A projection that cannot distinguish private from public.
  unknownProjection,
}

/// Receipt for one of my messages, or null for other people's.
/// [source] defaults to [ReceiptSource.publicSync] for callers
/// whose delivery string was already derived from public receipts;
/// any other source downgrades "Read by N" to `Sent`.
({ReceiptState state, String label})? receiptFor({
  required bool mine,
  required bool connected,
  String? delivery,
  ReceiptSource source = ReceiptSource.publicSync,
}) {
  if (!mine) return null;
  if (!connected) {
    return (state: ReceiptState.localPreview, label: 'Local preview');
  }
  return switch (delivery) {
    'Queued' => (state: ReceiptState.queued, label: 'Queued'),
    'Review required' => (
      state: ReceiptState.reviewRequired,
      label: 'Review required',
    ),
    String s
        when s.startsWith('Read by ') && source == ReceiptSource.publicSync =>
      (state: ReceiptState.read, label: s),
    _ => (state: ReceiptState.sent, label: 'Sent'),
  };
}

/// Public receipt label from a verified public read count, or the
/// weaker `Sent` when no public receipt covers the message.
String publicReceiptLabel(int publicReadCount) =>
    publicReadCount > 0 ? 'Read by $publicReadCount' : 'Sent';

/// Small icon + label shown in my bubble footer.
class ReceiptChip extends StatelessWidget {
  final ReceiptState state;
  final String label;
  const ReceiptChip({super.key, required this.state, required this.label});

  IconData get _icon => switch (state) {
    ReceiptState.queued => Icons.schedule,
    ReceiptState.reviewRequired => Icons.error_outline,
    ReceiptState.sent => Icons.done,
    ReceiptState.read => Icons.done_all,
    ReceiptState.localPreview => Icons.phone_android_outlined,
  };

  Color get _color => switch (state) {
    ReceiptState.reviewRequired => M02Colors.coral,
    ReceiptState.read => M02Colors.mint,
    _ => M02Colors.muted,
  };

  @override
  // MA67: excluded visual subtree — the status text merged
  // in after the label and was read twice.
  Widget build(BuildContext context) => Semantics(
    container: true,
    label: chrome(context, 'Message status: $label', 'বার্তার অবস্থা: $label'),
    child: ExcludeSemantics(
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(_icon, size: 13, color: _color),
          const SizedBox(width: 3),
          Flexible(
            child: Text(
              label,
              style: TextStyle(fontSize: 11, color: _color),
              overflow: TextOverflow.ellipsis,
            ),
          ),
        ],
      ),
    ),
  );
}

/// Day separator label for [d] relative to [now]:
/// Today / Yesterday / "21 Dec 2026".
String dayLabelFor(DateTime d, DateTime now) {
  final today = DateTime(now.year, now.month, now.day);
  final day = DateTime(d.year, d.month, d.day);
  if (day == today) return 'Today';
  if (day == today.subtract(const Duration(days: 1))) return 'Yesterday';
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  return '${d.day} ${months[d.month - 1]} ${d.year}';
}

/// Whether a day separator belongs before [m] given the next-older
/// message [older] (null at the start of history).
bool needsDaySeparator(Message m, Message? older) =>
    older == null ||
    older.time.day != m.time.day ||
    older.time.month != m.time.month ||
    older.time.year != m.time.year;

/// Clipboard text for copied messages, chronological. A single
/// message copies as its bare text; several copy as "Name: text"
/// lines so the conversation stays readable when pasted.
String copyTextFor(List<Message> messages, Map<String, String> names) {
  final sorted = [...messages]..sort((a, b) => a.time.compareTo(b.time));
  if (sorted.length == 1) return sorted.single.text;
  return sorted.map((m) => '${names[m.from] ?? m.from}: ${m.text}').join('\n');
}

/// Bar shown while messages are selected: count, copy, close.
class SelectionBar extends StatelessWidget {
  final int count;
  final VoidCallback onCopy;
  final VoidCallback onClose;
  const SelectionBar({
    super.key,
    required this.count,
    required this.onCopy,
    required this.onClose,
  });

  @override
  Widget build(BuildContext context) => Material(
    color: M02Colors.panel,
    child: Padding(
      padding: const EdgeInsets.fromLTRB(4, 2, 8, 2),
      child: Row(
        children: [
          IconButton(
            tooltip: chrome(context, 'Exit selection', 'বাছাই থেকে বের হন'),
            onPressed: onClose,
            icon: const Icon(Icons.close),
          ),
          Expanded(
            // MA67: count changes are announced; Bangla chrome.
            child: Semantics(
              liveRegion: true,
              child: Text(
                chrome(
                  context,
                  '$count selected',
                  '${localizedDigits(context, count)}টি বাছাই করা',
                ),
                style: const TextStyle(fontWeight: FontWeight.w600),
              ),
            ),
          ),
          TextButton.icon(
            onPressed: count == 0 ? null : onCopy,
            icon: const Icon(Icons.copy, size: 18),
            label: Text(chrome(context, 'Copy', 'কপি করুন')),
          ),
        ],
      ),
    ),
  );
}

/// Floating "jump to latest" pill, shown when scrolled away from
/// the newest message. [newCount] badges messages that arrived
/// while scrolled up.
class JumpToLatestButton extends StatelessWidget {
  final int newCount;
  final VoidCallback onPressed;
  const JumpToLatestButton({
    super.key,
    required this.newCount,
    required this.onPressed,
  });

  @override
  // MA67: one button node — previously the Semantics label
  // wrapped a second, nested FilledButton stop whose text
  // duplicated the announcement.
  Widget build(BuildContext context) => Semantics(
    container: true,
    button: true,
    label: newCount > 0
        ? chrome(
            context,
            'Jump to latest message, $newCount new',
            'সর্বশেষ বার্তায় যান, ${localizedDigits(context, newCount)}টি নতুন',
          )
        : chrome(context, 'Jump to latest message', 'সর্বশেষ বার্তায় যান'),
    onTap: onPressed,
    child: ExcludeSemantics(
      child: FilledButton.tonalIcon(
        onPressed: onPressed,
        icon: const Icon(Icons.arrow_downward, size: 18),
        label: Text(
          newCount > 0
              ? chrome(
                  context,
                  '$newCount new',
                  '${localizedDigits(context, newCount)}টি নতুন',
                )
              : chrome(context, 'Latest', 'সর্বশেষ'),
        ),
        style: FilledButton.styleFrom(
          visualDensity: VisualDensity.compact,
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          minimumSize: const Size(48, 48),
        ),
      ),
    ),
  );
}
