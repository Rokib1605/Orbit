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
import 'core/l10n.dart';
import 'core/lifecycle.dart';
import 'core/performance.dart';
import 'core/release.dart';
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

const usbLab = bool.fromEnvironment('ORBIT_USB');

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  configureImageCacheBounds();
  installLocalErrorHandlers(LocalOnlyCrashReporter(diagnosticsLog));
  if (usbLab) {
    runApp(const OrbitApp());
    return;
  }
  final seed = await rootBundle.loadString('assets/pilot.json');
  final prefs = SharedPreferencesAsync();
  OrbitStore store;
  try {
    final data = await prefs.getString(OrbitStore.historyKey);
    final meta = await prefs.getString(OrbitStore.metaKey);
    store = OrbitStore(
      seed,
      saved: data,
      savedMeta: meta,
      save: (key, v) => prefs.setString(key, v),
      // MA45: purge deletes persisted preview keys.
      onDelete: (key) => prefs.remove(key),
    );
  } catch (_) {
    store = OrbitStore(seed)..failed = true;
  }
  final appearance = AppearancePrefs();
  var onboarded = false;
  try {
    await appearance.load();
    onboarded = await OrbitPrefs.onboarded();
  } catch (_) {
    // Keep the local preview usable if preference storage is unavailable.
    store.failed = true;
  }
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
      onFinish: () {
        OrbitPrefs.setOnboarded().catchError((Object _) {});
        setState(() => stage = 2);
      },
    ),
    2 => AuthFlow(
      gateway: const MockAuthAdapter(),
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

String timeOf(BuildContext c, Message m) =>
    TimeOfDay.fromDateTime(m.time).format(c);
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
            child: const Text('Cancel'),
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
            TextButton.icon(
              onPressed: () => go(4),
              icon: portrait(s.avatar(s.me), 30),
              label: Text(s.names[s.me] ?? s.me),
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
                      ? 'USB · ${s.phone!.status} · ${context.tr('fictionalData')}'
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
        bottomNavigationBar: Builder(
          builder: (context) {
            final unreadBadge = totalUnread(s);
            return NavigationBar(
              selectedIndex: tab,
              onDestinationSelected: go,
              destinations: [
                for (int i = 0; i < sections.length; i++)
                  NavigationDestination(
                    icon: i == 0 && unreadBadge > 0
                        ? Badge(
                            label: Text('$unreadBadge'),
                            child: Icon(icons[i]),
                          )
                        : Icon(icons[i]),
                    selectedIcon: i == 0 && unreadBadge > 0
                        ? Badge(
                            label: Text('$unreadBadge'),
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
        child: Text(
          AddaStrings.navLabels(context.appLanguage)[i],
          style: const TextStyle(
            fontSize: 29,
            fontWeight: FontWeight.w700,
            letterSpacing: -.9,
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
              const OrbitEmptyState(
                scene: OrbitScene.live,
                title: 'No live rooms',
                hint: 'Voice and video are unavailable in the USB rehearsal.',
              ),
            ]
          : [
              const LivePreview(),
              const SizedBox(height: 16),
              Card(
                child: ListTile(
                  leading: const Icon(Icons.call_outlined),
                  title: const Text('Incoming call (synthetic demo)'),
                  subtitle: const Text(
                    'Signalling only — the client cannot list real '
                    'incoming calls yet.',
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
                  title: const Text('Incoming video call (MA09 demo)'),
                  subtitle: const Text(
                    'Answer audio or video — camera off by default, '
                    'explicit consent required. Signalling only.',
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
                  title: const Text('Group call (MA09 demo)'),
                  subtitle: const Text(
                    'Participant grid, mute/speaker/hold controls. '
                    'Synthetic — no media is flowing.',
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
              const InboxSectionHeader('Upcoming plans'),
              MeetupCard(
                title: 'Chikli Lake',
                timeLabel: 'Today · 5:00 PM (Dhaka)',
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
                      ? 'No one going yet'
                      : s.going.map((u) => s.names[u]).join('  ·  '),
                ),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => openChat(context, s, 'friday'),
              ),
              const Text(
                'Sample plan only. Reminders below are best-effort.',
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
    final q = momentQuery.text.toLowerCase();
    final all = s.bookmarks
        .where(
          (m) =>
              (momentFilter == null || m.room == momentFilter) &&
              (q.isEmpty || m.text.toLowerCase().contains(q)),
        )
        .toList();
    final rooms = {for (final m in s.bookmarks) m.room};
    return [
      ListTile(
        contentPadding: EdgeInsets.zero,
        leading: const Icon(Icons.bookmarks_outlined),
        title: const Text('Saved & Moments'),
        subtitle: const Text(
          'Search, filter by person, chat or date, jump to original',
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
        decoration: const InputDecoration(
          hintText: 'Search saved messages',
          prefixIcon: Icon(Icons.search),
        ),
      ),
      const SizedBox(height: 10),
      SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        child: Row(
          children: [
            ChoiceChip(
              label: const Text('All chats'),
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
        const OrbitEmptyState(
          scene: OrbitScene.moments,
          title: 'Save a moment',
          hint:
              'Hold any message and choose Save. '
              'Saved messages will live here.',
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
      bio: 'Local preview profile',
      onEdit: () => ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Edit profile is a preview in this build.'),
        ),
      ),
    ),
    const SizedBox(height: 14),
    SettingsTile(
      icon: Icons.qr_code_2,
      title: 'Friend code',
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
      title: 'Account & devices',
      subtitle:
          'Preview sign-in — not verified identity · sessions, '
          'signed device approval',
      onTap: () => Navigator.push(
        context,
        MaterialPageRoute<void>(
          builder: (_) => Scaffold(
            appBar: AppBar(title: const Text('Account & devices')),
            body: const AccountScreen(),
          ),
        ),
      ),
    ),
    SettingsTile(
      icon: Icons.storage_outlined,
      title: 'Storage & offline',
      subtitle:
          'Offline data on this device · synthetic only, '
          'not encrypted yet',
      onTap: () => Navigator.push(
        context,
        MaterialPageRoute<void>(
          builder: (_) => Scaffold(
            appBar: AppBar(title: const Text('Storage & offline')),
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
      title: 'Privacy & chat',
      subtitle:
          'Online status hidden by default · typing, last seen, '
          'read receipts, gestures',
      onTap: () => Navigator.push(
        context,
        MaterialPageRoute<void>(builder: (_) => const AdvancedPrivacyScreen()),
      ),
    ),
    SwitchListTile(
      contentPadding: EdgeInsets.zero,
      secondary: const Icon(Icons.visibility_outlined),
      title: const Text('Message previews'),
      subtitle: Text(
        s.showPreviews
            ? 'Last message and draft text shown in the chat list'
            : 'Previews hidden in the chat list and search',
      ),
      value: s.showPreviews,
      onChanged: s.setShowPreviews,
    ),
    SettingsTile(
      icon: Icons.notifications_outlined,
      title: 'Notifications',
      subtitle:
          'Content-free by default · synthetic push, '
          'no delivery yet',
      onTap: () => Navigator.push(
        context,
        MaterialPageRoute<void>(
          builder: (_) => Scaffold(
            appBar: AppBar(title: const Text('Notifications')),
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
      title: 'Settings',
      subtitle: 'Appearance, language, notifications',
      onTap: () => Navigator.push(
        context,
        MaterialPageRoute<void>(
          builder: (_) => Scaffold(
            appBar: AppBar(title: const Text('Settings')),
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
                    appBar: AppBar(title: const Text('Account & devices')),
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
                          ? 'Signed out on this device. '
                                'Local data purged.'
                          : 'Logged out of preview. Local data '
                                'purged; preview sample data was reset.',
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
    final searching = s.search.trim().isNotEmpty;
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
                (r) => s
                    .title(r)
                    .toLowerCase()
                    .contains(s.search.toLowerCase().trim()),
              )
              .toList()
        : s.inbox;
    final hits = searching
        ? searchLocalMessages(s, s.search)
        : const <MessageSearchHit>[];
    final entries = buildInboxEntries(s, list);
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
                        tooltip: 'Clear search',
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
                        label: Text(name),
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
              child: InkWell(
                onTap: () => openChat(context, s, 'friday'),
                child: plan(s),
              ),
            ),
          ),
        if (list.isEmpty && hits.isEmpty)
          box(
            OrbitEmptyState(
              scene: OrbitScene.empty,
              title: searching ? 'No results' : 'No chats here',
              hint: searching
                  ? 'Nothing matches \u201c${s.search}\u201d. '
                        'Try another search.'
                  : s.filter == 'Archived'
                  ? 'Archived chats will live here. Long-press a chat '
                        'to archive it.'
                  : s.filter == 'Unread'
                  ? 'You are all caught up.'
                  : 'Start a chat or try another filter.',
            ),
          ),
        if (searching && list.isNotEmpty)
          box(const InboxSectionHeader('Conversations')),
        if (!searching && pinned.isNotEmpty) ...[
          box(const InboxSectionHeader('Pinned')),
          rows(pinned),
          box(const InboxSectionHeader('All chats')),
        ],
        rows(rest),
        if (_inboxPager.hasMore(entries.length))
          box(
            TextButton.icon(
              onPressed: () => setState(() => _inboxPager.grow(entries.length)),
              icon: const Icon(Icons.expand_more),
              label: Text(
                'Show more chats '
                '(${entries.length - window.length} more)',
              ),
            ),
          ),
        if (hits.isNotEmpty) ...[
          box(const InboxSectionHeader('Messages')),
          SliverPadding(
            padding: pad,
            sliver: SliverList.builder(
              itemCount: hits.length,
              itemBuilder: (_, i) {
                final hit = hits[i];
                return MessageHitRow(
                  roomTitle: s.title(hit.room),
                  senderName: hit.message.from == s.me
                      ? 'You'
                      : s.names[hit.message.from] ?? hit.message.from,
                  // MA17 privacy: snippets honour the preview setting.
                  snippet: s.showPreviews ? hit.message.text : hiddenPreview,
                  timeLabel: formatInboxTime(hit.message.time, s.clock()),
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
    final row = InboxRow(
      key: ValueKey('room-${e.id}'),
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
        deliveryLabel: e.deliveryLabel,
      ),
      onTap: () => openChat(context, s, e.id),
      onLongPress: () => roomMenu(context, s, r),
      onTogglePin: () => s.pin(e.id),
      onToggleMute: () => s.muted(e.id)
          ? s.unmute(e.id)
          : s.muteFor(e.id, const Duration(hours: 1)),
    );
    // MA40: one button announcement per row (incl. preview
    // and time for triage); visual subtree excluded so the
    // row is not read three times.
    return Semantics(
      container: true,
      button: true,
      selected: selected,
      onTap: () => openChat(context, s, e.id),
      label:
          '${e.title}, ${r.group ? 'group chat' : 'direct chat'}'
          '${e.unread > 0 ? ', ${e.unread} unread' : ''}'
          '${e.pinned ? ', pinned' : ''}'
          '${e.muted ? ', muted' : ''}'
          '${e.archived ? ', archived' : ''}'
          '${e.isDraft ? ', draft' : ''}'
          '${e.timeLabel.isNotEmpty ? ', ${e.timeLabel}' : ''}'
          '${e.preview.isNotEmpty ? ', ${e.preview}' : ''}',
      child: ExcludeSemantics(
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: selected
                ? OrbitColors.mint.withValues(alpha: .10)
                : Colors.transparent,
            borderRadius: BorderRadius.circular(18),
          ),
          child: row,
        ),
      ),
    );
  }

  List<Widget> profile(OrbitStore s) => [
    const Text('Switch sample profile', style: bold),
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
    const Text('Friends', style: bold),
    const Text(
      'Blocking stops direct chats. Shared groups stay visible.',
      style: small,
    ),
    for (final u in s.names.keys.where((u) => u != s.me))
      Row(
        children: [
          portrait(u, 32),
          const SizedBox(width: 8),
          Expanded(child: line(s.names[u]!)),
          if (!s.unavailable(u))
            TextButton(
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
                    ? 'Chat'
                    : s.incoming(u)
                    ? 'Accept'
                    : s.sent(u)
                    ? 'Cancel'
                    : 'Add',
              ),
            ),
          IconButton(
            tooltip: '${s.blocked(u) ? "Unblock" : "Block"} ${s.names[u]}',
            icon: Icon(
              s.blocked(u) ? Icons.lock_open : Icons.block,
              color: s.blocked(u) ? mint : muted,
            ),
            onPressed: () async {
              if (s.blocked(u) ||
                  await confirm(
                    context,
                    'Block ${s.names[u]}?',
                    'This hides your direct chat and clears your draft.',
                    'Block',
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
      title: const Text('Sample laptop'),
      subtitle: Text(s.revoked ? 'Session revoked' : 'Simulated session'),
      trailing: s.revoked
          ? null
          : TextButton(onPressed: s.revoke, child: const Text('Revoke')),
    ),
    const Text(
      'All profiles share this device. Use fictional messages only. Data is stored locally without end-to-end encryption.',
      style: small,
    ),
    TextButton(
      onPressed: () async {
        if (await confirm(
              context,
              'Reset preview?',
              'Erase all local messages and restore the samples?',
              'Reset',
            ) &&
            mounted) {
          s.reset();
          restart();
        }
      },
      child: const Text('Reset sample data', style: TextStyle(color: coral)),
    ),
  ];
}

Widget plan(OrbitStore s) {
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
        Expanded(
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
              Text('5 PM  ·  ${s.going.length} going', style: small),
            ],
          ),
        ),
        TextButton(
          style: TextButton.styleFrom(foregroundColor: mint),
          onPressed: s.rsvp,
          child: Text(joined ? 'Going ✓' : 'Join'),
        ),
      ],
    ),
  );
}
