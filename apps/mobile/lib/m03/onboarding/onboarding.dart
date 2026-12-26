import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../chrome_l10n.dart';
import '../../core/l10n.dart';
import '../components/design.dart';

/// Local persistence for onboarding completion + appearance prefs.
abstract final class OrbitPrefs {
  static const onboardedKey = 'orbit.m03.onboarded';
  static const themeKey = 'orbit.m03.theme'; // system|dark|light
  static const textScaleKey = 'orbit.m03.textScale';
  static const reducedMotionKey = 'orbit.m03.reducedMotion';
  static const languageKey = 'orbit.m03.language';
  static const notificationsKey = 'orbit.m03.notifications';
  static const accentKey = 'adda.ma02.accent'; // mintOrbit|lilacDusk

  static Future<bool> onboarded() async {
    try {
      return await SharedPreferencesAsync().getBool(onboardedKey) ?? false;
    } on TypeError {
      // MA68: wrong-typed corrupt value — clear it and fall
      // back to not-onboarded instead of crashing startup or
      // resurrecting the residue on every launch.
      try {
        await SharedPreferencesAsync().remove(onboardedKey);
      } catch (_) {}
      return false;
    }
  }

  static Future<void> setOnboarded() =>
      SharedPreferencesAsync().setBool(onboardedKey, true);
}

/// Appearance preferences, persisted locally. Functional in preview.
class AppearancePrefs extends ChangeNotifier {
  ThemeMode themeMode = ThemeMode.dark;
  double textScale = 1;
  bool? reducedMotion; // null = follow system
  String language = 'English';
  bool notifications = true;

  /// Owner-configurable accent variant (MA02); branding approval
  /// is still pending, so this stays a switchable token.
  AddaAccent accent = AddaAccent.mintOrbit;

  /// MA68: each key is read and validated independently into
  /// locals, then applied atomically. Wrong-typed values
  /// (TypeError from the platform store), unknown enum names,
  /// non-finite/out-of-range text scale and oversized language
  /// strings fall back to defaults and are removed from disk
  /// so corrupt residue cannot resurrect — the previous load
  /// threw mid-way, leaving prefs partially applied, and a
  /// persisted textScale of Infinity later crashed the
  /// settings slider/label. A platform failure (not a type
  /// error) keeps the current in-memory value for that key.
  Future<void> load() async {
    final p = SharedPreferencesAsync();
    final corruptKeys = <String>[];

    Future<T?> read<T>(String key, Future<T?> Function() get) async {
      try {
        return await get();
      } on TypeError {
        corruptKeys.add(key);
        return null;
      } catch (_) {
        return null;
      }
    }

    var nextTheme = themeMode;
    final theme = await read(
      OrbitPrefs.themeKey,
      () => p.getString(OrbitPrefs.themeKey),
    );
    if (theme != null) {
      nextTheme = switch (theme) {
        'light' => ThemeMode.light,
        'system' => ThemeMode.system,
        'dark' => ThemeMode.dark,
        _ => ThemeMode.dark,
      };
      if (!{'light', 'system', 'dark'}.contains(theme)) {
        corruptKeys.add(OrbitPrefs.themeKey);
      }
    } else if (corruptKeys.contains(OrbitPrefs.themeKey)) {
      nextTheme = ThemeMode.dark;
    }

    var nextTextScale = textScale;
    final scale = await read(
      OrbitPrefs.textScaleKey,
      () => p.getDouble(OrbitPrefs.textScaleKey),
    );
    if (scale != null) {
      if (scale.isFinite && scale >= 0.85 && scale <= 1.4) {
        nextTextScale = scale;
      } else {
        nextTextScale = 1;
        corruptKeys.add(OrbitPrefs.textScaleKey);
      }
    } else if (corruptKeys.contains(OrbitPrefs.textScaleKey)) {
      nextTextScale = 1;
    }

    var nextReducedMotion = reducedMotion;
    final reduced = await read(
      OrbitPrefs.reducedMotionKey,
      () => p.getBool(OrbitPrefs.reducedMotionKey),
    );
    if (reduced != null) {
      nextReducedMotion = reduced;
    } else if (corruptKeys.contains(OrbitPrefs.reducedMotionKey)) {
      nextReducedMotion = null;
    }

    var nextLanguage = language;
    final lang = await read(
      OrbitPrefs.languageKey,
      () => p.getString(OrbitPrefs.languageKey),
    );
    if (lang != null) {
      if ({'English', 'বাংলা', 'English + বাংলা'}.contains(lang)) {
        nextLanguage = lang;
      } else {
        nextLanguage = 'English';
        corruptKeys.add(OrbitPrefs.languageKey);
      }
    } else if (corruptKeys.contains(OrbitPrefs.languageKey)) {
      nextLanguage = 'English';
    }

    var nextNotifications = notifications;
    final notif = await read(
      OrbitPrefs.notificationsKey,
      () => p.getBool(OrbitPrefs.notificationsKey),
    );
    if (notif != null) {
      nextNotifications = notif;
    } else if (corruptKeys.contains(OrbitPrefs.notificationsKey)) {
      nextNotifications = true;
    }

    var nextAccent = accent;
    final accentName = await read(
      OrbitPrefs.accentKey,
      () => p.getString(OrbitPrefs.accentKey),
    );
    if (accentName != null) {
      nextAccent = AddaAccent.fromName(accentName);
      if (!{'mintOrbit', 'lilacDusk'}.contains(accentName)) {
        corruptKeys.add(OrbitPrefs.accentKey);
      }
    } else if (corruptKeys.contains(OrbitPrefs.accentKey)) {
      nextAccent = AddaAccent.mintOrbit;
    }

    // Atomic apply: no field changes until every key has
    // been read and validated.
    themeMode = nextTheme;
    textScale = nextTextScale;
    reducedMotion = nextReducedMotion;
    language = nextLanguage;
    notifications = nextNotifications;
    accent = nextAccent;
    for (final key in corruptKeys.toSet()) {
      try {
        await p.remove(key);
      } catch (_) {}
    }
    notifyListeners();
  }

