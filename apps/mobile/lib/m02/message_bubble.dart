import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter/services.dart';

import '../chrome_l10n.dart';
import '../m04/design_tokens.dart';
import 'theme.dart';

/// Position of a message inside a same-sender run, for corner radii
/// and spacing. [single] is a run of one.
enum GroupPosition { single, first, middle, last }

/// Pure grouping rule: consecutive messages from one sender within
/// [window] form a run. [older]/[newer] are the neighbouring
/// messages' sender + time, or null at the ends.
GroupPosition groupPosition({
  required String sender,
  required DateTime time,
  String? olderSender,
  DateTime? olderTime,
  String? newerSender,
  DateTime? newerTime,
  Duration window = const Duration(minutes: 5),
}) {
  bool joins(String? s, DateTime? t) =>
      s == sender && t != null && time.difference(t).abs() <= window;
  final withOlder = joins(olderSender, olderTime);
  final withNewer = joins(newerSender, newerTime);
  if (withOlder && withNewer) return GroupPosition.middle;
  if (withOlder) return GroupPosition.last;
  if (withNewer) return GroupPosition.first;
  return GroupPosition.single;
}

/// A quoted message shown inside a bubble.
class QuoteData {
  final String senderName;
  final String text;
  final Color accent;
  const QuoteData({
    required this.senderName,
    required this.text,
    this.accent = M02Colors.lilac,
  });
}

/// Redesigned conversation bubble (direct + group).
///
/// Gestures: long-press opens actions, swipe sideways replies,
/// double-tap hearts. TalkBack/keyboard users get the same actions
/// through semantics custom actions and focus + Enter/Space.
/// Receipts are passed in by the caller from real projection state;
/// no presence or other invented state is shown.
class MessageBubble extends StatefulWidget {
  final String text;
  final bool mine;

  /// Group chats: sender label (shown on first/single of a run).
  final String? senderName;
  final Color? senderColor;

  /// Pre-formatted local time label, e.g. "3:58 PM".
  final String timeLabel;
  final bool edited;
  final QuoteData? quote;
  final int heartCount;
  final bool heartedByMe;
  final bool saved;

  /// Optional media (e.g. an illustration) above the text.
  final Widget? media;
  final String? mediaLabel;

  final GroupPosition position;

  /// Avatar for other senders in groups; shown on last/single.
  final Widget? avatar;

  final VoidCallback? onReply;
  final VoidCallback? onActions;
  final VoidCallback? onHeart;

  /// M04 CP2: receipt chip for my messages (sent/read/queued or
  /// honest local-preview label), shown in the footer.
  final Widget? receipt;

  /// MA67: plain-text receipt state for the bubble's single
  /// semantics announcement (the [receipt] widget is visual).
  final String? receiptLabel;

  /// M04 CP2 selection mode: highlighted with a check badge, tap
  /// toggles via [onTap] instead of the usual gestures.
  final bool selected;
  final VoidCallback? onTap;

  const MessageBubble({
    super.key,
    required this.text,
    required this.mine,
    required this.timeLabel,
    this.senderName,
    this.senderColor,
    this.edited = false,
    this.quote,
    this.heartCount = 0,
    this.heartedByMe = false,
    this.saved = false,
    this.media,
    this.mediaLabel,
    this.position = GroupPosition.single,
    this.avatar,
    this.onReply,
    this.onActions,
    this.onHeart,
    this.receipt,
    this.receiptLabel,
    this.selected = false,
    this.onTap,
  });

  @override
  State<MessageBubble> createState() => _MessageBubbleState();
}

class _MessageBubbleState extends State<MessageBubble> {
  double _drag = 0;
  bool _armed = false;
  static const _threshold = 56.0;

  bool get _showName =>
      widget.senderName != null &&
      (widget.position == GroupPosition.single ||
          widget.position == GroupPosition.first);
  bool get _showAvatar =>
      widget.avatar != null &&
      (widget.position == GroupPosition.single ||
          widget.position == GroupPosition.last);
  double get _bottomGap =>
      widget.position == GroupPosition.last ||
          widget.position == GroupPosition.single
      ? 12
      : 3;

  BorderRadius get _radius {
    const big = Radius.circular(20), small = Radius.circular(6);
    final tightBottom =
        widget.position == GroupPosition.first ||
        widget.position == GroupPosition.middle;
    final tightTop =
        widget.position == GroupPosition.middle ||
        widget.position == GroupPosition.last;
    // The sender-side corners tighten inside a run.
    return BorderRadius.only(
      topLeft: !widget.mine && tightTop ? small : big,
      topRight: widget.mine && tightTop ? small : big,
      bottomLeft: !widget.mine && tightBottom ? small : big,
      bottomRight: widget.mine && tightBottom ? small : big,
    );
  }

