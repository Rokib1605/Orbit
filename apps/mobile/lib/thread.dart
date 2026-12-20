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

void roomMenu(BuildContext c, OrbitStore s, Room r) {
  final id = r.id;
  sheet(c, s.title(r), [
    (
      Icons.push_pin_outlined,
      s.pinned(id) ? 'Unpin' : 'Pin to top',
      () => s.pin(id),
    ),
    (
      Icons.volume_off_outlined,
      s.muted(id) ? 'Unmute' : 'Mute',
      () => s.mute(id),
    ),
  ]);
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
  late final AppLifecycleListener lifecycle;
  String get id => widget.id;
  @override
  void initState() {
    super.initState();
    final s = ref.read(storeProvider);
    field.text = s.draft(id);
    lifecycle = AppLifecycleListener(onInactive: s.flush);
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

  @override
  void dispose() {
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
      if (!editing) field.clear();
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

  void actions(OrbitStore s, Message m) {
    if (s.queued.containsKey(m.id)) {
      final clientId = s.queued[m.id]!;
      sheet(context, 'Pending message', [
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
      if (!s.connected)
        (
          Icons.favorite_border,
          s.hearts(m.id).contains(s.me) ? 'Remove heart' : 'Heart',
          () => s.react(m.id),
        ),
      (
        Icons.bookmark_border,
        s.saved(m.id) ? 'Unsave' : 'Save',
        () => s.bookmark(m.id),
      ),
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
          'Delete',
          () async {
            if (await confirm(
                  context,
                  'Delete message?',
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

  Widget bubble(OrbitStore s, Message m, bool group, {bool newest = false}) {
    final mine = m.from == s.me;
    final quote = s.message(m.reply), hearts = s.hearts(m.id);
    final tint = mine ? const Color(0xff193e39) : panel;
    final row = Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Row(
        mainAxisAlignment: mine
            ? MainAxisAlignment.end
            : MainAxisAlignment.start,
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          if (!mine && group) ...[
            portrait(s.avatar(m.from), 30),
            const SizedBox(width: 7),
          ],
          if (mine)
            IconButton(
              tooltip: 'Message actions',
              visualDensity: VisualDensity.compact,
              constraints: const BoxConstraints.tightFor(width: 36, height: 44),
              icon: const Icon(Icons.expand_more, size: 20, color: muted),
              onPressed: () => actions(s, m),
            ),
          Flexible(
            fit: FlexFit.loose,
            child: Semantics(
              label: '${s.names[m.from] ?? ''}: ${m.text}',
              customSemanticsActions: {
                if (!s.queued.containsKey(m.id))
                  CustomSemanticsAction(label: 'Reply'): () {
                    endMode(s);
                    setState(() => reply = m.id);
                    focus.requestFocus();
                  },
                CustomSemanticsAction(label: 'Message actions'): () =>
                    actions(s, m),
              },
              child: GestureDetector(
                onLongPress: () {
                  HapticFeedback.selectionClick();
                  actions(s, m);
                },
                onDoubleTap: s.connected
                    ? null
                    : () {
                        HapticFeedback.selectionClick();
                        s.react(m.id);
                      },
                child: Container(
                  constraints: BoxConstraints(
                    maxWidth: MediaQuery.sizeOf(context).width * .74,
                  ),
                  decoration: BoxDecoration(
                    color: tint,
                    borderRadius: BorderRadius.only(
                      topLeft: const Radius.circular(20),
                      topRight: const Radius.circular(20),
                      bottomLeft: Radius.circular(mine ? 20 : 5),
                      bottomRight: Radius.circular(mine ? 5 : 20),
                    ),
                  ),
                  padding: const EdgeInsets.fromLTRB(13, 9, 13, 7),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      if (group && !mine)
                        Text(
                          s.names[m.from]!,
                          style: TextStyle(
                            color: tones[s.avatar(m.from)],
                            fontWeight: FontWeight.w700,
                            fontSize: 13,
                          ),
                        ),
                      if (m.reply != null)
                        Container(
                          decoration: const BoxDecoration(
                            border: Border(
                              left: BorderSide(color: lilac, width: 2),
                            ),
                          ),
                          margin: const EdgeInsets.symmetric(vertical: 4),
                          padding: const EdgeInsets.only(left: 8),
                          child: Text(
                            quote == null
                                ? 'Message deleted'
                                : '${s.names[quote.from]} · ${quote.text}',
                            style: small,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                      if (m.lake)
                        Padding(
                          padding: const EdgeInsets.symmetric(vertical: 6),
                          child: Semantics(
                            label: 'Sailboat at sunset',
                            image: true,
                            child: lake(),
                          ),
                        ),
                      Text(
                        m.text,
                        style: const TextStyle(fontSize: 16, height: 1.35),
                      ),
                      const SizedBox(height: 4),
                      Wrap(
                        spacing: 6,
                        crossAxisAlignment: WrapCrossAlignment.center,
                        children: [
                          if (hearts.isNotEmpty)
                            Text(
                              '♥ ${hearts.length}',
                              style: const TextStyle(color: coral),
                            ),
                          if (s.delivery.containsKey(m.id))
                            Text(
                              s.delivery[m.id]!,
                              style: TextStyle(
                                fontSize: 11,
                                color: s.queued.containsKey(m.id)
                                    ? gold
                                    : muted,
                              ),
                            ),
                          if (s.saved(m.id))
                            const Icon(Icons.bookmark, size: 14, color: gold),
                          Text(
                            '${m.edited ? "Edited · " : ""}${timeOf(context, m)}',
                            style: const TextStyle(fontSize: 11, color: muted),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
          if (!mine)
            IconButton(
              tooltip: 'Message actions',
              visualDensity: VisualDensity.compact,
              constraints: const BoxConstraints.tightFor(width: 36, height: 44),
              icon: const Icon(Icons.expand_more, size: 20, color: muted),
              onPressed: () => actions(s, m),
            ),
        ],
      ),
    );
    if (!newest || MediaQuery.disableAnimationsOf(context)) return row;
    // Gentle appearance for the newest message only.
    return TweenAnimationBuilder<double>(
      tween: Tween(begin: 0, end: 1),
      duration: const Duration(milliseconds: 220),
      curve: Curves.easeOut,
      builder: (_, v, child) => Opacity(
        opacity: v,
        child: Transform.translate(
          offset: Offset(0, 8 * (1 - v)),
          child: child,
        ),
      ),
      child: row,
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
    return Scaffold(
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
            portrait(r.group ? r.id : s.avatar(s.peer(r) ?? r.id), 36),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  line(
                    s.title(r),
                    const TextStyle(fontSize: 17, fontWeight: FontWeight.bold),
                  ),
                  line(
                    s.connected
                        ? '${s.phone!.status} · ${r.members.length} people'
                        : r.group
                        ? '${r.members.length} friends · Local only'
                        : 'Local only',
                    small,
                  ),
                ],
              ),
            ),
          ],
        ),
        actions: [
          if (s.connected)
            IconButton(
              tooltip: 'Retry sync',
              onPressed: s.phone!.refresh,
              icon: const Icon(Icons.sync),
            ),
          IconButton(
            tooltip: 'Chat settings',
            onPressed: () => roomMenu(context, s, r),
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
                    child: plan(s),
                  ),
                Expanded(
                  child: items.isEmpty
                      ? const Center(child: Text('Say hello 👋'))
                      : ListView.builder(
                          controller: scroll,
                          reverse: true,
                          keyboardDismissBehavior:
                              ScrollViewKeyboardDismissBehavior.onDrag,
                          padding: const EdgeInsets.fromLTRB(12, 14, 12, 0),
                          itemCount: items.length,
                          itemBuilder: (_, i) =>
                              bubble(s, items[i], r.group, newest: i == 0),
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
                  Padding(
                    padding: const EdgeInsets.only(left: 12),
                    child: Row(
                      children: [
                        Expanded(
                          child: line(
                            edit != null
                                ? 'Editing message'
                                : 'Reply to ${s.names[s.message(reply)?.from] ?? ''} · ${s.message(reply)?.text}',
                            small,
                          ),
                        ),
                        IconButton(
                          tooltip: 'Cancel action',
                          onPressed: () => endMode(s),
                          icon: const Icon(Icons.close),
                        ),
                      ],
                    ),
                  ),
                if (sendError != null)
                  Padding(
                    padding: const EdgeInsets.fromLTRB(12, 4, 8, 0),
                    child: Row(
                      children: [
                        const Icon(Icons.error_outline, color: coral, size: 19),
                        const SizedBox(width: 8),
                        Expanded(child: Text(sendError!, style: small)),
                        TextButton(
                          onPressed: sending ? null : () => submit(s),
                          child: const Text('Retry'),
                        ),
                      ],
                    ),
                  ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(2, 4, 8, 8),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.end,
                    children: [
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
                      Expanded(
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          crossAxisAlignment: CrossAxisAlignment.end,
                          children: [
                            TextField(
                              focusNode: focus,
                              controller: field,
                              minLines: 1,
                              maxLines: compact ? 2 : 4,
                              keyboardType: TextInputType.multiline,
                              onChanged: (v) {
                                if (edit == null) s.type(id, v);
                              },
                              decoration: const InputDecoration(
                                hintText: 'Message',
                                contentPadding: EdgeInsets.symmetric(
                                  horizontal: 14,
                                  vertical: 12,
                                ),
                              ),
                            ),
                            ValueListenableBuilder<TextEditingValue>(
                              valueListenable: field,
                              builder: (_, value, _) {
                                final runes = value.text.trim().runes.length;
                                if (runes <= OrbitStore.maxRunes - 500) {
                                  return const SizedBox.shrink();
                                }
                                return Padding(
                                  padding: const EdgeInsets.only(top: 4),
                                  child: Text(
                                    '$runes / ${OrbitStore.maxRunes}',
                                    style: TextStyle(
                                      fontSize: 11,
                                      color: runes > OrbitStore.maxRunes
                                          ? coral
                                          : muted,
                                    ),
                                  ),
                                );
                              },
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(width: 6),
                      IconButton.filled(
                        tooltip: edit == null ? 'Send' : 'Apply edit',
                        onPressed: sending ? null : () => submit(s),
                        icon: Icon(
                          edit == null ? Icons.arrow_upward : Icons.check,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            );
          },
        ),
      ),
    );
  }
}
