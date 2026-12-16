import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../models/models.dart';
import '../state/providers.dart';
import '../theme/orbit_theme.dart';

/// Contextual Magic actions under Hang out / Make something / Organize.
/// Unbuilt actions are labelled previews; nothing pretends to work.
Future<void> showMagicSheet(BuildContext context, {required Room room}) {
  return showModalBottomSheet<void>(
    context: context,
    isScrollControlled: true,
    builder: (context) => _MagicSheet(room: room),
  );
}

class _MagicSheet extends ConsumerWidget {
  const _MagicSheet({required this.room});
  final Room room;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final state = ref.watch(orbitStateProvider).requireValue;
    final plan = state.plans.where((p) => p.roomId == room.id).firstOrNull;
    final rsvp = plan == null ? null : state.rsvpByPlan[plan.id];
    final muted = state.mutedRoomIds.contains(room.id);

    return SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(20, 4, 20, 24),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                const Icon(Icons.auto_awesome, color: OrbitColors.lilac),
                const SizedBox(width: 10),
                Text('Magic', style: Theme.of(context).textTheme.headlineSmall),
              ],
            ),
            const SizedBox(height: 6),
            Text(
              'Small things for this conversation. '
              'Previews are labelled and do nothing yet.',
              style: Theme.of(
                context,
              ).textTheme.bodyMedium?.copyWith(color: OrbitColors.muted),
            ),
            _Section(
              title: 'Hang out',
              children: [
                if (plan != null) ...[
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    minTileHeight: 56,
                    leading: const Icon(
                      Icons.wb_sunny_outlined,
                      color: OrbitColors.gold,
                    ),
                    title: Text(plan.title),
                    subtitle: Text(plan.detail),
                  ),
                  const SizedBox(height: 4),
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
                      if (rsvp != null && rsvp != Rsvp.undecided) rsvp,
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
                  const SizedBox(height: 8),
                ],
                const _PreviewTile(
                  icon: Icons.how_to_vote_outlined,
                  title: 'Quick decision',
                  subtitle: 'Vote, then turn it into a plan',
                ),
              ],
            ),
            const _Section(
              title: 'Make something',
              children: [
                _PreviewTile(
                  icon: Icons.photo_library_outlined,
                  title: 'Shared album',
                  subtitle: 'Collect photos from this chat',
                ),
                _PreviewTile(
                  icon: Icons.mic_none_outlined,
                  title: 'Voice note',
                  subtitle: 'Hold to record, release to send',
                ),
              ],
            ),
            _Section(
              title: 'Organize',
              children: [
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  minTileHeight: 56,
                  leading: Icon(
                    muted
                        ? Icons.notifications_outlined
                        : Icons.notifications_off_outlined,
                  ),
                  title: Text(
                    muted ? 'Unmute conversation' : 'Mute conversation',
                  ),
                  subtitle: const Text('Local setting on this phone'),
                  trailing: Switch(
                    value: muted,
                    onChanged: (_) => ref
                        .read(orbitStateProvider.notifier)
                        .toggleMute(room.id),
                  ),
                  onTap: () =>
                      ref.read(orbitStateProvider.notifier).toggleMute(room.id),
                ),
                const _PreviewTile(
                  icon: Icons.alarm_outlined,
                  title: 'Meetup reminder',
                  subtitle: 'A nudge before you leave',
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _Section extends StatelessWidget {
  const _Section({required this.title, required this.children});
  final String title;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(top: 22),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            title.toUpperCase(),
            style: Theme.of(context).textTheme.labelMedium?.copyWith(
              color: OrbitColors.lilac,
              letterSpacing: 1.4,
              fontWeight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: 6),
          ...children,
        ],
      ),
    );
  }
}

class _PreviewTile extends StatelessWidget {
  const _PreviewTile({
    required this.icon,
    required this.title,
    required this.subtitle,
  });
  final IconData icon;
  final String title;
  final String subtitle;

  @override
  Widget build(BuildContext context) {
    return ListTile(
      contentPadding: EdgeInsets.zero,
      minTileHeight: 56,
      leading: Icon(icon, color: OrbitColors.muted),
      title: Text(title),
      subtitle: Text(subtitle),
      trailing: Chip(
        label: const Text('Preview'),
        visualDensity: VisualDensity.compact,
        labelStyle: Theme.of(
          context,
        ).textTheme.labelSmall?.copyWith(color: OrbitColors.gold),
        side: BorderSide(color: OrbitColors.gold.withValues(alpha: 0.5)),
      ),
      onTap: () {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text('$title is a preview in CP01.')));
      },
    );
  }
}
