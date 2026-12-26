import 'dart:convert';
import 'package:orbit_delivery/meetup.dart';
import 'package:orbit_delivery/delivery.dart' show DeliveryFailure;
import 'alpha/phone_screen.dart';
import 'alpha/friends_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'art.dart';
import 'chrome_l10n.dart';
import 'm02/cards.dart';
import 'm02/composer.dart';
import 'm02/message_bubble.dart';
import 'm03/auth/auth.dart';
import 'm03/components/design.dart';
import 'm03/components/sections.dart';
import 'm03/inbox/inbox.dart';
import 'm03/onboarding/onboarding.dart';
import 'm03/profile/profile.dart';
import 'call_screen.dart';
import 'core/diagnostics.dart';
import 'core/feature_flags.dart' show usbAlphaEnabled;
import 'core/l10n.dart';
import 'core/lifecycle.dart';
import 'core/performance.dart';
import 'core/release.dart';
import 'core/search_text.dart';
import 'core/secure_storage.dart';
import 'm04/account.dart';
import 'm04/advanced_chat.dart';
import 'm04/calls.dart';
import 'm04/attachments.dart';
import 'm04/inbox.dart';
import 'm04/inbox_projection.dart';
import 'm04/spaces.dart';
import 'm04/storage.dart' hide Json;
import 'm04/media.dart';
import 'm04/settings.dart';
import 'm04/notifications.dart';
import 'm04/message_lifecycle.dart';
import 'm04/thread_extras.dart';
import 'm04/voice.dart';
import 'network_ui.dart';
import 'store.dart';

part 'thread.dart';
part 'alpha/linked_widgets.dart';

/// MA66 (audit N5, High): `ORBIT_USB` may only select the
/// alpha phone UI in an explicit lab build. A production
/// environment, a production-approved build
/// (`ADDA_PRODUCTION_APPROVED=true`), staging, or an
/// unknown environment name fails closed to the normal UI
/// even if the define is passed — see [usbAlphaEnabled].
final bool usbLab = usbAlphaEnabled(
  usbRequested: const bool.fromEnvironment('ORBIT_USB'),
  environmentName: const String.fromEnvironment(
    'ADDA_ENV',
    defaultValue: 'lab',
  ),
  productionApproved: const String.fromEnvironment('ADDA_PRODUCTION_APPROVED'),
);

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  configureImageCacheBounds();
  installLocalErrorHandlers(LocalOnlyCrashReporter(diagnosticsLog));
  if (usbLab) {
    runApp(const OrbitApp());
    return;
  }
  // MA52 startup: the seed asset, history, meta, appearance
  // and onboarded flag are independent loads, so start them
  // concurrently instead of five sequential round trips
  // before the first frame. Awaits keep the original order
  // and failure semantics: a seed failure still propagates,
  // history/meta failure falls back to a failed-flag store,
  // appearance/onboarded failure keeps defaults + failed
  // flag. guardedLoad keeps the non-seed futures from
  // surfacing as unhandled errors if an earlier await throws.
  final prefs = SharedPreferencesAsync();
  final appearance = AppearancePrefs();
  final seedFuture = rootBundle.loadString('assets/pilot.json');
  final dataFuture = guardedLoad(prefs.getString(OrbitStore.historyKey));
  final metaFuture = guardedLoad(prefs.getString(OrbitStore.metaKey));
  final appearanceFuture = guardedLoad(appearance.load());
  final onboardedFuture = guardedLoad(OrbitPrefs.onboarded());
  final seed = await seedFuture;
  OrbitStore store;
  final (data, dataFailed) = await dataFuture;
  final (meta, metaFailed) = await metaFuture;
  if (dataFailed || metaFailed) {
    // MA68: a wrong-typed/corrupt history or meta value must
    // be cleared, and the fallback store must keep its
    // save/delete sinks — previously it had neither, so the
    // corrupt keys resurrected every launch and no change
    // this session could ever persist.
    for (final key in [OrbitStore.historyKey, OrbitStore.metaKey]) {
      try {
        await prefs.remove(key);
      } catch (_) {}
    }
    store = OrbitStore(
      seed,
      save: (key, v) => prefs.setString(key, v),
      onDelete: (key) => prefs.remove(key),
    )..failed = true;
  } else {
    store = OrbitStore(
      seed,
      saved: data,
      savedMeta: meta,
      save: (key, v) => prefs.setString(key, v),
      // MA45: purge deletes persisted preview keys.
      onDelete: (key) => prefs.remove(key),
    );
  }
  final (_, appearanceFailed) = await appearanceFuture;
  final (onboardedValue, onboardedFailed) = await onboardedFuture;
  // Keep the local preview usable if preference storage is unavailable.
  final onboarded = appearanceFailed || onboardedFailed
      ? false
      : (onboardedValue ?? false);
  if (appearanceFailed || onboardedFailed) store.failed = true;
  runApp(
    ProviderScope(
      overrides: [storeProvider.overrideWith((_) => store)],
      child: OrbitApp(
        prefs: appearance,
        showIntro: true,
        onboarded: onboarded,
        store: store,
      ),
    ),
  );
}

Widget preview(OrbitStore store) => ProviderScope(
  overrides: [storeProvider.overrideWith((_) => store)],
  child: const OrbitApp(),
);

Widget previewWithPrefs(OrbitStore store, AppearancePrefs? prefs) =>
    ProviderScope(
      overrides: [storeProvider.overrideWith((_) => store)],
      child: OrbitApp(prefs: prefs),
    );

class OrbitApp extends StatefulWidget {
  final AppearancePrefs? prefs;
  final bool showIntro;
  final bool onboarded;

  /// MA28: when provided, lifecycle transitions flush this
  /// store and shed its derived caches on memory pressure.
  final OrbitStore? store;
  const OrbitApp({
    super.key,
    this.prefs,
    this.showIntro = false,
    this.onboarded = true,
    this.store,
  });

  @override
  State<OrbitApp> createState() => _OrbitAppState();
}

class _OrbitAppState extends State<OrbitApp> with WidgetsBindingObserver {
  late final AppearancePrefs prefs = widget.prefs ?? AppearancePrefs();
  // 0 splash, 1 onboarding, 2 auth, 3 home
  late int stage = widget.showIntro && !usbLab ? 0 : 3;

  /// MA28 lifecycle: background flush + memory-pressure shed.
  /// App lock stays off by default (MA15, unreviewed); the
  /// coordinator accepts it when a reviewed gate is wired.
  late final LifecycleCoordinator lifecycle = LifecycleCoordinator(
    onFlush: () => widget.store?.flush(),
    onShedCaches: () {
      PaintingBinding.instance.imageCache.clear();
      widget.store?.shedDerivedCaches();
    },
  );

  @override
  void initState() {
    super.initState();
    prefs.addListener(_refresh);
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    lifecycle.handle(state);
  }

