import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../models/models.dart';
import '../state/providers.dart';
import '../theme/orbit_theme.dart';
import 'widgets/common.dart';

Widget _header(BuildContext context, String title, String subtitle) {
  return Padding(
    padding: const EdgeInsets.fromLTRB(20, 14, 20, 10),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(title, style: Theme.of(context).textTheme.headlineMedium),
        const SizedBox(height: 4),
        Text(
          subtitle,
          style: Theme.of(
            context,
          ).textTheme.bodyMedium?.copyWith(color: OrbitColors.muted),
        ),
      ],
    ),
  );
}

/// Live is honestly unbuilt in CP01: no fake calls, no fake presence.
class LiveScreen extends StatelessWidget {
  const LiveScreen({super.key});
  @override
  Widget build(BuildContext context) {
    return SafeArea(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _header(context, 'Live', 'Calls and hangouts land in a later gate.'),
          const Expanded(
            child: EmptyState(
              icon: Icons.videocam_off_outlined,
              title: 'Nothing live yet',
              body:
                  'CP01 is conversations first. When calls arrive, '
                  'you will always join muted and choose to share.',
            ),
          ),
        ],
      ),
    );
  }
}

/// Moments shows messages saved locally on this phone.
class MomentsScreen extends ConsumerWidget {
  const MomentsScreen({super.key, required this.onOpenRoom});
  final ValueChanged<String> onOpenRoom;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final state = ref.watch(orbitStateProvider).requireValue;
    final persona = ref.watch(personaProvider);
    final saved =
        state.messages
            .where((m) => state.savedMessageIds.contains(m.id))
            .toList()
          ..sort((a, b) => b.sentAt.compareTo(a.sentAt));

    return SafeArea(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _header(context, 'Moments', 'Saved on this phone only.'),
          Expanded(
            child: saved.isEmpty
                ? const EmptyState(
                    icon: Icons.bookmark_border_outlined,
                    title: 'No saved moments yet',
                    body:
                        'Long-press any message and choose '
                        '“Save to Moments”. It stays on this phone.',
                  )
                : ListView.builder(
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 20),
                    itemCount: saved.length,
                    itemBuilder: (context, index) {
                      final message = saved[index];
                      final room = state.rooms.firstWhere(
                        (r) => r.id == message.roomId,
                      );
                      final sender = state.people[message.senderId];
                      return Card(
                        color: OrbitColors.surface,
                        margin: const EdgeInsets.only(bottom: 12),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(22),
                          side: const BorderSide(color: OrbitColors.outline),
                        ),
                        child: ListTile(
                          minTileHeight: 72,
                          leading: sender == null
                              ? null
                              : OrbitAvatar(person: sender, size: 44),
                          title: Text(message.text),
                          subtitle: Text(
                            '${sender?.name ?? ''} · '
                            '${room.titleFor(persona, state.people)}',
                          ),
                          trailing: const Icon(
                            Icons.bookmark,
                            color: OrbitColors.gold,
                          ),
                          onTap: () => onOpenRoom(room.id),
                        ),
                      );
                    },
                  ),
          ),
        ],
      ),
    );
  }
}

