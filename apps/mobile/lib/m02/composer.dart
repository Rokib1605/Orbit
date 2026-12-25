import 'dart:async';

import 'package:flutter/material.dart';

import '../chrome_l10n.dart';
import '../core/l10n.dart';
import '../m04/design_tokens.dart';
import 'theme.dart';

/// Reply/edit banner above the composer, with cancel.
class ReplyBar extends StatelessWidget {
  final String label;
  final VoidCallback onCancel;
  const ReplyBar({super.key, required this.label, required this.onCancel});

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.only(left: 12),
    child: Row(
      children: [
        Icon(
          Icons.reply,
          size: 18,
          color: Theme.of(context).colorScheme.secondary,
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            label,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              color: AddaTokens.of(context).bubbleMeta,
              fontSize: 13,
            ),
          ),
        ),
        IconButton(
          tooltip: chrome(context, 'Cancel reply', 'উত্তর বাতিল করুন'),
          onPressed: onCancel,
          icon: const Icon(Icons.close),
        ),
      ],
    ),
  );
}

/// Failed-send row: text stays in the composer, Retry reuses the
/// same pending client id in the store, so it cannot duplicate.
class SendErrorBar extends StatelessWidget {
  final String message;
  final VoidCallback onRetry;
  const SendErrorBar({super.key, required this.message, required this.onRetry});

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(12, 4, 8, 0),
    child: Row(
      children: [
        const Icon(Icons.error_outline, color: Color(0xffe5484d), size: 19),
        const SizedBox(width: 8),
        Expanded(
          child: Text(
            message,
            style: TextStyle(
              color: AddaTokens.of(context).bubbleMeta,
              fontSize: 13,
            ),
          ),
        ),
        TextButton(
          onPressed: onRetry,
          child: Text(chrome(context, 'Retry', 'আবার চেষ্টা করুন')),
        ),
      ],
    ),
  );
}

/// Message composer: multiline field, character counter near the
/// limit (counted in runes so Bangla/emoji are not double-counted),
/// send/apply button, and a slot for a leading action that works.
/// Draft persistence stays with the caller via [onChanged].
class OrbitComposer extends StatefulWidget {
  final TextEditingController controller;
  final FocusNode focusNode;
  final ValueChanged<String> onChanged;
  final VoidCallback? onSubmit;

  /// Long-press on the send button (scheduled send, Experimental).
  final VoidCallback? onLongPressSubmit;
  final bool editing;
  final bool compact;
  final int maxRunes;

  /// Optional leading control (must be a working control).
  final Widget? leading;

  const OrbitComposer({
    super.key,
    required this.controller,
    required this.focusNode,
    required this.onChanged,
    required this.onSubmit,
    this.onLongPressSubmit,
    this.editing = false,
    this.compact = false,
    this.maxRunes = 4000,
    this.leading,
  });

  @override
  State<OrbitComposer> createState() => _OrbitComposerState();
}

class _OrbitComposerState extends State<OrbitComposer> {
  Timer? _longPressTimer;
  bool _longFired = false;

  @override
  void dispose() {
    _longPressTimer?.cancel();
    super.dispose();
  }

  // Manual long-press timing: the send button's tooltip owns the
  // long-press gesture recognizer, so a wrapping GestureDetector
  // never wins the arena. A Listener timer fires the scheduled-send
  // action and swallows the tap that follows on release.
  void _pointerDown(PointerDownEvent _) {
    _longFired = false;
    if (widget.onLongPressSubmit == null) return;
    _longPressTimer?.cancel();
    _longPressTimer = Timer(const Duration(milliseconds: 550), () {
      _longFired = true;
      widget.onLongPressSubmit?.call();
    });
  }

  void _pointerEnd(PointerEvent _) => _longPressTimer?.cancel();

  void _pressed() {
    if (_longFired) {
      _longFired = false;
      return;
    }
    // Empty composer: the button is styled/semantically disabled
    // (below), and a tap is a no-op. onPressed stays wired so a
    // tap in the same frame as typing still sends.
    if (widget.controller.text.trim().isEmpty) return;
    widget.onSubmit?.call();
  }

  @override
  Widget build(BuildContext context) {
    final leading = widget.leading;
    final editing = widget.editing;
    final compact = widget.compact;
    final maxRunes = widget.maxRunes;
    final controller = widget.controller;
    return Padding(
      padding: const EdgeInsets.fromLTRB(2, 4, 8, 8),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          ?leading,
          Expanded(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                TextField(
                  focusNode: widget.focusNode,
                  controller: controller,
                  minLines: 1,
                  maxLines: compact ? 2 : 4,
                  keyboardType: TextInputType.multiline,
                  textInputAction: TextInputAction.newline,
                  onChanged: widget.onChanged,
                  decoration: InputDecoration(
                    hintText: context.tr('messageHint'),
                    contentPadding: const EdgeInsets.symmetric(
                      horizontal: 14,
                      vertical: 12,
                    ),
                  ),
                ),
                ValueListenableBuilder<TextEditingValue>(
                  valueListenable: controller,
                  builder: (_, value, _) {
                    final runes = value.text.trim().runes.length;
                    if (runes <= maxRunes - 500) {
                      return const SizedBox.shrink();
                    }
                    return Padding(
                      padding: const EdgeInsets.only(top: 4),
                      child: Text(
                        '${localizedDigits(context, runes)} / ${localizedDigits(context, maxRunes)}',
                        style: TextStyle(
                          fontSize: 11,
                          color: runes > maxRunes
                              ? const Color(0xffe5484d)
                              : AddaTokens.of(context).bubbleMeta,
                        ),
                      ),
                    );
                  },
                ),
              ],
            ),
          ),
          const SizedBox(width: 6),
          // Send shows a disabled state until there is
          // non-whitespace text (M04 CP2 send-button state). The
          // Listener stays outside so long-press-to-schedule still
          // fires its hint on an empty composer. onPressed stays
          // wired (with an empty-text guard in _pressed) so a tap
          // in the same frame as typing still sends.
          ValueListenableBuilder<TextEditingValue>(
            valueListenable: controller,
            builder: (_, value, _) {
              final hasText = value.text.trim().isNotEmpty;
              return Listener(
                onPointerDown: _pointerDown,
                onPointerUp: _pointerEnd,
                onPointerCancel: _pointerEnd,
                child: Semantics(
                  enabled: hasText,
                  child: IconButton.filled(
                    constraints: const BoxConstraints.tightFor(
                      width: AddaSpace.touchTarget,
                      height: AddaSpace.touchTarget,
                    ),
                    tooltip: editing
                        ? chrome(context, 'Apply edit', 'সম্পাদনা প্রয়োগ করুন')
                        : context.tr('send'),
                    style: hasText
                        ? null
                        : IconButton.styleFrom(
                            backgroundColor: M02Colors.panel,
                            foregroundColor: M02Colors.muted,
                          ),
                    onPressed: widget.onSubmit == null ? null : _pressed,
                    icon: Icon(editing ? Icons.check : Icons.arrow_upward),
                  ),
                ),
              );
            },
          ),
        ],
      ),
    );
  }
}
