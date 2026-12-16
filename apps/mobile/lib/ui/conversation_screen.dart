import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../models/models.dart';
import '../state/providers.dart';
import '../theme/orbit_theme.dart';
import 'magic_sheet.dart';
import 'widgets/common.dart';

class ConversationScreen extends ConsumerStatefulWidget {
  const ConversationScreen({super.key, required this.roomId});
  final String roomId;

  @override
  ConsumerState<ConversationScreen> createState() => _ConversationState();
}

class _ConversationState extends ConsumerState<ConversationScreen> {
  final _controller = TextEditingController();
  final _scroll = ScrollController();
  Message? _replyTo;
  String? _sendError;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final state = ref.read(orbitStateProvider).requireValue;
      _controller.text = state.drafts[widget.roomId] ?? '';
      ref.read(orbitStateProvider.notifier).markRead(widget.roomId);
    });
  }

  @override
  void dispose() {
    _controller.dispose();
    _scroll.dispose();
    super.dispose();
  }

  void _send(Room room, String persona) {
    final ok = ref
        .read(orbitStateProvider.notifier)
        .sendMessage(
          roomId: room.id,
          senderId: persona,
          text: _controller.text,
          replyToId: _replyTo?.id,
        );
    if (ok) {
      _controller.clear();
      setState(() {
        _replyTo = null;
        _sendError = null;
      });
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (_scroll.hasClients) {
          _scroll.animateTo(
            0,
            duration: const Duration(milliseconds: 280),
            curve: Curves.easeOut,
          );
        }
      });
    } else {
      // A failed send retains its text.
      setState(
        () => _sendError =
            'Not sent. Direct contact is blocked, so your text stays here.',
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final state = ref.watch(orbitStateProvider).requireValue;
    final persona = ref.watch(personaProvider);
    final room = state.rooms.firstWhere((r) => r.id == widget.roomId);
    final title = room.titleFor(persona, state.people);
    final messages = state.messagesIn(room.id);
    final muted = state.mutedRoomIds.contains(room.id);
    final otherId = room.otherMember(persona);
    final blockedDirect =
        !room.isGroup && otherId != null && state.blockedIds.contains(otherId);
    final plan = state.plans.where((p) => p.roomId == room.id).firstOrNull;

    return Scaffold(
      appBar: AppBar(
        titleSpacing: 0,
        title: Row(
          children: [
            if (room.isGroup)
              AvatarStack(
                size: 40,
                people: [
                  for (final id in room.memberIds)
                    if (state.people[id] != null) state.people[id]!,
                ],
              )
            else
              OrbitAvatar(person: state.people[otherId]!, size: 40),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.titleLarge,
                  ),
                  Text(
                    room.isGroup
                        ? room.memberIds
                              .map((id) => state.people[id]?.name ?? id)
                              .join(', ')
                        : blockedDirect
                        ? 'Blocked'
                        : 'Close friend',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                ],
              ),
            ),
          ],
        ),
        actions: [
          IconButton(
            tooltip: muted ? 'Unmute conversation' : 'Mute conversation',
            icon: Icon(
              muted
                  ? Icons.notifications_off_outlined
                  : Icons.notifications_outlined,
            ),
            onPressed: () =>
                ref.read(orbitStateProvider.notifier).toggleMute(room.id),
          ),
          IconButton(
            tooltip: 'Magic actions',
            icon: const Icon(Icons.auto_awesome_outlined),
            onPressed: () => showMagicSheet(context, room: room),
          ),
        ],
      ),
      body: Column(
        children: [
          if (plan != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 4),
              child: NowStrip(
                plan: plan,
                onTap: () => showMagicSheet(context, room: room),
              ),
            ),
          Expanded(
            child: messages.isEmpty
                ? const EmptyState(
                    icon: Icons.waving_hand_outlined,
                    title: 'Start the adda',
                    body: 'No messages yet. A small hello goes a long way.',
                  )
                : ListView.builder(
                    controller: _scroll,
                    reverse: true,
                    padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
                    itemCount: messages.length,
                    itemBuilder: (context, index) {
                      final message = messages[messages.length - 1 - index];
                      final previous = index == messages.length - 1
                          ? null
                          : messages[messages.length - 2 - index];
                      final showSender =
                          room.isGroup &&
                          message.senderId != persona &&
                          previous?.senderId != message.senderId;
                      return _Bubble(
                        message: message,
                        state: state,
                        persona: persona,
                        showSender: showSender,
                        onReply: () => setState(() => _replyTo = message),
                      );
                    },
                  ),
          ),
          if (_sendError != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 4, 16, 0),
              child: Row(
                children: [
                  const Icon(
                    Icons.error_outline,
                    color: OrbitColors.danger,
                    size: 19,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      _sendError!,
                      style: Theme.of(context).textTheme.bodySmall?.copyWith(
                        color: OrbitColors.danger,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          _Composer(
            controller: _controller,
            replyTo: _replyTo,
            state: state,
            blockedDirect: blockedDirect,
            otherName: otherId == null ? '' : state.people[otherId]?.name ?? '',
            onChanged: (text) =>
                ref.read(orbitStateProvider.notifier).setDraft(room.id, text),
            onCancelReply: () => setState(() => _replyTo = null),
            onSend: () => _send(room, persona),
            onMagic: () => showMagicSheet(context, room: room),
          ),
        ],
      ),
    );
  }
}

