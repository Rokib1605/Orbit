part of 'main.dart';

Future<void> newGroup(BuildContext c, OrbitStore s) async {
  final users = s.names.keys.where((u) => u != s.me);
  final selected = <String>{};
  String title = '';
  final id = await showModalBottomSheet<String>(
    context: c,
    isScrollControlled: true,
    useSafeArea: true,
    builder: (b) => StatefulBuilder(
      builder: (b, refresh) => SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(
          20,
          0,
          20,
          24 + MediaQuery.viewInsetsOf(b).bottom,
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            const Text(
              'New group',
              style: TextStyle(fontWeight: FontWeight.bold, fontSize: 22),
            ),
            const Text('Choose at least two friends.', style: small),
            const SizedBox(height: 8),
            TextField(
              maxLength: 48,
              decoration: const InputDecoration(hintText: 'Group name'),
              onChanged: (v) => refresh(() => title = v),
            ),
            for (final u in users)
              CheckboxListTile(
                value: selected.contains(u),
                secondary: portrait(u, 32),
                title: Text(s.names[u]!),
                subtitle: s.unavailable(u)
                    ? const Text('Blocked · unblock in Profile to add')
                    : s.direct(u) == null
                    ? const Text('Add as a friend in Profile first')
                    : null,
                onChanged: s.direct(u) == null
                    ? null
                    : (v) => refresh(() {
                        if (v == true) {
                          selected.add(u);
                        } else {
                          selected.remove(u);
                        }
                      }),
              ),
            FilledButton(
              onPressed: title.trim().isEmpty || selected.length < 2
                  ? null
                  : () => Navigator.pop(b, s.createGroup(title, selected)),
              child: const Text('Create group'),
            ),
          ],
        ),
      ),
    ),
  );
  if (id != null && c.mounted) {
    s.setFilter('All');
    openChat(c, s, id);
  }
}

typedef Option = (IconData, String, VoidCallback);
void sheet(BuildContext c, String title, List<Option> items) {
  showModalBottomSheet<void>(
    context: c,
    useSafeArea: true,
    isScrollControlled: true,
    builder: (b) => SafeArea(
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(18, 0, 18, 12),
              child: line(title, bold),
            ),
            for (final (icon, label, action) in items)
              ListTile(
                leading: Icon(icon, color: mint),
                title: Text(label),
                onTap: () {
                  Navigator.pop(b);
                  action();
                },
              ),
          ],
        ),
      ),
    ),
  );
}

void muteMenu(BuildContext c, OrbitStore s, Room r) {
  sheet(c, 'Mute ${s.title(r)}', [
    (
      Icons.volume_off_outlined,
      'Mute for 1 hour',
      () => s.muteFor(r.id, const Duration(hours: 1)),
    ),
    (
      Icons.volume_off_outlined,
      'Mute for 8 hours',
      () => s.muteFor(r.id, const Duration(hours: 8)),
    ),
    (
      Icons.volume_off_outlined,
      'Mute for 1 week',
      () => s.muteFor(r.id, const Duration(days: 7)),
    ),
    if (s.muted(r.id))
      (Icons.volume_up_outlined, 'Unmute', () => s.unmute(r.id)),
  ]);
}

void roomMenu(BuildContext c, OrbitStore s, Room r) {
  final id = r.id;
  sheet(c, s.title(r), [
    if (s.connected && r.group && s.phone!.active == id)
      (Icons.group_outlined, 'Group members', () => groupMembers(c, s, r)),
    (
      Icons.push_pin_outlined,
      s.pinned(id) ? 'Unpin' : 'Pin to top',
      () => s.pin(id),
    ),
    (
      Icons.archive_outlined,
      s.archived(id) ? 'Unarchive' : 'Archive',
      () => s.setArchived(id, !s.archived(id)),
    ),
    (
      Icons.volume_off_outlined,
      s.muted(id)
          ? 'Unmute${s.muteUntil(id) != null ? ' (muted until ${formatWhen(s.muteUntil(id)!)})' : ''}'
          : 'Mute…',
      () => s.muted(id) ? s.unmute(id) : muteMenu(c, s, r),
    ),
  ]);
}