  Future<void> _save() async {
    try {
      await _saveInner();
    } catch (_) {
      // Persistence unavailable (tests/preview): keep in-memory prefs.
    }
  }

  Future<void> _saveInner() async {
    final p = SharedPreferencesAsync();
    await p.setString(OrbitPrefs.themeKey, themeMode.name);
    await p.setDouble(OrbitPrefs.textScaleKey, textScale);
    if (reducedMotion == null) {
      await p.remove(OrbitPrefs.reducedMotionKey);
    } else {
      await p.setBool(OrbitPrefs.reducedMotionKey, reducedMotion!);
    }
    await p.setString(OrbitPrefs.languageKey, language);
    await p.setBool(OrbitPrefs.notificationsKey, notifications);
    await p.setString(OrbitPrefs.accentKey, accent.name);
  }

  void update(void Function() change) {
    change();
    notifyListeners();
    _save();
  }
}

/// Animated splash: planetary orbit motion, fast, reduced-motion safe.
class SplashScreen extends StatefulWidget {
  final VoidCallback onDone;
  final bool? reducedMotion;
  const SplashScreen({super.key, required this.onDone, this.reducedMotion});

  @override
  State<SplashScreen> createState() => _SplashScreenState();
}

class _SplashScreenState extends State<SplashScreen>
    with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 1400),
  );

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (orbitReducedMotion(context, override: widget.reducedMotion)) {
        Future.delayed(const Duration(milliseconds: 350), widget.onDone);
      } else {
        _c.forward().whenComplete(widget.onDone);
      }
    });
  }

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  // MA78: Bangla tagline when Bangla chrome is active, and a
  // scrollable column so 2.5x text on 360x720 cannot overflow.
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      child: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              AnimatedBuilder(
                animation: _c,
                builder: (_, _) => OrbitLogo(size: 132, progress: _c.value),
              ),
              const SizedBox(height: 20),
              const Text(
                'Adda',
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontSize: 30,
                  fontWeight: FontWeight.w900,
                  letterSpacing: -.6,
                ),
              ),
              const SizedBox(height: 6),
              Text(
                chrome(
                  context,
                  'Your people, your Adda',
                  'আপনার মানুষ, আপনার আড্ডা',
                ),
                textAlign: TextAlign.center,
                style: TextStyle(
                  color: Theme.of(context).colorScheme.onSurfaceVariant,
                ),
              ),
            ],
          ),
        ),
      ),
    ),
  );
}