class _Bubble extends ConsumerWidget {
  const _Bubble({
    required this.message,
    required this.state,
    required this.persona,
    required this.showSender,
    required this.onReply,
  });
  final Message message;
  final OrbitState state;
  final String persona;
  final bool showSender;
  final VoidCallback onReply;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final mine = message.senderId == persona;
    final sender = state.people[message.senderId];
    final saved = state.savedMessageIds.contains(message.id);
    final quoted = message.replyToId == null
        ? null
        : state.messages.where((m) => m.id == message.replyToId).firstOrNull;
    final maxWidth = MediaQuery.sizeOf(context).width * 0.78;

    return Padding(
      padding: EdgeInsets.only(top: showSender ? 14 : 5, bottom: 1),
      child: Row(
        mainAxisAlignment: mine
            ? MainAxisAlignment.end
            : MainAxisAlignment.start,
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          if (!mine) ...[
            if (sender != null)
              OrbitAvatar(person: sender, size: 30)
            else
              const SizedBox(width: 30),
            const SizedBox(width: 8),
          ],
          Flexible(
            child: Semantics(
              label: '${sender?.name ?? ''}: ${message.text}',
              child: GestureDetector(
                behavior: HitTestBehavior.opaque,
                onLongPress: () => _showActions(context, ref, saved),
                child: Container(
                  constraints: BoxConstraints(maxWidth: maxWidth),
                  padding: const EdgeInsets.symmetric(
                    horizontal: 15,
                    vertical: 11,
                  ),
                  decoration: BoxDecoration(
                    color: mine
                        ? OrbitColors.mint.withValues(alpha: 0.2)
                        : OrbitColors.surface,
                    borderRadius: BorderRadius.only(
                      topLeft: const Radius.circular(22),
                      topRight: const Radius.circular(22),
                      bottomLeft: Radius.circular(mine ? 22 : 6),
                      bottomRight: Radius.circular(mine ? 6 : 22),
                    ),
                    border: Border.all(
                      color: mine
                          ? OrbitColors.mint.withValues(alpha: 0.45)
                          : OrbitColors.outline,
                    ),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      if (showSender && sender != null)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 4),
                          child: Text(
                            sender.name,
                            style: Theme.of(context).textTheme.labelMedium
                                ?.copyWith(
                                  color: sender.color,
                                  fontWeight: FontWeight.w800,
                                ),
                          ),
                        ),
                      if (quoted != null)
                        Container(
                          margin: const EdgeInsets.only(bottom: 8),
                          padding: const EdgeInsets.fromLTRB(10, 7, 10, 7),
                          decoration: BoxDecoration(
                            color: OrbitColors.midnight.withValues(alpha: 0.45),
                            borderRadius: BorderRadius.circular(12),
                            border: const Border(
                              left: BorderSide(
                                color: OrbitColors.lilac,
                                width: 3,
                              ),
                            ),
                          ),
                          child: Text(
                            '${state.people[quoted.senderId]?.name ?? ''}: '
                            '${quoted.text}',
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                            style: Theme.of(context).textTheme.bodySmall,
                          ),
                        ),
                      if (message.art == 'lake') ...[
                        const _LakeArt(),
                        const SizedBox(height: 9),
                      ],
                      Text(
                        message.text,
                        style: Theme.of(context).textTheme.bodyLarge,
                      ),
                      const SizedBox(height: 5),
                      Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(
                            clockTime(message.sentAt),
                            style: Theme.of(context).textTheme.labelSmall,
                          ),
                          if (saved) ...[
                            const SizedBox(width: 6),
                            const Icon(
                              Icons.bookmark,
                              size: 14,
                              color: OrbitColors.gold,
                            ),
                          ],
                          if (mine) ...[
                            const SizedBox(width: 6),
                            const Icon(
                              Icons.done_all,
                              size: 15,
                              color: OrbitColors.mint,
                            ),
                          ],
                        ],
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  void _showActions(BuildContext context, WidgetRef ref, bool saved) {
    showModalBottomSheet<void>(
      context: context,
      builder: (sheetContext) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              minTileHeight: 56,
              leading: const Icon(Icons.reply_outlined),
              title: const Text('Reply'),
              onTap: () {
                Navigator.pop(sheetContext);
                onReply();
              },
            ),
            ListTile(
              minTileHeight: 56,
              leading: Icon(
                saved
                    ? Icons.bookmark_remove_outlined
                    : Icons.bookmark_add_outlined,
              ),
              title: Text(saved ? 'Remove from Moments' : 'Save to Moments'),
              onTap: () {
                ref.read(orbitStateProvider.notifier).toggleSaved(message.id);
                Navigator.pop(sheetContext);
              },
            ),
          ],
        ),
      ),
    );
  }
}

