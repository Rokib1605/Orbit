import 'package:flutter/material.dart';

import 'connected.dart';

/// MA01c — connected conversation, group membership and friends
/// screens for Network Lab (synthetic) mode, plus clearly labelled
/// local-preview equivalents with fictional data.
///
/// Honesty: envelopes are synthetic (base64 is not encryption);
/// scheduled/saved/availability/voice-note/attachment/call entry
/// points are labelled prototypes — no upload, call, encryption
/// or background delivery is simulated as real here.

String roomTitle(MultiRoomController c, String room) {
  final s = c.room(room);
  if (s == null) return 'Conversation';
  if (s.isGroup) return 'Group · ${s.members.length} members';
  final other = s.members.where((m) => m != c.accountId).firstOrNull;
  return other == null ? 'Direct chat' : c.aliasFor(other);
}

class ConnectedConversationScreen extends StatefulWidget {
  final MultiRoomController controller;
  final String room;
  final bool preview;
  const ConnectedConversationScreen({
    super.key,
    required this.controller,
    required this.room,
    this.preview = false,
  });

  @override
  State<ConnectedConversationScreen> createState() =>
      _ConnectedConversationScreenState();
}

class _ConnectedConversationScreenState
    extends State<ConnectedConversationScreen> {
  late final TextEditingController _composer = TextEditingController(
    text: widget.controller.draftFor(widget.room),
  );
  final ScrollController _scroll = ScrollController();
  ConnectedMessage? _replyTo;
  ConnectedMessage? _editing;
  String? _notice;
  bool _busy = false;

  MultiRoomController get c => widget.controller;
  String get room => widget.room;

  @override
  void initState() {
    super.initState();
    c.setHistoryWindow(room, 20);
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      try {
        await c.syncAll();
      } catch (_) {}
      try {
        await c.markRead(room);
      } catch (_) {}
    });
  }

  @override
  void dispose() {
    _composer.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final text = _composer.text.trim();
    if (text.isEmpty || _busy) return;
    setState(() => _busy = true);
    bool ok;
    if (_editing != null) {
      ok = await c.editMessage(room, _editing!.id, text);
    } else {
      ok = await c.sendMessage(room, text, replyTo: _replyTo?.id);
    }
    if (!mounted) return;
    setState(() {
      _busy = false;
      if (ok) {
        _composer.clear();
        c.setDraft(room, '');
        _replyTo = null;
        _editing = null;
        _notice = null;
      } else {
        _notice = 'Send failed — tap Retry on the message.';
      }
    });
  }

  void _messageMenu(ConnectedMessage m) {
    final mine = m.sender == c.accountId;
    showModalBottomSheet<void>(
      context: context,
      builder: (sheet) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: const Icon(Icons.reply),
              title: const Text('Reply'),
              onTap: () {
                Navigator.pop(sheet);
                setState(() => _replyTo = m);
              },
            ),
            ListTile(
              leading: Icon(
                m.hearts.contains(c.accountId)
                    ? Icons.favorite
                    : Icons.favorite_border,
              ),
              title: Text(
                m.hearts.contains(c.accountId) ? 'Remove heart' : 'Heart',
              ),
              onTap: () async {
                Navigator.pop(sheet);
                await c.heartMessage(
                  room,
                  m.id,
                  active: !m.hearts.contains(c.accountId),
                );
              },
            ),
            if (mine && !m.deleted)
              ListTile(
                leading: const Icon(Icons.edit_outlined),
                title: const Text('Edit'),
                onTap: () {
                  Navigator.pop(sheet);
                  setState(() {
                    _editing = m;
                    _composer.text = m.text ?? '';
                  });
                },
              ),
            if (mine && !m.deleted)
              ListTile(
                leading: const Icon(Icons.delete_outline),
                title: const Text('Delete'),
                onTap: () async {
                  Navigator.pop(sheet);
                  await c.deleteMessage(room, m.id);
                },
              ),
          ],
        ),
      ),
    );
  }

  void _entryPoint(String label, String detail) {
    showDialog<void>(
      context: context,
      builder: (d) => AlertDialog(
        title: Text(label),
        content: Text(detail),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(d),
            child: const Text('OK'),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: c,
      builder: (context, _) {
        final messages = c.messagesFor(room).reversed.toList();
        final summary = c.room(room);
        return Scaffold(
          appBar: AppBar(
            title: Text(roomTitle(c, room)),
            actions: [
              if (summary?.isGroup ?? false)
                IconButton(
                  tooltip: 'Group members',
                  icon: const Icon(Icons.groups_outlined),
                  onPressed: () => Navigator.push(
                    context,
                    MaterialPageRoute(
                      builder: (_) => GroupMembersScreen(
                        controller: c,
                        room: room,
                        preview: widget.preview,
                      ),
                    ),
                  ),
                ),
              PopupMenuButton<String>(
                tooltip: 'More features (prototypes)',
                onSelected: (v) => _entryPoint(
                  v,
                  'Prototype entry point. This capability is not '
                  'simulated as real here; see the marathon report '
                  'for its checkpoint.',
                ),
                itemBuilder: (_) => const [
                  PopupMenuItem(
                    value: 'Scheduled messages (Experimental)',
                    child: Text('Scheduled messages (Experimental)'),
                  ),
                  PopupMenuItem(
                    value: 'Saved messages & Moments',
                    child: Text('Saved messages & Moments'),
                  ),
                  PopupMenuItem(
                    value: 'Availability & quiet hours',
                    child: Text('Availability & quiet hours'),
                  ),
                  PopupMenuItem(
                    value: 'Voice note (prototype)',
                    child: Text('Voice note (prototype)'),
                  ),
                  PopupMenuItem(
                    value: 'Attachment (prototype, no upload)',
                    child: Text('Attachment (prototype, no upload)'),
                  ),
                  PopupMenuItem(
                    value: 'Call signalling (no media)',
                    child: Text('Call signalling (no media)'),
                  ),
                ],
              ),
            ],
          ),
          body: SafeArea(
            child: Column(
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(12, 6, 12, 0),
                  child: Text(
                    widget.preview
                        ? 'Local preview · fictional messages only'
                        : 'Network Lab · connected (synthetic, '
                              'base64 is not encryption)',
                    style: const TextStyle(fontSize: 12),
                  ),
                ),
                if (_notice != null)
                  Padding(
                    padding: const EdgeInsets.all(8),
                    child: Text(
                      _notice!,
                      style: TextStyle(
                        color: Theme.of(context).colorScheme.error,
                      ),
                    ),
                  ),
                Expanded(
                  child: messages.isEmpty
                      ? const Center(child: Text('No messages yet.'))
                      : ListView.builder(
                          controller: _scroll,
                          reverse: true,
                          padding: const EdgeInsets.all(12),
                          itemCount:
                              messages.length +
                              (c.hasOlderMessages(room) ? 1 : 0),
                          itemBuilder: (_, i) {
                            if (i == messages.length) {
                              return Center(
                                child: TextButton(
                                  onPressed: () async {
                                    final offset = _scroll.hasClients
                                        ? _scroll.offset
                                        : 0.0;
                                    await c.loadOlderMessages(room);
                                    if (_scroll.hasClients) {
                                      _scroll.jumpTo(offset);
                                    }
                                  },
                                  child: const Text('Load older messages'),
                                ),
                              );
                            }
                            final m = messages[i];
                            final mine = m.sender == c.accountId;
                            final readBy = mine && !m.pending
                                ? c.publicReadCount(room, m.seq)
                                : 0;
                            return Align(
                              alignment: mine
                                  ? Alignment.centerRight
                                  : Alignment.centerLeft,
                              child: GestureDetector(
                                onLongPress: m.pending
                                    ? null
                                    : () => _messageMenu(m),
                                child: Container(
                                  margin: const EdgeInsets.symmetric(
                                    vertical: 3,
                                  ),
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 12,
                                    vertical: 8,
                                  ),
                                  constraints: const BoxConstraints(
                                    maxWidth: 280,
                                  ),
                                  decoration: BoxDecoration(
                                    color: mine
                                        ? Theme.of(
                                            context,
                                          ).colorScheme.primaryContainer
                                        : Theme.of(
                                            context,
                                          ).colorScheme.surfaceContainerHighest,
                                    borderRadius: BorderRadius.circular(16),
                                  ),
                                  child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      if (!mine)
                                        Text(
                                          c.aliasFor(m.sender),
                                          style: const TextStyle(
                                            fontSize: 11,
                                            fontWeight: FontWeight.w700,
                                          ),
                                        ),
                                      if (m.replyTo != null)
                                        const Text(
                                          '↩ reply',
                                          style: TextStyle(fontSize: 11),
                                        ),
                                      Text(m.text ?? '(unreadable envelope)'),
                                      Wrap(
                                        spacing: 6,
                                        children: [
                                          if (m.edited)
                                            const Text(
                                              'edited',
                                              style: TextStyle(fontSize: 11),
                                            ),
                                          if (m.hearts.isNotEmpty)
                                            Text(
                                              '♥ ${m.hearts.length}',
                                              style: const TextStyle(
                                                fontSize: 11,
                                              ),
                                            ),
                                          if (m.pending && !m.failed)
                                            const Text(
                                              'Sending…',
                                              style: TextStyle(fontSize: 11),
                                            ),
                                          if (readBy > 0)
                                            Text(
                                              'Read by $readBy',
                                              style: const TextStyle(
                                                fontSize: 11,
                                              ),
                                            ),
                                        ],
                                      ),
                                      if (m.failed)
                                        TextButton(
                                          onPressed: () =>
                                              c.retryPending(room, m.clientId!),
                                          child: const Text('Retry send'),
                                        ),
                                    ],
                                  ),
                                ),
                              ),
                            );
                          },
                        ),
                ),
                if (_replyTo != null || _editing != null)
                  ListTile(
                    dense: true,
                    title: Text(
                      _editing != null
                          ? 'Editing message'
                          : 'Replying to ${_replyTo!.text ?? ''}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    trailing: IconButton(
                      tooltip: 'Cancel',
                      icon: const Icon(Icons.close),
                      onPressed: () => setState(() {
                        _replyTo = null;
                        _editing = null;
                        _composer.clear();
                      }),
                    ),
                  ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(12, 4, 12, 12),
                  child: Row(
                    children: [
                      Expanded(
                        child: TextField(
                          controller: _composer,
                          minLines: 1,
                          maxLines: 4,
                          decoration: const InputDecoration(
                            hintText: 'Message (fictional test text)',
                            border: OutlineInputBorder(),
                          ),
                          onChanged: (v) => c.setDraft(room, v),
                        ),
                      ),
                      const SizedBox(width: 8),
                      FilledButton(
                        onPressed: _busy ? null : _send,
                        child: Text(_editing != null ? 'Save' : 'Send'),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        );
      },
    );
  }
}

class GroupMembersScreen extends StatefulWidget {
  final MultiRoomController controller;
  final String room;
  final bool preview;
  const GroupMembersScreen({
    super.key,
    required this.controller,
    required this.room,
    this.preview = false,
  });

  @override
  State<GroupMembersScreen> createState() => _GroupMembersScreenState();
}

class _GroupMembersScreenState extends State<GroupMembersScreen> {
  final _add = TextEditingController();
  String? _notice;
  MultiRoomController get c => widget.controller;

  @override
  void dispose() {
    _add.dispose();
    super.dispose();
  }

  Future<void> _act(Future<bool> action, String ok) async {
    final success = await action;
    if (!mounted) return;
    setState(
      () => _notice = success
          ? ok
          : 'Action failed (${c.roomError(widget.room) ?? 'unavailable'}). '
                'State unchanged.',
    );
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: c,
      builder: (context, _) {
        final summary = c.room(widget.room);
        final members = summary?.members ?? const <String>[];
        final canManage = c.canManageGroup(widget.room);
        return Scaffold(
          appBar: AppBar(title: const Text('Group members')),
          body: SafeArea(
            child: ListView(
              padding: const EdgeInsets.all(16),
              children: [
                Text(
                  widget.preview
                      ? 'Local preview · fictional members'
                      : 'Network Lab · connected (synthetic)',
                  style: const TextStyle(fontSize: 12),
                ),
                if (_notice != null)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    child: Text(_notice!),
                  ),
                if (!canManage)
                  const Padding(
                    padding: EdgeInsets.symmetric(vertical: 8),
                    child: Text(
                      'Only the group owner can add, remove or '
                      'transfer ownership.',
                    ),
                  ),
                for (final m in members)
                  ListTile(
                    leading: const Icon(Icons.person_outline),
                    title: Text(m == c.accountId ? 'You' : c.aliasFor(m)),
                    subtitle: Text(
                      [
                        if (m == c.accountId) 'You',
                        if (c.isOwner(widget.room, m)) 'Owner',
                      ].join(' · '),
                    ),
                    trailing: canManage && m != c.accountId
                        ? PopupMenuButton<String>(
                            tooltip: 'Member actions',
                            onSelected: (v) {
                              if (v == 'remove') {
                                _act(
                                  c.removeMember(widget.room, m),
                                  'Member removed.',
                                );
                              } else {
                                _act(
                                  c.transferOwner(widget.room, m),
                                  'Ownership transferred.',
                                );
                              }
                            },
                            itemBuilder: (_) => const [
                              PopupMenuItem(
                                value: 'transfer',
                                child: Text('Make owner'),
                              ),
                              PopupMenuItem(
                                value: 'remove',
                                child: Text('Remove member'),
                              ),
                            ],
                          )
                        : null,
                  ),
                if (canManage) ...[
                  const SizedBox(height: 12),
                  TextField(
                    controller: _add,
                    decoration: const InputDecoration(
                      labelText: 'Add member by account ID',
                      border: OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 8),
                  FilledButton(
                    onPressed: () {
                      final id = _add.text.trim();
                      if (id.isEmpty) return;
                      _add.clear();
                      _act(c.addMember(widget.room, id), 'Member added.');
                    },
                    child: const Text('Add member'),
                  ),
                ],
                const SizedBox(height: 16),
                OutlinedButton(
                  onPressed: () =>
                      _act(c.leaveRoom(widget.room), 'You left the group.'),
                  child: const Text('Leave group'),
                ),
              ],
            ),
          ),
        );
      },
    );
  }
}

class ConnectedFriendsScreen extends StatefulWidget {
  final MultiRoomController controller;
  final bool preview;
  const ConnectedFriendsScreen({
    super.key,
    required this.controller,
    this.preview = false,
  });

  @override
  State<ConnectedFriendsScreen> createState() => _ConnectedFriendsScreenState();
}

class _ConnectedFriendsScreenState extends State<ConnectedFriendsScreen> {
  final _code = TextEditingController();
  String? _invite;
  String? _notice;
  MultiRoomController get c => widget.controller;

  @override
  void initState() {
    super.initState();
    c.loadFriends();
  }

  @override
  void dispose() {
    _code.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: c,
      builder: (context, _) => Scaffold(
        appBar: AppBar(title: const Text('Friends')),
        body: SafeArea(
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              Text(
                widget.preview
                    ? 'Local preview · fictional friends only'
                    : 'Network Lab · connected (synthetic). '
                          'Blocking closes the direct chat; shared '
                          'groups remain. Unblocking allows a new '
                          'invite, it does not restore the old chat.',
                style: const TextStyle(fontSize: 12.5),
              ),
              if (_notice != null)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 8),
                  child: Text(_notice!),
                ),
              const SizedBox(height: 12),
              FilledButton.icon(
                onPressed: () async {
                  final code = await c.createInvite();
                  if (!mounted) return;
                  setState(() {
                    _invite = code;
                    _notice = code == null
                        ? 'Could not create an invite.'
                        : 'Invite created (single use).';
                  });
                },
                icon: const Icon(Icons.person_add_alt),
                label: const Text('Create friend invite'),
              ),
              if (_invite != null) SelectableText(_invite!),
              const SizedBox(height: 12),
              TextField(
                controller: _code,
                decoration: const InputDecoration(
                  labelText: 'Friend invitation code',
                  border: OutlineInputBorder(),
                ),
              ),
              OutlinedButton(
                onPressed: () async {
                  final ok = await c.acceptInvite(_code.text.trim());
                  if (!mounted) return;
                  setState(() {
                    if (ok) _code.clear();
                    _notice = ok
                        ? 'Friend added.'
                        : 'Invite expired, used or unavailable.';
                  });
                },
                child: const Text('Accept invite'),
              ),
              const SizedBox(height: 16),
              Text('Friends', style: Theme.of(context).textTheme.titleLarge),
              if (c.friendIds.isEmpty)
                const ListTile(title: Text('No friends yet')),
              for (final id in c.friendIds)
                ListTile(
                  leading: const Icon(Icons.person_outline),
                  title: Text(c.aliasFor(id)),
                  trailing: TextButton(
                    onPressed: () async {
                      final ok = await c.blockFriend(id);
                      if (!mounted) return;
                      setState(
                        () => _notice = ok
                            ? 'Blocked. Direct chat closed; shared '
                                  'groups remain.'
                            : 'Block failed.',
                      );
                    },
                    child: const Text('Block'),
                  ),
                ),
              const SizedBox(height: 16),
              Text('Blocked', style: Theme.of(context).textTheme.titleLarge),
              if (c.blockedIds.isEmpty)
                const ListTile(title: Text('No blocked friends')),
              for (final id in c.blockedIds)
                ListTile(
                  leading: const Icon(Icons.block),
                  title: Text(c.aliasFor(id)),
                  trailing: TextButton(
                    onPressed: () async {
                      final ok = await c.unblockFriend(id);
                      if (!mounted) return;
                      setState(
                        () => _notice = ok
                            ? 'Unblocked. A new invite is needed.'
                            : 'Unblock failed.',
                      );
                    },
                    child: const Text('Unblock'),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Labelled local-preview controller with fictional data, for the
/// membership/friends equivalents outside Network Lab.
MultiRoomController previewConnectedController() {
  var seq = 0;
  final members = ['me', 'nila', 'farhan'];
  Future<dynamic> rpc(String op, Json data) async {
    switch (op) {
      case 'inbox':
        return {
          'rooms': [
            {
              'room': 'preview-group',
              'kind': 'group',
              'owner': 'me',
              'rev': 1,
              'seq': seq,
              'floor': 0,
              'members': members,
              'unread': 0,
              'pinned': false,
              'archived': false,
              'muteUntil': null,
              'lastMessage': null,
            },
          ],
          'nextCursor': null,
        };
      case 'friends':
        return {
          'friends': [
            {'id': 'nila', 'alias': 'Nila (fictional)'},
          ],
          'blocked': <dynamic>[],
        };
      case 'invite':
        return {'code': 'preview-invite-code'};
      case 'accept':
        return {
          'friends': ['nila', 'farhan'],
          'blocked': <dynamic>[],
        };
      case 'block':
        return {
          'friends': <dynamic>[],
          'blocked': [data['id']],
        };
      case 'unblock':
        return {'friends': <dynamic>[], 'blocked': <dynamic>[]};
      case 'add_member':
        members.add(data['member'] as String);
        return {'members': members, 'rev': 2};
      case 'remove':
        members.remove(data['member']);
        return {'members': members, 'rev': 2};
      case 'transfer_owner':
        return {'members': members, 'owner': data['member'], 'rev': 2};
      case 'sync_all':
        return {'rooms': <String, dynamic>{}, 'waitedMs': 0};
      default:
        return <String, dynamic>{};
    }
  }

  return MultiRoomController(rpc: rpc, accountId: 'me');
}
