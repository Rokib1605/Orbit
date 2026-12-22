import 'package:flutter/material.dart';

import '../m03/inbox/inbox.dart' show InboxSectionHeader;
import 'connected.dart';
import 'design_tokens.dart';
import 'connected_conversation.dart';
import 'inbox.dart';
import 'storage.dart' show formatLastSynced;

/// MA01b — connected multi-room inbox panel (Network Lab mode).
///
/// Clearly labelled synthetic/connected mode, distinct from local
/// preview and USB rehearsal. Rooms come from the CP03 `inbox` op
/// via [MultiRoomController]; Retry is verified (a real round-trip
/// must succeed) — a refresh that merely completes never clears
/// the offline state as live.
class ConnectedInboxPanel extends StatelessWidget {
  final MultiRoomController controller;
  final InboxController inboxState;
  const ConnectedInboxPanel({
    super.key,
    required this.controller,
    required this.inboxState,
  });

  String get _modeLabel => switch (controller.state) {
    ConnectedState.live => 'Network Lab · connected multi-room (synthetic)',
    ConnectedState.revoked =>
      'Network Lab · session ended — sign in again (synthetic)',
    ConnectedState.offline =>
      'Network Lab · offline, showing last synced rooms (synthetic)',
    ConnectedState.error =>
      'Network Lab · sync error, showing last synced rooms (synthetic)',
    ConnectedState.unknown =>
      'Network Lab · multi-room not synced yet (synthetic)',
  };