  void _onDragUpdate(DragUpdateDetails d) {
    if (widget.onReply == null) return;
    setState(() {
      // Swipe toward the centre: right for others, left for mine.
      final next = _drag + d.delta.dx;
      _drag = widget.mine ? next.clamp(-72, 0) : next.clamp(0, 72);
      final armed = _drag.abs() >= _threshold;
      if (armed && !_armed) HapticFeedback.selectionClick();
      _armed = armed;
    });
  }

  void _onDragEnd(DragEndDetails _) {
    final reply = _armed;
    _resetDrag();
    if (reply) widget.onReply?.call();
  }

  void _resetDrag() {
    if (!mounted || _drag == 0) return;
    setState(() {
      _drag = 0;
      _armed = false;
    });
  }

  @override
  Widget build(BuildContext context) {
    final w = widget;
    final tokens = AddaTokens.of(context);
    final fg = w.mine ? tokens.onBubbleMine : tokens.onBubbleOther;
    final maxWidth = MediaQuery.sizeOf(context).width * .76;
    final bubble = Container(
      constraints: BoxConstraints(maxWidth: maxWidth),
      decoration: BoxDecoration(
        color: w.mine ? tokens.bubbleMine : tokens.bubbleOther,
        borderRadius: _radius,
        border: w.selected
            ? Border.all(color: M02Colors.mint, width: 1.6)
            : Border.all(
                color: Theme.of(
                  context,
                ).colorScheme.outlineVariant.withValues(alpha: .35),
              ),
      ),
      padding: const EdgeInsets.fromLTRB(13, 9, 13, 7),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (_showName)
            Padding(
              padding: const EdgeInsets.only(bottom: 2),
              child: Text(
                w.senderName!,
                style: TextStyle(
                  color:
                      w.senderColor ?? tokens.senderColor(w.senderName ?? ''),
                  fontWeight: FontWeight.w700,
                  fontSize: 13,
                ),
              ),
            ),
          if (w.quote != null)
            Container(
              decoration: BoxDecoration(
                color: tokens.quoteSurface,
                borderRadius: BorderRadius.circular(AddaRadius.sm),
                border: Border(
                  left: BorderSide(color: w.quote!.accent, width: 3),
                ),
              ),
              margin: const EdgeInsets.symmetric(vertical: 4),
              padding: const EdgeInsets.fromLTRB(8, 6, 8, 6),
              child: Text(
                '${w.quote!.senderName} · ${w.quote!.text}',
                style: TextStyle(color: tokens.bubbleMeta, fontSize: 13),
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
              ),
            ),
          if (w.media != null)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 6),
              child: Semantics(
                label: w.mediaLabel,
                image: w.mediaLabel != null,
                child: w.media,
              ),
            ),
          Text(w.text, style: TextStyle(fontSize: 16, height: 1.45, color: fg)),
          const SizedBox(height: 4),
          Wrap(
            spacing: 6,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              if (w.heartCount > 0)
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 7,
                    vertical: 2,
                  ),
                  decoration: BoxDecoration(
                    color: tokens.reactionPill,
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: Text(
                    '♥ ${w.heartCount}',
                    style: TextStyle(
                      color: w.heartedByMe
                          ? const Color(0xffe5484d)
                          : tokens.bubbleMeta,
                      fontSize: 12,
                    ),
                  ),
                ),
              if (w.saved)
                const Icon(Icons.bookmark, size: 14, color: M02Colors.gold),
              Text(
                '${w.edited ? "Edited · " : ""}${w.timeLabel}',
                style: TextStyle(fontSize: 11, color: tokens.bubbleMeta),
              ),
              ?w.receipt,
            ],
          ),
        ],
      ),
    );

    // MA67: one container announcement per message. The
    // visual subtree is excluded: previously sender + text
    // (and the receipt) merged in after the label and were
    // read twice, and a media image flag leaked onto the
    // whole bubble. Quote/media/hearts/saved/edited/time/
    // receipt are folded into the label instead.
    final label = [
      if (w.senderName != null) w.senderName!,
      if (w.quote != null)
        chrome(
          context,
          'Replying to ${w.quote!.senderName}: ${w.quote!.text}',
          '${w.quote!.senderName}-কে উত্তর: ${w.quote!.text}',
        ),
      if (w.mediaLabel != null) w.mediaLabel!,
      w.text,
      if (w.edited) chrome(context, 'Edited', 'সম্পাদিত'),
      if (w.heartCount > 0)
        chrome(
          context,
          '${w.heartCount} ${w.heartCount == 1 ? 'heart' : 'hearts'}'
              '${w.heartedByMe ? ', including yours' : ''}',
          '${localizedDigits(context, w.heartCount)}টি হার্ট'
              '${w.heartedByMe ? ', আপনারসহ' : ''}',
        ),
      if (w.saved) chrome(context, 'Saved', 'সংরক্ষিত'),
      w.timeLabel,
      if (w.receiptLabel != null)
        chrome(
          context,
          'Message status: ${w.receiptLabel}',
          'বার্তার অবস্থা: ${w.receiptLabel}',
        ),
    ].join(', ');
    final interactive = Semantics(
      container: true,
      label: label,
      selected: w.selected,
      // Selection mode: tapping toggles, so it is a button.
      button: w.onTap != null,
      onTap: w.onTap,
      customSemanticsActions: {
        if (w.onReply != null)
          CustomSemanticsAction(label: chrome(context, 'Reply', 'উত্তর দিন')):
              w.onReply!,
        if (w.onActions != null)
          CustomSemanticsAction(
            label: chrome(context, 'Message actions', 'বার্তার অপশন'),
          ): w.onActions!,
        if (w.onHeart != null)
          CustomSemanticsAction(
            label: w.heartedByMe
                ? chrome(context, 'Remove heart', 'হার্ট তুলুন')
                : chrome(context, 'Heart', 'হার্ট দিন'),
          ): w.onHeart!,
      },
      child: ExcludeSemantics(
        child: FocusableActionDetector(
          actions: {
            ActivateIntent: CallbackAction<ActivateIntent>(
              onInvoke: (_) {
                w.onActions?.call();
                return null;
              },
            ),
          },
          child: GestureDetector(
            onTap: w.onTap,
            onLongPress: () {
              HapticFeedback.selectionClick();
              w.onActions?.call();
            },
            onDoubleTap: w.onHeart == null
                ? null
                : () {
                    HapticFeedback.selectionClick();
                    w.onHeart?.call();
                  },
            onHorizontalDragUpdate: w.onReply == null ? null : _onDragUpdate,
            onHorizontalDragCancel: _resetDrag,
            onHorizontalDragEnd: _onDragEnd,
            child: bubble,
          ),
        ),
      ),
    );

    // Keep the recognizer mounted from pointer down to pointer up. Changing
    // wrapper types here cuts off a real drag after its first rendered frame.
    final moved = Transform.translate(
      offset: Offset(_drag, 0),
      // After the recognizer wins, a pointer cancellation can also trigger
      // onHorizontalDragEnd. Disarm first so an interruption never replies.
      child: Listener(
        onPointerCancel: (_) {
          _resetDrag();
        },
        child: interactive,
      ),
    );

    return Padding(
      padding: EdgeInsets.only(bottom: _bottomGap),
      child: Stack(
        children: [
          if (_drag != 0)
            Positioned.fill(
              child: Align(
                alignment: w.mine
                    ? Alignment.centerRight
                    : Alignment.centerLeft,
                child: Icon(
                  Icons.reply,
                  size: 20,
                  color: _armed
                      ? Theme.of(context).colorScheme.primary
                      : tokens.bubbleMeta,
                ),
              ),
            ),
          if (w.selected)
            Positioned.fill(
              child: Align(
                alignment: w.mine
                    ? Alignment.centerLeft
                    : Alignment.centerRight,
                child: const Icon(
                  Icons.check_circle,
                  size: 20,
                  color: M02Colors.mint,
                ),
              ),
            ),
          Row(
            key: const ValueKey('message-row'),
            mainAxisAlignment: w.mine
                ? MainAxisAlignment.end
                : MainAxisAlignment.start,
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              if (w.avatar != null) ...[
                SizedBox(
                  width: 30,
                  // MA67: sender is in the bubble announcement;
                  // the avatar is decorative here.
                  child: _showAvatar
                      ? ExcludeSemantics(child: w.avatar)
                      : const SizedBox.shrink(),
                ),
                const SizedBox(width: 7),
              ],
              Flexible(fit: FlexFit.loose, child: moved),
            ],
          ),
        ],
      ),
    );
  }
}

/// Centred day separator, e.g. "Today" / "Fri 18 Dec".
class DayDivider extends StatelessWidget {
  final String label;
  const DayDivider(this.label, {super.key});

  @override
  Widget build(BuildContext context) => AddaDateSeparator(label);
}

/// Gentle fade/slide entrance for the newest message; instant under
/// reduced motion.
class MessageEntrance extends StatelessWidget {
  final Widget child;
  final bool animate;
  const MessageEntrance({super.key, required this.child, this.animate = true});

  @override
  Widget build(BuildContext context) {
    if (!animate || reducedMotion(context)) return child;
    return TweenAnimationBuilder<double>(
      tween: Tween(begin: 0, end: 1),
      duration: const Duration(milliseconds: 220),
      curve: Curves.easeOut,
      builder: (_, v, child) => Opacity(
        opacity: v,
        child: Transform.translate(
          offset: Offset(0, 8 * (1 - v)),
          child: child,
        ),
      ),
      child: child,
    );
  }
}
