import 'dart:math' as math;

import 'package:flutter/material.dart';

/// ORBIT M03 design system: midnight/mint identity, dark + light.
abstract final class OrbitColors {
  static const night = Color(0xff0e151d);
  static const panel = Color(0xff1d2732);
  static const panelLight = Color(0xffffffff);
  static const mint = Color(0xffa1f7d2);
  static const mintDeep = Color(0xff0e7a5f);
  static const lilac = Color(0xffc4b3ff);
  static const gold = Color(0xfff9da82);
  static const coral = Color(0xffffb89f);
  static const mutedDark = Color(0xffa9baca);
  static const mutedLight = Color(0xff5a6b7a);
}

ThemeData orbitTheme(Brightness brightness) {
  final dark = brightness == Brightness.dark;
  final scheme = ColorScheme.fromSeed(
    seedColor: OrbitColors.mint,
    brightness: brightness,
    primary: dark ? OrbitColors.mint : OrbitColors.mintDeep,
    onPrimary: dark ? OrbitColors.night : Colors.white,
    secondary: OrbitColors.lilac,
    surface: dark ? OrbitColors.night : const Color(0xfff4f7f5),
  );
  return ThemeData(
    fontFamilyFallback: const ['Noto Sans Bengali', 'Noto Color Emoji'],
    useMaterial3: true,
    brightness: brightness,
    colorScheme: scheme,
    scaffoldBackgroundColor: scheme.surface,
    appBarTheme: AppBarTheme(
      backgroundColor: scheme.surface,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: dark ? OrbitColors.night : Colors.white,
      indicatorColor: OrbitColors.mint,
      height: 72,
      labelTextStyle: const WidgetStatePropertyAll(TextStyle(fontSize: 12)),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: dark ? OrbitColors.panel : Colors.white,
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(18),
        borderSide: BorderSide.none,
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(18),
        borderSide: BorderSide(color: scheme.primary, width: 1.5),
      ),
    ),
    bottomSheetTheme: BottomSheetThemeData(
      backgroundColor: dark ? OrbitColors.panel : Colors.white,
      showDragHandle: true,
    ),
    textTheme: const TextTheme(
      headlineMedium: TextStyle(
        fontWeight: FontWeight.w800,
        letterSpacing: -.5,
      ),
      titleLarge: TextStyle(fontWeight: FontWeight.w700),
      titleMedium: TextStyle(fontWeight: FontWeight.w700),
    ),
  );
}

bool orbitReducedMotion(BuildContext context, {bool? override}) =>
    override ?? MediaQuery.disableAnimationsOf(context);

/// Animated ORBIT planet logo: ring + orbiting moon. Original art.
class OrbitLogo extends StatelessWidget {
  final double size;
  final double progress; // 0..1 orbit position
  const OrbitLogo({super.key, this.size = 96, this.progress = 0});

  @override
  Widget build(BuildContext context) => SizedBox.square(
    dimension: size,
    child: CustomPaint(painter: _LogoPainter(progress)),
  );
}

class _LogoPainter extends CustomPainter {
  final double t;
  _LogoPainter(this.t);

  @override
  void paint(Canvas canvas, Size size) {
    final c = Offset(size.width / 2, size.height / 2);
    final r = size.width * .26;
    final planet = Paint()
      ..shader = const LinearGradient(
        colors: [OrbitColors.mint, Color(0xff5ec8a8)],
      ).createShader(Rect.fromCircle(center: c, radius: r));
    canvas.drawCircle(c, r, planet);
    // Surface bands.
    final band = Paint()..color = OrbitColors.night.withValues(alpha: .18);
    canvas.drawArc(
      Rect.fromCircle(center: c, radius: r * .72),
      .4,
      2.2,
      false,
      band
        ..style = PaintingStyle.stroke
        ..strokeWidth = r * .22,
    );
    // Tilted ring.
    canvas.save();
    canvas.translate(c.dx, c.dy);
    canvas.rotate(-.42);
    final ring = Paint()
      ..color = OrbitColors.mint
      ..style = PaintingStyle.stroke
      ..strokeWidth = size.width * .045
      ..strokeCap = StrokeCap.round;
    canvas.drawOval(
      Rect.fromCenter(
        center: Offset.zero,
        width: size.width * .92,
        height: size.width * .34,
      ),
      ring,
    );
    // Moon on the ring.
    final a = t * math.pi * 2;
    final moon = Offset(
      math.cos(a) * size.width * .46,
      math.sin(a) * size.width * .17,
    );
    canvas.drawCircle(moon, size.width * .055, Paint()..color = Colors.white);
    canvas.restore();
    // Stars.
    final star = Paint()..color = OrbitColors.gold;
    for (final p in const [
      Offset(.16, .2),
      Offset(.84, .14),
      Offset(.78, .82),
    ]) {
      canvas.drawCircle(
        Offset(p.dx * size.width, p.dy * size.height),
        size.width * .018,
        star,
      );
    }
  }

  @override
  bool shouldRepaint(_LogoPainter old) => old.t != t;
}

