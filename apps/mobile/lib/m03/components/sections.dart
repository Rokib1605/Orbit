import 'package:flutter/material.dart';

import '../../chrome_l10n.dart';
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
              tooltip: chrome(context, 'Remove bookmark', 'বুকমার্ক সরান'),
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
            Text(
              chrome(context, 'Voice & video rooms', 'ভয়েস ও ভিডিও রুম'),
              textAlign: TextAlign.center,
              style: TextStyle(
                fontSize: 20,
                fontWeight: FontWeight.w800,
                color: Colors.white,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              chrome(
                context,
                'Preview only — live rooms are not available yet. '
                    'No microphone or camera permission is requested.',
                'শুধু প্রিভিউ — লাইভ রুম এখনো পাওয়া যাচ্ছে না। '
                    'মাইক্রোফোন বা ক্যামেরার অনুমতি চাওয়া হয় না।',
              ),
              textAlign: TextAlign.center,
              style: const TextStyle(color: OrbitColors.mutedDark, height: 1.4),
            ),
            const SizedBox(height: 18),
            // MA49: Wrap so 2.5x labels reflow instead of
            // overflowing a 360dp card.
            Wrap(
              alignment: WrapAlignment.center,
              spacing: 14,
              runSpacing: 10,
              children: [
                _control(Icons.mic_off, chrome(context, 'Mute', 'নীরব করুন')),
                _control(
                  Icons.videocam_off,
                  chrome(context, 'Camera', 'ক্যামেরা'),
                ),
                _control(
                  Icons.call_end,
                  chrome(context, 'Leave', 'ছেড়ে যান'),
                  danger: true,
                ),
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
            subtitle: Text(
              chrome(
                context,
                room.$2,
                room.$2
                    .replaceAll('Group voice room', 'গ্রুপ ভয়েস রুম')
                    .replaceAll('Focus room', 'ফোকাস রুম')
                    .replaceAll('Preview', 'প্রিভিউ'),
              ),
            ),
            // MA49: trailing chip would squeeze the title out
            // at large text; subtitle already says Preview.
            trailing: MediaQuery.textScalerOf(context).scale(1) > 1.6
                ? null
                : Chip(label: Text(chrome(context, 'Preview', 'প্রিভিউ'))),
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
    ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 110),
      child: Text(
        label,
        textAlign: TextAlign.center,
        style: const TextStyle(color: Colors.white, fontSize: 12),
      ),
    ),
  ],
);