  Future<RetryOutcome> _recover() async {
    // A liveness probe by itself cannot recover an offline send. Sync
    // membership and acknowledged echoes before retrying due entries.
    if (controller.queuedCount == 0) return controller.verifyLive();
    final live = await controller.reconnect(attempts: 1);
    if (controller.isRevoked) return RetryOutcome.revoked;
    return live && controller.isLive
        ? RetryOutcome.verifiedLive
        : RetryOutcome.stillOffline;
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: Listenable.merge([controller, inboxState]),
      builder: (context, _) {
        final rooms = controller.rooms;
        final now = DateTime.now();
        return Container(
          width: double.infinity,
          margin: const EdgeInsets.fromLTRB(12, 8, 12, 4),
          padding: const EdgeInsets.fromLTRB(14, 10, 14, 10),
          decoration: BoxDecoration(
            color: Theme.of(context).colorScheme.surfaceContainerHighest,
            borderRadius: BorderRadius.circular(AddaRadius.lg),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Semantics(
                liveRegion: true,
                label: _modeLabel,
                child: Text(
                  _modeLabel,
                  style: const TextStyle(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ),
              if (inboxState.state == InboxLoadState.offline ||
                  inboxState.state == InboxLoadState.error ||
                  inboxState.state == InboxLoadState.revoked)
                Padding(
                  padding: const EdgeInsets.only(top: 8),
                  child: InboxStateBanner(
                    state: inboxState.state,
                    connected: true,
                    onRetry: inboxState.state == InboxLoadState.revoked
                        ? null
                        : () => inboxState.retryVerified(_recover),
                  ),
                ),
              if (!controller.isLive && !controller.isRevoked)
                Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: Text(
                    'Offline · last synced '
                    '${formatLastSynced(controller.lastSyncedAt, now)}'
                    '${controller.restoredFromLocal ? ' · restored from this device (stale)' : ''}'
                    '${controller.storageRecoveredFromCorruption ? ' · local data was corrupt and quarantined' : ''}',
                    style: const TextStyle(fontSize: 12),
                  ),
                ),
              if (controller.queuedCount > 0 ||
                  controller.failedOutboxCount > 0)
                Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: Row(
                    children: [
                      Icon(
                        controller.failedOutboxCount > 0
                            ? Icons.error_outline
                            : Icons.schedule_outlined,
                        size: 16,
                      ),
                      const SizedBox(width: 6),
                      Expanded(
                        child: Text(
                          [
                            if (controller.queuedCount > 0)
                              '${controller.queuedCount} queued to send',
                            if (controller.failedOutboxCount > 0)
                              '${controller.failedOutboxCount} failed — open the chat to retry',
                          ].join(' · '),
                          style: const TextStyle(fontSize: 12),
                        ),
                      ),
                    ],
                  ),
                ),
              if (rooms.isEmpty)
                // Compact inline empty state: AddaStatePanel is a
                // full-screen panel and would overflow this card.
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 12),
                  child: Column(
                    children: [
                      Icon(
                        Icons.forum_outlined,
                        size: 32,
                        color: Theme.of(context).colorScheme.primary,
                      ),
                      const SizedBox(height: 8),
                      Text(
                        'No connected rooms loaded yet.',
                        textAlign: TextAlign.center,
                        style: Theme.of(context).textTheme.titleMedium,
                      ),
                      const SizedBox(height: 4),
                      Text(
                        'Load the inbox to sync synthetic rooms.',
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          color: Theme.of(context).colorScheme.onSurfaceVariant,
                          height: 1.4,
                        ),
                      ),
                    ],
                  ),
                )
              else ...[
                if (rooms.any((r) => r.pinned)) ...[
                  const InboxSectionHeader('Pinned'),
                  for (final r in rooms.where((r) => r.pinned))
                    _roomRow(context, r, now),
                  const InboxSectionHeader('All chats'),
                  for (final r in rooms.where((r) => !r.pinned))
                    _roomRow(context, r, now),
                ] else
                  for (final r in rooms) _roomRow(context, r, now),
              ],
              Wrap(
                spacing: 8,
                children: [
                  TextButton.icon(
                    onPressed: controller.isRevoked
                        ? null
                        : () async {
                            try {
                              await controller.loadInbox(refresh: true);
                              inboxState.setReady();
                            } catch (_) {
                              if (controller.isRevoked) {
                                inboxState.setRevoked();
                              } else {
                                inboxState.setOffline();
                              }
                            }
                          },
                    icon: const Icon(Icons.inbox_outlined, size: 17),
                    label: const Text('Load inbox'),
                  ),
                  TextButton.icon(
                    onPressed: controller.isRevoked
                        ? null
                        : () async {
                            try {
                              final ok = await controller.reconnect(
                                attempts: 1,
                              );
                              if (controller.isRevoked) {
                                inboxState.setRevoked();
                              } else if (ok && controller.isLive) {
                                inboxState.setReady();
                              } else {
                                inboxState.setOffline();
                              }
                            } catch (_) {
                              if (controller.isRevoked) {
                                inboxState.setRevoked();
                              } else {
                                inboxState.setOffline();
                              }
                            }
                          },
                    icon: const Icon(Icons.sync, size: 17),
                    label: const Text('Sync all'),
                  ),
                  TextButton.icon(
                    onPressed: () => Navigator.push(
                      context,
                      MaterialPageRoute(
                        builder: (_) =>
                            ConnectedFriendsScreen(controller: controller),
                      ),
                    ),
                    icon: const Icon(Icons.people_outline, size: 17),
                    label: const Text('Friends'),
                  ),
                  if (controller.inboxHasMore)
                    TextButton(
                      onPressed: () async {
                        try {
                          await controller.loadInbox();
                        } catch (_) {
                          if (controller.isRevoked) inboxState.setRevoked();
                        }
                      },
                      child: const Text('More rooms'),
                    ),
                ],
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _roomRow(BuildContext context, ConnectedRoomSummary r, DateTime now) {
    return Semantics(
      button: true,
      label:
          '${r.isGroup ? 'Group' : 'Direct'}, ${r.unread} unread'
          '${r.pinned ? ', pinned' : ''}${r.archived ? ', archived' : ''}'
          '${r.mutedAt(now) ? ', muted' : ''}',
      child: InkWell(
        onTap: () => Navigator.push(
          context,
          MaterialPageRoute(
            builder: (_) => ConnectedConversationScreen(
              controller: controller,
              room: r.room,
            ),
          ),
        ),
        child: Padding(
          padding: const EdgeInsets.only(top: 6),
          child: Row(
            children: [
              if (r.isGroup)
                AddaGroupAvatar(
                  title: 'Group',
                  memberNames: r.members,
                  size: 36,
                )
              else
                const AddaAvatar(name: 'Direct', size: 36),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  [
                    r.isGroup ? 'Group' : 'Direct',
                    if (r.previewText != null) r.previewText!,
                    if (r.previewStale) 'Preview refreshing…',
                  ].join(' · '),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontSize: 13),
                ),
              ),
              if (r.pinned) const Icon(Icons.push_pin, size: 15),
              if (r.archived) const Icon(Icons.archive_outlined, size: 15),
              if (r.mutedAt(now))
                const Icon(Icons.volume_off_outlined, size: 15),
              if (r.unread > 0)
                Padding(
                  padding: const EdgeInsets.only(left: 6),
                  child: Semantics(
                    label: '${r.unread} unread',
                    child: CircleAvatar(
                      radius: 10,
                      child: Text(
                        '${r.unread}',
                        style: const TextStyle(fontSize: 11),
                      ),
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
