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

  void submit(OrbitStore s) {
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
        () => s.react(m.id),
      ),
      (
        Icons.bookmark_border,
        s.saved(m.id) ? 'Unsave' : 'Save',
        () => s.bookmark(m.id),
      ),
      if (m.from == s.me) ...[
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

  String dayLabel(DateTime d) {
    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final day = DateTime(d.year, d.month, d.day);
    if (day == today) return 'Today';
    if (day == today.subtract(const Duration(days: 1))) return 'Yesterday';
    const months = [
      'Jan',
      'Feb',
      'Mar',
      'Apr',
      'May',
      'Jun',
      'Jul',
      'Aug',
      'Sep',
      'Oct',
      'Nov',
      'Dec',
    ];
    return '${d.day} ${months[d.month - 1]} ${d.year}';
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
    void replyTo() {
      endMode(s);
      setState(() => reply = m.id);
      focus.requestFocus();
    }

    return Column(
      children: [
        if (showDay) DayDivider(dayLabel(m.time)),
        MessageEntrance(
          animate: newest,
          child: MessageBubble(
            text: m.text,
            mine: mine,
            senderName: group && !mine ? s.names[m.from] : null,
            senderColor: tones[m.from] ?? mint,
            timeLabel: timeOf(context, m),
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
            avatar: group && !mine ? portrait(m.from, 30) : null,
            onReply: replyTo,
            onActions: () => actions(s, m),
            onHeart: () => s.react(m.id),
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
    return Scaffold(
      appBar: AppBar(
        titleSpacing: 0,
        title: Row(
          children: [
            portrait(r.group ? r.id : (s.peer(r) ?? r.id), 36),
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
                    r.group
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
                  child: items.isEmpty && r.group
                      ? const Center(child: Text('Say hello 👋'))
                      : ListView.builder(
                          controller: scroll,
                          reverse: true,
                          keyboardDismissBehavior:
                              ScrollViewKeyboardDismissBehavior.onDrag,
                          padding: const EdgeInsets.fromLTRB(12, 14, 12, 0),
                          itemCount:
                              items.length +
                              (!r.group && items.length < 8 ? 1 : 0),
                          itemBuilder: (_, i) {
                            if (!r.group && i == items.length) {
                              final peer = s.peer(r) ?? r.id;
                              return FriendIntroCard(
                                avatar: portrait(peer, 64),
                                name: s.names[peer] ?? peer,
                                subtitle:
                                    'Local preview · Sample friend on this phone',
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
                              showDay:
                                  older == null ||
                                  older.time.day != m.time.day ||
                                  older.time.month != m.time.month ||
                                  older.time.year != m.time.year,
                            );
                          },
                        ),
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
                OrbitComposer(
                  controller: field,
                  focusNode: focus,
                  editing: edit != null,
                  compact: compact,
                  maxRunes: OrbitStore.maxRunes,
                  onChanged: (v) {
                    if (edit == null) s.type(id, v);
                  },
                  onSubmit: () => submit(s),
                  leading: IconButton(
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
                ),
              ],
            );
          },
        ),
      ),
    );
  }
}
