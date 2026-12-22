import 'package:flutter/material.dart';

/// Adda midnight/mint palette (legacy M02 values) shared by M02 conversation widgets.
/// Values match the app identity; widgets take data + callbacks only,
/// so they can move to the live app unchanged.
abstract final class M02Colors {
  static const night = Color(0xff0e151d);
  static const panel = Color(0xff1d2732);
  static const mint = Color(0xffa1f7d2);
  static const lilac = Color(0xffc4b3ff);
  static const gold = Color(0xfff9da82);
  static const muted = Color(0xffa9baca);
  static const coral = Color(0xffffb89f);

  /// Own-message bubble: deep mint-tinted panel.
  static const mine = Color(0xff193e39);

  /// Reaction pill background.
  static const pill = Color(0xff2a3644);
}

/// True when the user asked the platform for reduced motion.
bool reducedMotion(BuildContext context) =>
    MediaQuery.disableAnimationsOf(context);