/// MA78: every onboarding page carries EN + BN copy picked at
/// build time. Page 2 previously promised meetups/moments/
/// sharing with no preview qualifier; it now states plainly
/// that nothing is shared or uploaded yet, matching pages
/// 1/3 (not end-to-end encrypted, no sync, no real accounts).
class _Page {
  final OrbitScene scene;
  final String title, body, titleBn, bodyBn;
  const _Page(this.scene, this.title, this.body, this.titleBn, this.bodyBn);

  String titleFor(bool bangla) => bangla ? titleBn : title;
  String bodyFor(bool bangla) => bangla ? bodyBn : body;
}

const _pages = [
  _Page(
    OrbitScene.friends,
    'Your people, your Adda',
    'Conversations with the friends who matter most — '
        'চলো, keep your circle close. Preview only: not '
        'end-to-end encrypted yet; use fictional data.',
    'আপনার মানুষ, আপনার আড্ডা',
    'যে বন্ধুরা সবচেয়ে গুরুত্বপূর্ণ, তাদের সঙ্গে কথা বলুন — '
        'চলো, আপনার বৃত্ত কাছেই রাখুন। শুধু প্রিভিউ: এখনো '
        'এন্ড-টু-এন্ড এনক্রিপ্টেড নয়; কাল্পনিক ডেটা ব্যবহার করুন।',
  ),
  _Page(
    OrbitScene.moments,
    'More than messaging',
    'Preview only: plan meetups and save moments on this '
        'phone for now — nothing is shared or uploaded yet. '
        'From Chikli Lake sunsets to Friday adda.',
    'শুধু মেসেজিং নয়',
    'শুধু প্রিভিউ: এখন মিটআপের পরিকল্পনা ও মুহূর্ত এই ফোনেই '
        'রাখুন — এখনো কিছু শেয়ার বা আপলোড হয়নি। চিকলি লেকের '
        'সূর্যাস্ত থেকে শুক্রবারের আড্ডা পর্যন্ত।',
  ),
  _Page(
    OrbitScene.devices,
    'Stay connected',
    'Preview build: conversations do not sync across '
        'devices yet, and real accounts are not supported.',
    'সংযুক্ত থাকুন',
    'প্রিভিউ বিল্ড: কথোপকথন এখনো ডিভাইসের মধ্যে সিঙ্ক হয় না, '
        'এবং আসল অ্যাকাউন্ট সমর্থিত নয়।',
  ),
];

/// Three-screen onboarding with progress, Skip/Next/Get Started.
/// Completion persisted locally by the caller via [onFinish].
///
/// MA78: EN/BN copy throughout, with a working language picker
/// on the first screen a Bangla reader sees (previously three
/// English pages stood before the auth language chips, which
/// themselves changed nothing). The pick applies immediately
/// here and is reported via [onLanguageChanged] so the caller
/// can persist it; without a callback it still applies for
/// this screen. Page title is a heading and the dot indicator
/// announces "Page X of 3" instead of being silent.
class OnboardingScreen extends StatefulWidget {
  final VoidCallback onFinish;
  final bool? reducedMotion;
  final ValueChanged<String>? onLanguageChanged;
  const OnboardingScreen({
    super.key,
    required this.onFinish,
    this.reducedMotion,
    this.onLanguageChanged,
  });

  @override
  State<OnboardingScreen> createState() => _OnboardingScreenState();
}

class _OnboardingScreenState extends State<OnboardingScreen> {
  final _page = PageController();
  int _index = 0;
  AppLanguage? _languageOverride;

  bool get _bangla =>
      _languageOverride?.usesBanglaChrome ??
      context.appLanguage.usesBanglaChrome;

  String _t(String en, String bn) => _bangla ? bn : en;

  void _pickLanguage(AppLanguage language) {
    setState(() => _languageOverride = language);
    widget.onLanguageChanged?.call(language.label);
  }

  @override
  void dispose() {
    _page.dispose();
    super.dispose();
  }

