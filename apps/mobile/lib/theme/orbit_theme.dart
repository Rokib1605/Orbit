import 'package:flutter/material.dart';

/// ORBIT midnight palette from ROADMAP.md.
abstract final class OrbitColors {
  static const midnight = Color(0xFF0E151D);
  static const surface = Color(0xFF1D2732);
  static const surfaceRaised = Color(0xFF263444);
  static const mint = Color(0xFFA1F7D2);
  static const lilac = Color(0xFFC4B3FF);
  static const gold = Color(0xFFF9DA82);
  static const ink = Color(0xFFF2F6FC);
  static const muted = Color(0xFFA8B6C8);
  static const dim = Color(0xFF7E90A8);
  static const outline = Color(0xFF35465E);
  static const danger = Color(0xFFFF9D8F);
}

/// Space Grotesk headings, DM Sans body, Bengali fallback.
/// Font files are not bundled in CP01 (binary assets are excluded from this
/// branch's delivery channel); the family names are declared so bundled
/// fonts drop in without code changes, and platform Noto fallbacks render
/// English and Bangla today.
const _headingFallback = ['DM Sans', 'Noto Sans', 'Noto Sans Bengali'];
const _bodyFallback = ['Noto Sans', 'Noto Sans Bengali'];

ThemeData orbitTheme() {
  const scheme = ColorScheme.dark(
    primary: OrbitColors.mint,
    onPrimary: Color(0xFF0A2018),
    secondary: OrbitColors.lilac,
    onSecondary: Color(0xFF241A44),
    tertiary: OrbitColors.gold,
    onTertiary: Color(0xFF3A2C08),
    surface: OrbitColors.midnight,
    onSurface: OrbitColors.ink,
    surfaceContainerLow: Color(0xFF141E29),
    surfaceContainer: OrbitColors.surface,
    surfaceContainerHigh: OrbitColors.surfaceRaised,
    onSurfaceVariant: OrbitColors.muted,
    outline: OrbitColors.outline,
    error: OrbitColors.danger,
  );
  final base = ThemeData(
    useMaterial3: true,
    colorScheme: scheme,
    scaffoldBackgroundColor: OrbitColors.midnight,
    visualDensity: VisualDensity.standard,
  );
  TextStyle heading(double size, FontWeight weight) => TextStyle(
    fontFamily: 'Space Grotesk',
    fontFamilyFallback: _headingFallback,
    fontSize: size,
    fontWeight: weight,
    color: OrbitColors.ink,
    height: 1.15,
  );
  TextStyle body(
    double size,
    FontWeight weight, [
    Color color = OrbitColors.ink,
  ]) => TextStyle(
    fontFamily: 'DM Sans',
    fontFamilyFallback: _bodyFallback,
    fontSize: size,
    fontWeight: weight,
    color: color,
    height: 1.35,
  );
  return base.copyWith(
    textTheme: TextTheme(
      displaySmall: heading(36, FontWeight.w700),
      headlineMedium: heading(28, FontWeight.w700),
      headlineSmall: heading(24, FontWeight.w700),
      titleLarge: heading(21, FontWeight.w600),
      titleMedium: body(17, FontWeight.w600),
      titleSmall: body(15, FontWeight.w600),
      bodyLarge: body(16, FontWeight.w400),
      bodyMedium: body(15, FontWeight.w400),
      bodySmall: body(13, FontWeight.w400, OrbitColors.muted),
      labelLarge: body(15, FontWeight.w600),
      labelMedium: body(13, FontWeight.w600, OrbitColors.muted),
      labelSmall: body(11, FontWeight.w600, OrbitColors.dim),
    ),
    appBarTheme: const AppBarTheme(
      backgroundColor: OrbitColors.midnight,
      foregroundColor: OrbitColors.ink,
      elevation: 0,
      scrolledUnderElevation: 0,
    ),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: const Color(0xFF121B26),
      indicatorColor: OrbitColors.mint.withValues(alpha: 0.18),
      labelTextStyle: WidgetStateProperty.resolveWith(
        (states) => body(
          12,
          FontWeight.w600,
          states.contains(WidgetState.selected)
              ? OrbitColors.mint
              : OrbitColors.muted,
        ),
      ),
      iconTheme: WidgetStateProperty.resolveWith(
        (states) => IconThemeData(
          color: states.contains(WidgetState.selected)
              ? OrbitColors.mint
              : OrbitColors.muted,
        ),
      ),
    ),
    inputDecorationTheme: InputDecorationTheme(
      filled: true,
      fillColor: OrbitColors.surface,
      hintStyle: body(16, FontWeight.w400, OrbitColors.dim),
      border: OutlineInputBorder(
        borderRadius: BorderRadius.circular(26),
        borderSide: const BorderSide(color: OrbitColors.outline),
      ),
      enabledBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(26),
        borderSide: const BorderSide(color: OrbitColors.outline),
      ),
      focusedBorder: OutlineInputBorder(
        borderRadius: BorderRadius.circular(26),
        borderSide: const BorderSide(color: OrbitColors.mint, width: 1.6),
      ),
      contentPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 14),
    ),
    chipTheme: ChipThemeData(
      backgroundColor: OrbitColors.surface,
      selectedColor: OrbitColors.mint.withValues(alpha: 0.2),
      side: const BorderSide(color: OrbitColors.outline),
      labelStyle: body(14, FontWeight.w600),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(22)),
      showCheckmark: false,
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: FilledButton.styleFrom(
        minimumSize: const Size(48, 48),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
        textStyle: body(15, FontWeight.w700),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: OutlinedButton.styleFrom(
        minimumSize: const Size(48, 48),
        foregroundColor: OrbitColors.ink,
        side: const BorderSide(color: OrbitColors.outline),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
      ),
    ),
    iconButtonTheme: IconButtonThemeData(
      style: IconButton.styleFrom(
        minimumSize: const Size(48, 48),
        foregroundColor: OrbitColors.muted,
      ),
    ),
    bottomSheetTheme: const BottomSheetThemeData(
      backgroundColor: Color(0xFF16202C),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(28)),
      ),
      showDragHandle: true,
    ),
    dividerTheme: const DividerThemeData(
      color: OrbitColors.outline,
      thickness: 1,
      space: 1,
    ),
  );
}
