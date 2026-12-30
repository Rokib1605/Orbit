import 'package:flutter/material.dart';

import '../chrome_l10n.dart';
import '../core/l10n.dart';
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
class ConnectedInboxPanel extends StatefulWidget {
  final MultiRoomController controller;
  final InboxController inboxState;
  const ConnectedInboxPanel({
    super.key,
    required this.controller,
    required this.inboxState,
  });

  @override
  State<ConnectedInboxPanel> createState() => _ConnectedInboxPanelState();
}

class _ConnectedInboxPanelState extends State<ConnectedInboxPanel> {
  /// MA17: cap rendered rows; grow on demand so a large connected
  /// inbox does not build every row inside the Lab card.
  int _visible = 50;

  MultiRoomController get controller => widget.controller;
  InboxController get inboxState => widget.inboxState;

  String _modeLabel(BuildContext context) => switch (controller.state) {
    ConnectedState.live => chrome(
      context,
      'Network Lab · connected multi-room (synthetic)',
      'নেটওয়ার্ক ল্যাব · সংযুক্ত মাল্টি-রুম (সিন্থেটিক)',
    ),
    ConnectedState.revoked => chrome(
      context,
      'Network Lab · session ended — sign in again (synthetic)',
      'নেটওয়ার্ক ল্যাব · সেশন শেষ — আবার সাইন ইন করুন (সিন্থেটিক)',
    ),
    ConnectedState.offline => chrome(
      context,
      'Network Lab · offline, showing last synced rooms (synthetic)',
      'নেটওয়ার্ক ল্যাব · অফলাইন, সর্বশেষ সিঙ্ক করা রুম দেখানো হচ্ছে (সিন্থেটিক)',
    ),
    ConnectedState.error => chrome(
      context,
      'Network Lab · sync error, showing last synced rooms (synthetic)',
      'নেটওয়ার্ক ল্যাব · সিঙ্ক ত্রুটি, সর্বশেষ সিঙ্ক করা রুম দেখানো হচ্ছে (সিন্থেটিক)',
    ),
    ConnectedState.unknown => chrome(
      context,
      'Network Lab · multi-room not synced yet (synthetic)',
      'নেটওয়ার্ক ল্যাব · মাল্টি-রুম এখনো সিঙ্ক হয়নি (সিন্থেটিক)',
    ),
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
                label: _modeLabel(context),
                child: Text(
                  _modeLabel(context),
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
                    chrome(
                      context,
                      'Offline · last synced (synthetic) '
                          '${formatLastSynced(controller.lastSyncedAt, now)}'
                          '${controller.restoredFromLocal ? ' · restored from this device (stale)' : ''}'
                          '${controller.storageRecoveredFromCorruption ? ' · local data was corrupt and quarantined' : ''}',
                      'অফলাইন · সর্বশেষ সিঙ্ক (কৃত্রিম) '
                          '${localizedDigits(context, formatLastSynced(controller.lastSyncedAt, now))}'
                          '${controller.restoredFromLocal ? ' · এই ডিভাইস থেকে পুনরুদ্ধার (পুরনো)' : ''}'
                          '${controller.storageRecoveredFromCorruption ? ' · লোকাল ডেটা নষ্ট ছিল, আলাদা রাখা হয়েছে' : ''}',
                    ),
                    style: const TextStyle(fontSize: 12),
                  ),
                ),
              if (controller.queuedCount > 0 ||
                  controller.failedOutboxCount > 0 ||
                  controller.persistFailed ||
                  controller.cursorResetRooms.isNotEmpty)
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
                              chrome(
                                context,
                                '${controller.queuedCount} queued to send',
                                '${localizedDigits(context, controller.queuedCount)}টি পাঠানোর সারিতে',
                              ),
                            if (controller.failedOutboxCount > 0)
                              chrome(
                                context,
                                '${controller.failedOutboxCount} failed — open the chat to retry',
                                '${localizedDigits(context, controller.failedOutboxCount)}টি ব্যর্থ — আবার চেষ্টা করতে চ্যাট খুলুন',
                              ),
                            if (controller.outboxFull)
                              chrome(
                                context,
                                'send queue full — new messages cannot queue until these send',
                                'পাঠানোর সারি পূর্ণ — এগুলো না গেলে নতুন বার্তা সারিতে যাবে না',
                              ),
                            if (controller.persistFailed)
                              chrome(
                                context,
                                'could not save offline state on this device',
                                'এই ডিভাইসে অফলাইন অবস্থা সংরক্ষণ করা যায়নি',
                              ),
                            if (controller.cursorResetRooms.isNotEmpty)
                              chrome(
                                context,
                                'a chat was resynced from the server after a sync conflict (synthetic/lab)',
                                'সিঙ্ক দ্বন্দ্বের পর একটি চ্যাট সার্ভার থেকে আবার সিঙ্ক হয়েছে (কৃত্রিম/ল্যাব)',
                              ),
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
                      Semantics(
                        header: true,
                        child: Text(
                          emptyStateCopy(
                            EmptyKind.connectedRooms,
                            bangla: context.appLanguage.usesBanglaChrome,
                          ).title,
                          textAlign: TextAlign.center,
                          style: Theme.of(context).textTheme.titleMedium,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        emptyStateCopy(
                          EmptyKind.connectedRooms,
                          bangla: context.appLanguage.usesBanglaChrome,
                        ).hint,
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          color: Theme.of(context).colorScheme.onSurfaceVariant,
                          height: 1.4,
                        ),
                      ),
                      const SizedBox(height: 8),
                      FilledButton(
                        onPressed: () => inboxState.retryVerified(_recover),
                        style: FilledButton.styleFrom(
                          minimumSize: const Size(48, 48),
                        ),
                        child: Text(
                          emptyStateCopy(
                            EmptyKind.connectedRooms,
                            bangla: context.appLanguage.usesBanglaChrome,
                          ).action!,
                        ),
                      ),
                    ],
                  ),
                )
              else ...[
                // MA17: pinned / active / archived sections over a
                // capped window (Show more grows it).
                Builder(
                  builder: (context) {
                    final window = rooms.take(_visible).toList();
                    final pinned = window
                        .where((r) => r.pinned && !r.archived)
                        .toList();
                    final active = window
                        .where((r) => !r.pinned && !r.archived)
                        .toList();
                    final archived = window.where((r) => r.archived).toList();
                    return Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        if (pinned.isNotEmpty) ...[
                          const InboxSectionHeader('Pinned'),
                          for (final r in pinned) _roomRow(context, r, now),
                          const InboxSectionHeader('All chats'),
                        ],
                        for (final r in active) _roomRow(context, r, now),
                        if (archived.isNotEmpty) ...[
                          const InboxSectionHeader('Archived'),
                          for (final r in archived) _roomRow(context, r, now),
                        ],
                        if (rooms.length > _visible)
                          TextButton.icon(
                            onPressed: () => setState(() => _visible += 50),
                            icon: const Icon(Icons.expand_more, size: 17),
                            label: Text(
                              'Show more rooms '
                              '(${rooms.length - _visible} more)',
                            ),
                          ),
                      ],
                    );
                  },
                ),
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
          '${r.mutedAt(now) ? ', muted' : ''}'
          '${controller.draftFor(r.room).isNotEmpty ? ', draft' : ''}',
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
                    // Draft state only — draft text is not shown
                    // in the list (privacy).
                    if (controller.draftFor(r.room).isNotEmpty) 'Draft',
                    if (r.previewText != null) r.previewText!,
                    if (r.previewStale) 'Preview refreshing…',
                  ].join(' · '),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontSize: 13),
                ),
              ),
              if (r.lastMessageAt != null)
                Padding(
                  padding: const EdgeInsets.only(left: 6),
                  child: Text(
                    formatInboxTime(
                      r.lastMessageAt!,
                      now,
                      bangla: context.appLanguage.usesBanglaChrome,
                    ),
                    style: const TextStyle(fontSize: 11.5),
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
                    label: context.appLanguage.usesBanglaChrome
                        ? '${localizedDigits(context, r.unread)}টি অপঠিত'
                        : '${r.unread} unread',
                    child: CircleAvatar(
                      radius: 10,
                      child: Text(
                        localizedDigits(context, r.unread),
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
