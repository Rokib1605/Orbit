import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../chrome_l10n.dart';

/// MA02 — Adda design tokens.
///
/// Single configurable source for colour, type, spacing, radii and
/// icon sizes. The owner has NOT approved final branding yet, so
/// every brand-bearing value lives here (or in the legacy
/// `OrbitColors` aliases) and can be re-pointed without touching
/// screens. Two accent variants ship so the owner can compare:
/// [AddaAccent.mintOrbit] (current identity) and
/// [AddaAccent.lilacDusk] (alternative). Internal identifiers
/// (package name, `OrbitStore`, `ORBIT_USB`) intentionally stay —
/// they are not user-visible.
enum AddaAccent {
  mintOrbit('Mint orbit'),
  lilacDusk('Lilac dusk');

  const AddaAccent(this.label);
  final String label;

  static AddaAccent fromName(String? name) => switch (name) {
    'lilacDusk' => AddaAccent.lilacDusk,
    _ => AddaAccent.mintOrbit,
  };
}

/// Spacing scale (logical px). Use instead of magic numbers.
abstract final class AddaSpace {
  static const xs = 4.0;
  static const sm = 8.0;
  static const md = 12.0;
  static const lg = 16.0;
  static const xl = 24.0;
  static const xxl = 32.0;

  /// Minimum touch target for primary actions (accessibility).
  static const touchTarget = 48.0;
}

/// Corner radii scale.
abstract final class AddaRadius {
  static const sm = 10.0;
  static const md = 14.0;
  static const lg = 18.0;
  static const bubble = 20.0;
  static const bubbleTight = 6.0;
  static const pill = 999.0;
}

/// Icon sizes.
abstract final class AddaIcon {
  static const sm = 18.0;
  static const md = 22.0;
  static const lg = 26.0;
}

/// Theme-carried Adda tokens. Read via [AddaTokens.of].
class AddaTokens extends ThemeExtension<AddaTokens> {
  const AddaTokens({
    required this.accent,
    required this.bubbleMine,
    required this.onBubbleMine,
    required this.bubbleOther,
    required this.onBubbleOther,
    required this.bubbleMeta,
    required this.quoteSurface,
    required this.reactionPill,
    required this.senderPalette,
    required this.avatarPalette,
    required this.bannerSurface,
    required this.onBanner,
  });

  final AddaAccent accent;
  final Color bubbleMine;
  final Color onBubbleMine;
  final Color bubbleOther;
  final Color onBubbleOther;

  /// Time / edited / receipt text inside bubbles.
  final Color bubbleMeta;
  final Color quoteSurface;
  final Color reactionPill;

  /// Accessible group sender-name colours for this brightness.
  final List<Color> senderPalette;

  /// Avatar background colours (paired with [onAvatar] text).
  final List<Color> avatarPalette;
  final Color bannerSurface;
  final Color onBanner;

  static const onAvatar = Color(0xff14201b);

  static AddaTokens of(BuildContext context) =>
      Theme.of(context).extension<AddaTokens>() ??
      AddaTokens.forBrightness(
        Theme.of(context).brightness,
        AddaAccent.mintOrbit,
      );

