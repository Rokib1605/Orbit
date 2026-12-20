import 'dart:convert';
import 'package:orbit_delivery/meetup.dart';
import 'package:orbit_delivery/delivery.dart' show DeliveryFailure;
import 'alpha/phone_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'art.dart';
import 'm02/cards.dart';
import 'm02/composer.dart';
import 'm02/message_bubble.dart';
import 'm03/auth/auth.dart';
import 'm03/components/design.dart';
import 'm03/onboarding/onboarding.dart';
import 'store.dart';

part 'thread.dart';
part 'alpha/linked_widgets.dart';

const usbLab = bool.fromEnvironment('ORBIT_USB');

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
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
    );
  } catch (_) {
    store = OrbitStore(seed)..failed = true;
  }
  final appearance = AppearancePrefs();
  await appearance.load();
  final onboarded = await OrbitPrefs.onboarded();
  runApp(
    ProviderScope(
      overrides: [storeProvider.overrideWith((_) => store)],
      child: OrbitApp(prefs: appearance, showIntro: true, onboarded: onboarded),
    ),
  );
}

Widget preview(OrbitStore store) => ProviderScope(
  overrides: [storeProvider.overrideWith((_) => store)],
  child: const OrbitApp(),
);

class OrbitApp extends StatefulWidget {
  final AppearancePrefs? prefs;
  final bool showIntro;
  final bool onboarded;
  const OrbitApp({
    super.key,
    this.prefs,
    this.showIntro = false,
    this.onboarded = true,
  });

  @override
  State<OrbitApp> createState() => _OrbitAppState();
}

class _OrbitAppState extends State<OrbitApp> {
  late final AppearancePrefs prefs = widget.prefs ?? AppearancePrefs();
  // 0 splash, 1 onboarding, 2 auth, 3 home
  late int stage = widget.showIntro && !usbLab ? 0 : 3;

  @override
  void initState() {
    super.initState();
    prefs.addListener(_refresh);
  }

  @override
  void dispose() {
    prefs.removeListener(_refresh);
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
        OrbitPrefs.setOnboarded();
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
    title: usbLab ? 'ORBIT Alpha' : 'ORBIT Preview',
    theme: orbitTheme(Brightness.light),
    darkTheme: orbitTheme(Brightness.dark),
    themeMode: usbLab ? ThemeMode.dark : prefs.themeMode,
    builder: (context, child) {
      final mq = MediaQuery.of(context);
      return MediaQuery(
        data: mq.copyWith(
          textScaler: TextScaler.linear(
            mq.textScaler.scale(1) * (usbLab ? 1 : prefs.textScale),
          ),
          disableAnimations: prefs.reducedMotion ?? mq.disableAnimations,
        ),
        child: child!,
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

class Home extends ConsumerStatefulWidget {
  final VoidCallback? startChat, disconnect;
  final AppearancePrefs? prefs;
  const Home({super.key, this.startChat, this.disconnect, this.prefs});
  @override
  ConsumerState<Home> createState() => _HomeState();
}

class _HomeState extends ConsumerState<Home> {
  int tab = 0;
  final query = TextEditingController();
  void go(int i) {
    FocusManager.instance.primaryFocus?.unfocus();
    setState(() => tab = i);
  }

  void restart() {
    query.clear();
    go(0);
  }

  @override
  void dispose() {
    query.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final s = ref.watch(storeProvider);
    return Scaffold(
      appBar: AppBar(
        titleSpacing: 12,
        title: Row(
          children: [
            portrait('brand', 37),
            const SizedBox(width: 6),
            const Expanded(
              child: Text(
                'ORBIT',
                style: TextStyle(
                  letterSpacing: 3,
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
              tooltip: 'Sync now',
              onPressed: s.phone!.refresh,
              icon: const Icon(Icons.sync),
            ),
          TextButton.icon(
            onPressed: () => go(4),
            icon: portrait(s.avatar(s.me), 30),
            label: Text(s.names[s.me]!),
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
              color: s.failed ? coral : const Color(0xff192630),
              padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 6),
              child: Text(
                s.failed
                    ? 'Storage error · Changes may be lost'
                    : s.connected
                    ? 'USB · ${s.phone!.status} · Fictional data only'
                    : 'Local preview  ·  Sample friends on this phone',
                style: TextStyle(fontSize: 12, color: s.failed ? night : muted),
              ),
            ),
            Expanded(
              child: ListView(
                key: ValueKey(tab),
                keyboardDismissBehavior:
                    ScrollViewKeyboardDismissBehavior.onDrag,
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          sections[tab],
                          style: const TextStyle(
                            fontSize: 29,
                            fontWeight: FontWeight.w700,
                            letterSpacing: -.9,
                          ),
                        ),
                      ),
                      if (tab == 0)
                        IconButton.filled(
                          tooltip: s.connected ? 'New chat' : 'New group',
                          onPressed: s.connected
                              ? widget.startChat
                              : () => newGroup(context, s),
                          icon: const Icon(Icons.group_add_outlined),
                        ),
                    ],
                  ),
                  const SizedBox(height: 12),
                  ...switch (tab) {
                    0 => inbox(s),
                    1 => [
                      const _Empty(
                        Icons.headphones_rounded,
                        'No live rooms',
                        'Voice and video are unavailable in this preview.',
                      ),
                    ],
                    2 => [
                      if (s.bookmarks.isEmpty)
                        const _Empty(
                          Icons.bookmark_border,
                          'Save a moment',
                          'Hold any message and choose Save.',
                        ),
                      for (final m in s.bookmarks)
                        ListTile(
                          contentPadding: EdgeInsets.zero,
                          leading: portrait(s.avatar(m.from), 38),
                          title: Text(
                            m.text,
                            maxLines: 3,
                            overflow: TextOverflow.ellipsis,
                          ),
                          subtitle: line(s.title(s.room(m.room)!)),
                          onTap: () => openChat(context, s, m.room),
                          trailing: IconButton(
                            tooltip: 'Unsave',
                            icon: const Icon(Icons.bookmark, color: gold),
                            onPressed: () => s.bookmark(m.id),
                          ),
                        ),
                    ],
                    3 =>
                      s.connected
                          ? linkedSpaces(context, s)
                          : [
                              lake(),
                              const SizedBox(height: 10),
                              plan(s),
                              ListTile(
                                contentPadding: EdgeInsets.zero,
                                title: const Text('Friday Adda'),
                                subtitle: Text(
                                  s.going.isEmpty
                                      ? 'No one going yet'
                                      : s.going
                                            .map((u) => s.names[u])
                                            .join('  ·  '),
                                ),
                                trailing: const Icon(Icons.chevron_right),
                                onTap: () => openChat(context, s, 'friday'),
                              ),
                              const Text(
                                'Sample plan only. No alarms or notifications.',
                                style: small,
                              ),
                            ],
                    _ =>
                      s.connected
                          ? linkedProfile(
                              s,
                              widget.disconnect,
                              widget.startChat,
                            )
                          : profile(s),
                  },
                ],
              ),
            ),
          ],
        ),
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: tab,
        onDestinationSelected: go,
        destinations: [
          for (int i = 0; i < sections.length; i++)
            NavigationDestination(
              icon: Icon(icons[i]),
              selectedIcon: Icon(icons[i], color: night),
              label: sections[i],
            ),
        ],
      ),
    );
  }