void threadMenu(BuildContext c, OrbitStore s, Room r) {
  final ui = s.networkUi;
  sheet(c, s.title(r), [
    if (s.connected && r.group && s.phone!.active == r.id)
      (Icons.group_outlined, 'Group members', () => groupMembers(c, s, r)),
    (
      Icons.visibility_outlined,
      ui.presenceVisible
          ? 'Hide my online status'
          : 'Show my online status (off by default)',
      () => ui.setPresenceVisible(!ui.presenceVisible),
    ),
    (
      Icons.schedule_send_outlined,
      'Scheduled messages (Experimental)',
      () => openScheduled(c, s),
    ),
    (
      Icons.push_pin_outlined,
      s.pinned(r.id) ? 'Unpin' : 'Pin to top',
      () => s.pin(r.id),
    ),
    (
      Icons.archive_outlined,
      s.archived(r.id) ? 'Unarchive' : 'Archive',
      () => s.setArchived(r.id, !s.archived(r.id)),
    ),
    (
      Icons.volume_off_outlined,
      s.muted(r.id) ? 'Unmute' : 'Mute…',
      () => s.muted(r.id) ? s.unmute(r.id) : muteMenu(c, s, r),
    ),
  ]);
}

void openScheduled(BuildContext c, OrbitStore s) {
  if (!s.networkUi.isLocal) s.networkUi.refreshScheduled();
  Navigator.push(
    c,
    MaterialPageRoute<void>(
      builder: (_) => ScheduledListScreen(
        controller: s.networkUi,
        roomNames: {for (final r in s.inbox) r.id: s.title(r)},
      ),
    ),
  );
}

class Thread extends ConsumerStatefulWidget {
  final String id;
  const Thread(this.id, {super.key});
  @override
  ConsumerState<Thread> createState() => _ThreadState();
}

class _ThreadState extends ConsumerState<Thread> {
  final field = TextEditingController(), scroll = ScrollController();
  final focus = FocusNode();
  String? reply, edit;
  String? sendError;
  bool sending = false;

  /// M04 CP2 selection mode (message ids) and jump-to-latest state.
  final _selected = <String>{};

  /// MA18: render window over long threads + search-jump highlight.
  final _window = ThreadWindow();
  String? _highlight;
  bool _showJump = false;
  int? _countWhenScrolledUp;
  bool get _selecting => _selected.isNotEmpty;
  late final AppLifecycleListener lifecycle;
  NetworkUiController? _ui;
  String get id => widget.id;
  @override
  void initState() {
    super.initState();
    final s = ref.read(storeProvider);
    field.text = s.draft(id);
    _ui = s.networkUi
      ..configure(room: id, me: s.me, names: s.names)
      ..addListener(_onNetworkUi);
    lifecycle = AppLifecycleListener(onInactive: s.flush);
    scroll.addListener(_onScroll);
    focus.addListener(() {
      if (focus.hasFocus && scroll.hasClients) {
        // Let the keyboard inset settle, then pin to the latest message.
        Future.delayed(const Duration(milliseconds: 250), () {
          if (mounted && scroll.hasClients) {
            if (MediaQuery.disableAnimationsOf(context)) {
              scroll.jumpTo(0);
            } else {
              scroll.animateTo(
                0,
                duration: const Duration(milliseconds: 200),
                curve: Curves.easeOut,
              );
            }
          }
        });
      }
    });
  }

  void _onNetworkUi() {
    if (mounted) setState(() {});
  }

  /// Reverse list: offset 0 is the newest message. Show the
  /// jump-to-latest pill once scrolled well away from it, and
  /// remember the message count then so arrivals can be badged.
  void _onScroll() {
    if (!scroll.hasClients) return;
    final away = scroll.offset > 240;
    if (away == _showJump) return;
    setState(() {
      _showJump = away;
      _countWhenScrolledUp = away
          ? ref.read(storeProvider).messages(id).length
          : null;
    });
  }