  factory AddaTokens.forBrightness(Brightness b, AddaAccent accent) {
    final dark = b == Brightness.dark;
    return switch ((accent, dark)) {
      (AddaAccent.mintOrbit, true) => const AddaTokens(
        accent: AddaAccent.mintOrbit,
        bubbleMine: Color(0xff17453c),
        onBubbleMine: Color(0xffe9fff5),
        bubbleOther: Color(0xff1d2732),
        onBubbleOther: Color(0xffedf4f1),
        bubbleMeta: Color(0xffa9baca),
        quoteSurface: Color(0xff141e28),
        reactionPill: Color(0xff2a3644),
        senderPalette: [
          Color(0xffa1f7d2),
          Color(0xffc4b3ff),
          Color(0xfff9da82),
          Color(0xffffb89f),
          Color(0xff9acfed),
        ],
        avatarPalette: [
          Color(0xffa1f7d2),
          Color(0xffc4b3ff),
          Color(0xfff9da82),
          Color(0xffffb89f),
          Color(0xff9acfed),
        ],
        bannerSurface: Color(0xff192630),
        onBanner: Color(0xffc7d5df),
      ),
      (AddaAccent.mintOrbit, false) => const AddaTokens(
        accent: AddaAccent.mintOrbit,
        bubbleMine: Color(0xffc9efdd),
        onBubbleMine: Color(0xff0e2a20),
        bubbleOther: Color(0xffffffff),
        onBubbleOther: Color(0xff14201b),
        bubbleMeta: Color(0xff46584e),
        quoteSurface: Color(0xffe7f2ec),
        reactionPill: Color(0xffe2efe8),
        senderPalette: [
          Color(0xff0b6b52),
          Color(0xff5b3df0),
          Color(0xff8a5a00),
          Color(0xffb23a1f),
          Color(0xff075e8a),
        ],
        avatarPalette: [
          Color(0xffa1f7d2),
          Color(0xffc4b3ff),
          Color(0xfff9da82),
          Color(0xffffb89f),
          Color(0xff9acfed),
        ],
        bannerSurface: Color(0xffe4f0e9),
        onBanner: Color(0xff24382e),
      ),
      (AddaAccent.lilacDusk, true) => const AddaTokens(
        accent: AddaAccent.lilacDusk,
        bubbleMine: Color(0xff3a2f66),
        onBubbleMine: Color(0xfff1edff),
        bubbleOther: Color(0xff211d33),
        onBubbleOther: Color(0xffefecfa),
        bubbleMeta: Color(0xffbdb4d9),
        quoteSurface: Color(0xff17142a),
        reactionPill: Color(0xff2e2850),
        senderPalette: [
          Color(0xffc4b3ff),
          Color(0xffa1f7d2),
          Color(0xfff9da82),
          Color(0xffffb89f),
          Color(0xff9acfed),
        ],
        avatarPalette: [
          Color(0xffc4b3ff),
          Color(0xffa1f7d2),
          Color(0xfff9da82),
          Color(0xffffb89f),
          Color(0xff9acfed),
        ],
        bannerSurface: Color(0xff201b38),
        onBanner: Color(0xffd8d1f2),
      ),
      (AddaAccent.lilacDusk, false) => const AddaTokens(
        accent: AddaAccent.lilacDusk,
        bubbleMine: Color(0xffe0d8ff),
        onBubbleMine: Color(0xff241457),
        bubbleOther: Color(0xffffffff),
        onBubbleOther: Color(0xff1d1830),
        bubbleMeta: Color(0xff554e73),
        quoteSurface: Color(0xfff0ecff),
        reactionPill: Color(0xffe9e3ff),
        senderPalette: [
          Color(0xff5b3df0),
          Color(0xff0b6b52),
          Color(0xff8a5a00),
          Color(0xffb23a1f),
          Color(0xff075e8a),
        ],
        avatarPalette: [
          Color(0xffc4b3ff),
          Color(0xffa1f7d2),
          Color(0xfff9da82),
          Color(0xffffb89f),
          Color(0xff9acfed),
        ],
        bannerSurface: Color(0xffece7ff),
        onBanner: Color(0xff322659),
      ),
    };
  }

  /// Deterministic sender-name colour (stable per person).
  Color senderColor(String name) =>
      senderPalette[_hash(name) % senderPalette.length];

  Color avatarColor(String name) =>
      avatarPalette[_hash(name) % avatarPalette.length];

  static int _hash(String s) {
    var h = 0;
    for (final unit in s.codeUnits) {
      h = (h * 31 + unit) & 0x7fffffff;
    }
    return h;
  }

