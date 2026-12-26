import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';

import '../../chrome_l10n.dart';
import '../../core/l10n.dart';
import '../components/design.dart';

/// Data for one inbox row. Delivery/read text is shown only when
/// supplied by the backend/store — never fabricated.
class InboxRowData {
  final String? roomId;
  final String title;
  final String preview;
  final String timeLabel;
  final int unread;
  final bool pinned;
  final bool muted;
  final bool isDraft;
  final bool archived;
  final bool isGroup;
  final String? deliveryLabel;

  /// MA81: TalkBack wording for [deliveryLabel]; falls back
  /// to the visual label when the caller supplies none.
  final String? deliverySemanticsLabel;
  const InboxRowData({
    this.roomId,
    required this.title,
    required this.preview,
    required this.timeLabel,
    this.unread = 0,
    this.pinned = false,
    this.muted = false,
    this.isDraft = false,
    this.archived = false,
    this.isGroup = false,
    this.deliveryLabel,
    this.deliverySemanticsLabel,
  });
}

/// Inbox conversation row with swipe pin (right) / mute (left),
/// animated unread badge, draft/muted/pinned indicators.
class InboxRow extends StatelessWidget {
  final InboxRowData data;
  final Widget avatar;
  final VoidCallback onTap;
  final VoidCallback? onLongPress;
  final VoidCallback? onTogglePin;
  final VoidCallback? onToggleMute;

  /// MA67: selected state announced on the row node itself.
  final bool selected;
  const InboxRow({
    super.key,
    required this.data,
    required this.avatar,
    required this.onTap,
    this.onLongPress,
    this.onTogglePin,
    this.onToggleMute,
    this.selected = false,
  });

