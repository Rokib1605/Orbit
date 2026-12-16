import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../../models/models.dart';
import '../../theme/orbit_theme.dart';

/// Flat original avatar drawn locally. No photos, no downloaded media.
class OrbitAvatar extends StatelessWidget {
  const OrbitAvatar({super.key, required this.person, this.size = 52});
  final Person person;
  final double size;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      label: person.name,
      image: true,
      child: SizedBox(
        width: size,
        height: size,
        child: CustomPaint(painter: _AvatarPainter(person)),
      ),
    );
  }
}

class _AvatarPainter extends CustomPainter {
  _AvatarPainter(this.person);
  final Person person;

  @override
  void paint(Canvas canvas, Size size) {
    final c = Offset(size.width / 2, size.height / 2);
    final r = size.width / 2;
    final seed = person.id.codeUnits.fold<int>(0, (a, b) => a + b);
    final skinTones = [
      const Color(0xFFC68A60),
      const Color(0xFFE8B28C),
      const Color(0xFFB07450),
      const Color(0xFFD69A70),
      const Color(0xFFBC805A),
    ];
    final skin = skinTones[seed % skinTones.length];
    final longHair = person.id == 'nila' || person.id == 'maya';

    // backdrop + shoulders in the person's fixture colour
    canvas.drawCircle(
      c,
      r,
      Paint()..color = person.color.withValues(alpha: 0.28),
    );
    canvas.save();
    canvas.clipPath(Path()..addOval(Rect.fromCircle(center: c, radius: r)));
    canvas.drawOval(
      Rect.fromCenter(
        center: Offset(c.dx, c.dy + r * 1.25),
        width: r * 2.1,
        height: r * 1.5,
      ),
      Paint()..color = Color.lerp(person.color, OrbitColors.midnight, 0.3)!,
    );
    // face
    canvas.drawCircle(
      Offset(c.dx, c.dy - r * 0.08),
      r * 0.52,
      Paint()..color = skin,
    );
    // hair
    final hair = Paint()..color = const Color(0xFF2A201C);
    canvas.drawArc(
      Rect.fromCircle(center: Offset(c.dx, c.dy - r * 0.16), radius: r * 0.56),
      math.pi,
      math.pi,
      true,
      hair,
    );
    if (longHair) {
      for (final side in [-1.0, 1.0]) {
        canvas.drawRRect(
          RRect.fromRectAndRadius(
            Rect.fromCenter(
              center: Offset(c.dx + side * r * 0.5, c.dy + r * 0.12),
              width: r * 0.24,
              height: r * 0.95,
            ),
            Radius.circular(r * 0.12),
          ),
          hair,
        );
      }
    }
    // eyes + smile
    final ink = Paint()..color = const Color(0xFF241C18);
    for (final side in [-1.0, 1.0]) {
      canvas.drawCircle(
        Offset(c.dx + side * r * 0.19, c.dy - r * 0.08),
        r * 0.045,
        ink,
      );
    }
    canvas.drawArc(
      Rect.fromCenter(
        center: Offset(c.dx, c.dy + r * 0.05),
        width: r * 0.42,
        height: r * 0.34,
      ),
      0.25,
      math.pi - 0.5,
      false,
      Paint()
        ..color = const Color(0xFF96524A)
        ..style = PaintingStyle.stroke
        ..strokeWidth = math.max(1.6, r * 0.045)
        ..strokeCap = StrokeCap.round,
    );
    canvas.restore();
    canvas.drawCircle(
      c,
      r - 0.75,
      Paint()
        ..color = person.color.withValues(alpha: 0.65)
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1.5,
    );
  }

  @override
  bool shouldRepaint(_AvatarPainter old) => old.person.id != person.id;
}

/// Stacked member avatars for group rooms.
class AvatarStack extends StatelessWidget {
  const AvatarStack({super.key, required this.people, this.size = 52});
  final List<Person> people;
  final double size;

