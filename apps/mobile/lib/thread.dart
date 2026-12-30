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
            Text(
              chrome(c, 'New group', 'নতুন গ্রুপ'),
              style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 22),
            ),
            Text(
              chrome(
                c,
                'Choose at least two friends.',
                'অন্তত দুই বন্ধু বাছুন।',
              ),
              style: small,
            ),
            const SizedBox(height: 8),
            TextField(
              maxLength: 48,
              decoration: InputDecoration(
                hintText: chrome(c, 'Group name', 'গ্রুপের নাম'),
              ),
              // MA52: rebuild the sheet only when the Create
              // button's enabled state can change, not on
              // every keystroke of the group name.
              onChanged: (v) {
                final wasEmpty = title.trim().isEmpty;
                title = v;
                if (wasEmpty != v.trim().isEmpty) refresh(() {});
              },
            ),
            for (final u in users)
              CheckboxListTile(
                value: selected.contains(u),
                secondary: portrait(u, 32),
                title: Text(s.names[u]!),
                subtitle: s.unavailable(u)
                    ? Text(
                        chrome(
                          c,
                          'Blocked · unblock in Profile to add',
                          'ব্লক করা · যোগ করতে প্রোফাইলে আনব্লক করুন',
                        ),
                      )
                    : s.direct(u) == null
                    ? Text(
                        chrome(
                          c,
                          'Add as a friend in Profile first',
                          'আগে প্রোফাইলে বন্ধু হিসেবে যোগ করুন',
                        ),
                      )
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
              child: Text(chrome(c, 'Create group', 'গ্রুপ তৈরি করুন')),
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
  sheet(c, chrome(c, 'Mute ${s.title(r)}', '${s.title(r)} নীরব করুন'), [
    (
      Icons.volume_off_outlined,
      chrome(c, 'Mute for 1 hour', '১ ঘণ্টার জন্য নীরব করুন'),
      () => s.muteFor(r.id, const Duration(hours: 1)),
    ),
    (
      Icons.volume_off_outlined,
      chrome(c, 'Mute for 8 hours', '৮ ঘণ্টার জন্য নীরব করুন'),
      () => s.muteFor(r.id, const Duration(hours: 8)),
    ),
    (
      Icons.volume_off_outlined,
      chrome(c, 'Mute for 1 week', '১ সপ্তাহের জন্য নীরব করুন'),
      () => s.muteFor(r.id, const Duration(days: 7)),
    ),
    if (s.muted(r.id))
      (
        Icons.volume_up_outlined,
        chrome(c, 'Unmute', 'নীরবতা তুলুন'),
        () => s.unmute(r.id),
      ),
  ]);
}

void roomMenu(BuildContext c, OrbitStore s, Room r) {
  final id = r.id;
  sheet(c, s.title(r), [
    if (s.connected && r.group && s.phone!.active == id)
      (
        Icons.group_outlined,
        chrome(c, 'Group members', 'গ্রুপের সদস্যরা'),
        () => groupMembers(c, s, r),
      ),
    (
      Icons.push_pin_outlined,
      s.pinned(id)
          ? chrome(c, 'Unpin', 'পিন তুলুন')
          : chrome(c, 'Pin to top', 'উপরে পিন করুন'),
      () => s.pin(id),
    ),
    (
      Icons.archive_outlined,
      s.archived(id)
          ? chrome(c, 'Unarchive', 'আর্কাইভ থেকে তুলুন')
          : chrome(c, 'Archive', 'আর্কাইভ করুন'),
      () => s.setArchived(id, !s.archived(id)),
    ),
    (
      Icons.volume_off_outlined,
      s.muted(id)
          ? chrome(
              c,
              'Unmute${s.muteUntil(id) != null ? ' (muted until ${formatWhen(s.muteUntil(id)!)})' : ''}',
              'নীরবতা তুলুন${s.muteUntil(id) != null ? ' (${formatWhen(s.muteUntil(id)!, bangla: true)} পর্যন্ত নীরব)' : ''}',
            )
          : chrome(c, 'Mute…', 'নীরব করুন…'),
      () => s.muted(id) ? s.unmute(id) : muteMenu(c, s, r),
    ),
  ]);
}