  void _next() {
    if (_index == _pages.length - 1) {
      widget.onFinish();
    } else {
      _page.nextPage(
        duration: orbitReducedMotion(context, override: widget.reducedMotion)
            ? Duration.zero
            : const Duration(milliseconds: 320),
        curve: Curves.easeOutCubic,
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final bangla = _bangla;
    // MA78: shrink decorative art at large text so the title
    // and body need less scrolling on 360x720.
    final artHeight = MediaQuery.textScalerOf(context).scale(1) > 1.5
        ? 140.0
        : 240.0;
    return Scaffold(
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(24, 12, 24, 24),
          child: Column(
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  const OrbitLogo(size: 40),
                  // MA78: Flexible so the BN Skip label wraps
                  // at 2.5x instead of overflowing the row.
                  Flexible(
                    child: Align(
                      alignment: Alignment.centerRight,
                      child: TextButton(
                        onPressed: widget.onFinish,
                        style: TextButton.styleFrom(
                          minimumSize: const Size(48, 48),
                        ),
                        child: Text(
                          _t('Skip', 'এড়িয়ে যান'),
                          textAlign: TextAlign.center,
                        ),
                      ),
                    ),
                  ),
                ],
              ),
              Align(
                alignment: Alignment.centerLeft,
                child: Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    for (final lang in const [
                      AppLanguage.english,
                      AppLanguage.bangla,
                    ])
                      ChoiceChip(
                        label: Text(lang.label),
                        // MA78: >=48dp tall target, not the
                        // default ~36dp chip.
                        padding: const EdgeInsets.symmetric(
                          horizontal: 12,
                          vertical: 12,
                        ),
                        selected: bangla == lang.usesBanglaChrome,
                        onSelected: (_) => _pickLanguage(lang),
                      ),
                  ],
                ),
              ),
              Expanded(
                child: PageView.builder(
                  controller: _page,
                  itemCount: _pages.length,
                  onPageChanged: (i) => setState(() => _index = i),
                  // MA40: scrollable at large text / 360x720 so
                  // title/body never clip behind fixed art.
                  itemBuilder: (_, i) => SingleChildScrollView(
                    child: Column(
                      mainAxisAlignment: MainAxisAlignment.center,
                      children: [
                        OrbitIllustration(_pages[i].scene, height: artHeight),
                        const SizedBox(height: 28),
                        Semantics(
                          header: true,
                          child: Text(
                            _pages[i].titleFor(bangla),
                            textAlign: TextAlign.center,
                            style: Theme.of(context).textTheme.headlineMedium,
                          ),
                        ),
                        const SizedBox(height: 12),
                        Text(
                          _pages[i].bodyFor(bangla),
                          textAlign: TextAlign.center,
                          style: TextStyle(
                            fontSize: 16,
                            height: 1.45,
                            color: Theme.of(
                              context,
                            ).colorScheme.onSurfaceVariant,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
              Semantics(
                container: true,
                liveRegion: true,
                label: bangla
                    ? '${bnDigits('${_pages.length}')}টির মধ্যে '
                          '${bnDigits('${_index + 1}')} নম্বর পৃষ্ঠা'
                    : 'Page ${_index + 1} of ${_pages.length}',
                child: ExcludeSemantics(
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      for (var i = 0; i < _pages.length; i++)
                        AnimatedContainer(
                          // MA40: honour reduced motion.
                          duration: MediaQuery.disableAnimationsOf(context)
                              ? Duration.zero
                              : const Duration(milliseconds: 240),
                          margin: const EdgeInsets.symmetric(horizontal: 4),
                          width: i == _index ? 26 : 8,
                          height: 8,
                          decoration: BoxDecoration(
                            color: i == _index
                                ? OrbitColors.mint
                                : OrbitColors.mutedDark.withValues(alpha: .4),
                            borderRadius: BorderRadius.circular(999),
                          ),
                        ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 24),
              OrbitButton(
                label: _index == _pages.length - 1
                    ? _t('Get Started', 'শুরু করুন')
                    : _t('Next', 'পরবর্তী'),
                onPressed: _next,
              ),
            ],
          ),
        ),
      ),
    );
  }
}
