import 'package:flutter/material.dart';

const night = Color(0xff0e151d),
    panel = Color(0xff1d2732),
    mint = Color(0xffa1f7d2),
    lilac = Color(0xffc4b3ff),
    gold = Color(0xfff9da82),
    muted = Color(0xffa9baca),
    coral = Color(0xffffb89f);
const tones = {
  'rokib': lilac,
  'nila': coral,
  'farhan': mint,
  'maya': gold,
  'ayan': Color(0xff9acfed),
};
const bold = TextStyle(fontWeight: FontWeight.w700);
const small = TextStyle(color: muted, fontSize: 13);
Widget portrait(String who, [double size = 48]) => SizedBox.square(
  dimension: size,
  child: CustomPaint(painter: _Art(who)),
);
Widget lake() => ClipRRect(
  borderRadius: BorderRadius.circular(14),
  child: const AspectRatio(
    aspectRatio: 2.1,
    child: CustomPaint(painter: _Art('lake')),
  ),
);

class _Art extends CustomPainter {
  final String id;
  const _Art(this.id);
  @override
  bool shouldRepaint(_Art old) => old.id != id;
  @override
  void paint(Canvas c, Size s) {
    final p = Paint();
    void dot(double x, double y, double r, Color color) =>
        c.drawCircle(Offset(x, y), r, p..color = color);
    void box(double x, double y, double w, double h, Color color) =>
        c.drawRect(Rect.fromLTWH(x, y, w, h), p..color = color);
    if (id == 'lake') {
      c.scale(s.width / 210, s.height / 100);
      const area = Rect.fromLTWH(0, 0, 210, 100);
      c.drawRect(
        area,
        Paint()
          ..shader = const LinearGradient(
            begin: Alignment.topCenter,
            end: Alignment.bottomCenter,
            colors: [Color(0xff9386dc), coral, gold],
          ).createShader(area),
      );
      dot(130, 44, 19, const Color(0xffffefb7));
      for (int i = 0; i < 23; i++) {
        dot(
          i * 10,
          56 + (i % 4) * 2,
          8 + (i % 5) * 1.5,
          const Color(0xff775c84),
        );
      }
      box(0, 58, 210, 42, const Color(0xff655b94));
      for (int i = 0; i < 18; i++) {
        box((i * 37) % 209, 60 + i * 2, 18, 0.8, lilac);
        box(115 + (i * 11) % 17, 60 + i * 2, 22 - i * 0.8, 1.5, coral);
      }
      c.drawPath(
        Path()
          ..moveTo(45, 76)
          ..lineTo(92, 76)
          ..lineTo(85, 82)
          ..lineTo(54, 82)
          ..close(),
        p..color = night,
      );
      box(66, 38, 1.6, 39, night);
      c.drawPath(
        Path()
          ..moveTo(69, 39)
          ..lineTo(87, 73)
          ..lineTo(69, 73)
          ..close(),
        p..color = gold,
      );
      c.drawPath(
        Path()
          ..moveTo(64, 49)
          ..lineTo(64, 73)
          ..lineTo(51, 73)
          ..close(),
        p..color = coral,
      );
      return;
    }
    c.scale(s.width / 50);
    if (!tones.containsKey(id)) {
      final a = id == 'brand'
          ? mint
          : id == 'friday'
          ? gold
          : id == 'campus'
          ? mint
          : lilac;
      if (id != 'brand') dot(25, 25, 25, Color.lerp(panel, a, .12)!);
      c.translate(25, 25);
      c.rotate(-.45);
      dot(0, 0, 13, a);
      c.drawOval(
        const Rect.fromLTWH(-21, -6, 42, 12),
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 4
          ..color = night,
      );
      c.drawOval(
        const Rect.fromLTWH(-22, -6, 44, 12),
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2.4
          ..color = a,
      );
      dot(17, -12, 3, Colors.white);
      return;
    }
    final a = tones[id]!;
    c.clipPath(Path()..addOval(const Rect.fromLTWH(0, 0, 50, 50)));
    box(0, 0, 50, 50, a);
    final skin = id == 'rokib' || id == 'maya'
        ? const Color(0xffbe7752)
        : const Color(0xffe99d6d);
    const hair = Color(0xff282131);
    if (id == 'maya' || id == 'nila') dot(24, 26, 17, hair);
    dot(25, 52, 16, Color.lerp(night, a, .36)!);
    box(22, 32, 7, 9, skin);
    dot(25, 25, 12, skin);
    dot(13, 26, 2.7, skin);
    dot(37, 26, 2.7, skin);
    dot(18, 15, 7, hair);
    dot(25, 12, 7, hair);
    dot(33, 14, 6, hair);
    if (id == 'maya') dot(35, 8, 6, hair);
    if (id == 'ayan') {
      box(9, 11, 31, 7, night);
      box(16, 17, 28, 2, night);
    }
    for (final x in [20.0, 30.0]) {
      dot(x, 25, 1.4, hair);
      if (id == 'rokib' || id == 'nila')
        c.drawCircle(
          Offset(x, 25),
          4.4,
          Paint()
            ..style = PaintingStyle.stroke
            ..strokeWidth = 1.3
            ..color = night,
        );
    }
    c.drawArc(
      const Rect.fromLTWH(22, 27, 6, 5),
      .2,
      2.7,
      false,
      Paint()
        ..style = PaintingStyle.stroke
        ..strokeWidth = 1.3
        ..color = hair,
    );
  }
}