/// Original flat illustration scenes for onboarding / empty states.
enum OrbitScene { friends, moments, devices, empty, live }

class OrbitIllustration extends StatelessWidget {
  final OrbitScene scene;
  final double height;
  const OrbitIllustration(this.scene, {super.key, this.height = 220});

  @override
  Widget build(BuildContext context) => SizedBox(
    height: height,
    width: double.infinity,
    child: CustomPaint(painter: _ScenePainter(scene)),
  );
}

class _ScenePainter extends CustomPainter {
  final OrbitScene scene;
  _ScenePainter(this.scene);

  void _person(Canvas cv, Offset c, double r, Color skin, Color shirt) {
    cv.drawCircle(c, r, Paint()..color = shirt.withValues(alpha: .35));
    cv.drawCircle(c + Offset(0, -r * .18), r * .52, Paint()..color = skin);
    final hair = Paint()..color = const Color(0xff2b2118);
    cv.drawArc(
      Rect.fromCircle(center: c + Offset(0, -r * .3), radius: r * .52),
      math.pi,
      math.pi,
      true,
      hair,
    );
    cv.drawArc(
      Rect.fromCircle(center: c + Offset(0, r * .95), radius: r * .62),
      math.pi,
      math.pi,
      true,
      Paint()..color = shirt,
    );
    final eye = Paint()..color = OrbitColors.night;
    cv.drawCircle(c + Offset(-r * .18, -r * .16), r * .06, eye);
    cv.drawCircle(c + Offset(r * .18, -r * .16), r * .06, eye);
  }

  void _bubble(Canvas cv, Rect rect, Color color) {
    cv.drawRRect(
      RRect.fromRectAndRadius(rect, const Radius.circular(14)),
      Paint()..color = color,
    );
    final dot = Paint()..color = OrbitColors.night.withValues(alpha: .55);
    for (var i = 0; i < 3; i++) {
      cv.drawCircle(Offset(rect.left + 16 + i * 14, rect.center.dy), 3.4, dot);
    }
  }

  @override
  void paint(Canvas canvas, Size size) {
    final w = size.width, h = size.height;
    final c = Offset(w / 2, h / 2);
    // Orbit rings backdrop.
    final ringPaint = Paint()
      ..color = OrbitColors.lilac.withValues(alpha: .35)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2;
    canvas.save();
    canvas.translate(c.dx, c.dy);
    canvas.rotate(-.35);
    canvas.drawOval(
      Rect.fromCenter(center: Offset.zero, width: w * .86, height: h * .52),
      ringPaint,
    );
    canvas.restore();
    switch (scene) {
      case OrbitScene.friends:
        _person(
          canvas,
          c + Offset(-w * .2, 6),
          44,
          const Color(0xffc68863),
          OrbitColors.lilac,
        );
        _person(
          canvas,
          c + Offset(w * .2, 6),
          44,
          const Color(0xff8d5a3b),
          OrbitColors.mint,
        );
        _person(
          canvas,
          c + const Offset(0, -34),
          38,
          const Color(0xffe0ac82),
          OrbitColors.gold,
        );
        _bubble(
          canvas,
          Rect.fromLTWH(c.dx - 34, c.dy + 44, 68, 30),
          OrbitColors.mint,
        );
      case OrbitScene.moments:
        _bubble(
          canvas,
          Rect.fromLTWH(c.dx - 86, c.dy - 58, 92, 40),
          OrbitColors.lilac,
        );
        _bubble(
          canvas,
          Rect.fromLTWH(c.dx - 6, c.dy - 8, 92, 40),
          OrbitColors.mint,
        );
        // Bookmark + heart.
        final mark = Paint()..color = OrbitColors.gold;
        final path = Path()
          ..moveTo(c.dx - 52, c.dy + 34)
          ..lineTo(c.dx - 22, c.dy + 34)
          ..lineTo(c.dx - 22, c.dy + 78)
          ..lineTo(c.dx - 37, c.dy + 64)
          ..lineTo(c.dx - 52, c.dy + 78)
          ..close();
        canvas.drawPath(path, mark);
        canvas.drawCircle(
          c + const Offset(46, 52),
          17,
          Paint()..color = OrbitColors.coral,
        );
        canvas.drawCircle(
          c + const Offset(70, 52),
          17,
          Paint()..color = OrbitColors.coral,
        );
        final tri = Path()
          ..moveTo(c.dx + 30, c.dy + 60)
          ..lineTo(c.dx + 86, c.dy + 60)
          ..lineTo(c.dx + 58, c.dy + 92)
          ..close();
        canvas.drawPath(tri, Paint()..color = OrbitColors.coral);
      case OrbitScene.devices:
        final phone = RRect.fromRectAndRadius(
          Rect.fromLTWH(c.dx - 84, c.dy - 66, 62, 126),
          const Radius.circular(14),
        );
        canvas.drawRRect(phone, Paint()..color = OrbitColors.panel);
        canvas.drawRRect(
          phone.deflate(5),
          Paint()..color = OrbitColors.mint.withValues(alpha: .25),
        );
        final laptop = RRect.fromRectAndRadius(
          Rect.fromLTWH(c.dx - 4, c.dy - 34, 104, 70),
          const Radius.circular(10),
        );
        canvas.drawRRect(laptop, Paint()..color = OrbitColors.panel);
        canvas.drawRRect(
          laptop.deflate(5),
          Paint()..color = OrbitColors.lilac.withValues(alpha: .3),
        );
        canvas.drawRect(
          Rect.fromLTWH(c.dx - 14, c.dy + 38, 124, 8),
          Paint()..color = OrbitColors.panel,
        );
        _bubble(
          canvas,
          Rect.fromLTWH(c.dx - 72, c.dy - 44, 40, 24),
          OrbitColors.mint,
        );
        _bubble(
          canvas,
          Rect.fromLTWH(c.dx + 22, c.dy - 16, 52, 26),
          OrbitColors.gold,
        );
      case OrbitScene.empty:
        canvas.drawCircle(c, 52, Paint()..color = OrbitColors.panel);
        _bubble(
          canvas,
          Rect.fromLTWH(c.dx - 34, c.dy - 18, 68, 34),
          OrbitColors.mint,
        );
        final star = Paint()..color = OrbitColors.gold;
        for (final p in [Offset(-90, -50), Offset(92, -38), Offset(76, 56)]) {
          canvas.drawCircle(c + p, 4, star);
        }
      case OrbitScene.live:
        _person(
          canvas,
          c + Offset(-w * .22, 0),
          42,
          const Color(0xffc68863),
          OrbitColors.lilac,
        );
        _person(
          canvas,
          c + Offset(w * .22, 0),
          42,
          const Color(0xff8d5a3b),
          OrbitColors.mint,
        );
        // Headphones arc + mic.
        final hp = Paint()
          ..color = OrbitColors.gold
          ..style = PaintingStyle.stroke
          ..strokeWidth = 7
          ..strokeCap = StrokeCap.round;
        canvas.drawArc(
          Rect.fromCircle(center: c + Offset(-w * .22, -8), radius: 34),
          math.pi,
          math.pi,
          false,
          hp,
        );
        canvas.drawArc(
          Rect.fromCircle(center: c + Offset(w * .22, -8), radius: 34),
          math.pi,
          math.pi,
          false,
          hp,
        );
        final wave = Paint()
          ..color = OrbitColors.mint
          ..strokeWidth = 5
          ..strokeCap = StrokeCap.round;
        for (var i = 0; i < 5; i++) {
          final x = c.dx - 28 + i * 14.0;
          final len = [14.0, 26.0, 36.0, 26.0, 14.0][i];
          canvas.drawLine(
            Offset(x, c.dy + 62 - len / 2),
            Offset(x, c.dy + 62 + len / 2),
            wave,
          );
        }
    }
  }

