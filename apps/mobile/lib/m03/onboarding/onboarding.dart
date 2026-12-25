import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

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

  static Future<bool> onboarded() async =>
      await SharedPreferencesAsync().getBool(onboardedKey) ?? false;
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

  Future<void> load() async {
    final p = SharedPreferencesAsync();
    final theme = await p.getString(OrbitPrefs.themeKey);
    themeMode = switch (theme) {
      'light' => ThemeMode.light,
      'system' => ThemeMode.system,
      _ => ThemeMode.dark,
    };
    textScale = await p.getDouble(OrbitPrefs.textScaleKey) ?? 1;
    reducedMotion = await p.getBool(OrbitPrefs.reducedMotionKey);
    language = await p.getString(OrbitPrefs.languageKey) ?? 'English';
    notifications = await p.getBool(OrbitPrefs.notificationsKey) ?? true;
    accent = AddaAccent.fromName(await p.getString(OrbitPrefs.accentKey));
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
  Widget build(BuildContext context) => Scaffold(
    body: Center(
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
            style: TextStyle(
              fontSize: 30,
              fontWeight: FontWeight.w900,
              letterSpacing: -.6,
            ),
          ),
          const SizedBox(height: 6),
          Text(
            'Your people, your Adda',
            style: TextStyle(
              color: Theme.of(context).colorScheme.onSurfaceVariant,
            ),
          ),
        ],
      ),
    ),
  );
}

class _Page {
  final OrbitScene scene;
  final String title, body;
  const _Page(this.scene, this.title, this.body);
}

const _pages = [
  _Page(
    OrbitScene.friends,
    'Your people, your Adda',
    'Private conversations with the friends who matter most — '
        'চলো, keep your circle close.',
  ),
  _Page(
    OrbitScene.moments,
    'More than messaging',
    'Plan meetups, save moments and share experiences together, '
        'from Chikli Lake sunsets to Friday adda.',
  ),
  _Page(
    OrbitScene.devices,
    'Stay connected',
    'Pick up conversations across your phone and other devices, '
        'wherever your day takes you.',
  ),
];

/// Three-screen onboarding with progress, Skip/Next/Get Started.
/// Completion persisted locally by the caller via [onFinish].
class OnboardingScreen extends StatefulWidget {
  final VoidCallback onFinish;
  final bool? reducedMotion;
  const OnboardingScreen({
    super.key,
    required this.onFinish,
    this.reducedMotion,
  });

  @override
  State<OnboardingScreen> createState() => _OnboardingScreenState();
}

class _OnboardingScreenState extends State<OnboardingScreen> {
  final _page = PageController();
  int _index = 0;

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
  Widget build(BuildContext context) => Scaffold(
    body: SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(24, 12, 24, 24),
        child: Column(
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                const OrbitLogo(size: 40),
                TextButton(
                  onPressed: widget.onFinish,
                  child: const Text('Skip'),
                ),
              ],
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
                      OrbitIllustration(_pages[i].scene, height: 240),
                      const SizedBox(height: 28),
                      Text(
                        _pages[i].title,
                        textAlign: TextAlign.center,
                        style: Theme.of(context).textTheme.headlineMedium,
                      ),
                      const SizedBox(height: 12),
                      Text(
                        _pages[i].body,
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          fontSize: 16,
                          height: 1.45,
                          color: Theme.of(context).colorScheme.onSurfaceVariant,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
            Row(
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
            const SizedBox(height: 24),
            OrbitButton(
              label: _index == _pages.length - 1 ? 'Get Started' : 'Next',
              onPressed: _next,
            ),
          ],
        ),
      ),
    ),
  );
}