  @override
  Widget build(BuildContext context) {
    final d = data;
    final mutedColor = Theme.of(context).colorScheme.onSurfaceVariant;
    final bangla = context.appLanguage.usesBanglaChrome;
    // MA81: at large text the delivery label stacks below
    // the preview instead of truncating to a 90dp ellipsis
    // beside it (the honesty state must stay readable).
    final largeText = MediaQuery.textScalerOf(context).scale(1) > 1.6;
    Widget previewText() => Text(
      d.isDraft ? '${context.tr('draft')} · ${d.preview}' : d.preview,
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
      style: TextStyle(
        fontSize: 14,
        color: d.isDraft
            ? (Theme.of(context).brightness == Brightness.dark
                  ? OrbitColors.gold
                  : const Color(0xff8a5a00))
            : d.unread > 0
            ? Theme.of(context).colorScheme.onSurface
            : mutedColor,
      ),
    );
    Widget deliveryText() => Text(
      d.deliveryLabel!,
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
      style: TextStyle(fontSize: 11, color: mutedColor),
    );
    Widget unreadBadge() => AnimatedScale(
      scale: d.unread > 0 ? 1 : 0,
      // MA40: honour reduced motion.
      duration: MediaQuery.disableAnimationsOf(context)
          ? Duration.zero
          : const Duration(milliseconds: 220),
      curve: Curves.easeOutBack,
      child: d.unread > 0
          ? Badge(
              backgroundColor: d.muted ? mutedColor : OrbitColors.mint,
              textColor: OrbitColors.night,
              label: Text(localizedDigits(context, d.unread)),
            )
          : const SizedBox.shrink(),
    );
    // MA67: one container button node per row. The visual
    // subtree is excluded so title/time/preview/badge/avatar
    // are not read again after the label, and the swipe /
    // long-press actions are exposed as TalkBack custom
    // actions (they were gesture-only before).
    final row = Semantics(
      container: true,
      button: true,
      selected: selected,
      onTap: onTap,
      customSemanticsActions: {
        if (onTogglePin != null)
          CustomSemanticsAction(
            label: d.pinned
                ? chrome(context, 'Unpin chat', 'চ্যাট আনপিন করুন')
                : chrome(context, 'Pin chat', 'চ্যাট পিন করুন'),
          ): onTogglePin!,
        if (onToggleMute != null)
          CustomSemanticsAction(
            label: d.muted
                ? chrome(context, 'Unmute chat', 'চ্যাটের শব্দ চালু করুন')
                : chrome(context, 'Mute chat', 'চ্যাট নীরব করুন'),
          ): onToggleMute!,
        if (onLongPress != null)
          CustomSemanticsAction(
            label: chrome(context, 'Chat options', 'চ্যাটের অপশন'),
          ): onLongPress!,
      },
      label: bangla
          ? '${d.title}, ${d.isGroup ? 'গ্রুপ চ্যাট' : 'সরাসরি চ্যাট'}'
                '${d.unread > 0 ? ', ${localizedDigits(context, d.unread)}টি অপঠিত' : ''}'
                '${d.pinned ? ', পিন করা' : ''}'
                '${d.muted ? ', নীরব' : ''}'
                '${d.archived ? ', আর্কাইভ করা' : ''}'
                '${d.isDraft ? ', খসড়া' : ''}'
                '${d.timeLabel.isNotEmpty ? ', ${d.timeLabel}' : ''}'
                '${d.preview.isNotEmpty ? ', ${d.preview}' : ''}'
                '${(d.deliverySemanticsLabel ?? d.deliveryLabel) != null ? ', ${d.deliverySemanticsLabel ?? d.deliveryLabel}' : ''}'
          : '${d.title}, ${d.isGroup ? 'group chat' : 'direct chat'}'
                '${d.unread > 0 ? ', ${d.unread} unread' : ''}'
                '${d.pinned ? ', pinned' : ''}'
                '${d.muted ? ', muted' : ''}'
                '${d.archived ? ', archived' : ''}'
                '${d.isDraft ? ', draft' : ''}'
                '${d.timeLabel.isNotEmpty ? ', ${d.timeLabel}' : ''}'
                '${d.preview.isNotEmpty ? ', ${d.preview}' : ''}'
                '${(d.deliverySemanticsLabel ?? d.deliveryLabel) != null ? ', ${d.deliverySemanticsLabel ?? d.deliveryLabel}' : ''}',
      child: ExcludeSemantics(
        child: InkWell(
          onTap: onTap,
          onLongPress: onLongPress,
          borderRadius: BorderRadius.circular(18),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 11, horizontal: 4),
            child: Row(
              children: [
                avatar,
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              d.title,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontWeight: d.unread > 0
                                    ? FontWeight.w800
                                    : FontWeight.w700,
                                fontSize: 16.5,
                              ),
                            ),
                          ),
                          // MA49: at 2.5x the pin/mute glyphs yield
                          // to title+time; the semantics label above
                          // still announces pinned/muted.
                          if (d.pinned &&
                              MediaQuery.textScalerOf(context).scale(1) <= 1.6)
                            const Icon(
                              Icons.push_pin,
                              size: 15,
                              color: OrbitColors.gold,
                            ),
                          if (d.muted &&
                              MediaQuery.textScalerOf(context).scale(1) <= 1.6)
                            Icon(Icons.volume_off, size: 15, color: mutedColor),
                          const SizedBox(width: 4),
                          Flexible(
                            child: Text(
                              d.timeLabel,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              textAlign: TextAlign.end,
                              style: TextStyle(
                                fontSize: 12,
                                color: d.unread > 0 && !d.muted
                                    ? Theme.of(context).colorScheme.primary
                                    : mutedColor,
                                fontWeight: d.unread > 0
                                    ? FontWeight.w700
                                    : FontWeight.normal,
                              ),
                            ),
                          ),
                        ],
                      ),
                      const SizedBox(height: 4),
                      if (largeText) ...[
                        previewText(),
                        if (d.deliveryLabel != null || d.unread > 0)
                          Row(
                            children: [
                              if (d.deliveryLabel != null)
                                Expanded(child: deliveryText())
                              else
                                const Spacer(),
                              unreadBadge(),
                            ],
                          ),
                      ] else
                        Row(
                          children: [
                            Expanded(child: previewText()),
                            if (d.deliveryLabel != null)
                              Padding(
                                padding: const EdgeInsets.only(right: 8),
                                child: ConstrainedBox(
                                  constraints: const BoxConstraints(
                                    maxWidth: 90,
                                  ),
                                  child: deliveryText(),
                                ),
                              ),
                            unreadBadge(),
                          ],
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
    if (onTogglePin == null && onToggleMute == null) return row;
    return Dismissible(
      key: ValueKey('inbox-${d.roomId ?? d.title}'),
      direction: DismissDirection.horizontal,
      confirmDismiss: (dir) async {
        if (dir == DismissDirection.startToEnd) {
          onTogglePin?.call();
        } else {
          onToggleMute?.call();
        }
        return false; // action only; row stays
      },
      background: _swipeBg(
        Alignment.centerLeft,
        Icons.push_pin,
        d.pinned
            ? chrome(context, 'Unpin', 'আনপিন করুন')
            : chrome(context, 'Pin', 'পিন করুন'),
        OrbitColors.gold,
      ),
      secondaryBackground: _swipeBg(
        Alignment.centerRight,
        Icons.volume_off,
        d.muted
            ? chrome(context, 'Unmute', 'শব্দ চালু করুন')
            : chrome(context, 'Mute', 'নীরব করুন'),
        OrbitColors.lilac,
      ),
      child: row,
    );
  }