/// Spaces shows active plans with local RSVP.
class SpacesScreen extends ConsumerWidget {
  const SpacesScreen({super.key, required this.onOpenRoom});
  final ValueChanged<String> onOpenRoom;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final state = ref.watch(orbitStateProvider).requireValue;
    return SafeArea(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _header(context, 'Spaces', 'Plans your groups are making.'),
          Expanded(
            child: state.plans.isEmpty
                ? const EmptyState(
                    icon: Icons.event_busy_outlined,
                    title: 'No plans yet',
                    body:
                        'When a group picks a time and place, '
                        'it will live here.',
                  )
                : ListView.builder(
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 20),
                    itemCount: state.plans.length,
                    itemBuilder: (context, index) {
                      final plan = state.plans[index];
                      final rsvp = state.rsvpByPlan[plan.id];
                      final room = state.rooms.firstWhere(
                        (r) => r.id == plan.roomId,
                      );
                      return Card(
                        color: OrbitColors.surface,
                        margin: const EdgeInsets.only(bottom: 12),
                        shape: RoundedRectangleBorder(
                          borderRadius: BorderRadius.circular(24),
                          side: BorderSide(
                            color: OrbitColors.lilac.withValues(alpha: 0.5),
                          ),
                        ),
                        child: Padding(
                          padding: const EdgeInsets.all(18),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.stretch,
                            children: [
                              Row(
                                children: [
                                  const Icon(
                                    Icons.wb_sunny_outlined,
                                    color: OrbitColors.gold,
                                  ),
                                  const SizedBox(width: 10),
                                  Expanded(
                                    child: Text(
                                      plan.title,
                                      style: Theme.of(
                                        context,
                                      ).textTheme.titleLarge,
                                    ),
                                  ),
                                ],
                              ),
                              const SizedBox(height: 6),
                              Text(
                                '${plan.detail}\n'
                                'Starts ${clockTime(plan.startsAt)} · '
                                '${room.name}',
                                style: Theme.of(context).textTheme.bodyMedium
                                    ?.copyWith(color: OrbitColors.muted),
                              ),
                              const SizedBox(height: 14),
                              SegmentedButton<Rsvp>(
                                segments: const [
                                  ButtonSegment(
                                    value: Rsvp.going,
                                    label: Text('Going'),
                                    icon: Icon(Icons.check),
                                  ),
                                  ButtonSegment(
                                    value: Rsvp.maybe,
                                    label: Text('Maybe'),
                                    icon: Icon(Icons.help_outline),
                                  ),
                                  ButtonSegment(
                                    value: Rsvp.cant,
                                    label: Text("Can't"),
                                    icon: Icon(Icons.close),
                                  ),
                                ],
                                selected: {
                                  if (rsvp != null && rsvp != Rsvp.undecided)
                                    rsvp,
                                },
                                emptySelectionAllowed: true,
                                onSelectionChanged: (selection) {
                                  if (selection.isNotEmpty) {
                                    ref
                                        .read(orbitStateProvider.notifier)
                                        .setRsvp(plan.id, selection.first);
                                  }
                                },
                              ),
                              const SizedBox(height: 10),
                              OutlinedButton.icon(
                                onPressed: () => onOpenRoom(room.id),
                                icon: const Icon(Icons.chat_bubble_outline),
                                label: const Text('Open group chat'),
                              ),
                            ],
                          ),
                        ),
                      );
                    },
                  ),
          ),
        ],
      ),
    );
  }
}

/// Profile: fictional persona choice, requests, blocks, sample sessions.
class ProfileScreen extends ConsumerWidget {
  const ProfileScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final state = ref.watch(orbitStateProvider).requireValue;
    final persona = ref.watch(personaProvider);
    final me = state.people[persona]!;
    final incoming = state.requests
        .where((r) => r.state == RequestState.incoming && r.fromId != persona)
        .toList();