  void _jumpToLatest() {
    if (!scroll.hasClients) return;
    if (MediaQuery.disableAnimationsOf(context)) {
      scroll.jumpTo(0);
    } else {
      scroll.animateTo(
        0,
        duration: const Duration(milliseconds: 280),
        curve: Curves.easeOut,
      );
    }
  }

  void _toggleSelected(String messageId) {
    setState(() {
      if (!_selected.remove(messageId)) _selected.add(messageId);
    });
  }

  Future<void> _copyMessages(OrbitStore s, List<Message> messages) async {
    if (messages.isEmpty) return;
    await Clipboard.setData(
      ClipboardData(text: copyTextFor(messages, s.names)),
    );
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(
          messages.length == 1
              ? 'Message copied'
              : '${messages.length} messages copied',
        ),
      ),
    );
  }

  /// MA18 forward: sends a copy to the chosen chat, marked as
  /// forwarded. Connected mode queues through the durable outbox
  /// with the target room's current roster revision; a stale rev
  /// fails honestly instead of claiming delivery.
  Future<void> _forward(OrbitStore s, Message m) async {
    final targets = s.inbox.where((r) => r.id != id).toList();
    if (targets.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('No other chat to forward to.')),
      );
      return;
    }
    final target = await showModalBottomSheet<Room>(
      context: context,
      useSafeArea: true,
      builder: (b) => SafeArea(
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Padding(
                padding: EdgeInsets.fromLTRB(18, 0, 18, 12),
                child: Text(
                  'Forward to…',
                  style: TextStyle(fontWeight: FontWeight.bold),
                ),
              ),
              for (final r in targets)
                ListTile(
                  leading: portrait(
                    r.group ? r.id : s.avatar(s.peer(r) ?? r.id),
                    32,
                  ),
                  title: Text(s.title(r)),
                  onTap: () => Navigator.pop(b, r),
                ),
            ],
          ),
        ),
      ),
    );
    if (target == null || !mounted) return;
    final text = 'Forwarded:\n${m.text}';
    var ok = false;
    if (s.connected) {
      final rev = s.serverRooms[target.id]?['rev'];
      if (rev is int) {
        try {
          await s.phone!.client.enqueue(target.id, rev, text);
          s.synchronize();
          ok = true;
        } catch (_) {
          ok = false;
        }
      }
    } else {
      ok = s.send(target.id, text);
    }
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(
          ok
              ? (s.connected
                    ? 'Forward queued for ${s.title(target)}'
                    : 'Forwarded to ${s.title(target)} (local preview)')
              : 'Could not forward. Nothing was sent.',
        ),
      ),
    );
  }

  /// MA18 in-thread search: results newest first; tapping expands
  /// the window to the match and highlights it.
  Future<void> _search(OrbitStore s) async {
    final all = s.messages(id);
    final picked = await showModalBottomSheet<Message>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (b) {
        var query = '';
        return StatefulBuilder(
          builder: (b, refresh) {
            final results = searchMessages(all, query);
            return Padding(
              padding: EdgeInsets.fromLTRB(
                16,
                0,
                16,
                16 + MediaQuery.viewInsetsOf(b).bottom,
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  TextField(
                    autofocus: true,
                    decoration: const InputDecoration(
                      hintText: 'Search this chat',
                      prefixIcon: Icon(Icons.search),
                    ),
                    onChanged: (v) => refresh(() => query = v),
                  ),
                  if (query.trim().isNotEmpty && results.isEmpty)
                    const Padding(
                      padding: EdgeInsets.all(16),
                      child: Text('No matches in this chat.'),
                    ),
                  Flexible(
                    child: ListView.builder(
                      shrinkWrap: true,
                      itemCount: results.length,
                      itemBuilder: (_, i) {
                        final m = results[i];
                        return ListTile(
                          title: Text(
                            m.text,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                          ),
                          subtitle: Text(s.names[m.from] ?? ''),
                          onTap: () => Navigator.pop(b, m),
                        );
                      },
                    ),
                  ),
                ],
              ),
            );
          },
        );
      },
    );
    if (picked == null || !mounted) return;
    final reversed = s.messages(id).reversed.toList();
    final index = reversed.indexWhere((m) => m.id == picked.id);
    if (index < 0) return;
    setState(() {
      _window.ensureVisible(index);
      _highlight = picked.id;
    });
  }

  @override
  void dispose() {
    scroll.removeListener(_onScroll);
    _ui?.removeListener(_onNetworkUi);
    _ui?.clearTypingNow();
    lifecycle.dispose();
    scroll.dispose();
    focus.dispose();
    field.dispose();
    super.dispose();
  }

  void endMode(OrbitStore s) {
    if (edit != null) field.text = s.draft(id);
    setState(() {
      edit = null;
      reply = null;
      sendError = null;
    });
  }

  Future<void> submit(OrbitStore s) async {
    if (sending) return;
    if (s.connected) {
      final text = field.text.trim();
      final current = s.phone!.current;
      if (text.isEmpty || current == null || current['room'] != id) return;
      if (text.runes.length > OrbitStore.maxRunes ||
          utf8.encode(text).length > 8192) {
        setState(
          () => sendError =
              'Shorten the message to 4,000 characters and 8,192 bytes.',
        );
        return;
      }
      final target = reply;
      setState(() => sending = true);
      try {
        await s.phone!.send(id, current['rev'], text, reply: target);
        if (!mounted) return;
        if (field.text.trim() == text) {
          field.clear();
          s.type(id, '');
          _ui?.clearTypingNow();
        }
        if (target == reply) reply = null;
        sendError = null;
        if (scroll.hasClients) scroll.jumpTo(0);
      } catch (e) {
        if (!mounted) return;
        sendError = e is DeliveryFailure && e.code == 'queue_full'
            ? 'Queue full. Sync or discard an older draft.'
            : 'Could not queue. Your text is kept here.';
      } finally {
        if (mounted) setState(() => sending = false);
      }
      return;
    }
    final editing = edit != null;
    if (editing
        ? s.revise(edit!, field.text)
        : s.send(id, field.text, reply: reply)) {
      if (!editing) {
        field.clear();
        _ui?.clearTypingNow();
      }
      sendError = null;
      endMode(s);
      if (!editing && scroll.hasClients) {
        if (MediaQuery.disableAnimationsOf(context)) {
          scroll.jumpTo(0);
        } else {
          scroll.animateTo(
            0,
            duration: const Duration(milliseconds: 200),
            curve: Curves.easeOut,
          );
        }
      }
    } else if (field.text.isNotEmpty) {
      // Failed-send state: text and its pending client id are kept,
      // so Retry can never duplicate the message.
      setState(
        () => sendError = field.text.trim().runes.length > OrbitStore.maxRunes
            ? 'Message is too long (max 4,000 characters).'
            : 'Not sent. Your text is kept here.',
      );
    }
  }

  Future<void> scheduleSubmit(OrbitStore s) async {
    final text = field.text.trim();
    if (edit != null || text.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Type a message first, then long-press send to schedule it (Experimental).',
          ),
        ),
      );
      return;
    }
    final when = await showSchedulePicker(context);
    if (when == null || !mounted) return;
    final ok = await s.networkUi.scheduleMessage(
      room: id,
      text: text,
      sendAt: when,
      reply: reply,
    );
    if (!mounted) return;
    if (ok) {
      // Clear only on success; errors keep the text in the composer.
      if (field.text.trim() == text) {
        field.clear();
        s.type(id, '');
        _ui?.clearTypingNow();
      }
      setState(() => reply = null);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            'Scheduled (Experimental) for ${formatWhen(when)}'
            '${s.networkUi.isLocal ? ' · local preview only' : ''}',
          ),
        ),
      );
    }
  }

  void actions(OrbitStore s, Message m) {
    if (s.queued.containsKey(m.id)) {
      final clientId = s.queued[m.id]!;
      sheet(context, 'Pending message', [
        (Icons.copy, 'Copy', () => _copyMessages(s, [m])),
        if (s.delivery[m.id] != 'Review required')
          (Icons.sync, 'Retry sync', s.phone!.refresh),
        (
          Icons.delete_outline,
          'Discard queued message',
          () async {
            try {
              await s.phone!.client.discard(clientId);
              s.synchronize();
              await s.phone!.refresh();
            } catch (_) {
              if (mounted)
                setState(
                  () => sendError = 'Cannot discard. Check device storage.',
                );
            }
          },
        ),
      ]);
      return;
    }
    sheet(context, s.names[m.from]!, [
      (
        Icons.reply,
        'Reply',
        () {
          endMode(s);
          setState(() => reply = m.id);
          focus.requestFocus();
        },
      ),
      (
        Icons.favorite_border,
        s.hearts(m.id).contains(s.me) ? 'Remove heart' : 'Heart',
        () => react(s, m),
      ),
      (
        Icons.bookmark_border,
        s.saved(m.id) ? 'Unsave' : 'Save',
        () => s.bookmark(m.id),
      ),
      (Icons.copy, 'Copy', () => _copyMessages(s, [m])),
      (Icons.forward_outlined, 'Forward…', () => _forward(s, m)),
      (
        Icons.visibility_off_outlined,
        'Delete for me',
        () {
          if (reply == m.id || edit == m.id) endMode(s);
          s.deleteForMe(m.id);
        },
      ),
      (
        Icons.check_circle_outline,
        'Select',
        () => setState(() => _selected.add(m.id)),
      ),
      if (s.connected && m.from == s.me) ...[
        (
          Icons.edit_outlined,
          'Edit — not wired in USB lab yet',
          () => ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text(
                'The backend edit operation exists, but this USB lab '
                'client has no edit wrapper yet. Nothing was changed.',
              ),
            ),
          ),
        ),
        (
          Icons.delete_outline,
          'Delete for everyone — not wired in USB lab yet',
          () => ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text(
                'The backend delete operation exists, but this USB '
                'lab client has no delete wrapper yet. Use Delete '
                'for me to hide it on this device.',
              ),
            ),
          ),
        ),
      ],
      if (!s.connected && m.from == s.me) ...[
        (
          Icons.edit_outlined,
          'Edit',
          () {
            setState(() {
              reply = null;
              edit = m.id;
              field.text = m.text;
            });
            focus.requestFocus();
          },
        ),
        (
          Icons.delete_outline,
          'Delete for everyone',
          () async {
            if (await confirm(
                  context,
                  'Delete for everyone?',
                  'Remove this message for every sample profile?',
                  'Delete',
                ) &&
                mounted) {
              if (reply == m.id || edit == m.id) endMode(s);
              s.remove(m.id);
            }
          },
        ),
      ],
    ]);
  }

  final _reacting = <String>{};

  Future<void> react(OrbitStore s, Message m) async {
    if (!s.connected) {
      s.react(m.id);
      return;
    }
    final room = s.serverRooms[id];
    if (room == null || s.queued.containsKey(m.id) || !_reacting.add(m.id))
      return;
    try {
      await s.phone!.setHeart(
        id,
        room['rev'],
        m.id,
        !s.hearts(m.id).contains(s.me),
      );
    } catch (_) {
      if (mounted && s.phone!.active == id) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Could not confirm reaction. Sync to check.'),
          ),
        );
        await s.phone!.refresh();
      }
    } finally {
      _reacting.remove(m.id);
    }
  }

  Widget bubble(
    OrbitStore s,
    Message m,
    bool group, {
    bool newest = false,
    GroupPosition position = GroupPosition.single,
    bool showDay = false,
  }) {
    final mine = m.from == s.me;
    final quote = s.message(m.reply);
    final pending = s.queued.containsKey(m.id);
    final status = s.delivery[m.id];
    void replyTo() {
      endMode(s);
      setState(() => reply = m.id);
      focus.requestFocus();
    }

    return Column(
      key: ValueKey(m.id),
      children: [
        if (showDay) DayDivider(dayLabelFor(m.time, s.clock())),
        MessageEntrance(
          animate: newest,
          child: MessageBubble(
            text: m.text,
            mine: mine,
            senderName: group && !mine ? s.names[m.from] : null,
            senderColor: AddaTokens.of(
              context,
            ).senderColor(s.names[m.from] ?? m.from),
            timeLabel: timeOf(context, m),
            receipt: switch (receiptFor(
              mine: mine,
              connected: s.connected,
              delivery: status,
            )) {
              null => null,
              final r => ReceiptChip(state: r.state, label: r.label),
            },
            selected: _selected.contains(m.id) || _highlight == m.id,
            onTap: _selecting ? () => _toggleSelected(m.id) : null,
            edited: m.edited,
            quote: m.reply == null
                ? null
                : QuoteData(
                    senderName: quote == null
                        ? 'Deleted'
                        : (s.names[quote.from] ?? ''),
                    text: quote?.text ?? 'Message deleted',
                  ),
            heartCount: s.hearts(m.id).length,
            heartedByMe: s.hearts(m.id).contains(s.me),
            saved: s.saved(m.id),
            media: m.lake ? lake() : null,
            mediaLabel: m.lake ? 'Sailboat at sunset' : null,
            position: position,
            avatar: group && !mine ? portrait(s.avatar(m.from), 30) : null,
            onReply: pending || _selecting ? null : replyTo,
            onActions: _selecting
                ? () => _toggleSelected(m.id)
                : () => actions(s, m),
            onHeart: pending || _selecting ? null : () => react(s, m),
          ),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final s = ref.watch(storeProvider), r = s.room(id);
    if (r == null)
      return Scaffold(
        appBar: AppBar(),
        body: const Center(child: Text('Chat unavailable')),
      );
    final items = s.messages(id).reversed.toList();
    final ui = s.networkUi;
    final peer = r.group ? null : s.peer(r);
    final typing = ui.typingLabel;
    final newSinceScrollUp = _showJump && _countWhenScrolledUp != null
        ? (items.length > _countWhenScrolledUp!
              ? items.length - _countWhenScrolledUp!
              : 0)
        : 0;
    return PopScope(
      // Back exits selection mode first instead of leaving the chat.
      canPop: !_selecting,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop && _selecting) setState(_selected.clear);
      },
      child: Scaffold(
        appBar: AppBar(
          leading: s.connected
              ? IconButton(
                  tooltip: 'Chats',
                  icon: const Icon(Icons.arrow_back),
                  onPressed: () => s.phone!.select(null),
                )
              : null,
          titleSpacing: 0,
          title: Row(
            children: [
              AvatarWithOnline(
                online: ui.isOnline(peer),
                child: portrait(r.group ? r.id : s.avatar(peer ?? r.id), 36),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    line(
                      s.title(r),
                      const TextStyle(
                        fontSize: 17,
                        fontWeight: FontWeight.bold,
                      ),
                    ),
                    line(
                      typing ??
                          (ui.isOnline(peer)
                              ? 'Online'
                              : s.connected
                              ? '${s.phone!.status} · ${r.members.length} people'
                              : r.group
                              ? '${r.members.length} friends · Local only'
                              : 'Local only'),
                      small,
                    ),
                  ],
                ),
              ),
            ],
          ),
          actions: [
            if (!r.group && peer != null) ...[
              IconButton(
                tooltip: 'Voice call (signalling only)',
                onPressed: () => startOutgoingCall(
                  context,
                  controller: ui,
                  calleeId: peer,
                  calleeName: s.names[peer] ?? peer,
                  video: false,
                  avatar: portrait(s.avatar(peer), 104),
                ),
                icon: const Icon(Icons.call_outlined),
              ),
              IconButton(
                tooltip: 'Video call (signalling only)',
                onPressed: () => startOutgoingCall(
                  context,
                  controller: ui,
                  calleeId: peer,
                  calleeName: s.names[peer] ?? peer,
                  video: true,
                  avatar: portrait(s.avatar(peer), 104),
                ),
                icon: const Icon(Icons.videocam_outlined),
              ),
            ],
            IconButton(
              tooltip: 'Search this chat',
              onPressed: () => _search(s),
              icon: const Icon(Icons.search),
            ),
            if (s.connected)
              IconButton(
                tooltip: 'Retry sync',
                onPressed: s.phone!.refresh,
                icon: const Icon(Icons.sync),
              ),
            IconButton(
              tooltip: 'Chat settings',
              onPressed: () => threadMenu(context, s, r),
              icon: const Icon(Icons.more_horiz),
            ),
          ],
        ),
        body: SafeArea(
          top: false,
          child: LayoutBuilder(
            builder: (context, space) {
              final compact = space.maxHeight < 390;
              return Column(
                children: [
                  if (_selecting)
                    SelectionBar(
                      count: _selected.length,
                      onClose: () => setState(_selected.clear),
                      onCopy: () async {
                        final chosen = [
                          for (final m in s.messages(id))
                            if (_selected.contains(m.id)) m,
                        ];
                        await _copyMessages(s, chosen);
                        if (mounted) setState(_selected.clear);
                      },
                    ),
                  if (s.connected && r.group && !compact)
                    if (s.plans[id] != null)
                      linkedPlan(context, s, s.plans[id]!)
                    else
                      TextButton.icon(
                        onPressed: () => proposePlan(context, s, id),
                        icon: const Icon(Icons.event_outlined),
                        label: const Text('Plan a meetup'),
                      ),
                  if (id == 'friday' && !compact)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(12, 0, 12, 6),
                      child: MeetupCard(
                        title: 'Chikli Lake',
                        timeLabel: '5 PM',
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
                    ),
                  Expanded(
                    child: Stack(
                      children: [
                        Positioned.fill(
                          child: items.isEmpty && r.group
                              ? const Center(child: Text('Say hello 👋'))
                              : ListView.builder(
                                  controller: scroll,
                                  reverse: true,
                                  keyboardDismissBehavior:
                                      ScrollViewKeyboardDismissBehavior.onDrag,
                                  padding: const EdgeInsets.fromLTRB(
                                    12,
                                    14,
                                    12,
                                    0,
                                  ),
                                  itemCount:
                                      _window.visibleCount(items.length) +
                                      (_window.hasOlder(items.length) ? 1 : 0) +
                                      (!r.group && items.length < 8 ? 1 : 0),
                                  itemBuilder: (_, i) {
                                    final visible = _window.visibleCount(
                                      items.length,
                                    );
                                    if (_window.hasOlder(items.length) &&
                                        i == visible) {
                                      return Padding(
                                        padding: const EdgeInsets.symmetric(
                                          vertical: 8,
                                        ),
                                        child: Center(
                                          child: TextButton.icon(
                                            onPressed: () => setState(
                                              () => _window.loadOlder(
                                                items.length,
                                              ),
                                            ),
                                            icon: const Icon(
                                              Icons.history,
                                              size: 18,
                                            ),
                                            label: Text(
                                              'Load older messages '
                                              '(${items.length - visible} more)',
                                            ),
                                          ),
                                        ),
                                      );
                                    }
                                    if (!r.group && i == items.length) {
                                      final peer = s.peer(r) ?? r.id;
                                      return FriendIntroCard(
                                        avatar: portrait(s.avatar(peer), 64),
                                        name: s.names[peer] ?? peer,
                                        subtitle: s.connected
                                            ? 'Direct chat · USB lab'
                                            : 'Local preview · Sample friend on this phone',
                                      );
                                    }
                                    final m = items[i];
                                    final newer = i > 0 ? items[i - 1] : null;
                                    final older = i + 1 < items.length
                                        ? items[i + 1]
                                        : null;
                                    return bubble(
                                      s,
                                      m,
                                      r.group,
                                      newest: i == 0,
                                      position: groupPosition(
                                        sender: m.from,
                                        time: m.time,
                                        olderSender: older?.from,
                                        olderTime: older?.time,
                                        newerSender: newer?.from,
                                        newerTime: newer?.time,
                                      ),
                                      showDay: needsDaySeparator(m, older),
                                    );
                                  },
                                ),
                        ),
                        if (_showJump)
                          Positioned(
                            right: 12,
                            bottom: 12,
                            child: JumpToLatestButton(
                              newCount: newSinceScrollUp,
                              onPressed: _jumpToLatest,
                            ),
                          ),
                      ],
                    ),
                  ),
                  if (s.connected &&
                      s.unread(id) > 0 &&
                      items.isNotEmpty &&
                      !compact)
                    TextButton(
                      onPressed: () async {
                        try {
                          await s.phone!.markRead();
                        } catch (_) {
                          await s.phone!.refresh();
                        }
                      },
                      child: const Text('Mark as read'),
                    ),
                  if (edit != null || reply != null)
                    ReplyBar(
                      label: edit != null
                          ? 'Editing message'
                          : 'Reply to ${s.names[s.message(reply)?.from] ?? ''} · ${s.message(reply)?.text}',
                      onCancel: () => endMode(s),
                    ),
                  if (sendError != null)
                    SendErrorBar(message: sendError!, onRetry: () => submit(s)),
                  if (ui.error != null)
                    NetworkErrorBanner(
                      message: ui.error!,
                      onDismiss: ui.clearError,
                    ),
                  if (typing != null) TypingIndicator(label: typing),
                  OrbitComposer(
                    controller: field,
                    focusNode: focus,
                    editing: edit != null,
                    compact: compact,
                    maxRunes: OrbitStore.maxRunes,
                    onChanged: (v) {
                      if (edit == null) s.type(id, v);
                      ui.onComposerChanged(v);
                    },
                    onSubmit: sending ? null : () => submit(s),
                    onLongPressSubmit: sending ? null : () => scheduleSubmit(s),
                    leading: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        IconButton(
                          tooltip: 'Attach (synthetic)',
                          onPressed: () =>
                              showAttachmentFlow(context, room: id),
                          icon: const Icon(Icons.attach_file),
                        ),
                        VoiceComposerButton(
                          room: id,
                          controller: previewVoiceRecorder,
                          player: previewVoicePlayer,
                          queue: previewAttachmentQueue,
                        ),
                        IconButton(
                          tooltip: 'Magic',
                          onPressed: () => sheet(context, 'Magic', [
                            if (id == 'friday')
                              (
                                Icons.wb_twilight,
                                s.going.contains(s.me)
                                    ? 'Leave lake plan'
                                    : 'Join lake plan',
                                s.rsvp,
                              ),
                            (
                              Icons.waving_hand_outlined,
                              'Insert a wave',
                              () {
                                field.text += '👋';
                                if (edit == null) s.type(id, field.text);
                                focus.requestFocus();
                              },
                            ),
                            (
                              Icons.schedule_send_outlined,
                              'Scheduled messages (Experimental)',
                              () => openScheduled(context, s),
                            ),
                            (
                              Icons.push_pin_outlined,
                              s.pinned(id) ? 'Unpin' : 'Pin to top',
                              () => s.pin(id),
                            ),
                            (
                              Icons.volume_off,
                              s.muted(id) ? 'Unmute' : 'Mute',
                              () => s.mute(id),
                            ),
                          ]),
                          icon: const Icon(Icons.auto_awesome, color: lilac),
                        ),
                      ],
                    ),
                  ),
                ],
              );
            },
          ),
        ),
      ),
    );
  }
}
