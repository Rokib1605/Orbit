import 'package:flutter/material.dart';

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
  final String? deliveryLabel;
  const InboxRowData({
    this.roomId,
    required this.title,
    required this.preview,
    required this.timeLabel,
    this.unread = 0,
    this.pinned = false,
    this.muted = false,
    this.isDraft = false,
    this.deliveryLabel,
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
  const InboxRow({
    super.key,
    required this.data,
    required this.avatar,
    required this.onTap,
    this.onLongPress,
    this.onTogglePin,
    this.onToggleMute,
  });

  @override
  Widget build(BuildContext context) {
    final d = data;
    final mutedColor = Theme.of(context).colorScheme.onSurfaceVariant;
    final row = Semantics(
      button: true,
      label: context.appLanguage.usesBanglaChrome
          ? '${d.title}${d.unread > 0 ? ', ${localizedDigits(context, d.unread)}টি অপঠিত' : ''}'
                '${d.pinned ? ', পিন করা' : ''}${d.muted ? ', নীরব' : ''}'
                '${d.isDraft ? ', খসড়া' : ''}'
          : '${d.title}${d.unread > 0 ? ', ${d.unread} unread' : ''}'
                '${d.pinned ? ', pinned' : ''}${d.muted ? ', muted' : ''}'
                '${d.isDraft ? ', draft' : ''}',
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
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            d.isDraft
                                ? '${context.tr('draft')} · ${d.preview}'
                                : d.preview,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(
                              fontSize: 14,
                              color: d.isDraft
                                  ? (Theme.of(context).brightness ==
                                            Brightness.dark
                                        ? OrbitColors.gold
                                        : const Color(0xff8a5a00))
                                  : d.unread > 0
                                  ? Theme.of(context).colorScheme.onSurface
                                  : mutedColor,
                            ),
                          ),
                        ),
                        if (d.deliveryLabel != null)
                          Padding(
                            padding: const EdgeInsets.only(right: 8),
                            child: ConstrainedBox(
                              constraints: const BoxConstraints(maxWidth: 90),
                              child: Text(
                                d.deliveryLabel!,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: 11,
                                  color: mutedColor,
                                ),
                              ),
                            ),
                          ),
                        AnimatedScale(
                          scale: d.unread > 0 ? 1 : 0,
                          // MA40: honour reduced motion.
                          duration: MediaQuery.disableAnimationsOf(context)
                              ? Duration.zero
                              : const Duration(milliseconds: 220),
                          curve: Curves.easeOutBack,
                          child: d.unread > 0
                              ? Badge(
                                  backgroundColor: d.muted
                                      ? mutedColor
                                      : OrbitColors.mint,
                                  textColor: OrbitColors.night,
                                  label: Text(
                                    localizedDigits(context, d.unread),
                                  ),
                                )
                              : const SizedBox.shrink(),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ],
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
  Widget build(BuildContext context) => Container(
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
                    'You are offline. Messages will send when you reconnect.',
                    'আপনি অফলাইন। আবার সংযোগ হলে বার্তা পাঠানো হবে।',
                  )
                : chrome(context, 'Reconnecting…', 'আবার সংযোগ হচ্ছে…'),
          ),
        ),
      ],
    ),
  );
}

class InboxSectionHeader extends StatelessWidget {
  final String label;
  const InboxSectionHeader(this.label, {super.key});

  @override
  Widget build(BuildContext context) => Semantics(
    header: true,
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
  );
}