  @override
  void didHaveMemoryPressure() => lifecycle.handleMemoryPressure();

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    lifecycle.dispose();
    prefs.removeListener(_refresh);
    if (widget.prefs == null) prefs.dispose();
    super.dispose();
  }

  void _refresh() => setState(() {});

  Widget _home() => switch (stage) {
    0 => SplashScreen(
      reducedMotion: prefs.reducedMotion,
      onDone: () => setState(() => stage = widget.onboarded ? 2 : 1),
    ),
    1 => OnboardingScreen(
      reducedMotion: prefs.reducedMotion,
      // MA78: entry language pick persists to appearance prefs.
      onLanguageChanged: (language) =>
          prefs.update(() => prefs.language = language),
      onFinish: () {
        OrbitPrefs.setOnboarded().catchError((Object _) {});
        setState(() => stage = 2);
      },
    ),
    2 => AuthFlow(
      gateway: const MockAuthAdapter(),
      onLanguageChanged: (language) =>
          prefs.update(() => prefs.language = language),
      onAuthenticated: () => setState(() => stage = 3),
      onSkipPreview: () => setState(() => stage = 3),
    ),
    _ => usbLab ? const PhoneScreen() : Home(prefs: prefs),
  };

  @override
  Widget build(BuildContext context) => MaterialApp(
    debugShowCheckedModeBanner: false,
    title: usbLab ? 'Adda Alpha' : 'Adda',
    theme: orbitTheme(Brightness.light, accent: prefs.accent),
    darkTheme: orbitTheme(Brightness.dark, accent: prefs.accent),
    themeMode: usbLab ? ThemeMode.dark : prefs.themeMode,
    locale: AppLanguage.fromPreference(prefs.language).locale,
    supportedLocales: const [Locale('en'), Locale('bn')],
    // MA40: Material/Cupertino delegates so bn locale does
    // not break AppBar/RefreshIndicator/dialogs.
    localizationsDelegates: const [
      GlobalMaterialLocalizations.delegate,
      GlobalWidgetsLocalizations.delegate,
      GlobalCupertinoLocalizations.delegate,
    ],
    builder: (context, child) {
      final mq = MediaQuery.of(context);
      return AddaStringsScope(
        language: AppLanguage.fromPreference(prefs.language),
        child: MediaQuery(
          data: mq.copyWith(
            // MA40: cap compounded system x in-app scale so
            // large-text layouts stay usable (guard only).
            textScaler: TextScaler.linear(
              (mq.textScaler.scale(1) * (usbLab ? 1 : prefs.textScale)).clamp(
                0.85,
                2.5,
              ),
            ),
            disableAnimations: prefs.reducedMotion ?? mq.disableAnimations,
          ),
          child: child!,
        ),
      );
    },
    home: _home(),
  );
}

/// Bubble clock label. MA52: Bangla chrome gets Bengali
/// digits + পূর্বাহ্ণ/অপরাহ্ণ even when the material locale
/// has not localized the digits; English is unchanged.
String timeOf(BuildContext c, Message m) =>
    localizedClockLabel(c, TimeOfDay.fromDateTime(m.time).format(c));
Text line(String text, [TextStyle? style]) =>
    Text(text, maxLines: 1, overflow: TextOverflow.ellipsis, style: style);
void openChat(BuildContext c, OrbitStore s, String id) async {
  if (s.room(id) == null) return;
  s.selectRoom(id);
  FocusManager.instance.primaryFocus?.unfocus();
  if (s.connected) {
    await s.phone!.select(id);
    return;
  }
  s.mark(id);
  await Navigator.push(c, MaterialPageRoute<void>(builder: (_) => Thread(id)));
  s.mark(id);
}

Future<bool> confirm(
  BuildContext c,
  String title,
  String detail,
  String action,
) async =>
    await showDialog<bool>(
      context: c,
      builder: (d) => AlertDialog(
        title: Text(title),
        content: Text(detail),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(d),
            child: Text(c.tr('cancel')),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(d, true),
            child: Text(action),
          ),
        ],
      ),
    ) ??
    false;
const sections = ['Chats', 'Live', 'Moments', 'Spaces', 'Profile'];
const icons = [
  Icons.forum_outlined,
  Icons.graphic_eq,
  Icons.bookmarks_outlined,
  Icons.grid_view_rounded,
  Icons.person_outline,
];
const selectedIcons = [
  Icons.forum,
  Icons.graphic_eq,
  Icons.bookmarks,
  Icons.grid_view_rounded,
  Icons.person,
];

class Home extends ConsumerStatefulWidget {
  final VoidCallback? startChat, disconnect;
  final AppearancePrefs? prefs;
  const Home({super.key, this.startChat, this.disconnect, this.prefs});
  @override
  ConsumerState<Home> createState() => _HomeState();
}

class _HomeState extends ConsumerState<Home> {
  // MA28: restore last tab after process death.
  late int tab = ref.read(storeProvider).navTab;
  final query = TextEditingController();
  final _inboxPager = InboxPager();
  final momentQuery = TextEditingController();
  String? momentFilter;
  late final AppearancePrefs prefs = widget.prefs ?? AppearancePrefs();
  SpacesController? _spaces;

  SpacesController spacesFor(OrbitStore s) {
    final existing = _spaces;
    if (existing != null && existing.me == s.me) return existing;
    // MA45: account changed — dispose the previous account's
    // spaces controller instead of retaining its state.
    existing?.dispose();
    _spaces = null;
    final c = SpacesController(
      me: s.me,
      names: s.names,
      backend: SharedPreferencesStorageBackend(),
    )..seedDemo();
    c.restoreReminders();
    _spaces = c;
    return c;
  }

  void go(int i) {
    FocusManager.instance.primaryFocus?.unfocus();
    ref.read(storeProvider).setNavTab(i);
    setState(() => tab = i);
  }

  void restart() {
    query.clear();
    go(0);
  }

