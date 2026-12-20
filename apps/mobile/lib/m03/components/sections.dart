import 'package:flutter/material.dart';

import 'design.dart';

/// Saved-message card for Moments.
class MomentCard extends StatelessWidget {
  final String text;
  final String conversation;
  final String sender;
  final Widget avatar;
  final VoidCallback onOpen;
  final VoidCallback onRemove;
  const MomentCard({
    super.key,
    required this.text,
    required this.conversation,
    required this.sender,
    required this.avatar,
    required this.onOpen,
    required this.onRemove,
  });

  @override
  Widget build(BuildContext context) => Card(
    margin: const EdgeInsets.only(bottom: 12),
    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
    child: InkWell(
      onTap: onOpen,
      borderRadius: BorderRadius.circular(20),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            avatar,
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    text,
                    maxLines: 4,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(fontSize: 15.5, height: 1.35),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    '$sender · $conversation',
                    style: TextStyle(
                      color: Theme.of(context).colorScheme.onSurfaceVariant,
                      fontSize: 12.5,
                    ),
                  ),
                ],
              ),
            ),
            IconButton(
              tooltip: 'Remove bookmark',
              onPressed: onRemove,
              icon: const Icon(Icons.bookmark, color: OrbitColors.gold),
            ),
          ],
        ),
      ),
    ),
  );
}

/// Live room preview card. Clearly labelled preview; no permissions,
/// no WebRTC, no fake participants in connected mode — the caller
/// supplies only illustrative layout data.
class LivePreview extends StatelessWidget {
  const LivePreview({super.key});

  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      Container(
        padding: const EdgeInsets.all(18),
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(24),
          gradient: const LinearGradient(
            colors: [Color(0xff2c2844), Color(0xff17352e)],
          ),
        ),
        child: Column(
          children: [
            const OrbitIllustration(OrbitScene.live, height: 180),
            const SizedBox(height: 12),
            const Text(
              'Voice & video rooms',
              style: TextStyle(
                fontSize: 20,
                fontWeight: FontWeight.w800,
                color: Colors.white,
              ),
            ),
            const SizedBox(height: 6),
            const Text(
              'Preview only — live rooms are not available yet. '
              'No microphone or camera permission is requested.',
              textAlign: TextAlign.center,
              style: TextStyle(color: OrbitColors.mutedDark, height: 1.4),
            ),
            const SizedBox(height: 18),
            Row(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                _control(Icons.mic_off, 'Mute'),
                const SizedBox(width: 14),
                _control(Icons.videocam_off, 'Camera'),
                const SizedBox(width: 14),
                _control(Icons.call_end, 'Leave', danger: true),
              ],
            ),
          ],
        ),
      ),
      const SizedBox(height: 16),
      for (final room in const [
        ('Friday Adda hangout', 'Group voice room · Preview'),
        ('Study together', 'Focus room · Preview'),
      ])
        Card(
          margin: const EdgeInsets.only(bottom: 12),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(20),
          ),
          child: ListTile(
            leading: const CircleAvatar(
              backgroundColor: Color(0x33c4b3ff),
              child: Icon(Icons.graphic_eq, color: OrbitColors.lilac),
            ),
            title: Text(
              room.$1,
              style: const TextStyle(fontWeight: FontWeight.w700),
            ),
            subtitle: Text(room.$2),
            trailing: const Chip(label: Text('Preview')),
          ),
        ),
    ],
  );
}

Widget _control(IconData icon, String label, {bool danger = false}) => Column(
  children: [
    CircleAvatar(
      radius: 27,
      backgroundColor: danger
          ? OrbitColors.coral
          : Colors.white.withValues(alpha: .14),
      child: Icon(icon, color: danger ? OrbitColors.night : Colors.white),
    ),
    const SizedBox(height: 6),
    Text(label, style: const TextStyle(color: Colors.white, fontSize: 12)),
  ],
);