  @override
  AddaTokens copyWith({
    AddaAccent? accent,
    Color? bubbleMine,
    Color? onBubbleMine,
    Color? bubbleOther,
    Color? onBubbleOther,
    Color? bubbleMeta,
    Color? quoteSurface,
    Color? reactionPill,
    List<Color>? senderPalette,
    List<Color>? avatarPalette,
    Color? bannerSurface,
    Color? onBanner,
  }) => AddaTokens(
    accent: accent ?? this.accent,
    bubbleMine: bubbleMine ?? this.bubbleMine,
    onBubbleMine: onBubbleMine ?? this.onBubbleMine,
    bubbleOther: bubbleOther ?? this.bubbleOther,
    onBubbleOther: onBubbleOther ?? this.onBubbleOther,
    bubbleMeta: bubbleMeta ?? this.bubbleMeta,
    quoteSurface: quoteSurface ?? this.quoteSurface,
    reactionPill: reactionPill ?? this.reactionPill,
    senderPalette: senderPalette ?? this.senderPalette,
    avatarPalette: avatarPalette ?? this.avatarPalette,
    bannerSurface: bannerSurface ?? this.bannerSurface,
    onBanner: onBanner ?? this.onBanner,
  );

  @override
  AddaTokens lerp(AddaTokens? other, double t) {
    if (other == null) return this;
    Color c(Color a, Color b) => Color.lerp(a, b, t)!;
    return AddaTokens(
      accent: t < .5 ? accent : other.accent,
      bubbleMine: c(bubbleMine, other.bubbleMine),
      onBubbleMine: c(onBubbleMine, other.onBubbleMine),
      bubbleOther: c(bubbleOther, other.bubbleOther),
      onBubbleOther: c(onBubbleOther, other.onBubbleOther),
      bubbleMeta: c(bubbleMeta, other.bubbleMeta),
      quoteSurface: c(quoteSurface, other.quoteSurface),
      reactionPill: c(reactionPill, other.reactionPill),
      senderPalette: t < .5 ? senderPalette : other.senderPalette,
      avatarPalette: t < .5 ? avatarPalette : other.avatarPalette,
      bannerSurface: c(bannerSurface, other.bannerSurface),
      onBanner: c(onBanner, other.onBanner),
    );
  }
}

/// WCAG contrast ratio between two colours (1..21).
double addaContrastRatio(Color a, Color b) {
  double lum(Color c) {
    double f(double v) =>
        v <= .03928 ? v / 12.92 : math.pow((v + .055) / 1.055, 2.4).toDouble();
    return .2126 * f(c.r) + .7152 * f(c.g) + .0722 * f(c.b);
  }

  final la = lum(a), lb = lum(b);
  final hi = math.max(la, lb), lo = math.min(la, lb);
  return (hi + .05) / (lo + .05);
}