  @override
  void dispose() {
    query.dispose();
    momentQuery.dispose();
    _spaces?.dispose();
    _spaces = null;
    if (widget.prefs == null) prefs.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = ref.watch(storeProvider);
    return PopScope(
      canPop: tab == 0,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) go(0);
      },
      child: Scaffold(
        appBar: AppBar(
          titleSpacing: 12,
          title: Row(
            children: [
              portrait('brand', 37),
              const SizedBox(width: 6),
              const Expanded(
                child: Text(
                  'Adda',
                  style: TextStyle(
                    letterSpacing: -.4,
                    fontSize: 19,
                    fontWeight: FontWeight.w900,
                  ),
                ),
              ),
            ],
          ),
          actions: [
            if (s.connected)
              IconButton(
                tooltip: context.tr('syncNow'),
                onPressed: s.phone!.refresh,
                icon: const Icon(Icons.sync),
              ),
            // MA67: announce destination, not just the name.
            Semantics(
              container: true,
              button: true,
              label:
                  '${chrome(context, 'Profile', 'প্রোফাইল')}: ${s.names[s.me] ?? s.me}',
              onTap: () => go(4),
              child: ExcludeSemantics(
                child: TextButton.icon(
                  onPressed: () => go(4),
                  style: TextButton.styleFrom(
                    minimumSize: const Size(48, 48),
                    padding: const EdgeInsets.symmetric(horizontal: 8),
                  ),
                  icon: portrait(s.avatar(s.me), 30),
                  // MA49: cap name width so 2.5x text cannot push
                  // AppBar actions off a 360dp screen.
                  label: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 110),
                    child: Text(
                      s.names[s.me] ?? s.me,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                ),
              ),
            ),
            const SizedBox(width: 6),
          ],
        ),
        body: SafeArea(
          top: false,
          child: Column(
            children: [
              Container(
                width: double.infinity,
                color: s.failed ? coral : AddaTokens.of(context).bannerSurface,
                padding: const EdgeInsets.symmetric(
                  horizontal: 18,
                  vertical: 6,
                ),
                child: Text(
                  s.failed
                      ? context.tr('storageError')
                      : s.connected
                      // MA103: known status mapped at display
                      // time; unknown internal status generic,
                      // never echoed raw in the banner.
                      ? 'USB · ${phoneLinkStatusLabel(s.phone!.status, bangla: context.appLanguage.usesBanglaChrome)} · ${context.tr('fictionalData')}'
                      : context.tr('localPreview'),
                  style: TextStyle(
                    fontSize: 12,
                    fontWeight: FontWeight.w600,
                    color: s.failed ? night : AddaTokens.of(context).onBanner,
                  ),
                ),
              ),
              Expanded(
                child: IndexedStack(
                  index: tab,
                  children: [
                    for (var i = 0; i < sections.length; i++)
                      if (i == 0)
                        _inboxScroll(s)
                      else
                        ListView(
                          key: PageStorageKey('tab-$i'),
                          keyboardDismissBehavior:
                              ScrollViewKeyboardDismissBehavior.onDrag,
                          padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
                          children: [
                            _tabHeader(s, i),
                            const SizedBox(height: 12),
                            ...tabContent(s, i),
                          ],
                        ),
                  ],
                ),
              ),
            ],
          ),
        ),
        // MA27: unread badge computed once per build (was 3x).
        // MA52: store.totalUnread is the cached projection
        // (same visible/unmuted/unarchived semantics as the
        // m04 totalUnread scan it replaces here).
        bottomNavigationBar: Builder(
          builder: (context) {
            final unreadBadge = s.totalUnread;
            return NavigationBar(
              selectedIndex: tab,
              onDestinationSelected: go,
              destinations: [
                for (int i = 0; i < sections.length; i++)
                  NavigationDestination(
                    icon: i == 0 && unreadBadge > 0
                        ? Badge(
                            label: Text(localizedDigits(context, unreadBadge)),
                            child: Icon(icons[i]),
                          )
                        : Icon(icons[i]),
                    selectedIcon: i == 0 && unreadBadge > 0
                        ? Badge(
                            label: Text(localizedDigits(context, unreadBadge)),
                            child: Icon(selectedIcons[i]),
                          )
                        : Icon(selectedIcons[i]),
                    label: AddaStrings.navLabels(context.appLanguage)[i],
                  ),
              ],
            );
          },
        ),
      ),
    );
  }

  Widget _tabHeader(OrbitStore s, int i) => Row(
    children: [
      Expanded(
        // MA67: tab title is a heading for TalkBack navigation.
        child: Semantics(
          header: true,
          child: Text(
            AddaStrings.navLabels(context.appLanguage)[i],
            style: const TextStyle(
              fontSize: 29,
              fontWeight: FontWeight.w700,
              letterSpacing: -.9,
            ),
          ),
        ),
      ),
      if (i == 0)
        IconButton.filled(
          tooltip: s.connected ? context.tr('newChat') : context.tr('newGroup'),
          onPressed: s.connected
              ? widget.startChat
              : () => newGroup(context, s),
          icon: const Icon(Icons.group_add_outlined),
        ),
    ],
  );

  /// MA17: Chats tab is a builder sliver list (off-screen rows are
  /// not built, even with 500 conversations), pull-to-refresh uses
  /// the same verified-retry honesty as the banner, and scrolling
  /// near the end grows the pagination window.
  Widget _inboxScroll(OrbitStore s) {
    return RefreshIndicator(
      onRefresh: () => _refreshInbox(s),
      child: NotificationListener<ScrollNotification>(
        onNotification: (n) {
          if (n.metrics.extentAfter < 400 && _inboxPager.grow(s.inbox.length)) {
            setState(() {});
          }
          return false;
        },
        child: CustomScrollView(
          key: const PageStorageKey('tab-0'),
          keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
          physics: const AlwaysScrollableScrollPhysics(),
          slivers: [
            SliverPadding(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
              sliver: SliverToBoxAdapter(
                child: Column(
                  children: [_tabHeader(s, 0), const SizedBox(height: 12)],
                ),
              ),
            ),
            ...inboxSlivers(s),
            const SliverPadding(padding: EdgeInsets.only(bottom: 24)),
          ],
        ),
      ),
    );
  }

  /// MA01b verified retry shared by banner + pull-to-refresh: a
  /// refresh that completes without throwing is NOT proof of
  /// liveness. Connected retry clears offline only when the
  /// post-refresh status is actually Live; preview retry is a
  /// labelled local reload only.
  Future<void> _refreshInbox(OrbitStore s) async {
    if (!s.connected) {
      await s.inboxState.retry();
      return;
    }
    await s.inboxState.retryVerified(() async {
      await s.phone!.refresh();
      if (s.phone!.closed) return RetryOutcome.revoked;
      return s.phone!.status == 'Live'
          ? RetryOutcome.verifiedLive
          : RetryOutcome.stillOffline;
    });
  }

  List<Widget> tabContent(OrbitStore s, int i) => switch (i) {
    0 => const [], // Chats tab: see _inboxScroll/inboxSlivers
    1 =>
      s.connected
          ? [
              OrbitEmptyState(
                scene: OrbitScene.live,
                title: chrome(context, 'No live rooms', 'কোনো লাইভ রুম নেই'),
                hint: chrome(
                  context,
                  'Voice and video are unavailable in the USB rehearsal.',
                  'USB রিহার্সালে ভয়েস ও ভিডিও পাওয়া যাচ্ছে না।',
                ),
              ),
            ]
          : [
              const LivePreview(),
              const SizedBox(height: 16),
              Card(
                child: ListTile(
                  leading: const Icon(Icons.call_outlined),
                  title: Text(
                    chrome(
                      context,
                      'Incoming call (synthetic demo)',
                      'ইনকামিং কল (সিন্থেটিক ডেমো)',
                    ),
                  ),
                  subtitle: Text(
                    chrome(
                      context,
                      'Signalling only — the client cannot list real incoming calls yet.',
                      'শুধু সিগন্যালিং — ক্লায়েন্ট এখনো আসল ইনকামিং কল দেখাতে পারে না।',
                    ),
                  ),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => Navigator.push(
                    context,
                    MaterialPageRoute<void>(
                      builder: (_) => IncomingCallScreen(
                        controller: s.networkUi,
                        callerName: 'Nila',
                        video: true,
                        synthetic: true,
                        avatar: portrait('nila', 104),
                      ),
                    ),
                  ),
                ),
              ),
              const SizedBox(height: 12),
              Card(
                child: ListTile(
                  leading: const Icon(Icons.video_call_outlined),
                  title: Text(
                    chrome(
                      context,
                      'Incoming video call (MA09 demo)',
                      'ইনকামিং ভিডিও কল (MA09 ডেমো)',
                    ),
                  ),
                  subtitle: Text(
                    chrome(
                      context,
                      'Answer audio or video — camera off by default, explicit consent required. Signalling only.',
                      'অডিও বা ভিডিওতে উত্তর দিন — ক্যামেরা ডিফল্টভাবে বন্ধ, স্পষ্ট সম্মতি লাগবে। শুধু সিগন্যালিং।',
                    ),
                  ),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () async {
                    final navigator = Navigator.of(context);
                    final controller = await syntheticIncomingCall();
                    await navigator.push(
                      MaterialPageRoute<void>(
                        builder: (_) =>
                            IncomingCallExperience(controller: controller),
                      ),
                    );
                  },
                ),
              ),
              const SizedBox(height: 12),
              Card(
                child: ListTile(
                  leading: const Icon(Icons.groups_outlined),
                  title: Text(
                    chrome(
                      context,
                      'Group call (MA09 demo)',
                      'গ্রুপ কল (MA09 ডেমো)',
                    ),
                  ),
                  subtitle: Text(
                    chrome(
                      context,
                      'Participant grid, mute/speaker/hold controls. Synthetic — no media is flowing.',
                      'অংশগ্রহণকারীদের গ্রিড, মিউট/স্পিকার/হোল্ড নিয়ন্ত্রণ। সিন্থেটিক — কোনো মিডিয়া যাচ্ছে না।',
                    ),
                  ),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () async {
                    final navigator = Navigator.of(context);
                    final controller = await syntheticGroupCall();
                    await navigator.push(
                      MaterialPageRoute<void>(
                        builder: (_) =>
                            InCallExperience(controller: controller),
                      ),
                    );
                  },
                ),
              ),
            ],
    2 => moments(s),
    3 =>
      s.connected
          ? [
              ...linkedSpaces(context, s),
              const SizedBox(height: 16),
              SpacesHome(
                controller: spacesFor(s),
                onOpenChat: (room) => openChat(context, s, room),
              ),
            ]
          : [
              InboxSectionHeader(
                chrome(context, 'Upcoming plans', 'আসন্ন পরিকল্পনা'),
              ),
              MeetupCard(
                title: 'Chikli Lake',
                timeLabel: chrome(
                  context,
                  'Today · 5:00 PM (Dhaka)',
                  'আজ · বিকেল ৫:০০ (ঢাকা)',
                ),
                attendees: [
                  for (final u in s.going)
                    Attendee(
                      avatar: portrait(u, 28),
                      name: s.names[u] ?? u,
                      isMe: u == s.me,
                    ),
                ],
                joined: s.going.contains(s.me),
                onToggleRsvp: s.rsvp,
              ),
              const SizedBox(height: 12),
              lake(),
              ListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('Friday Adda'),
                subtitle: Text(
                  s.going.isEmpty
                      ? chrome(
                          context,
                          'No one going yet',
                          'এখনো কেউ যাচ্ছে না',
                        )
                      : s.going.map((u) => s.names[u]).join('  ·  '),
                ),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => openChat(context, s, 'friday'),
              ),
              Text(
                chrome(
                  context,
                  'Sample plan only. Reminders below are best-effort.',
                  'শুধু নমুনা পরিকল্পনা। নিচের রিমাইন্ডার সর্বোচ্চ চেষ্টা মাত্র।',
                ),
                style: small,
              ),
              const SizedBox(height: 16),
              SpacesHome(
                controller: spacesFor(s),
                onOpenChat: (room) => openChat(context, s, room),
              ),
            ],
    _ =>
      s.connected
          ? linkedProfile(context, s, widget.disconnect, widget.startChat)
          : profileTab(s),
  };

  List<Widget> moments(OrbitStore s) {
    // MA70: normalized, trimmed matching; blank/zero-width-only
    // query is no filter (bookmarks already exclude hidden and
    // blocked-sender messages).
    final q = normalizeForSearch(momentQuery.text);
    final all = s.bookmarks
        .where(
          (m) =>
              (momentFilter == null || m.room == momentFilter) &&
              (q.isEmpty || searchContains(m.text, q)),
        )
        .toList();
    final rooms = {for (final m in s.bookmarks) m.room};
    return [
      ListTile(
        contentPadding: EdgeInsets.zero,
        leading: const Icon(Icons.bookmarks_outlined),
        title: Text(chrome(context, 'Saved & Moments', 'সংরক্ষিত ও মুহূর্ত')),
        subtitle: Text(
          chrome(
            context,
            'Search, filter by person, chat or date, jump to original',
            'খুঁজুন, ব্যক্তি/চ্যাট/তারিখে ফিল্টার করুন, মূল বার্তায় যান',
          ),
        ),
        trailing: const Icon(Icons.chevron_right),
        onTap: () {
          final controller = SavedMomentsController();
          for (final m in s.bookmarks) {
            controller.save(
              SavedItem(
                id: m.id,
                room: m.room,
                roomTitle: s.title(s.room(m.room)!),
                sender: m.from,
                senderName: s.names[m.from] ?? m.from,
                text: m.text,
                time: m.time,
                hearted: s.hearts(m.id).isNotEmpty,
              ),
            );
          }
          Navigator.push(
            context,
            MaterialPageRoute<void>(
              builder: (_) => SavedMomentsScreen(
                controller: controller,
                onJumpToOriginal: (item) => openChat(context, s, item.room),
              ),
            ),
          );
        },
      ),
      const SizedBox(height: 8),
      TextField(
        controller: momentQuery,
        onChanged: (_) => setState(() {}),
        decoration: InputDecoration(
          hintText: chrome(
            context,
            'Search saved messages',
            'সংরক্ষিত বার্তা খুঁজুন',
          ),
          prefixIcon: const Icon(Icons.search),
        ),
      ),
      const SizedBox(height: 10),
      SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: [
            ChoiceChip(
              label: Text(chrome(context, 'All chats', 'সব চ্যাট')),
              selected: momentFilter == null,
              onSelected: (_) => setState(() => momentFilter = null),
            ),
            for (final id in rooms)
              Padding(
                padding: const EdgeInsets.only(left: 7),
                child: ChoiceChip(
                  label: Text(s.title(s.room(id)!)),
                  selected: momentFilter == id,
                  onSelected: (_) => setState(() => momentFilter = id),
                ),
              ),
          ],
        ),
      ),
      const SizedBox(height: 14),
      if (all.isEmpty)
        // MA74: a filtered/search empty is "No results", not
        // "Save a moment" (the old title stayed moments while
        // hint/action switched to search). A room-filter-only
        // empty clears filters, so it says so.
        Builder(
          builder: (context) {
            final bangla = context.appLanguage.usesBanglaChrome;
            final filtered = q.isNotEmpty || momentFilter != null;
            final copy = emptyStateCopy(
              filtered ? EmptyKind.search : EmptyKind.moments,
              bangla: bangla,
            );
            return OrbitEmptyState(
              scene: OrbitScene.moments,
              title: copy.title,
              hint: copy.hint,
              actionLabel: filtered && q.isEmpty
                  ? emptyStateCopy(EmptyKind.saved, bangla: bangla).action
                  : copy.action,
              onAction: () {
                if (filtered) {
                  momentQuery.clear();
                  setState(() => momentFilter = null);
                } else {
                  go(0);
                }
              },
            );
          },
        ),
      for (final m in all)
        MomentCard(
          text: m.text,
          conversation: s.title(s.room(m.room)!),
          sender: s.names[m.from] ?? m.from,
          avatar: portrait(s.avatar(m.from), 42),
          onOpen: () => openChat(context, s, m.room),
          onRemove: () => s.bookmark(m.id),
        ),
    ];
  }

  List<Widget> profileTab(OrbitStore s) => [
    ProfileHeader(
      avatar: portrait(s.avatar(s.me), 72),
      displayName: s.names[s.me] ?? s.me,
      username: s.me,
      bio: chrome(context, 'Local preview profile', 'লোকাল প্রিভিউ প্রোফাইল'),
      onEdit: () => ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            chrome(
              context,
              'Edit profile is a preview in this build.',
              'এই বিল্ডে প্রোফাইল সম্পাদনা একটি প্রিভিউ।',
            ),
          ),
        ),
      ),
    ),
    const SizedBox(height: 14),
    SettingsTile(
      icon: Icons.qr_code_2,
      title: chrome(context, 'Friend code', 'বন্ধু কোড'),
      subtitle: '@${s.me}',
      onTap: () => showModalBottomSheet<void>(
        context: context,
        builder: (_) => Padding(
          padding: const EdgeInsets.all(20),
          child: FriendCodeCard(username: s.me),
        ),
      ),
    ),
    SettingsTile(
      icon: Icons.devices_outlined,
      title: chrome(context, 'Account & devices', 'অ্যাকাউন্ট ও ডিভাইস'),
      subtitle: chrome(
        context,
        'Preview sign-in — not verified identity · sessions, signed device approval',
        'প্রিভিউ সাইন-ইন — যাচাই করা পরিচয় নয় · সেশন, স্বাক্ষরিত ডিভাইস অনুমোদন',
      ),
      onTap: () => Navigator.push(
        context,
        MaterialPageRoute<void>(
          builder: (_) => Scaffold(
            appBar: AppBar(
              title: Text(
                chrome(context, 'Account & devices', 'অ্যাকাউন্ট ও ডিভাইস'),
              ),
            ),
            body: const AccountScreen(),
          ),
        ),
      ),
    ),
    SettingsTile(
      icon: Icons.storage_outlined,
      title: chrome(context, 'Storage & offline', 'স্টোরেজ ও অফলাইন'),
      subtitle: chrome(
        context,
        'Offline data on this device · synthetic only, not encrypted yet',
        'এই ডিভাইসে অফলাইন ডেটা · শুধু সিন্থেটিক, এখনো এনক্রিপ্ট করা নয়',
      ),
      onTap: () => Navigator.push(
        context,
        MaterialPageRoute<void>(
          builder: (_) => Scaffold(
            appBar: AppBar(
              title: Text(
                chrome(context, 'Storage & offline', 'স্টোরেজ ও অফলাইন'),
              ),
            ),
            body: Column(
              children: [
                Expanded(
                  child: StorageSettingsScreen(
                    store: AccountLocalStore(
                      SecretGuardBackend(SharedPreferencesStorageBackend()),
                    ),
                    accountId: 'preview-${s.me}',
                  ),
                ),
                MediaStoragePanel(queue: previewAttachmentQueue),
              ],
            ),
          ),
        ),
      ),
    ),
    SettingsTile(
      icon: Icons.lock_outline,
      title: chrome(context, 'Privacy & chat', 'গোপনীয়তা ও চ্যাট'),
      subtitle: chrome(
        context,
        'Online status hidden by default · typing, last seen, '
            'read receipts, gestures',
        'অনলাইন অবস্থা ডিফল্টভাবে লুকানো · লেখা, শেষ দেখা, '
            'পড়ার রসিদ, ইশারা',
      ),
      onTap: () => Navigator.push(
        context,
        MaterialPageRoute<void>(builder: (_) => const AdvancedPrivacyScreen()),
      ),
    ),
    SwitchListTile(
      contentPadding: EdgeInsets.zero,
      secondary: const Icon(Icons.visibility_outlined),
      title: Text(chrome(context, 'Message previews', 'বার্তার প্রিভিউ')),
      subtitle: Text(
        s.showPreviews
            ? chrome(
                context,
                'Last message and draft text shown in the chat list',
                'চ্যাট তালিকায় শেষ বার্তা ও খসড়া দেখানো হয়',
              )
            : chrome(
                context,
                'Previews hidden in the chat list and search',
                'চ্যাট তালিকা ও খোঁজায় প্রিভিউ লুকানো',
              ),
      ),
      value: s.showPreviews,
      onChanged: s.setShowPreviews,
    ),
    SettingsTile(
      icon: Icons.notifications_outlined,
      title: context.tr('notifications'),
      subtitle: chrome(
        context,
        'Content-free by default · synthetic push, '
            'no delivery yet',
        'ডিফল্টভাবে বিষয়বস্তু ছাড়া · কৃত্রিম পুশ, '
            'এখনো ডেলিভারি নেই',
      ),
      onTap: () => Navigator.push(
        context,
        MaterialPageRoute<void>(
          builder: (_) => Scaffold(
            appBar: AppBar(title: Text(context.tr('notifications'))),
            body: NotificationSettingsScreen(
              prefs: sharedNotificationPrefs,
              onQuietHours: () => Navigator.push(
                context,
                MaterialPageRoute<void>(
                  builder: (_) => QuietHoursScreen(controller: spacesFor(s)),
                ),
              ),
            ),
          ),
        ),
      ),
    ),
    SettingsTile(
      icon: Icons.settings_outlined,
      title: context.tr('settings'),
      subtitle: chrome(
        context,
        'Appearance, language, notifications',
        'রূপ, ভাষা, বিজ্ঞপ্তি',
      ),
      onTap: () => Navigator.push(
        context,
        MaterialPageRoute<void>(
          builder: (_) => Scaffold(
            appBar: AppBar(title: Text(context.tr('settings'))),
            body: SettingsScreen(
              prefs: prefs,
              onPrivacy: () => Navigator.push(
                context,
                MaterialPageRoute<void>(
                  builder: (_) => const AdvancedPrivacyScreen(),
                ),
              ),
              onBlocked: () => Navigator.push(
                context,
                MaterialPageRoute<void>(
                  builder: (_) => BlockedUsersScreen(
                    blockedNames: () => {
                      for (final id in s.names.keys)
                        if (s.blocked(id)) id: s.names[id]!,
                    },
                    onUnblock: s.block,
                  ),
                ),
              ),
              onDataControls: () => Navigator.push(
                context,
                MaterialPageRoute<void>(
                  builder: (_) => DataControlsScreen(
                    localSummary: () => {
                      'Conversations': s.inbox.length,
                      'Saved moments': s.bookmarks.length,
                      'Blocked accounts': s.names.keys.where(s.blocked).length,
                    },
                  ),
                ),
              ),
              onHelpAbout: () => Navigator.push(
                context,
                MaterialPageRoute<void>(
                  builder: (_) => HelpAboutScreen(
                    onDiagnostics: () => Navigator.push(
                      context,
                      MaterialPageRoute<void>(
                        builder: (_) => DiagnosticsScreen(
                          snapshotBuilder: () => DiagnosticsSnapshot(
                            appVersion: addaAppVersion,
                            generatedAt: DateTime.now(),
                            connectionState: 'preview',
                            environment: 'lab',
                            counts: {
                              'conversations': s.inbox.length,
                              'unread': s.totalUnread,
                              'blockedAccounts': s.names.keys
                                  .where(s.blocked)
                                  .length,
                            },
                            events: diagnosticsLog.events,
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
              onAccountDevices: () => Navigator.push(
                context,
                MaterialPageRoute<void>(
                  builder: (_) => Scaffold(
                    appBar: AppBar(
                      title: Text(
                        chrome(
                          context,
                          'Account & devices',
                          'অ্যাকাউন্ট ও ডিভাইস',
                        ),
                      ),
                    ),
                    body: const AccountScreen(),
                  ),
                ),
              ),
              onLogout: () async {
                // MA45 purge-by-default: logout purges local
                // data. Preview then reloads fictional samples
                // (labelled reset); connected data is never
                // kept or replaced with samples.
                final wasConnected = s.connected;
                Navigator.pop(context);
                _spaces?.dispose();
                _spaces = null;
                await s.purge();
                // MA45: also purge every durable account
                // namespace (connected/attachments/vault/MLS/
                // reminders), not just preview history/meta.
                await AccountLocalStore(
                  SharedPreferencesStorageBackend(),
                ).purgeAllNamespaces();
                if (!wasConnected) s.reset();
                if (!mounted) return;
                ScaffoldMessenger.of(context).showSnackBar(
                  SnackBar(
                    content: Text(
                      wasConnected
                          ? chrome(
                              context,
                              'Signed out on this device. '
                                  'Local data purged.',
                              'এই ডিভাইস থেকে সাইন আউট হয়েছে। '
                                  'লোকাল ডেটা মুছে ফেলা হয়েছে।',
                            )
                          : chrome(
                              context,
                              'Logged out of preview. Local data '
                                  'purged; preview sample data was reset.',
                              'প্রিভিউ থেকে লগ আউট হয়েছে। লোকাল ডেটা '
                                  'মোছা হয়েছে; নমুনা ডেটা রিসেট হয়েছে।',
                            ),
                    ),
                  ),
                );
                go(0);
              },
            ),
          ),
        ),
      ),
    ),
    const Divider(height: 30),
    ...profile(s),
  ];

  /// MA17 inbox slivers: search/filter/banner header, then
  /// builder lists over the paginated projection window.
  List<Widget> inboxSlivers(OrbitStore s) {
    // MA70: a blank or zero-width-only query is not a search.
    final searching = normalizeForSearch(s.search).isNotEmpty;
    final connectedOffline =
        s.connected &&
        !s.phone!.closed &&
        s.phone!.status != 'Live' &&
        !s.inboxState.isLoading;
    final state = s.connected && s.phone!.closed
        ? InboxLoadState.revoked
        : connectedOffline
        ? InboxLoadState.offline
        : s.inboxState.state;
    final list = searching
        ? s.inbox
              .where(
                (r) => searchContains(s.title(r), normalizeForSearch(s.search)),
              )
              .toList()
        : s.inbox;
    // MA70: the active chip filter applies to message hits too
    // (Groups/Direct/Unread/Archived), instead of leaking hits
    // from rooms the filter excluded. 'All' keeps the documented
    // behaviour: archived hits included and labelled. Muted is
    // a notification setting, not a search exclusion.
    final hits = searching
        ? searchLocalMessages(
            s,
            s.search,
            roomFilter: (r) => switch (s.filter) {
              'Groups' => r.group,
              'Direct' => !r.group,
              'Unread' => s.unread(r.id) > 0,
              'Archived' => s.archived(r.id),
              _ => true,
            },
          )
        : const <MessageSearchHit>[];
    final entries = buildInboxEntries(
      s,
      list,
      bangla: context.appLanguage.usesBanglaChrome,
    );
    _inboxPager.syncKey('${s.me}|${s.filter}|${s.search}');
    final window = _inboxPager.window(entries);
    final pinned = window.where((e) => e.pinned).toList();
    final rest = searching ? window : window.where((e) => !e.pinned).toList();
    const pad = EdgeInsets.symmetric(horizontal: 16);
    Widget box(Widget child) => SliverPadding(
      padding: pad,
      sliver: SliverToBoxAdapter(child: child),
    );
    Widget rows(List<InboxEntry> items) => SliverPadding(
      padding: pad,
      sliver: SliverList.builder(
        itemCount: items.length,
        itemBuilder: (_, i) => roomRow(s, items[i]),
      ),
    );
    return [
      box(
        Column(
          children: [
            TextField(
              controller: query,
              onChanged: s.setSearch,
              decoration: InputDecoration(
                hintText: context.tr('searchChats'),
                prefixIcon: const Icon(Icons.search),
                suffixIcon: s.search.isEmpty
                    ? null
                    : IconButton(
                        tooltip: chrome(context, 'Clear search', 'খোঁজা মুছুন'),
                        onPressed: () {
                          query.clear();
                          s.setSearch('');
                        },
                        icon: const Icon(Icons.close),
                      ),
              ),
            ),
            const SizedBox(height: 8),
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  // Filter keys stay English internally; only
                  // the visible chip label is localized (MA49).
                  for (final name in [
                    'All',
                    'Groups',
                    'Direct',
                    'Unread',
                    'Archived',
                  ])
                    Padding(
                      padding: const EdgeInsets.only(right: 7),
                      child: ChoiceChip(
                        showCheckmark: false,
                        selected: s.filter == name,
                        label: Text(switch (name) {
                          'All' => chrome(context, 'All', 'সব'),
                          'Groups' => chrome(context, 'Groups', 'গ্রুপ'),
                          'Direct' => chrome(context, 'Direct', 'সরাসরি'),
                          'Unread' => chrome(context, 'Unread', 'অপঠিত'),
                          _ => context.tr('archived'),
                        }),
                        onSelected: (_) => s.setFilter(name),
                      ),
                    ),
                ],
              ),
            ),
            const SizedBox(height: 4),
            if (state == InboxLoadState.offline ||
                state == InboxLoadState.error ||
                state == InboxLoadState.revoked)
              InboxStateBanner(
                state: state,
                connected: s.connected,
                onRetry: state == InboxLoadState.revoked
                    ? null
                    : () => _refreshInbox(s),
              ),
          ],
        ),
      ),
      if (state == InboxLoadState.loading)
        box(const InboxLoadingList())
      else ...[
        if (s.connected &&
            s.search.isEmpty &&
            s.filter == 'All' &&
            s.plans.isNotEmpty)
          box(linkedPlan(context, s, s.plans.values.first)),
        if (!s.connected && s.search.isEmpty && s.filter == 'All')
          box(
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 10),
              // MA67: the card tap opens the Friday Adda chat;
              // announce it as a button (Join stays its own
              // nested button stop after it).
              child: Semantics(
                container: true,
                button: true,
                // MA81: this is the local-preview sample
                // plan — the card itself must say so, not
                // only the top banner.
                label: chrome(
                  context,
                  'Chikli Lake plan, open Friday Adda chat '
                      '(sample plan on this phone)',
                  'চিকলি লেক পরিকল্পনা, ফ্রাইডে আড্ডা চ্যাট খুলুন '
                      '(এই ফোনে নমুনা পরিকল্পনা)',
                ),
                onTap: () => openChat(context, s, 'friday'),
                child: InkWell(
                  onTap: () => openChat(context, s, 'friday'),
                  child: plan(s, context),
                ),
              ),
            ),
          ),
        if (list.isEmpty && hits.isEmpty)
          box(
            OrbitEmptyState(
              scene: OrbitScene.empty,
              title: searching
                  ? chrome(context, 'No results', 'কোনো ফলাফল নেই')
                  : chrome(context, 'No chats here', 'এখানে কোনো চ্যাট নেই'),
              hint: searching
                  ? chrome(
                      context,
                      // MA81: search covers chats/messages on
                      // this phone only — say so instead of
                      // implying nothing exists anywhere.
                      'Nothing on this phone matches '
                          '\u201c${s.search}\u201d. '
                          'Try another search.',
                      'এই ফোনে \u201c${s.search}\u201d-এর সঙ্গে '
                          'কিছু মেলেনি। অন্য কিছু খুঁজুন।',
                    )
                  : s.filter == 'Archived'
                  ? chrome(
                      context,
                      'Archived chats will live here. Long-press a chat '
                          'to archive it.',
                      'আর্কাইভ করা চ্যাট এখানে থাকবে। আর্কাইভ করতে '
                          'চ্যাটটি চেপে ধরুন।',
                    )
                  : s.filter == 'Unread'
                  ? chrome(
                      context,
                      'You are all caught up.',
                      'সব পড়া হয়ে গেছে।',
                    )
                  : chrome(
                      context,
                      'Start a chat or try another filter.',
                      'একটি চ্যাট শুরু করুন বা অন্য ফিল্টার দেখুন।',
                    ),
              // MA61: real ≥48dp action (OrbitEmptyState enforces
              // the target + button semantics).
              actionLabel: searching
                  ? emptyStateCopy(
                      EmptyKind.search,
                      bangla: context.appLanguage.usesBanglaChrome,
                    ).action
                  : s.filter != 'All'
                  ? emptyStateCopy(
                      EmptyKind.inbox,
                      bangla: context.appLanguage.usesBanglaChrome,
                    ).action
                  : s.connected
                  ? context.tr('newChat')
                  : context.tr('newGroup'),
              onAction: searching
                  ? () {
                      query.clear();
                      s.setSearch('');
                    }
                  : s.filter != 'All'
                  ? () => s.setFilter('All')
                  : s.connected
                  ? widget.startChat
                  : () => newGroup(context, s),
            ),
          ),
        if (searching && list.isNotEmpty)
          box(InboxSectionHeader(chrome(context, 'Conversations', 'কথোপকথন'))),
        if (!searching && pinned.isNotEmpty) ...[
          box(InboxSectionHeader(context.tr('pinned'))),
          rows(pinned),
          box(InboxSectionHeader(chrome(context, 'All chats', 'সব চ্যাট'))),
        ],
        rows(rest),
        if (_inboxPager.hasMore(entries.length))
          box(
            TextButton.icon(
              onPressed: () => setState(() => _inboxPager.grow(entries.length)),
              icon: const Icon(Icons.expand_more),
              label: Text(
                chrome(
                  context,
                  'Show more chats '
                      '(${entries.length - window.length} more)',
                  'আরও চ্যাট দেখুন '
                      '(${localizedDigits(context, entries.length - window.length)}টি বাকি)',
                ),
              ),
            ),
          ),
        if (hits.isNotEmpty) ...[
          box(InboxSectionHeader(chrome(context, 'Messages', 'বার্তা'))),
          SliverPadding(
            padding: pad,
            sliver: SliverList.builder(
              itemCount: hits.length,
              itemBuilder: (_, i) {
                final hit = hits[i];
                return MessageHitRow(
                  roomTitle: s.title(hit.room),
                  senderName: hit.message.from == s.me
                      ? chrome(context, 'You', 'আপনি')
                      : s.names[hit.message.from] ?? hit.message.from,
                  // MA17 privacy: snippets honour the preview setting.
                  snippet: s.showPreviews
                      ? hit.message.text
                      : chrome(context, hiddenPreview, hiddenPreviewBn),
                  timeLabel: formatInboxTime(
                    hit.message.time,
                    s.clock(),
                    bangla: context.appLanguage.usesBanglaChrome,
                  ),
                  archived: s.archived(hit.room.id),
                  onTap: () => openChat(context, s, hit.room.id),
                );
              },
            ),
          ),
        ],
      ],
    ];
  }

  Widget roomRow(OrbitStore s, InboxEntry e) {
    final r = e.room;
    final selected = s.selectedRoomId == e.id;
    // MA67: InboxRow owns the single button announcement
    // (incl. preview/time for triage, selected state and
    // pin/mute/options custom actions); no outer wrapper.
    return DecoratedBox(
      decoration: BoxDecoration(
        color: selected
            ? OrbitColors.mint.withValues(alpha: .10)
            : Colors.transparent,
        borderRadius: BorderRadius.circular(18),
      ),
      child: InboxRow(
        key: ValueKey('room-${e.id}'),
        selected: selected,
        avatar: r.group
            ? AddaGroupAvatar(
                title: e.title,
                memberNames: [for (final u in r.members) s.names[u] ?? u],
              )
            : portrait(s.avatar(s.peer(r) ?? r.id), 52),
        data: InboxRowData(
          roomId: e.id,
          title: e.title,
          preview: e.preview,
          timeLabel: e.timeLabel,
          unread: e.unread,
          pinned: e.pinned,
          muted: e.muted,
          isDraft: e.isDraft,
          archived: e.archived,
          isGroup: r.group,
          deliveryLabel: e.deliveryLabel,
          deliverySemanticsLabel: e.deliverySemanticsLabel,
        ),
        onTap: () => openChat(context, s, e.id),
        onLongPress: () => roomMenu(context, s, r),
        onTogglePin: () => s.pin(e.id),
        onToggleMute: () => s.muted(e.id)
            ? s.unmute(e.id)
            : s.muteFor(e.id, const Duration(hours: 1)),
      ),
    );
  }

  List<Widget> profile(OrbitStore s) => [
    Semantics(
      header: true,
      child: Text(
        chrome(context, 'Switch sample profile', 'নমুনা প্রোফাইল বদলান'),
        style: bold,
      ),
    ),
    const SizedBox(height: 8),
    Wrap(
      spacing: 8,
      children: [
        for (final u in s.names.keys)
          ChoiceChip(
            avatar: portrait(u, 28),
            showCheckmark: false,
            label: Text(s.names[u]!),
            selected: u == s.me,
            onSelected: (_) {
              s.switchTo(u);
              restart();
            },
          ),
      ],
    ),
    const Divider(height: 30),
    Semantics(
      header: true,
      child: Text(chrome(context, 'Friends', 'বন্ধুরা'), style: bold),
    ),
    Text(
      chrome(
        context,
        'Blocking stops direct chats. Shared groups stay visible.',
        'ব্লক করলে সরাসরি চ্যাট বন্ধ হয়। শেয়ার করা গ্রুপ দেখা যায়।',
      ),
      style: small,
    ),
    for (final u in s.names.keys.where((u) => u != s.me))
      Row(
        children: [
          portrait(u, 32),
          const SizedBox(width: 8),
          Expanded(child: line(s.names[u]!)),
          if (!s.unavailable(u))
            // MA67: repeated Chat/Add/Accept labels are
            // ambiguous out of context; name the person.
            Semantics(
              container: true,
              button: true,
              label: s.direct(u) != null
                  ? chrome(
                      context,
                      'Chat with ${s.names[u]}',
                      '${s.names[u]}-এর সঙ্গে চ্যাট',
                    )
                  : s.incoming(u)
                  ? chrome(
                      context,
                      'Accept ${s.names[u]}',
                      '${s.names[u]}-কে গ্রহণ করুন',
                    )
                  : s.sent(u)
                  ? chrome(
                      context,
                      'Cancel request to ${s.names[u]}',
                      '${s.names[u]}-এর অনুরোধ বাতিল করুন',
                    )
                  : chrome(
                      context,
                      'Add ${s.names[u]}',
                      '${s.names[u]}-কে যোগ করুন',
                    ),
              onTap: () {
                final id = s.direct(u);
                if (id == null) {
                  s.request(u);
                } else {
                  openChat(context, s, id);
                }
              },
              child: ExcludeSemantics(
                child: TextButton(
                  onPressed: () {
                    final id = s.direct(u);
                    if (id == null) {
                      s.request(u);
                    } else {
                      openChat(context, s, id);
                    }
                  },
                  child: Text(
                    s.direct(u) != null
                        ? chrome(context, 'Chat', 'চ্যাট')
                        : s.incoming(u)
                        ? chrome(context, 'Accept', 'গ্রহণ করুন')
                        : s.sent(u)
                        ? context.tr('cancel')
                        : chrome(context, 'Add', 'যোগ করুন'),
                  ),
                ),
              ),
            ),
          IconButton(
            tooltip:
                '${s.blocked(u) ? chrome(context, 'Unblock', 'আনব্লক করুন') : chrome(context, 'Block', 'ব্লক করুন')} ${s.names[u]}',
            icon: Icon(
              s.blocked(u) ? Icons.lock_open : Icons.block,
              color: s.blocked(u) ? mint : muted,
            ),
            onPressed: () async {
              if (s.blocked(u) ||
                  await confirm(
                    context,
                    chrome(
                      context,
                      'Block ${s.names[u]}?',
                      '${s.names[u]}-কে ব্লক করবেন?',
                    ),
                    chrome(
                      context,
                      'This hides your direct chat and clears your draft.',
                      'এতে সরাসরি চ্যাট লুকিয়ে যাবে ও খসড়া মুছে যাবে।',
                    ),
                    chrome(context, 'Block', 'ব্লক করুন'),
                  ))
                s.block(u);
            },
          ),
        ],
      ),
    const Divider(height: 30),
    ListTile(
      contentPadding: EdgeInsets.zero,
      leading: const Icon(Icons.laptop),
      title: Text(chrome(context, 'Sample laptop', 'নমুনা ল্যাপটপ')),
      subtitle: Text(
        s.revoked
            ? chrome(context, 'Session revoked', 'সেশন বাতিল হয়েছে')
            : chrome(context, 'Simulated session', 'সিমুলেটেড সেশন'),
      ),
      trailing: s.revoked
          ? null
          : TextButton(
              onPressed: s.revoke,
              child: Text(chrome(context, 'Revoke', 'বাতিল করুন')),
            ),
    ),
    Text(
      chrome(
        context,
        'All profiles share this device. Use fictional messages only. Data is stored locally without end-to-end encryption.',
        'সব প্রোফাইল এই ডিভাইস ভাগ করে। শুধু কাল্পনিক বার্তা ব্যবহার করুন। ডেটা এন্ড-টু-এন্ড এনক্রিপশন ছাড়া লোকালভাবে থাকে।',
      ),
      style: small,
    ),
    TextButton(
      onPressed: () async {
        if (await confirm(
              context,
              chrome(context, 'Reset preview?', 'প্রিভিউ রিসেট করবেন?'),
              chrome(
                context,
                'Erase all local messages and restore the samples?',
                'সব লোকাল বার্তা মুছে নমুনা ফিরিয়ে আনবেন?',
              ),
              chrome(context, 'Reset', 'রিসেট করুন'),
            ) &&
            mounted) {
          s.reset();
          restart();
        }
      },
      child: Text(
        chrome(context, 'Reset sample data', 'নমুনা ডেটা রিসেট করুন'),
        style: const TextStyle(color: coral),
      ),
    ),
  ];
}

