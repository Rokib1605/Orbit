import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../models/models.dart';
import '../state/providers.dart';
import '../theme/orbit_theme.dart';
import 'widgets/common.dart';

class ChatsScreen extends ConsumerWidget {
  const ChatsScreen({super.key, required this.onOpenRoom});
  final ValueChanged<String> onOpenRoom;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final state = ref.watch(orbitStateProvider).requireValue;
    final persona = ref.watch(personaProvider);
    final filter = ref.watch(chatFilterProvider);
    final query = ref.watch(chatSearchProvider).trim().toLowerCase();
    final now = ref.watch(clockProvider)();

    final rooms =
        state.rooms.where((room) {
          if (!room.memberIds.contains(persona)) return false;
          switch (filter) {
            case ChatFilter.all:
              break;
            case ChatFilter.groups:
              if (!room.isGroup) return false;
            case ChatFilter.direct:
              if (room.isGroup) return false;
            case ChatFilter.unread:
              if (state.unreadIn(room.id) == 0) return false;
          }
          if (query.isEmpty) return true;
          final title = room.titleFor(persona, state.people).toLowerCase();
          final last = state.lastMessageIn(room.id)?.text.toLowerCase() ?? '';
          return title.contains(query) || last.contains(query);
        }).toList()..sort((a, b) {
          final at = state.lastMessageIn(a.id)?.sentAt ?? DateTime(2000);
          final bt = state.lastMessageIn(b.id)?.sentAt ?? DateTime(2000);
          return bt.compareTo(at);
        });

    final plan = state.plans.isEmpty ? null : state.plans.first;

    return SafeArea(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 14, 20, 4),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    'Chats',
                    style: Theme.of(context).textTheme.headlineMedium,
                  ),
                ),
                const _OrbitMark(),
              ],
            ),
          ),
          const Padding(
            padding: EdgeInsets.fromLTRB(20, 6, 20, 10),
            child: LocalOnlyNotice(compact: true),
          ),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 20),
            child: TextField(
              key: const Key('chat-search'),
              onChanged: (v) => ref.read(chatSearchProvider.notifier).state = v,
              textInputAction: TextInputAction.search,
              decoration: const InputDecoration(
                hintText: 'Search friends and chats',
                prefixIcon: Icon(Icons.search, color: OrbitColors.dim),
              ),
            ),
          ),
          const SizedBox(height: 12),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 20),
            child: Row(
              children: [
                for (final f in ChatFilter.values) ...[
                  ChoiceChip(
                    label: Text(switch (f) {
                      ChatFilter.all => 'All',
                      ChatFilter.groups => 'Groups',
                      ChatFilter.direct => 'Direct',
                      ChatFilter.unread => 'Unread',
                    }),
                    selected: filter == f,
                    onSelected: (_) =>
                        ref.read(chatFilterProvider.notifier).state = f,
                  ),
                  const SizedBox(width: 8),
                ],
              ],
            ),
          ),
          const SizedBox(height: 8),
          Expanded(
            child: rooms.isEmpty
                ? const EmptyState(
                    icon: Icons.search_off_outlined,
                    title: 'No chats found',
                    body:
                        'Try another name, or clear the filter. '
                        'Your friends are still here.',
                  )
                : ListView.builder(
                    padding: const EdgeInsets.fromLTRB(12, 4, 12, 20),
                    itemCount: rooms.length + (plan == null ? 0 : 1),
                    itemBuilder: (context, index) {
                      if (plan != null && index == 0) {
                        return Padding(
                          padding: const EdgeInsets.fromLTRB(8, 6, 8, 12),
                          child: NowStrip(
                            plan: plan,
                            onTap: () => onOpenRoom(plan.roomId),
                          ),
                        );
                      }
                      final room = rooms[index - (plan == null ? 0 : 1)];
                      return _ChatRow(
                        room: room,
                        state: state,
                        persona: persona,
                        now: now,
                        onTap: () => onOpenRoom(room.id),
                      );
                    },
                  ),
          ),
        ],
      ),
    );
  }
}

class _OrbitMark extends StatelessWidget {
  const _OrbitMark();
  @override
  Widget build(BuildContext context) {
    return Semantics(
      label: 'ORBIT',
      child: SizedBox(
        width: 44,
        height: 44,
        child: CustomPaint(painter: _OrbitMarkPainter()),
      ),
    );
  }
}

