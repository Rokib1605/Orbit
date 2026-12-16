import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'state/providers.dart';
import 'theme/orbit_theme.dart';
import 'ui/chats_screen.dart';
import 'ui/conversation_screen.dart';
import 'ui/destinations.dart';

class OrbitApp extends StatelessWidget {
  const OrbitApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'ORBIT',
      debugShowCheckedModeBanner: false,
      theme: orbitTheme(),
      home: const _Shell(),
    );
  }
}

class _Shell extends ConsumerWidget {
  const _Shell();

  void _openRoom(BuildContext context, WidgetRef ref, String roomId) {
    ref.read(openRoomProvider.notifier).state = roomId;
    Navigator.of(context)
        .push(
          MaterialPageRoute<void>(
            builder: (_) => ConversationScreen(roomId: roomId),
          ),
        )
        .then((_) {
          if (ref.read(openRoomProvider) == roomId) {
            ref.read(openRoomProvider.notifier).state = null;
          }
        });
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final index = ref.watch(shellIndexProvider);
    final loaded = ref.watch(orbitStateProvider);

    return loaded.when(
      loading: () => const Scaffold(
        body: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              CircularProgressIndicator(color: OrbitColors.mint),
              SizedBox(height: 18),
              Text('Opening your orbit…'),
            ],
          ),
        ),
      ),
      error: (error, _) => Scaffold(
        body: Center(
          child: Padding(
            padding: const EdgeInsets.all(28),
            child: Text(
              'The local preview could not load its fixture data.',
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.titleMedium,
            ),
          ),
        ),
      ),
      data: (_) => Scaffold(
        body: AnimatedSwitcher(
          duration: const Duration(milliseconds: 220),
          switchInCurve: Curves.easeOut,
          child: KeyedSubtree(
            key: ValueKey(index),
            child: switch (index) {
              0 => ChatsScreen(
                onOpenRoom: (roomId) => _openRoom(context, ref, roomId),
              ),
              1 => const LiveScreen(),
              2 => MomentsScreen(
                onOpenRoom: (roomId) => _openRoom(context, ref, roomId),
              ),
              3 => SpacesScreen(
                onOpenRoom: (roomId) => _openRoom(context, ref, roomId),
              ),
              _ => const ProfileScreen(),
            },
          ),
        ),
        bottomNavigationBar: NavigationBar(
          selectedIndex: index,
          onDestinationSelected: (value) =>
              ref.read(shellIndexProvider.notifier).state = value,
          destinations: const [
            NavigationDestination(
              icon: Icon(Icons.chat_bubble_outline),
              selectedIcon: Icon(Icons.chat_bubble),
              label: 'Chats',
            ),
            NavigationDestination(
              icon: Icon(Icons.videocam_outlined),
              selectedIcon: Icon(Icons.videocam),
              label: 'Live',
            ),
            NavigationDestination(
              icon: Icon(Icons.bookmark_border_outlined),
              selectedIcon: Icon(Icons.bookmark),
              label: 'Moments',
            ),
            NavigationDestination(
              icon: Icon(Icons.event_outlined),
              selectedIcon: Icon(Icons.event),
              label: 'Spaces',
            ),
            NavigationDestination(
              icon: Icon(Icons.person_outline),
              selectedIcon: Icon(Icons.person),
              label: 'Profile',
            ),
          ],
        ),
      ),
    );
  }
}