  Widget _swipeBg(Alignment a, IconData icon, String label, Color color) =>
      Container(
        alignment: a,
        padding: const EdgeInsets.symmetric(horizontal: 18),
        decoration: BoxDecoration(
          color: color.withValues(alpha: .18),
          borderRadius: BorderRadius.circular(18),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, color: color, size: 20),
            const SizedBox(width: 6),
            Text(
              label,
              style: TextStyle(color: color, fontWeight: FontWeight.w700),
            ),
          ],
        ),
      );
}

/// Offline / reconnecting banner (shown only when caller knows).
class ConnectionBanner extends StatelessWidget {
  final bool offline;
  const ConnectionBanner({super.key, required this.offline});

  @override
  Widget build(BuildContext context) => Semantics(
    liveRegion: true,
    child: Container(
      width: double.infinity,
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      decoration: BoxDecoration(
        color: OrbitColors.coral.withValues(alpha: .16),
        borderRadius: BorderRadius.circular(14),
      ),
      child: Row(
        children: [
          Icon(
            offline ? Icons.cloud_off : Icons.sync,
            size: 18,
            color: OrbitColors.coral,
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              offline
                  ? chrome(
                      context,
                      // MA118: queued is not delivered; retry on
                      // reconnect is not a delivery promise.
                      'You are offline. Queued messages are not '
                          'delivered yet; they will retry when you '
                          'reconnect.',
                      'আপনি অফলাইন। সারিতে থাকা বার্তা এখনো '
                          'পৌঁছায়নি; আবার সংযোগ হলে আবার চেষ্টা হবে।',
                    )
                  : chrome(context, 'Reconnecting…', 'আবার সংযোগ হচ্ছে…'),
            ),
          ),
        ],
      ),
    ),
  );
}

class InboxSectionHeader extends StatelessWidget {
  final String label;
  const InboxSectionHeader(this.label, {super.key});

  @override
  Widget build(BuildContext context) => Semantics(
    // MA67: announce the original-case label; the visual
    // uppercase text would be spelled out letter by letter.
    container: true,
    header: true,
    label: label,
    child: ExcludeSemantics(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(4, 14, 4, 4),
        child: Text(
          label.toUpperCase(),
          style: TextStyle(
            fontSize: 11,
            letterSpacing: 1.4,
            fontWeight: FontWeight.w800,
            color: Theme.of(context).colorScheme.onSurfaceVariant,
          ),
        ),
      ),
    ),
  );
}