/// The Adda theme for a brightness + accent variant. This is the
/// one place screens get colour/type from; `orbitTheme` delegates
/// here for backwards compatibility.
ThemeData addaTheme(
  Brightness brightness, {
  AddaAccent accent = AddaAccent.mintOrbit,
}) {
  final dark = brightness == Brightness.dark;
  final lilac = accent == AddaAccent.lilacDusk;
  final tokens = AddaTokens.forBrightness(brightness, accent);
  final primary = switch ((lilac, dark)) {
    (false, true) => const Color(0xffa1f7d2),
    (false, false) => const Color(0xff0b6b52),
    (true, true) => const Color(0xffc4b3ff),
    (true, false) => const Color(0xff5b3df0),
  };
  final onPrimary = dark ? const Color(0xff0e151d) : Colors.white;
  final surface = switch ((lilac, dark)) {
    (false, true) => const Color(0xff0e151d),
    (false, false) => const Color(0xfff4f7f5),
    (true, true) => const Color(0xff100e1a),
    (true, false) => const Color(0xfff7f5ff),
  };
  final panel = dark
      ? (lilac ? const Color(0xff211d33) : const Color(0xff1d2732))
      : Colors.white;
  final scheme =
      ColorScheme.fromSeed(
        seedColor: primary,
        brightness: brightness,
        primary: primary,
        onPrimary: onPrimary,
        secondary: lilac ? const Color(0xffa1f7d2) : const Color(0xffc4b3ff),
        surface: surface,
      ).copyWith(
        onSurface: dark ? const Color(0xffedf4f1) : const Color(0xff14201b),
        onSurfaceVariant: dark
            ? const Color(0xffa9baca)
            : const Color(0xff46584e),
        primaryContainer: tokens.bubbleMine,
        onPrimaryContainer: tokens.onBubbleMine,
        surfaceContainerHigh: panel,
        surfaceContainerHighest: dark
            ? const Color(0xff2a3644)
            : const Color(0xffe7f2ec),
      );
  return ThemeData(
    // Android's system font, named explicitly so sub-theme text
    // styles (app bar, chips) inherit it everywhere. Bangla +
    // emoji fallbacks keep mixed text readable on inexpensive
    // phones without bundling a font.
    fontFamily: 'Roboto',
    fontFamilyFallback: const ['Noto Sans Bengali', 'Noto Color Emoji'],
    useMaterial3: true,
    brightness: brightness,
    colorScheme: scheme,
    extensions: [tokens],
    scaffoldBackgroundColor: surface,
    // MA49: visible keyboard/switch focus (was theme default,
    // near-invisible on panel surfaces).
    focusColor: primary.withValues(alpha: .35),
    hoverColor: primary.withValues(alpha: .12),
    appBarTheme: AppBarTheme(
      backgroundColor: surface,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      titleTextStyle: TextStyle(
        fontFamily: 'Roboto',
        fontSize: 19,
        fontWeight: FontWeight.w800,
        letterSpacing: -.3,
        color: scheme.onSurface,
      ),
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: dark ? surface : Colors.white,
      indicatorColor: primary,
      // MA40: no fixed height; bar grows with text scale.
      labelTextStyle: WidgetStateProperty.resolveWith(
        (states) => TextStyle(
          fontFamily: 'Roboto',
          fontSize: 12,
          fontWeight: states.contains(WidgetState.selected)
              ? FontWeight.w800
              : FontWeight.w600,
          color: scheme.onSurface,
        ),
      ),
      iconTheme: WidgetStateProperty.resolveWith(
        (states) => IconThemeData(
          size: AddaIcon.md,
          color: states.contains(WidgetState.selected)
              ? onPrimary
              : scheme.onSurfaceVariant,
        ),
      ),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: panel,
      hintStyle: TextStyle(color: scheme.onSurfaceVariant),
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(AddaRadius.lg),
        borderSide: BorderSide.none,
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(AddaRadius.lg),
        borderSide: BorderSide(color: primary, width: 1.5),
      ),
    ),
    bottomSheetTheme: BottomSheetThemeData(
      backgroundColor: panel,
      showDragHandle: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(24)),
      ),
    ),
    textTheme: const TextTheme(
      headlineMedium: TextStyle(
        fontWeight: FontWeight.w800,
        letterSpacing: -.5,
        height: 1.2,
      ),
      titleLarge: TextStyle(fontWeight: FontWeight.w700, height: 1.25),
      titleMedium: TextStyle(fontWeight: FontWeight.w700, height: 1.3),
      // Generous line height keeps Bangla conjuncts readable.
      bodyLarge: TextStyle(fontSize: 16, height: 1.45),
      bodyMedium: TextStyle(fontSize: 14.5, height: 1.45),
      bodySmall: TextStyle(fontSize: 12.5, height: 1.4),
      labelLarge: TextStyle(fontWeight: FontWeight.w700),
    ),
    chipTheme: ChipThemeData(
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(AddaRadius.pill),
      ),
      side: BorderSide.none,
      backgroundColor: panel,
      selectedColor: primary,
      labelStyle: TextStyle(
        fontFamily: 'Roboto',
        fontWeight: FontWeight.w600,
        color: scheme.onSurface,
      ),
      secondaryLabelStyle: TextStyle(
        fontFamily: 'Roboto',
        fontWeight: FontWeight.w700,
        color: onPrimary,
      ),
      showCheckmark: false,
      // MA49: rendered chip height reaches the 48dp target,
      // not just the padded tap area.
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
      labelPadding: const EdgeInsets.symmetric(horizontal: 2),
    ),
    cardTheme: CardThemeData(
      elevation: 0,
      color: panel,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(AddaRadius.lg),
      ),
    ),
    listTileTheme: const ListTileThemeData(
      contentPadding: EdgeInsets.symmetric(horizontal: 16, vertical: 2),
      minTileHeight: AddaSpace.touchTarget,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.all(Radius.circular(AddaRadius.md)),
      ),
    ),
    iconButtonTheme: IconButtonThemeData(
      style: IconButton.styleFrom(
        minimumSize: const Size.square(AddaSpace.touchTarget),
      ),
    ),
    // MA49: every button family keeps a >=48dp target.
    textButtonTheme: TextButtonThemeData(
      style: TextButton.styleFrom(
        minimumSize: const Size(48, AddaSpace.touchTarget),
        tapTargetSize: MaterialTapTargetSize.padded,
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        minimumSize: const Size(48, AddaSpace.touchTarget),
        tapTargetSize: MaterialTapTargetSize.padded,
      ),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        minimumSize: const Size(0, AddaSpace.touchTarget),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(AddaRadius.md),
        ),
      ),
    ),
    snackBarTheme: SnackBarThemeData(
      behavior: SnackBarBehavior.floating,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(AddaRadius.md),
      ),
    ),
    pageTransitionsTheme: const PageTransitionsTheme(
      builders: {
        TargetPlatform.android: FadeUpwardsPageTransitionsBuilder(),
        TargetPlatform.iOS: CupertinoPageTransitionsBuilder(),
      },
    ),
  );
}