  @override
  Widget build(BuildContext context) {
    final shown = people.take(3).toList();
    return Semantics(
      label: people.map((p) => p.name).join(', '),
      child: SizedBox(
        width: size + (shown.length - 1) * size * 0.42,
        height: size,
        child: Stack(
          children: [
            for (var i = 0; i < shown.length; i++)
              Positioned(
                left: i * size * 0.42,
                child: OrbitAvatar(person: shown[i], size: size),
              ),
          ],
        ),
      ),
    );
  }
}

/// Explicit local-only notice required by the assignment.
class LocalOnlyNotice extends StatelessWidget {
  const LocalOnlyNotice({super.key, this.compact = false});
  final bool compact;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: EdgeInsets.symmetric(horizontal: 14, vertical: compact ? 8 : 12),
      decoration: BoxDecoration(
        color: OrbitColors.gold.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: OrbitColors.gold.withValues(alpha: 0.45)),
      ),
      child: Row(
        children: [
          const Icon(Icons.science_outlined, color: OrbitColors.gold, size: 20),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              compact
                  ? 'Local preview · synthetic data only'
                  : 'Local preview only. Synthetic friends, no account, '
                        'nothing leaves this phone.',
              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                color: OrbitColors.gold,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class EmptyState extends StatelessWidget {
  const EmptyState({
    super.key,
    required this.icon,
    required this.title,
    required this.body,
  });
  final IconData icon;
  final String title;
  final String body;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Container(
              width: 84,
              height: 84,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: OrbitColors.surface,
                border: Border.all(color: OrbitColors.outline),
              ),
              child: Icon(icon, size: 38, color: OrbitColors.lilac),
            ),
            const SizedBox(height: 20),
            Text(
              title,
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.titleLarge,
            ),
            const SizedBox(height: 8),
            Text(
              body,
              textAlign: TextAlign.center,
              style: Theme.of(
                context,
              ).textTheme.bodyMedium?.copyWith(color: OrbitColors.muted),
            ),
          ],
        ),
      ),
    );
  }
}

/// Compact "Now" strip for the relevant group activity.
class NowStrip extends StatelessWidget {
  const NowStrip({super.key, required this.plan, required this.onTap});
  final Plan plan;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: 'Now: ${plan.title}. ${plan.detail}',
      child: Material(
        color: Colors.transparent,
        child: InkWell(
          onTap: onTap,
          borderRadius: BorderRadius.circular(18),
          child: Container(
            constraints: const BoxConstraints(minHeight: 56),
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            decoration: BoxDecoration(
              gradient: LinearGradient(
                colors: [
                  OrbitColors.lilac.withValues(alpha: 0.22),
                  OrbitColors.mint.withValues(alpha: 0.14),
                ],
              ),
              borderRadius: BorderRadius.circular(18),
              border: Border.all(
                color: OrbitColors.lilac.withValues(alpha: 0.5),
              ),
            ),
            child: Row(
              children: [
                const Icon(Icons.wb_sunny_outlined, color: OrbitColors.gold),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'NOW · ${plan.title}',
                        style: Theme.of(context).textTheme.labelLarge,
                      ),
                      Text(
                        plan.detail,
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    ],
                  ),
                ),
                const Icon(Icons.chevron_right, color: OrbitColors.muted),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

String relativeTime(DateTime time, DateTime now) {
  final diff = now.difference(time);
  if (diff.inMinutes < 1) return 'now';
  if (diff.inMinutes < 60) return '${diff.inMinutes}m';
  if (diff.inHours < 24) return '${diff.inHours}h';
  return '${diff.inDays}d';
}

String clockTime(DateTime time) {
  final hour12 = time.hour % 12 == 0 ? 12 : time.hour % 12;
  final minute = time.minute.toString().padLeft(2, '0');
  return '$hour12:$minute ${time.hour >= 12 ? 'PM' : 'AM'}';
}