void threadMenu(BuildContext c, OrbitStore s, Room r) {
  final ui = s.networkUi;
  sheet(c, s.title(r), [
    if (s.connected && r.group && s.phone!.active == r.id)
      (
        Icons.group_outlined,
        chrome(c, 'Group members', 'গ্রুপের সদস্যরা'),
        () => groupMembers(c, s, r),
      ),
    (
      Icons.visibility_outlined,
      ui.presenceVisible
          ? chrome(c, 'Hide my online status', 'আমার অনলাইন অবস্থা লুকান')
          : chrome(
              c,
              'Show my online status (off by default)',
              'আমার অনলাইন অবস্থা দেখান (ডিফল্টভাবে বন্ধ)',
            ),
      () => ui.setPresenceVisible(!ui.presenceVisible),
    ),
    (
      Icons.schedule_send_outlined,
      chrome(
        c,
        'Scheduled messages (Experimental)',
        'নির্ধারিত বার্তা (পরীক্ষামূলক)',
      ),
      () => openScheduled(c, s),
    ),
    (
      Icons.push_pin_outlined,
      s.pinned(r.id)
          ? chrome(c, 'Unpin', 'পিন তুলুন')
          : chrome(c, 'Pin to top', 'উপরে পিন করুন'),
      () => s.pin(r.id),
    ),
    (
      Icons.archive_outlined,
      s.archived(r.id)
          ? chrome(c, 'Unarchive', 'আর্কাইভ থেকে তুলুন')
          : chrome(c, 'Archive', 'আর্কাইভ করুন'),
      () => s.setArchived(r.id, !s.archived(r.id)),
    ),
    (
      Icons.volume_off_outlined,
      s.muted(r.id)
          ? chrome(c, 'Unmute', 'নীরবতা তুলুন')
          : chrome(c, 'Mute…', 'নীরব করুন…'),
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
  String? sendErrorCode;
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

  @override
  void didUpdateWidget(Thread old) {
    super.didUpdateWidget(old);
    if (old.id == widget.id) return;
    // MA53: a reused Thread state for another room must not
    // keep the old room's draft/typing/selection.
    final s = ref.read(storeProvider);
    field.text = s.draft(id);
    reply = null;
    edit = null;
    sendErrorCode = null;
    _selected.clear();
    _ui?.configure(room: id, me: s.me, names: s.names);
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
              ? chrome(context, 'Message copied', 'বার্তা কপি হয়েছে')
              : chrome(
                  context,
                  '${messages.length} messages copied',
                  '${localizedDigits(context, messages.length)}টি বার্তা কপি হয়েছে',
                ),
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
        SnackBar(
          content: Text(
            chrome(
              context,
              'No other chat to forward to.',
              'ফরোয়ার্ড করার মতো অন্য চ্যাট নেই।',
            ),
          ),
        ),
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
              Padding(
                padding: const EdgeInsets.fromLTRB(18, 0, 18, 12),
                child: Text(
                  chrome(context, 'Forward to…', 'ফরোয়ার্ড করুন…'),
                  style: const TextStyle(fontWeight: FontWeight.bold),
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
                    ? chrome(
                        context,
                        'Forward queued for ${s.title(target)}',
                        '${s.title(target)}-এর জন্য ফরোয়ার্ড সারিতে আছে',
                      )
                    : chrome(
                        context,
                        'Forwarded to ${s.title(target)} (local preview)',
                        '${s.title(target)}-এ ফরোয়ার্ড হয়েছে (লোকাল প্রিভিউ)',
                      ))
              : chrome(
                  context,
                  'Could not forward. Nothing was sent.',
                  'ফরোয়ার্ড করা যায়নি। কিছু পাঠানো হয়নি।',
                ),
        ),
      ),
    );
  }

  /// MA18 in-thread search: results newest first; tapping expands
  /// the window to the match and highlights it.
  Future<void> _search(OrbitStore s) async {
    // MA70: hidden-for-me (via messages()) and blocked-sender
    // group messages are not searchable in-thread either.
    final all = s.messages(id).where(s.searchable).toList();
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
                    // MA107: bounded query.
                    maxLength: 256,
                    decoration: InputDecoration(
                      hintText: chrome(
                        context,
                        'Search this chat',
                        'এই চ্যাটে খুঁজুন',
                      ),
                      prefixIcon: const Icon(Icons.search),
                      counterText: '',
                    ),
                    onChanged: (v) => refresh(() => query = v),
                  ),
                  // MA107/108: capped results are labelled and
                  // announced, never implied complete.
                  if (results.length >= maxThreadSearchResults)
                    Padding(
                      padding: const EdgeInsets.only(top: 8),
                      child: Semantics(
                        container: true,
                        liveRegion: true,
                        child: Text(
                          chrome(
                            context,
                            'Showing up to 100 matches — refine '
                                'your search.',
                            'সর্বোচ্চ ১০০টি মিল দেখানো হচ্ছে — '
                                'খোঁজা আরও নির্দিষ্ট করুন।',
                          ),
                          style: const TextStyle(fontSize: 12),
                        ),
                      ),
                    ),
                  if (query.trim().isNotEmpty && results.isEmpty)
                    Padding(
                      padding: const EdgeInsets.all(16),
                      child: Text(
                        chrome(
                          context,
                          'No matches in this chat.',
                          'এই চ্যাটে কোনো মিল নেই।',
                        ),
                      ),
                    ),
                  Flexible(
                    child: ListView.builder(
                      shrinkWrap: true,
                      itemCount: results.length,
                      itemBuilder: (_, i) {
                        final m = results[i];
                        return ListTile(
                          minTileHeight: 48,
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
      sendErrorCode = null;
    });
  }

  Future<void> submit(OrbitStore s) async {
    if (sending) return;
    if (s.connected) {
      // MA71: capture the room — completion after a room
      // switch must not clear the new room's draft (even when
      // its text coincidentally matches) or reply state.
      final sendRoom = id;
      final text = field.text.trim();
      final current = s.phone!.current;
      if (text.isEmpty || current == null || current['room'] != sendRoom) {
        return;
      }
      if (text.runes.length > OrbitStore.maxRunes ||
          utf8.encode(text).length > 8192) {
        setState(() => sendErrorCode = 'too_long_bytes');
        return;
      }
      final target = reply;
      setState(() => sending = true);
      try {
        await s.phone!.send(sendRoom, current['rev'], text, reply: target);
        if (!mounted || id != sendRoom) return;
        if (field.text.trim() == text) {
          field.clear();
          s.type(sendRoom, '');
          _ui?.clearTypingNow();
        }
        if (target == reply) reply = null;
        sendErrorCode = null;
        if (scroll.hasClients) scroll.jumpTo(0);
      } catch (e) {
        if (!mounted || id != sendRoom) return;
        sendErrorCode = e is DeliveryFailure && e.code == 'queue_full'
            ? 'queue_full'
            : 'queue_failed';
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
      sendErrorCode = null;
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
        () =>
            sendErrorCode = field.text.trim().runes.length > OrbitStore.maxRunes
            ? 'too_long'
            : 'not_sent',
      );
    }
  }

  Future<void> scheduleSubmit(OrbitStore s) async {
    final sendRoom = id;
    final text = field.text.trim();
    if (edit != null || text.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            chrome(
              context,
              'Type a message first, then long-press send to schedule it (Experimental).',
              'আগে বার্তা লিখুন, তারপর নির্ধারণ করতে পাঠান বোতাম চেপে ধরে রাখুন (পরীক্ষামূলক)।',
            ),
          ),
        ),
      );
      return;
    }
    final when = await showSchedulePicker(context);
    if (when == null || !mounted || id != sendRoom) return;
    final ok = await s.networkUi.scheduleMessage(
      room: sendRoom,
      text: text,
      sendAt: when,
      reply: reply,
    );
    if (!mounted || id != sendRoom) return;
    if (ok) {
      // Clear only on success; errors keep the text in the composer.
      if (field.text.trim() == text) {
        field.clear();
        s.type(sendRoom, '');
        _ui?.clearTypingNow();
      }
      setState(() => reply = null);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            chrome(
              context,
              'Scheduled (Experimental) for ${formatWhen(when)}'
                  '${s.networkUi.isLocal ? ' · local preview only — will not send' : ' — not sent yet'}',
              '${formatWhen(when, bangla: true)}-এর জন্য নির্ধারিত (পরীক্ষামূলক)'
                  '${s.networkUi.isLocal ? ' · শুধু লোকাল প্রিভিউ — পাঠানো হবে না' : ' — এখনো পাঠানো হয়নি'}',
            ),
          ),
        ),
      );
    }
  }

  void actions(OrbitStore s, Message m) {
    if (s.queued.containsKey(m.id)) {
      final clientId = s.queued[m.id]!;
      sheet(context, chrome(context, 'Pending message', 'অপেক্ষমাণ বার্তা'), [
        (
          Icons.copy,
          chrome(context, 'Copy', 'কপি করুন'),
          () => _copyMessages(s, [m]),
        ),
        if (s.delivery[m.id] != 'Review required')
          (
            Icons.sync,
            chrome(context, 'Retry sync', 'আবার সিঙ্ক করুন'),
            s.phone!.refresh,
          ),
        (
          Icons.delete_outline,
          chrome(context, 'Discard queued message', 'সারির বার্তা ফেলে দিন'),
          () async {
            try {
              await s.phone!.client.discard(clientId);
              s.synchronize();
              await s.phone!.refresh();
            } catch (_) {
              if (mounted) setState(() => sendErrorCode = 'discard_failed');
            }
          },
        ),
      ]);
      return;
    }
    sheet(context, s.names[m.from]!, [
      (
        Icons.reply,
        chrome(context, 'Reply', 'উত্তর দিন'),
        () {
          endMode(s);
          setState(() => reply = m.id);
          focus.requestFocus();
        },
      ),
      (
        Icons.favorite_border,
        s.hearts(m.id).contains(s.me)
            ? chrome(context, 'Remove heart', 'হার্ট তুলুন')
            : chrome(context, 'Heart', 'হার্ট দিন'),
        () => react(s, m),
      ),
      (
        Icons.bookmark_border,
        s.saved(m.id)
            ? chrome(context, 'Unsave', 'সংরক্ষণ তুলুন')
            : chrome(context, 'Save', 'সংরক্ষণ করুন'),
        () => s.bookmark(m.id),
      ),
      (
        Icons.copy,
        chrome(context, 'Copy', 'কপি করুন'),
        () => _copyMessages(s, [m]),
      ),
      (
        Icons.forward_outlined,
        chrome(context, 'Forward…', 'ফরোয়ার্ড করুন…'),
        () => _forward(s, m),
      ),
      (
        Icons.visibility_off_outlined,
        chrome(context, 'Delete for me', 'আমার জন্য মুছুন'),
        () {
          if (reply == m.id || edit == m.id) endMode(s);
          s.deleteForMe(m.id);
        },
      ),
      (
        Icons.check_circle_outline,
        chrome(context, 'Select', 'বাছুন'),
        () => setState(() => _selected.add(m.id)),
      ),
      if (s.connected && m.from == s.me) ...[
        (
          Icons.edit_outlined,
          chrome(
            context,
            'Edit — not wired in USB lab yet',
            'সম্পাদনা — USB ল্যাবে এখনো যুক্ত নয়',
          ),
          () => ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text(
                chrome(
                  context,
                  'The backend edit operation exists, but this USB lab '
                      'client has no edit wrapper yet. Nothing was changed.',
                  'ব্যাকএন্ডে সম্পাদনার সুবিধা আছে, কিন্তু এই USB ল্যাব '
                      'ক্লায়েন্টে এখনো সম্পাদনার মোড়ক নেই। কিছু বদলায়নি।',
                ),
              ),
            ),
          ),
        ),
        (
          Icons.delete_outline,
          chrome(
            context,
            'Delete for everyone — not wired in USB lab yet',
            'সবার জন্য মুছুন — USB ল্যাবে এখনো যুক্ত নয়',
          ),
          () => ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text(
                chrome(
                  context,
                  'The backend delete operation exists, but this USB '
                      'lab client has no delete wrapper yet. Use Delete '
                      'for me to hide it on this device.',
                  'ব্যাকএন্ডে মোছার সুবিধা আছে, কিন্তু এই USB ল্যাব '
                      'ক্লায়েন্টে এখনো মোছার মোড়ক নেই। এই ডিভাইসে লুকাতে '
                      'আমার জন্য মুছুন ব্যবহার করুন।',
                ),
              ),
            ),
          ),
        ),
      ],
      if (!s.connected && m.from == s.me) ...[
        (
          Icons.edit_outlined,
          chrome(context, 'Edit', 'সম্পাদনা করুন'),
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
          chrome(context, 'Delete for everyone', 'সবার জন্য মুছুন'),
          () async {
            if (await confirm(
                  context,
                  chrome(context, 'Delete for everyone?', 'সবার জন্য মুছবেন?'),
                  chrome(
                    context,
                    'Remove this message for every sample profile?',
                    'সব নমুনা প্রোফাইলের জন্য এই বার্তাটি সরাবেন?',
                  ),
                  chrome(context, 'Delete', 'মুছুন'),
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
          SnackBar(
            content: Text(
              chrome(
                context,
                'Could not confirm reaction. Sync to check.',
                'প্রতিক্রিয়া নিশ্চিত করা যায়নি। সিঙ্ক করে দেখুন।',
              ),
            ),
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
            receiptLabel: receiptFor(
              mine: mine,
              connected: s.connected,
              delivery: status,
            )?.label,
            selected: _selected.contains(m.id) || _highlight == m.id,
            onTap: _selecting ? () => _toggleSelected(m.id) : null,
            edited: m.edited,
            quote: m.reply == null
                ? null
                : QuoteData(
                    senderName: quote == null
                        ? chrome(context, 'Deleted', 'মুছে ফেলা হয়েছে')
                        : (s.names[quote.from] ?? ''),
                    text:
                        quote?.text ??
                        chrome(
                          context,
                          'Message deleted',
                          'বার্তা মুছে ফেলা হয়েছে',
                        ),
                  ),
            heartCount: s.hearts(m.id).length,
            heartedByMe: s.hearts(m.id).contains(s.me),
            saved: s.saved(m.id),
            media: m.lake ? lake() : null,
            // MA79: drawn sample art, not a fetched photo.
            mediaLabel: m.lake
                ? chrome(
                    context,
                    'Sailboat at sunset (sample illustration)',
                    'সূর্যাস্তে পালতোলা নৌকা (নমুনা ছবি)',
                  )
                : null,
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
        body: Center(
          child: Text(
            chrome(context, 'Chat unavailable', 'চ্যাট পাওয়া যাচ্ছে না'),
          ),
        ),
      );
    final items = s.messages(id).reversed.toList();
    final ui = s.networkUi
      // MA52: controller-owned copy (typing/error) follows
      // the chrome language; configure() does not notify.
      ..configure(bangla: context.appLanguage.usesBanglaChrome);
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
                  tooltip: chrome(context, 'Chats', 'চ্যাট'),
                  icon: const Icon(Icons.arrow_back),
                  onPressed: () => s.phone!.select(null),
                )
              : null,
          titleSpacing: 0,
          title: Row(
            children: [
              AvatarWithOnline(
                online: ui.isOnline(peer),
                onlineLabel: chrome(context, 'Online', 'অনলাইন'),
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
                          // MA92: Online only from a fresh
                          // snapshot; a stale/unbounded listing
                          // reads unknown, never Online.
                          ui.onlinePresenceLabel(
                            peer,
                            bangla: context.appLanguage.usesBanglaChrome,
                          ) ??
                          (s.connected
                              ? chrome(
                                  context,
                                  '${s.phone!.status} · ${r.members.length} people',
                                  '${s.phone!.status} · ${localizedDigits(context, r.members.length)} জন',
                                )
                              : r.group
                              ? chrome(
                                  context,
                                  '${r.members.length} friends · Local only',
                                  '${localizedDigits(context, r.members.length)} বন্ধু · শুধু লোকাল',
                                )
                              : chrome(context, 'Local only', 'শুধু লোকাল')),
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
                tooltip: chrome(
                  context,
                  'Voice call (signalling only)',
                  'ভয়েস কল (শুধু সিগন্যালিং)',
                ),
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
                tooltip: chrome(
                  context,
                  'Video call (signalling only)',
                  'ভিডিও কল (শুধু সিগন্যালিং)',
                ),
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
              tooltip: chrome(context, 'Search this chat', 'এই চ্যাটে খুঁজুন'),
              onPressed: () => _search(s),
              icon: const Icon(Icons.search),
            ),
            if (s.connected)
              IconButton(
                tooltip: chrome(context, 'Retry sync', 'আবার সিঙ্ক করুন'),
                onPressed: s.phone!.refresh,
                icon: const Icon(Icons.sync),
              ),
            IconButton(
              tooltip: chrome(context, 'Chat settings', 'চ্যাট সেটিংস'),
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
                        label: Text(
                          chrome(
                            context,
                            'Plan a meetup',
                            'দেখা করার পরিকল্পনা করুন',
                          ),
                        ),
                      ),
                  if (id == 'friday' && !compact)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(12, 0, 12, 6),
                      child: MeetupCard(
                        title: 'Chikli Lake',
                        timeLabel: chrome(context, '5 PM', 'বিকেল ৫টা'),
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
                              ? Center(
                                  child: Text(
                                    chrome(
                                      context,
                                      'Say hello 👋',
                                      'হ্যালো বলুন 👋',
                                    ),
                                  ),
                                )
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
                                              chrome(
                                                context,
                                                'Load older messages '
                                                    '(${items.length - visible} more)',
                                                'পুরনো বার্তা লোড করুন '
                                                    '(আরো ${localizedDigits(context, items.length - visible)}টি)',
                                              ),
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
                                            ? chrome(
                                                context,
                                                'Direct chat · USB lab',
                                                'সরাসরি চ্যাট · USB ল্যাব',
                                              )
                                            : chrome(
                                                context,
                                                'Local preview · Sample friend on this phone',
                                                'লোকাল প্রিভিউ · এই ফোনের নমুনা বন্ধু',
                                              ),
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
                      child: Text(
                        chrome(
                          context,
                          'Mark as read',
                          'পড়া হিসেবে চিহ্নিত করুন',
                        ),
                      ),
                    ),
                  if (edit != null || reply != null)
                    ReplyBar(
                      cancelLabel: edit != null
                          ? chrome(
                              context,
                              'Cancel edit',
                              'সম্পাদনা বাতিল করুন',
                            )
                          : null,
                      label: edit != null
                          ? chrome(
                              context,
                              'Editing message',
                              'বার্তা সম্পাদনা হচ্ছে',
                            )
                          : chrome(
                              context,
                              'Reply to ${s.names[s.message(reply)?.from] ?? ''} · ${s.message(reply)?.text}',
                              '${s.names[s.message(reply)?.from] ?? ''}-কে উত্তর · ${s.message(reply)?.text}',
                            ),
                      onCancel: () => endMode(s),
                    ),
                  if (sendErrorCode != null)
                    SendErrorBar(
                      message: switch (sendErrorCode) {
                        'too_long_bytes' => chrome(
                          context,
                          'Shorten the message to 4,000 characters and 8,192 bytes.',
                          'বার্তাটি ৪,০০০ অক্ষর ও ৮,১৯২ বাইটে ছোট করুন।',
                        ),
                        'queue_full' => chrome(
                          context,
                          'Queue full. Sync or discard an older draft.',
                          'সারি পূর্ণ। সিঙ্ক করুন বা পুরনো খসড়া ফেলে দিন।',
                        ),
                        'queue_failed' => chrome(
                          context,
                          'Could not queue. Your text is kept here.',
                          'সারিতে রাখা যায়নি। আপনার লেখা এখানেই আছে।',
                        ),
                        'too_long' => chrome(
                          context,
                          'Message is too long (max 4,000 characters).',
                          'বার্তাটি বেশি লম্বা (সর্বোচ্চ ৪,০০০ অক্ষর)।',
                        ),
                        'discard_failed' => chrome(
                          context,
                          'Cannot discard. Check device storage.',
                          'ফেলে দেওয়া যায়নি। ডিভাইসের স্টোরেজ দেখুন।',
                        ),
                        _ => chrome(
                          context,
                          'Not sent. Your text is kept here.',
                          'পাঠানো হয়নি। আপনার লেখা এখানেই আছে।',
                        ),
                      },
                      onRetry: () => submit(s),
                    ),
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
                          tooltip: chrome(
                            context,
                            'Attach (synthetic)',
                            'সংযুক্ত করুন (কৃত্রিম)',
                          ),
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
                          tooltip: chrome(context, 'Magic', 'ম্যাজিক'),
                          onPressed: () => sheet(
                            context,
                            chrome(context, 'Magic', 'ম্যাজিক'),
                            [
                              if (id == 'friday')
                                (
                                  Icons.wb_twilight,
                                  s.going.contains(s.me)
                                      ? chrome(
                                          context,
                                          'Leave lake plan',
                                          'লেকের পরিকল্পনা ছাড়ুন',
                                        )
                                      : chrome(
                                          context,
                                          'Join lake plan',
                                          'লেকের পরিকল্পনায় যোগ দিন',
                                        ),
                                  s.rsvp,
                                ),
                              (
                                Icons.waving_hand_outlined,
                                chrome(
                                  context,
                                  'Insert a wave',
                                  'হাত নাড়া যোগ করুন',
                                ),
                                () {
                                  // MA71: insert at the cursor
                                  // (replacing any selection),
                                  // not append + lose selection.
                                  final sel = field.selection;
                                  final start = sel.isValid
                                      ? sel.start
                                      : field.text.length;
                                  final end = sel.isValid
                                      ? sel.end
                                      : field.text.length;
                                  field.value = TextEditingValue(
                                    text: field.text.replaceRange(
                                      start,
                                      end,
                                      '👋',
                                    ),
                                    selection: TextSelection.collapsed(
                                      offset: start + '👋'.length,
                                    ),
                                  );
                                  if (edit == null) s.type(id, field.text);
                                  focus.requestFocus();
                                },
                              ),
                              (
                                Icons.schedule_send_outlined,
                                chrome(
                                  context,
                                  'Scheduled messages (Experimental)',
                                  'নির্ধারিত বার্তা (পরীক্ষামূলক)',
                                ),
                                () => openScheduled(context, s),
                              ),
                              (
                                Icons.push_pin_outlined,
                                s.pinned(id)
                                    ? chrome(context, 'Unpin', 'পিন তুলুন')
                                    : chrome(
                                        context,
                                        'Pin to top',
                                        'উপরে পিন করুন',
                                      ),
                                () => s.pin(id),
                              ),
                              (
                                Icons.volume_off,
                                s.muted(id)
                                    ? chrome(context, 'Unmute', 'নীরবতা তুলুন')
                                    : chrome(context, 'Mute', 'নীরব করুন'),
                                () => s.mute(id),
                              ),
                            ],
                          ),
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