Widget plan(OrbitStore s, [BuildContext? context]) {
  final joined = s.going.contains(s.me);
  return Container(
    padding: const EdgeInsets.fromLTRB(12, 10, 8, 10),
    decoration: BoxDecoration(
      borderRadius: BorderRadius.circular(18),
      gradient: const LinearGradient(
        colors: [Color(0xff2c2844), Color(0xff1e3137)],
      ),
    ),
    child: Row(
      children: [
        const Icon(Icons.wb_twilight, color: gold),
        const SizedBox(width: 10),
        // MA67: card button label already announces the plan;
        // keep title/time visual-only to avoid duplicate stops.
        Expanded(
          child: ExcludeSemantics(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text(
                  'Chikli Lake',
                  style: TextStyle(
                    fontWeight: FontWeight.w700,
                    color: Colors.white,
                  ),
                ),
                Text(
                  context == null
                      ? '5 PM  ·  ${s.going.length} going  ·  '
                            'Sample plan'
                      : chrome(
                          context,
                          '5 PM  ·  ${s.going.length} going  ·  '
                              'Sample plan',
                          'বিকেল ৫টা  ·  ${localizedDigits(context, s.going.length)} জন যাচ্ছে  ·  নমুনা পরিকল্পনা',
                        ),
                  style: small,
                ),
              ],
            ),
          ),
        ),
        Semantics(
          container: true,
          button: true,
          selected: joined,
          label: context == null
              ? (joined
                    ? 'Going to Chikli Lake plan (sample, on this phone)'
                    : 'Join Chikli Lake plan (sample, on this phone)')
              : joined
              ? chrome(
                  context,
                  'Going to Chikli Lake plan (sample, on this phone)',
                  'চিকলি লেক পরিকল্পনায় যাচ্ছি (নমুনা, এই ফোনে)',
                )
              : chrome(
                  context,
                  'Join Chikli Lake plan (sample, on this phone)',
                  'চিকলি লেক পরিকল্পনায় যোগ দিন (নমুনা, এই ফোনে)',
                ),
          onTap: s.rsvp,
          child: ExcludeSemantics(
            child: TextButton(
              style: TextButton.styleFrom(foregroundColor: mint),
              onPressed: s.rsvp,
              child: Text(
                context == null
                    ? (joined ? 'Going ✓' : 'Join')
                    : joined
                    ? chrome(context, 'Going ✓', 'যাচ্ছি ✓')
                    : chrome(context, 'Join', 'যোগ দিন'),
              ),
            ),
          ),
        ),
      ],
    ),
  );
}