    return SafeArea(
      child: ListView(
        padding: const EdgeInsets.fromLTRB(20, 14, 20, 28),
        children: [
          Text('Profile', style: Theme.of(context).textTheme.headlineMedium),
          const SizedBox(height: 14),
          Row(
            children: [
              OrbitAvatar(person: me, size: 68),
              const SizedBox(width: 16),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      me.name,
                      style: Theme.of(context).textTheme.headlineSmall,
                    ),
                    Text(
                      'Fictional persona · fixture preview',
                      style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                        color: OrbitColors.muted,
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 16),
          const LocalOnlyNotice(),
          const SizedBox(height: 24),
          Text('VIEW AS', style: _sectionStyle(context)),
          const SizedBox(height: 8),
          Text(
            'Switching persona clears your place in the app. '
            'This is not sign-in.',
            style: Theme.of(
              context,
            ).textTheme.bodySmall?.copyWith(color: OrbitColors.muted),
          ),
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              for (final person in state.people.values)
                ChoiceChip(
                  avatar: OrbitAvatar(person: person, size: 24),
                  label: Text(person.name),
                  selected: persona == person.id,
                  onSelected: (_) => switchPersona(ref, person.id),
                ),
            ],
          ),
          const SizedBox(height: 26),
          Text('FRIEND REQUESTS', style: _sectionStyle(context)),
          const SizedBox(height: 8),
          if (incoming.isEmpty)
            Text(
              'No incoming requests.',
              style: Theme.of(
                context,
              ).textTheme.bodyMedium?.copyWith(color: OrbitColors.muted),
            )
          else
            for (final request in incoming)
              _RequestRow(request: request, state: state),
          const SizedBox(height: 26),
          Text('PEOPLE', style: _sectionStyle(context)),
          const SizedBox(height: 8),
          for (final person in state.people.values)
            if (person.id != persona) _PersonRow(person: person, state: state),
          const SizedBox(height: 26),
          Text('SAMPLE SESSIONS', style: _sectionStyle(context)),
          const SizedBox(height: 8),
          for (final session in state.sessions)
            ListTile(
              contentPadding: EdgeInsets.zero,
              minTileHeight: 64,
              leading: Icon(
                session.revoked
                    ? Icons.phonelink_erase_outlined
                    : Icons.phone_android_outlined,
                color: session.revoked ? OrbitColors.dim : OrbitColors.mint,
              ),
              title: Text(session.label),
              subtitle: Text(
                session.revoked ? 'Revoked in this preview' : session.detail,
              ),
              trailing: session.revoked
                  ? const Chip(label: Text('Revoked'))
                  : OutlinedButton(
                      onPressed: () => ref
                          .read(orbitStateProvider.notifier)
                          .revokeSession(session.id),
                      child: const Text('Revoke'),
                    ),
            ),
          const SizedBox(height: 12),
          Text(
            'Revoking here only changes this local preview. '
            'Real device authorization arrives after the privacy review.',
            style: Theme.of(
              context,
            ).textTheme.bodySmall?.copyWith(color: OrbitColors.dim),
          ),
        ],
      ),
    );
  }

  TextStyle? _sectionStyle(BuildContext context) =>
      Theme.of(context).textTheme.labelMedium?.copyWith(
        color: OrbitColors.lilac,
        letterSpacing: 1.4,
        fontWeight: FontWeight.w800,
      );
}

class _RequestRow extends ConsumerWidget {
  const _RequestRow({required this.request, required this.state});
  final FriendRequest request;
  final OrbitState state;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final person = state.people[request.fromId]!;
    return Card(
      color: OrbitColors.surface,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(22),
        side: const BorderSide(color: OrbitColors.outline),
      ),
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          children: [
            Row(
              children: [
                OrbitAvatar(person: person, size: 48),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        person.name,
                        style: Theme.of(context).textTheme.titleMedium,
                      ),
                      Text(
                        'Wants to be friends',
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: OutlinedButton(
                    onPressed: () => ref
                        .read(orbitStateProvider.notifier)
                        .respondToRequest(person.id, accept: false),
                    child: const Text('Decline'),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: FilledButton(
                    onPressed: () => ref
                        .read(orbitStateProvider.notifier)
                        .respondToRequest(person.id, accept: true),
                    child: const Text('Accept'),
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

class _PersonRow extends ConsumerWidget {
  const _PersonRow({required this.person, required this.state});
  final Person person;
  final OrbitState state;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final blocked = state.blockedIds.contains(person.id);
    final accepted = state.requests.any(
      (r) => r.fromId == person.id && r.state == RequestState.accepted,
    );
    return ListTile(
      contentPadding: EdgeInsets.zero,
      minTileHeight: 64,
      leading: OrbitAvatar(person: person, size: 46),
      title: Text(person.name),
      subtitle: Text(
        blocked
            ? 'Blocked · direct contact off, groups unchanged'
            : accepted
            ? 'Friend request accepted'
            : 'Close friend',
      ),
      trailing: OutlinedButton(
        onPressed: () => ref
            .read(orbitStateProvider.notifier)
            .setBlocked(person.id, !blocked),
        style: OutlinedButton.styleFrom(
          foregroundColor: blocked ? OrbitColors.mint : OrbitColors.danger,
        ),
        child: Text(blocked ? 'Unblock' : 'Block'),
      ),
    );
  }
}