/// Initials avatar with a deterministic token colour. Falls back
/// gracefully for Bangla/emoji/empty names (first grapheme).
class AddaAvatar extends StatelessWidget {
  const AddaAvatar({
    super.key,
    required this.name,
    this.size = 52,
    this.online = false,
    this.paletteOffset = 0,
  });

  final String name;
  final double size;
  final bool online;

  /// Shifts the deterministic palette pick (group avatars use it
  /// so overlapping members never share a colour by collision).
  final int paletteOffset;

  String get _initials {
    final parts = name.trim().split(RegExp(r'\s+'))
      ..removeWhere((p) => p.isEmpty);
    if (parts.isEmpty) return '?';
    String first(String s) => s.characters.first.toUpperCase();
    return parts.length == 1
        ? first(parts.first)
        : '${first(parts.first)}${first(parts.last)}';
  }

  @override
  Widget build(BuildContext context) {
    final tokens = AddaTokens.of(context);
    // MA67: container + excluded visual subtree so the initials
    // Text does not merge into (and duplicate after) the name.
    return Semantics(
      container: true,
      label: online ? '$name, ${chrome(context, 'online', 'অনলাইন')}' : name,
      image: true,
      child: ExcludeSemantics(
        child: Stack(
          clipBehavior: Clip.none,
          children: [
            CircleAvatar(
              radius: size / 2,
              backgroundColor:
                  tokens.avatarPalette[(tokens.avatarPalette.indexOf(
                            tokens.avatarColor(name),
                          ) +
                          paletteOffset) %
                      tokens.avatarPalette.length],
              child: Text(
                _initials,
                style: TextStyle(
                  color: AddaTokens.onAvatar,
                  fontWeight: FontWeight.w800,
                  fontSize: size * .36,
                ),
              ),
            ),
            if (online)
              Positioned(
                right: -1,
                bottom: -1,
                child: Container(
                  width: 14,
                  height: 14,
                  decoration: BoxDecoration(
                    color: const Color(0xff2fbf71),
                    shape: BoxShape.circle,
                    border: Border.all(
                      color: Theme.of(context).colorScheme.surface,
                      width: 2,
                    ),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// Group identity: two overlapping member avatars + member count,
/// so groups read differently from direct chats at a glance.
class AddaGroupAvatar extends StatelessWidget {
  const AddaGroupAvatar({
    super.key,
    required this.title,
    required this.memberNames,
    this.size = 52,
  });

  final String title;
  final List<String> memberNames;
  final double size;

  @override
  Widget build(BuildContext context) {
    final names = memberNames.isEmpty ? [title] : memberNames;
    // MA67: excluded visual subtree — the nested member avatars
    // must not add their own name/initials stops inside the
    // group announcement.
    return Semantics(
      container: true,
      label: chrome(
        context,
        '$title, group, ${memberNames.length} members',
        '$title, গ্রুপ, ${localizedDigits(context, memberNames.length)} জন সদস্য',
      ),
      image: true,
      child: ExcludeSemantics(
        child: SizedBox.square(
          dimension: size,
          child: Stack(
            children: [
              Positioned(
                left: 0,
                top: 0,
                child: AddaAvatar(name: names.first, size: size * .72),
              ),
              Positioned(
                right: 0,
                bottom: 0,
                child: Container(
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    border: Border.all(
                      color: Theme.of(context).colorScheme.surface,
                      width: 2,
                    ),
                  ),
                  child: AddaAvatar(
                    name: names.length > 1 ? names[1] : title,
                    size: size * .62,
                    paletteOffset: 2,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Polished empty / loading / error / offline panel: icon in a
/// token disc, title, body, optional action. Used across inbox,
/// thread, search and connected screens.
class AddaStatePanel extends StatelessWidget {
  const AddaStatePanel({
    super.key,
    required this.icon,
    required this.title,
    required this.body,
    this.actionLabel,
    this.onAction,
  });

  final IconData icon;
  final String title;
  final String body;
  final String? actionLabel;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.all(AddaSpace.xl),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            // MA74: decorative disc — title/body/action carry
            // the meaning for TalkBack.
            ExcludeSemantics(
              child: Container(
                width: 72,
                height: 72,
                decoration: BoxDecoration(
                  color: scheme.primaryContainer,
                  shape: BoxShape.circle,
                ),
                child: Icon(icon, size: 34, color: scheme.onPrimaryContainer),
              ),
            ),
            const SizedBox(height: AddaSpace.lg),
            // MA74: own header node (see OrbitEmptyState).
            Semantics(
              container: true,
              header: true,
              child: Text(
                title,
                textAlign: TextAlign.center,
                style: Theme.of(context).textTheme.titleLarge,
              ),
            ),
            const SizedBox(height: AddaSpace.sm),
            Text(
              body,
              textAlign: TextAlign.center,
              style: TextStyle(color: scheme.onSurfaceVariant, height: 1.4),
            ),
            if (actionLabel != null && onAction != null) ...[
              const SizedBox(height: AddaSpace.lg),
              // MA61: empty-state action is a real ≥48dp target
              // with button semantics, even at large text scale.
              FilledButton(
                onPressed: onAction,
                style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
                child: Text(actionLabel!),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

/// Centred date separator pill (Today / Yesterday / date).
class AddaDateSeparator extends StatelessWidget {
  const AddaDateSeparator(this.label, {super.key});
  final String label;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    // MA67: own header node — previously the separator text
    // merged into the following message bubble's announcement.
    return Semantics(
      container: true,
      header: true,
      label: label,
      child: ExcludeSemantics(
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 10),
          child: Center(
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
              decoration: BoxDecoration(
                color: scheme.surfaceContainerHighest,
                borderRadius: BorderRadius.circular(AddaRadius.pill),
              ),
              child: Text(
                label,
                style: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                  color: scheme.onSurfaceVariant,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