class _OrbitMarkPainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size size) {
    final c = Offset(size.width / 2, size.height / 2);
    canvas.drawCircle(c, 11, Paint()..color = OrbitColors.mint);
    canvas.drawOval(
      Rect.fromCenter(center: c, width: 40, height: 15),
      Paint()
        ..color = OrbitColors.gold
        ..style = PaintingStyle.stroke
        ..strokeWidth = 2.4,
    );
    canvas.drawCircle(
      Offset(c.dx + 19, c.dy - 4),
      3.2,
      Paint()..color = OrbitColors.lilac,
    );
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}

class _ChatRow extends StatelessWidget {
  const _ChatRow({
    required this.room,
    required this.state,
    required this.persona,
    required this.now,
    required this.onTap,
  });
  final Room room;
  final OrbitState state;
  final String persona;
  final DateTime now;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final title = room.titleFor(persona, state.people);
    final last = state.lastMessageIn(room.id);
    final unread = state.unreadIn(room.id);
    final muted = state.mutedRoomIds.contains(room.id);
    final draft = state.drafts[room.id];
    final senderName = last == null
        ? ''
        : last.senderId == persona
        ? 'You'
        : state.people[last.senderId]?.name ?? '';
    final preview = draft != null && draft.isNotEmpty
        ? 'Draft: $draft'
        : last == null
        ? 'Say hello'
        : room.isGroup
        ? '$senderName: ${last.text}'
        : last.text;

    return Semantics(
      button: true,
      label:
          '$title. $preview.'
          '${unread > 0 ? ' $unread unread.' : ''}'
          '${muted ? ' Muted.' : ''}',
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(22),
          child: Container(
            constraints: const BoxConstraints(minHeight: 76),
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
            child: Row(
              children: [
                if (room.isGroup)
                  AvatarStack(
                    people: [
                      for (final id in room.memberIds)
                        if (state.people[id] != null) state.people[id]!,
                    ],
                  )
                else
                  OrbitAvatar(person: state.people[room.otherMember(persona)]!),
                const SizedBox(width: 14),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Flexible(
                            child: Text(
                              title,
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: Theme.of(context).textTheme.titleMedium
                                  ?.copyWith(
                                    fontWeight: unread > 0
                                        ? FontWeight.w800
                                        : FontWeight.w600,
                                  ),
                            ),
                          ),
                          if (muted) ...[
                            const SizedBox(width: 6),
                            const Icon(
                              Icons.notifications_off_outlined,
                              size: 17,
                              color: OrbitColors.dim,
                            ),
                          ],
                        ],
                      ),
                      const SizedBox(height: 3),
                      Text(
                        preview,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                          color: draft != null && draft.isNotEmpty
                              ? OrbitColors.gold
                              : unread > 0
                              ? OrbitColors.ink
                              : OrbitColors.muted,
                          fontWeight: unread > 0
                              ? FontWeight.w600
                              : FontWeight.w400,
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(width: 10),
                Column(
                  crossAxisAlignment: CrossAxisAlignment.end,
                  children: [
                    if (last != null)
                      Text(
                        relativeTime(last.sentAt, now),
                        style: Theme.of(context).textTheme.labelMedium
                            ?.copyWith(
                              color: unread > 0
                                  ? OrbitColors.mint
                                  : OrbitColors.dim,
                            ),
                      ),
                    const SizedBox(height: 8),
                    if (unread > 0)
                      Container(
                        constraints: const BoxConstraints(
                          minWidth: 24,
                          minHeight: 24,
                        ),
                        padding: const EdgeInsets.symmetric(horizontal: 7),
                        decoration: BoxDecoration(
                          color: muted ? OrbitColors.dim : OrbitColors.mint,
                          borderRadius: BorderRadius.circular(12),
                        ),
                        alignment: Alignment.center,
                        child: Text(
                          '$unread',
                          style: const TextStyle(
                            color: Color(0xFF0A2018),
                            fontWeight: FontWeight.w800,
                            fontSize: 13,
                          ),
                        ),
                      )
                    else
                      const SizedBox(height: 24),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