  List<Widget> inbox(OrbitStore s) {
    final list = s.inbox;
    return [
      TextField(
        controller: query,
        onChanged: s.setSearch,
        decoration: InputDecoration(
          hintText: 'Search chats and messages',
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
            for (final name in ['All', 'Groups', 'Direct', 'Unread'])
              Padding(
                padding: const EdgeInsets.only(right: 7),
                child: ChoiceChip(
                  showCheckmark: false,
                  selected: s.filter == name,
                  label: Text(name),
                  selectedColor: mint,
                  labelStyle: TextStyle(
                    color: s.filter == name ? night : muted,
                    fontWeight: FontWeight.bold,
                  ),
                  onSelected: (_) => s.setFilter(name),
                ),
              ),
          ],
        ),
      ),
      if (s.connected &&
          s.search.isEmpty &&
          s.filter == 'All' &&
          s.plans.isNotEmpty)
        linkedPlan(context, s, s.plans.values.first),
      if (!s.connected && s.search.isEmpty && s.filter == 'All')
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 10),
          child: InkWell(
            onTap: () => openChat(context, s, 'friday'),
            child: plan(s),
          ),
        ),
      if (list.isEmpty)
        const _Empty(
          Icons.search_off,
          'No chats here',
          'Start a chat or try another filter.',
        ),
      for (final r in list) roomRow(s, r),
    ];
  }

  Widget roomRow(OrbitStore s, Room r) {
    final id = r.id,
        m = s.messages(r.id).lastOrNull,
        count = s.unread(id),
        draft = s.draft(id);
    return InkWell(
      onTap: () => openChat(context, s, id),
      onLongPress: () => roomMenu(context, s, r),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 12),
        child: Row(
          children: [
            portrait(r.group ? r.id : s.avatar(s.peer(r) ?? r.id)),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Expanded(
                        flex: 2,
                        child: line(
                          s.title(r),
                          const TextStyle(
                            fontWeight: FontWeight.w700,
                            fontSize: 17,
                          ),
                        ),
                      ),
                      if (s.pinned(id))
                        const Icon(Icons.push_pin, size: 16, color: gold),
                      if (s.muted(id))
                        const Icon(Icons.volume_off, size: 16, color: muted),
                      if (m != null)
                        Flexible(
                          flex: 1,
                          fit: FlexFit.loose,
                          child: Align(
                            alignment: Alignment.centerRight,
                            child: line(timeOf(context, m), small),
                          ),
                        ),
                    ],
                  ),
                  const SizedBox(height: 5),
                  Row(
                    children: [
                      Expanded(
                        child: line(
                          draft.isNotEmpty
                              ? 'Draft · $draft'
                              : m == null
                              ? 'Start a conversation'
                              : '${m.from == s.me
                                    ? "You: "
                                    : r.group
                                    ? "${s.names[m.from]}: "
                                    : ""}${m.text}',
                          TextStyle(
                            fontSize: 14,
                            color: draft.isNotEmpty ? gold : muted,
                          ),
                        ),
                      ),
                      if (count > 0)
                        Badge(
                          backgroundColor: s.muted(id) ? muted : mint,
                          textColor: night,
                          label: Text('$count'),
                        ),
                    ],
                  ),
                ],
              ),
            ),
          ],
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
              const Text('Chikli Lake', style: bold),
              Text('5 PM  ·  ${s.going.length} going', style: small),
            ],
          ),
        ),
        TextButton(onPressed: s.rsvp, child: Text(joined ? 'Going ✓' : 'Join')),
      ],
    ),
  );
}

class _Empty extends StatelessWidget {
  final IconData icon;
  final String title, hint;
  const _Empty(this.icon, this.title, this.hint);
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 48, horizontal: 16),
    child: Column(
      children: [
        Icon(icon, size: 40, color: lilac),
        const SizedBox(height: 12),
        Text(title, style: bold),
        Text(hint, textAlign: TextAlign.center, style: small),
      ],
    ),
  );
}
