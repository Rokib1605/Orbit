import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:orbit_network_contract/client.dart';
import 'package:orbit_network_contract/http_transport.dart';
import 'package:orbit_network_contract/lab_chat.dart';

import 'm03/components/design.dart';
import 'call_screen.dart';
import 'core/network.dart';
import 'core/secure_storage.dart';
import 'm04/connected.dart';
import 'm04/connected_panel.dart';
import 'm04/inbox_state.dart';
import 'm04/storage.dart';
import 'network_ui.dart';

/// CI writes one synthetic access token to private app storage via
/// run-as before launch. Never compile a credential or refresh token into APKs.
Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  if (!kDebugMode || !Platform.isAndroid) return;
  LabChat? chat;

  // Fixed debug package in the emulator's primary Android user.
  const root = '/data/data/dev.orbit.friends.orbit.networklab/files';
  final file = File('$root/orbit-lab-session');
  try {
    if (await file.length() == 43) {
      final token = await file.readAsString();
      await file.delete();
      if (RegExp(r'^[A-Za-z0-9_-]{43}$').hasMatch(token)) {
        final transport = httpTransport(Uri.parse('http://127.0.0.1:4197'));
        chat = LabChat(NetworkClient(token, transport));
      }
    }
  } on FileSystemException {
    chat = null;
  } finally {
    if (await file.exists()) await file.delete();
  }
  runApp(
    MaterialApp(
      title: 'Adda Network Lab',
      theme: orbitTheme(Brightness.light),
      darkTheme: orbitTheme(Brightness.dark),
      debugShowCheckedModeBanner: false,
      home: NetworkRoom(chat: chat),
    ),
  );
}

class NetworkRoom extends StatefulWidget {
  final LabChat? chat;
  const NetworkRoom({super.key, required this.chat});

  @override
  State<NetworkRoom> createState() => _NetworkRoomState();
}

class _NetworkRoomState extends State<NetworkRoom> {
  bool busy = false;
  bool offline = false;

  /// B01 presence/typing bound to the lab's real typed client.
  /// Room/account are discovered via scope/rooms after first sync.
  late final NetworkUiController ui = NetworkUiController(
    client: widget.chat?.client,
    peerLabel: 'Nila',
  );

  /// MA01b connected multi-room layer over the lab client
  /// (CP03 inbox/sync_all). Account is adopted after discovery;
  /// state is account-isolated inside the controller.
  late final MultiRoomController multiRoom = MultiRoomController.fromClient(
    widget.chat?.client ??
        NetworkClient(
          'lab',
          (a, r) async => throw const NetworkFailure('sign_in'),
        ),
    accountId: 'lab-pending',
    localStore: AccountLocalStore(
      SecretGuardBackend(SharedPreferencesStorageBackend()),
    ),
  );
  final InboxController labInboxState = InboxController();

  @override
  void initState() {
    super.initState();
    ui.onSessionEnded = () {
      multiRoom.handleRevoked();
      widget.chat?.close();
      if (mounted) Navigator.of(context).popUntil((route) => route.isFirst);
    };
    multiRoom.addListener(_onMultiRoom);
    ui.addListener(_onUi);
    if (widget.chat != null) _run();
  }

  void _onMultiRoom() {
    if (!mounted || !multiRoom.isRevoked || widget.chat?.closed != false)
      return;
    widget.chat?.close();
    ui.stopPolling();
    Navigator.of(context).popUntil((route) => route.isFirst);
    setState(() {});
  }

  void _onUi() {
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    ui.removeListener(_onUi);
    ui.dispose();
    multiRoom.removeListener(_onMultiRoom);
    multiRoom.dispose();
    labInboxState.dispose();
    widget.chat?.close();
    super.dispose();
  }