/// Locally drawn fixture artwork. No media leaves or enters the phone.
class _LakeArt extends StatelessWidget {
  const _LakeArt();
  @override
  Widget build(BuildContext context) {
    return Semantics(
      label: 'Illustration of sunset over a lake',
      image: true,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(16),
        child: SizedBox(
          width: 248,
          height: 148,
          child: CustomPaint(painter: _LakePainter()),
        ),
      ),
    );
  }
}

class _LakePainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final sky = Paint()
      ..shader = const LinearGradient(
        begin: Alignment.topCenter,
        end: Alignment.bottomCenter,
        colors: [Color(0xFF3A2A6E), Color(0xFFF2A56B)],
      ).createShader(Offset.zero & size);
    canvas.drawRect(Offset.zero & size, sky);
    canvas.drawCircle(
      Offset(size.width * 0.68, size.height * 0.52),
      27,
      Paint()..color = OrbitColors.gold,
    );
    final hills = Path()
      ..moveTo(0, size.height)
      ..lineTo(0, size.height * 0.68)
      ..quadraticBezierTo(
        size.width * 0.3,
        size.height * 0.5,
        size.width * 0.55,
        size.height * 0.72,
      )
      ..quadraticBezierTo(
        size.width * 0.8,
        size.height * 0.88,
        size.width,
        size.height * 0.66,
      )
      ..lineTo(size.width, size.height)
      ..close();
    canvas.drawPath(hills, Paint()..color = const Color(0xFF1C2A3A));
    for (var i = 0; i < 5; i++) {
      final y = size.height * (0.8 + i * 0.045);
      canvas.drawLine(
        Offset(size.width * (0.52 + i * 0.02), y),
        Offset(size.width * (0.84 - i * 0.02), y),
        Paint()
          ..color = OrbitColors.gold.withValues(alpha: 0.55)
          ..strokeWidth = 2.4
          ..strokeCap = StrokeCap.round,
      );
    }
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}

class _Composer extends StatelessWidget {
  const _Composer({
    required this.controller,
    required this.replyTo,
    required this.state,
    required this.blockedDirect,
    required this.otherName,
    required this.onChanged,
    required this.onCancelReply,
    required this.onSend,
    required this.onMagic,
  });
  final TextEditingController controller;
  final Message? replyTo;
  final OrbitState state;
  final bool blockedDirect;
  final String otherName;
  final ValueChanged<String> onChanged;
  final VoidCallback onCancelReply;
  final VoidCallback onSend;
  final VoidCallback onMagic;

  @override
  Widget build(BuildContext context) {
    final bottomInset = MediaQuery.viewInsetsOf(context).bottom;
    return Container(
      padding: EdgeInsets.fromLTRB(12, 8, 12, 12 + (bottomInset > 0 ? 0 : 4)),
      decoration: const BoxDecoration(
        color: Color(0xFF101927),
        border: Border(top: BorderSide(color: OrbitColors.outline)),
      ),
      child: SafeArea(
        top: false,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (replyTo != null)
              Container(
                margin: const EdgeInsets.only(bottom: 8),
                padding: const EdgeInsets.fromLTRB(12, 8, 4, 8),
                decoration: BoxDecoration(
                  color: OrbitColors.surface,
                  borderRadius: BorderRadius.circular(14),
                  border: const Border(
                    left: BorderSide(color: OrbitColors.lilac, width: 3),
                  ),
                ),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        'Replying to '
                        '${state.people[replyTo!.senderId]?.name ?? ''}: '
                        '${replyTo!.text}',
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    ),
                    IconButton(
                      tooltip: 'Cancel reply',
                      icon: const Icon(Icons.close),
                      onPressed: onCancelReply,
                    ),
                  ],
                ),
              ),
            if (blockedDirect)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Row(
                  children: [
                    const Icon(
                      Icons.block_outlined,
                      color: OrbitColors.danger,
                      size: 19,
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        'You blocked $otherName. Direct messages are off; '
                        'shared groups still work.',
                        style: Theme.of(context).textTheme.bodySmall?.copyWith(
                          color: OrbitColors.danger,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            Row(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                IconButton(
                  tooltip: 'Magic actions',
                  icon: const Icon(
                    Icons.auto_awesome_outlined,
                    color: OrbitColors.lilac,
                  ),
                  onPressed: onMagic,
                ),
                Expanded(
                  child: TextField(
                    key: const Key('composer'),
                    controller: controller,
                    onChanged: onChanged,
                    minLines: 1,
                    maxLines: 5,
                    textCapitalization: TextCapitalization.sentences,
                    decoration: const InputDecoration(
                      hintText: 'Message…',
                      isDense: false,
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                Semantics(
                  button: true,
                  label: 'Send message',
                  child: SizedBox(
                    width: 52,
                    height: 52,
                    child: FilledButton(
                      key: const Key('send-button'),
                      onPressed: onSend,
                      style: FilledButton.styleFrom(
                        padding: EdgeInsets.zero,
                        shape: const CircleBorder(),
                      ),
                      child: const Icon(Icons.arrow_upward),
                    ),
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}