  @override
  bool shouldRepaint(_ScenePainter old) => old.scene != scene;
}

/// Primary mint button with loading state.
class OrbitButton extends StatelessWidget {
  final String label;
  final VoidCallback? onPressed;
  final bool loading;
  const OrbitButton({
    super.key,
    required this.label,
    required this.onPressed,
    this.loading = false,
  });

  @override
  Widget build(BuildContext context) => SizedBox(
    width: double.infinity,
    height: 54,
    child: FilledButton(
      onPressed: loading ? null : onPressed,
      style: FilledButton.styleFrom(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
        textStyle: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
      ),
      child: loading
          ? const SizedBox.square(
              dimension: 22,
              child: CircularProgressIndicator(strokeWidth: 2.5),
            )
          : Text(label),
    ),
  );
}

class OrbitEmptyState extends StatelessWidget {
  final OrbitScene scene;
  final String title;
  final String hint;
  const OrbitEmptyState({
    super.key,
    required this.scene,
    required this.title,
    required this.hint,
  });

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 28, horizontal: 16),
    child: Column(
      children: [
        OrbitIllustration(scene, height: 170),
        const SizedBox(height: 14),
        Text(title, style: Theme.of(context).textTheme.titleLarge),
        const SizedBox(height: 6),
        Text(
          hint,
          textAlign: TextAlign.center,
          style: TextStyle(
            color: Theme.of(context).colorScheme.onSurfaceVariant,
          ),
        ),
      ],
    ),
  );
}

/// Loading skeleton row for inbox.
class OrbitSkeletonRow extends StatelessWidget {
  const OrbitSkeletonRow({super.key});

  @override
  Widget build(BuildContext context) {
    final color = Theme.of(context).colorScheme.surfaceContainerHighest;
    Widget bar(double w, double h) => Container(
      width: w,
      height: h,
      decoration: BoxDecoration(
        color: color,
        borderRadius: BorderRadius.circular(8),
      ),
    );
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 12),
      child: Row(
        children: [
          CircleAvatar(radius: 26, backgroundColor: color),
          const SizedBox(width: 12),
          Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [bar(130, 14), const SizedBox(height: 8), bar(190, 12)],
          ),
        ],
      ),
    );
  }
}