  Future<void> _run([String op = 'sync', LabMessage? target]) async {
    final chat = widget.chat;
    if (busy || chat == null || chat.closed) return;
    setState(() => busy = true);
    try {
      await chat.run(op, target);
      offline = false;
      if (!chat.closed && ui.room == null) {
        await ui.discoverLab();
        if (ui.me != null) {
          await multiRoom.switchAccount(ui.me!);
          // MA04: restore durable inbox/cursors/outbox for the
          // discovered account (synthetic lab data only).
          if (mounted && !chat.closed) {
            try {
              await multiRoom.loadInbox(refresh: true);
            } on ConnectedFailure {
              if (multiRoom.isRevoked) {
                chat.close();
              } else {
                labInboxState.setOffline();
              }
            }
          }
        }
        if (mounted && !chat.closed) await ui.refreshChatPrefs();
      } else if (!chat.closed) {
        await ui.refreshRoomState();
      }
    } on NetworkFailure {
      offline = true;
      if (chat.closed) {
        ui.stopPolling();
        multiRoom.handleRevoked();
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final chat = widget.chat;
    final locked = chat == null || chat.closed;
    final messages = chat?.messages ?? [];
    final active = !busy && !offline && (chat?.ready ?? false);
    return Scaffold(
      appBar: AppBar(
        leading: const Center(child: OrbitLogo(size: 40)),
        title: const Text('Adda · Network lab'),
        actions: [
          if (!locked)
            IconButton(
              tooltip: offline ? 'Retry' : 'Refresh',
              onPressed: busy ? null : () => _run(),
              icon: const Icon(Icons.refresh),
            ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            const Text('USB test · Fictional messages only'),
            EnvironmentBadge(config: EnvironmentConfig.fromDefines()),
            if (!locked && multiRoom.accountId != 'lab-pending')
              // Bounded + scrollable so the panel can never push
              // the conversation or Lab controls off small screens.
              // A flex share is not enough on compact heights: the
              // presence strip below is tall, so the remaining flex
              // space can shrink the message list until the newest
              // message is clipped and not hit-testable.
              ConstrainedBox(
                constraints: const BoxConstraints(maxHeight: 140),
                child: SingleChildScrollView(
                  child: ConnectedInboxPanel(
                    controller: multiRoom,
                    inboxState: labInboxState,
                  ),
                ),
              ),
            if (!locked)
              ConstrainedBox(
                constraints: const BoxConstraints(maxHeight: 168),
                child: SingleChildScrollView(child: _presenceStrip()),
              ),
            if (!locked && ui.incoming != null) _ring(ui.incoming!),
            if (busy) const LinearProgressIndicator(),
            if (chat == null || chat.closed)
              Expanded(
                child: Center(
                  child: Text(
                    chat == null ? 'Test session required' : 'Session ended',
                  ),
                ),
              )
            else ...[
              if (offline)
                Text(
                  chat.pending
                      ? 'Send unconfirmed. Tap Retry to check.'
                      : 'Connection lost. Tap Retry.',
                ),
              Expanded(
                // The conversation gets all remaining height; the
                // inbox and presence panels above are height-bounded.
                child: ListView.builder(
                  reverse: true,
                  padding: const EdgeInsets.all(16),
                  itemCount: messages.length,
                  itemBuilder: (_, i) => _bubble(chat, messages[i], active),
                ),
              ),
              Padding(
                padding: const EdgeInsets.all(12),
                child: Wrap(
                  spacing: 8,
                  children: [
                    TextButton(
                      onPressed: active ? () => _run('read') : null,
                      child: const Text('Mark read'),
                    ),
                    GestureDetector(
                      onLongPress: active ? _scheduleSample : null,
                      child: FilledButton.icon(
                        onPressed: active ? () => _run('send') : null,
                        icon: const Icon(Icons.send_rounded),
                        label: const Text('Send sample'),
                      ),
                    ),
                    TextButton.icon(
                      onPressed: active && ui.peerId != null
                          ? () => startOutgoingCall(
                              context,
                              controller: ui,
                              calleeId: ui.peerId!,
                              calleeName: 'Nila',
                              video: false,
                            )
                          : null,
                      icon: const Icon(Icons.call_outlined),
                      label: const Text('Voice call'),
                    ),
                    TextButton.icon(
                      onPressed: active && ui.peerId != null
                          ? () => startOutgoingCall(
                              context,
                              controller: ui,
                              calleeId: ui.peerId!,
                              calleeName: 'Nila',
                              video: true,
                            )
                          : null,
                      icon: const Icon(Icons.videocam_outlined),
                      label: const Text('Video call'),
                    ),
                    TextButton.icon(
                      onPressed: active
                          ? () {
                              ui.refreshScheduled();
                              Navigator.push(
                                context,
                                MaterialPageRoute<void>(
                                  builder: (_) => ScheduledListScreen(
                                    controller: ui,
                                    roomNames: {ui.room ?? '': 'Nila'},
                                  ),
                                ),
                              );
                            }
                          : null,
                      icon: const Icon(Icons.schedule_send_outlined),
                      label: const Text('Scheduled (Experimental)'),
                    ),
                  ],
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _ring(CallView call) {
    return TextButton.icon(
      icon: const Icon(Icons.phone_in_talk),
      label: const Text('Incoming call from Nila'),
      onPressed: () async {
        await Navigator.push(
          context,
          MaterialPageRoute<void>(
            builder: (_) => IncomingCallScreen(
              controller: ui,
              callerName: 'Nila',
              callId: call.id,
              video: call.video,
            ),
          ),
        );
        if (mounted) await ui.refreshRoomState();
      },
    );
  }

  /// Long-press "Send sample" schedules the sample text instead
  /// (Experimental). Errors keep the lab usable and surface in the
  /// presence strip / scheduled list.
  Future<void> _scheduleSample() async {
    final room = ui.room;
    if (room == null) return;
    final when = await showSchedulePicker(context);
    if (when == null || !mounted) return;
    final ok = await ui.scheduleMessage(
      room: room,
      text: 'চলো! See you at five',
      sendAt: when,
    );
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(
          ok
              ? 'Sample scheduled (Experimental) for ${formatWhen(when)}'
              : ui.error ?? 'Could not schedule the sample.',
        ),
      ),
    );
  }

  Widget _presenceStrip() {
    final typing = ui.typingLabel;
    final peerOnline = ui.online.any((id) => id != ui.me);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              AvatarWithOnline(
                online: peerOnline,
                child: const CircleAvatar(
                  radius: 14,
                  child: Icon(Icons.person_outline, size: 16),
                ),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  typing ??
                      (peerOnline
                          ? 'Nila · Online'
                          : 'Nila · Online status hidden or offline'),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            ],
          ),
          PresenceToggleTile(controller: ui),
          _chatPrefControls(),
          if (ui.error != null)
            NetworkErrorBanner(message: ui.error!, onDismiss: ui.clearError),
          if (typing != null) TypingIndicator(label: typing),
        ],
      ),
    );
  }

  /// Pin/archive/mute for the lab room, synced via chat prefs.
  Widget _chatPrefControls() {
    final room = ui.room;
    if (room == null) return const SizedBox.shrink();
    final pref = ui.chatPrefsByRoom[room] ?? ChatPref(room: room);
    return Wrap(
      spacing: 4,
      children: [
        TextButton.icon(
          onPressed: () => ui.syncChatPref(room, pinned: !pref.pinned),
          icon: Icon(pref.pinned ? Icons.push_pin : Icons.push_pin_outlined),
          label: Text(pref.pinned ? 'Unpin chat' : 'Pin chat'),
        ),
        TextButton.icon(
          onPressed: () => ui.syncChatPref(room, archived: !pref.archived),
          icon: const Icon(Icons.archive_outlined),
          label: Text(pref.archived ? 'Unarchive chat' : 'Archive chat'),
        ),
        TextButton.icon(
          onPressed: () => pref.muted
              ? ui.syncChatPref(room, clearMute: true)
              : ui.syncChatPref(
                  room,
                  muteUntil: DateTime.now().add(const Duration(hours: 1)),
                ),
          icon: Icon(
            pref.muted ? Icons.volume_up_outlined : Icons.volume_off_outlined,
          ),
          label: Text(pref.muted ? 'Unmute chat' : 'Mute chat 1h'),
        ),
      ],
    );
  }

  Widget _bubble(LabChat chat, LabMessage m, bool active) {
    final mine = chat.mine(m);
    final colors = Theme.of(context).colorScheme;
    return Align(
      alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 5),
        padding: const EdgeInsets.fromLTRB(14, 10, 12, 6),
        decoration: BoxDecoration(
          color: mine ? colors.primaryContainer : colors.surfaceContainerHigh,
          borderRadius: BorderRadius.circular(18),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              mine ? 'You' : 'Nila',
              style: TextStyle(color: colors.primary),
            ),
            Text(m.text, style: Theme.of(context).textTheme.bodyLarge),
            if (m.edited) const Text('Edited'),
            if (chat.seen(m)) const Text('Seen'),
            if (!m.deleted)
              Wrap(
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  IconButton(
                    tooltip: chat.liked(m) ? 'Remove heart' : 'Add heart',
                    onPressed: active ? () => _run('heart', m) : null,
                    icon: Icon(
                      chat.liked(m) ? Icons.favorite : Icons.favorite_border,
                    ),
                  ),
                  if (m.hearts.isNotEmpty) Text('${m.hearts.length}'),
                  if (mine) ...[
                    IconButton(
                      tooltip: 'Edit sample',
                      onPressed: active ? () => _run('edit', m) : null,
                      icon: const Icon(Icons.edit_outlined),
                    ),
                    IconButton(
                      tooltip: 'Delete sample',
                      onPressed: active ? () => _run('delete', m) : null,
                      icon: const Icon(Icons.delete_outline),
                    ),
                  ],
                ],
              ),
          ],
        ),
      ),
    );
  }
}
