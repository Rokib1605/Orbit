import 'package:flutter/material.dart';

import '../chrome_l10n.dart';
import '../core/l10n.dart';
import '../m02/message_bubble.dart' show GroupPosition, groupPosition;
import 'attachments.dart';
import 'voice.dart';
import 'connected.dart';
import 'design_tokens.dart';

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

  // MA11: account-scoped media state owned by this screen.
  // Previously the connected screen shared the preview globals
  // (queue accountId 'preview'), so synthetic transfers and
  // voice state could leak across accounts and modes.
  // MA71: not final — a reused state for another account must
  // not keep the previous account's queue/recorder/player.
  late AttachmentQueue _queue = AttachmentQueue(
    accountId: widget.controller.accountId,
  );
  VoiceRecorderController _recorder = VoiceRecorderController();
  VoicePlayerController _player = VoicePlayerController();
  ConnectedMessage? _replyTo;
  ConnectedMessage? _editing;
  // MA61: retain the failure code, render copy at display time
  // so Bangla/English switches re-render (MA53 #10 partial).
  String? _noticeCode;
  bool _noticeFailed = false;
  // MA71: send captured into the offline outbox (not delivered).
  bool _noticeQueued = false;
  bool _busy = false;
  int _sendGeneration = 0;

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
  void didUpdateWidget(ConnectedConversationScreen old) {
    super.didUpdateWidget(old);
    if (old.room == widget.room &&
        identical(old.controller, widget.controller)) {
      return;
    }
    // MA71: reused state for another room/account must not
    // leak the old room's draft, reply/edit target, notice or
    // in-flight send completion into the new conversation.
    _sendGeneration++;
    _busy = false;
    _replyTo = null;
    _editing = null;
    _noticeCode = null;
    _noticeFailed = false;
    _noticeQueued = false;
    _composer.text = widget.controller.draftFor(widget.room);
    _recorder.cancel();
    if (old.controller.accountId != widget.controller.accountId) {
      _queue.dispose();
      _recorder.dispose();
      _player.dispose();
      _queue = AttachmentQueue(accountId: widget.controller.accountId);
      _recorder = VoiceRecorderController();
      _player = VoicePlayerController();
    }
    c.setHistoryWindow(room, 20);
  }

  @override
  void dispose() {
    _composer.dispose();
    _scroll.dispose();
    _queue.dispose();
    _recorder.dispose();
    _player.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final text = _composer.text.trim();
    if (text.isEmpty || _busy) return;
    final sendRoom = room;
    final editing = _editing;
    final replyTo = _replyTo;
    final generation = ++_sendGeneration;
    setState(() => _busy = true);
    bool ok;
    try {
      if (editing != null) {
        ok = await c.editMessage(sendRoom, editing.id, text);
      } else {
        ok = await c.sendMessage(sendRoom, text, replyTo: replyTo?.id);
      }
    } catch (_) {
      // MA71: a throwing write (session failure) must not
      // leave the composer busy/disabled forever; text kept.
      ok = false;
    }
    if (!mounted || generation != _sendGeneration || room != sendRoom) {
      return;
    }
    // MA71: offline capture — the pending bubble/outbox owns
    // the text now, so clear the composer (no duplicate
    // resend) but label it queued, never delivered.
    final queued = !ok && editing == null && c.lastQueuedClientId != null;
    setState(() {
      _busy = false;
      if (ok || queued) {
        // Only clear when nothing new was typed in flight;
        // newer text stays and becomes the room draft.
        if (_composer.text.trim() == text) {
          _composer.clear();
          c.setDraft(sendRoom, '');
        } else {
          c.setDraft(sendRoom, _composer.text);
        }
        _replyTo = null;
        _editing = null;
        _noticeCode = null;
        _noticeFailed = false;
        _noticeQueued = queued;
      } else {
        // MA36: surface the raw failure code; composer text and
        // editing state are kept so nothing typed is lost.
        // MA61: code retained; copy chosen in build.
        _noticeCode = c.lastWriteErrorCode;
        _noticeFailed = true;
        _noticeQueued = false;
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

  // MA91: [key] is the stable menu key, never the label —
  // title/detail/OK are picked at display time so Bangla
  // chrome does not announce the English prototype name.
  void _entryPoint(String key) {
    final bangla = context.appLanguage.usesBanglaChrome;
    showDialog<void>(
      context: context,
      builder: (d) => AlertDialog(
        title: Text(connectedMenuLabel(key, bangla: bangla)),
        content: Text(connectedMenuPrototypeDetail(bangla: bangla)),
        actions: [
          TextButton(
            style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
            onPressed: () => Navigator.pop(d),
            child: Text(chrome(d, 'OK', 'ঠিক আছে')),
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
        // MA99: at large text the composer stacks (field full
        // width, actions below) instead of squeezing the hint
        // into a narrow column — that hint alone overflowed
        // the body by 577px at 360x720/2x (MA91 gap).
        final largeText = MediaQuery.textScalerOf(context).scale(1) > 1.3;
        final attachButton = IconButton(
          // MA99: >=48dp touch target (was 40dp default).
          constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
          tooltip: chrome(
            context,
            'Attach (synthetic)',
            'সংযুক্ত করুন (কৃত্রিম)',
          ),
          onPressed: () =>
              showAttachmentFlow(context, room: room, queue: _queue),
          icon: const Icon(Icons.attach_file),
        );
        final voiceButton = VoiceComposerButton(
          room: room,
          controller: _recorder,
          player: _player,
          queue: _queue,
        );
        final composerField = TextField(
          controller: _composer,
          minLines: 1,
          maxLines: 4,
          // MA71: no maxLength — it counts
          // UTF-16 units and silently truncates
          // emoji/Bangla paste under the
          // 4000-rune cap. DraftStore rejects
          // oversize keeping the prior draft,
          // and draftNotice is shown above.
          decoration: InputDecoration(
            hintText: chrome(
              context,
              'Message (fictional test text)',
              'বার্তা (কাল্পনিক পরীক্ষার লেখা)',
            ),
            // MA99: bound the hint's height at
            // large text (full text remains the
            // field's semantics/hint).
            hintMaxLines: 2,
            border: const OutlineInputBorder(),
          ),
          onChanged: (v) {
            // Editing must not overwrite the
            // room draft with edit text.
            if (_editing == null) c.setDraft(room, v);
            if (_noticeQueued) {
              setState(() => _noticeQueued = false);
            }
          },
        );
        final sendButton = // MA71: send shows disabled (style +
            // semantics) while empty/whitespace or
            // busy — it was always enabled with a
            // no-op tap. Touch stays wired with the
            // empty guard in _send so a tap in the
            // same frame as typing still sends
            // (OrbitComposer pattern).
            ValueListenableBuilder<TextEditingValue>(
              valueListenable: _composer,
              builder: (context, value, _) {
                final hasText = value.text.trim().isNotEmpty;
                final label = _editing != null
                    ? chrome(context, 'Save', 'সংরক্ষণ করুন')
                    : chrome(context, 'Send', 'পাঠান');
                return Semantics(
                  container: true,
                  button: true,
                  enabled: hasText && !_busy,
                  label: label,
                  onTap: hasText && !_busy ? _send : null,
                  child: ExcludeSemantics(
                    child: FilledButton(
                      style: FilledButton.styleFrom(
                        minimumSize: const Size(64, AddaSpace.touchTarget),
                        backgroundColor: hasText && !_busy
                            ? null
                            : Theme.of(
                                context,
                              ).colorScheme.surfaceContainerHighest,
                        foregroundColor: hasText && !_busy
                            ? null
                            : Theme.of(context).colorScheme.onSurfaceVariant,
                      ),
                      onPressed: _busy ? null : _send,
                      child: Text(label),
                    ),
                  ),
                );
              },
            );
        if (summary == null) {
          return Scaffold(
            appBar: AppBar(title: const Text('Conversation')),
            body: const Center(
              child: Text('This conversation is unavailable.'),
            ),
          );
        }
        return Scaffold(
          appBar: AppBar(
            title: Row(
              children: [
                if (summary.isGroup)
                  AddaGroupAvatar(
                    title: roomTitle(c, room),
                    memberNames: [
                      for (final id in summary.members) c.aliasFor(id),
                    ],
                    size: 38,
                  )
                else
                  AddaAvatar(name: roomTitle(c, room), size: 38),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(
                    roomTitle(c, room),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
              ],
            ),
            actions: [
              if (summary.isGroup)
                IconButton(
                  tooltip: groupMembersLabel(
                    'title',
                    bangla: context.appLanguage.usesBanglaChrome,
                  ),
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
              // MA91: stable dispatch keys, labels picked at
              // display time (EN byte-identical). The old
              // English-label values leaked into Bangla chrome
              // and into the prototype dialog title.
              PopupMenuButton<String>(
                tooltip: chrome(
                  context,
                  'More features (prototypes)',
                  'আরও সুবিধা (প্রোটোটাইপ)',
                ),
                onSelected: (v) => v == 'attachment'
                    ? showAttachmentFlow(context, room: room, queue: _queue)
                    : v == 'voice'
                    ? showVoiceNoteSheet(context, room: room)
                    : _entryPoint(v),
                itemBuilder: (menuContext) {
                  final bangla = menuContext.appLanguage.usesBanglaChrome;
                  return [
                    for (final key in const [
                      'scheduled',
                      'saved',
                      'availability',
                      'voice',
                      'attachment',
                      'call',
                    ])
                      PopupMenuItem(
                        value: key,
                        child: Text(connectedMenuLabel(key, bangla: bangla)),
                      ),
                  ];
                },
              ),
            ],
          ),
          body: SafeArea(
            child: Column(
              children: [
                // MA99: honesty/notice labels stay fully
                // readable (scrollable) but can never push the
                // composer off screen at large text.
                ConstrainedBox(
                  constraints: BoxConstraints(
                    maxHeight: MediaQuery.sizeOf(context).height * 0.35,
                  ),
                  child: SingleChildScrollView(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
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
                        // A-UI-02: honest older-history mode label
                        // (local synced window vs backend paging,
                        // failure/retry, start of history).
                        Padding(
                          padding: const EdgeInsets.fromLTRB(12, 2, 12, 0),
                          child: Text(
                            c.historyStatusLabel(room),
                            key: const Key('a-ui-02-status'),
                            style: TextStyle(
                              fontSize: 12,
                              color: c.historyError(room) != null
                                  ? Theme.of(context).colorScheme.error
                                  : null,
                            ),
                          ),
                        ),
                        if (c.coreGated)
                          Padding(
                            padding: const EdgeInsets.fromLTRB(12, 4, 12, 0),
                            child: Text(
                              c.coreGateLabel,
                              key: const Key('ma38-core-gate'),
                              style: const TextStyle(fontSize: 12),
                            ),
                          ),
                        if (c.isSendingPaused(room))
                          Padding(
                            padding: const EdgeInsets.all(8),
                            child: Text(
                              sendingPausedMessage(
                                bangla: context.appLanguage.usesBanglaChrome,
                              ),
                              key: const Key('ma37-sending-paused'),
                              style: TextStyle(
                                color: Theme.of(context).colorScheme.error,
                              ),
                            ),
                          )
                        else if (_noticeFailed)
                          Padding(
                            padding: const EdgeInsets.all(8),
                            child: Text(
                              sendFailureMessage(
                                _noticeCode,
                                bangla: context.appLanguage.usesBanglaChrome,
                              ),
                              style: TextStyle(
                                color: Theme.of(context).colorScheme.error,
                              ),
                            ),
                          )
                        else if (_noticeQueued)
                          Padding(
                            padding: const EdgeInsets.all(8),
                            child: Text(
                              chrome(
                                context,
                                'Queued — will retry. Not delivered yet.',
                                'সারিতে আছে — আবার চেষ্টা হবে। এখনো পৌঁছায়নি।',
                              ),
                              key: const Key('ma71-queued-notice'),
                              style: const TextStyle(fontSize: 12.5),
                            ),
                          ),
                        // MA71: draftNotice was set but never shown.
                        if (c.draftNotice != null)
                          Padding(
                            padding: const EdgeInsets.fromLTRB(12, 4, 12, 0),
                            child: Text(
                              chrome(
                                context,
                                MultiRoomController.draftTooLongLabel,
                                'খসড়া বেশি লম্বা (সর্বোচ্চ ৪,০০০ অক্ষর) — '
                                'আগের খসড়া রাখা হয়েছে, কিছু ছোট করা হয়নি।',
                              ),
                              key: const Key('ma71-draft-notice'),
                              style: TextStyle(
                                fontSize: 12.5,
                                color: Theme.of(context).colorScheme.error,
                              ),
                            ),
                          ),
                      ],
                    ),
                  ),
                ),
                Expanded(
                  child: messages.isEmpty
                      ? AddaStatePanel(
                          icon: Icons.waving_hand_outlined,
                          title: emptyStateCopy(
                            EmptyKind.noMessages,
                            bangla: context.appLanguage.usesBanglaChrome,
                          ).title,
                          body: emptyStateCopy(
                            EmptyKind.noMessages,
                            bangla: context.appLanguage.usesBanglaChrome,
                          ).hint,
                        )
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
                                  child: Text(
                                    c.historyError(room) != null
                                        ? chrome(
                                            context,
                                            'Retry loading older messages',
                                            'পুরনো বার্তা আবার লোড করুন',
                                          )
                                        : chrome(
                                            context,
                                            'Load older messages',
                                            'পুরনো বার্তা লোড করুন',
                                          ),
                                  ),
                                ),
                              );
                            }
                            final m = messages[i];
                            final mine = m.sender == c.accountId;
                            final tokens = AddaTokens.of(context);
                            final isGroup = summary.isGroup;
                            // Reversed list: i-1 is newer, i+1 older.
                            // No per-message timestamp in the
                            // connected model, so grouping is by
                            // sender adjacency (seq-spaced times).
                            DateTime atSeq(int seq) =>
                                DateTime.fromMillisecondsSinceEpoch(
                                  seq * 60000,
                                );
                            final position = groupPosition(
                              sender: m.sender,
                              time: atSeq(m.seq),
                              olderSender: i + 1 < messages.length
                                  ? messages[i + 1].sender
                                  : null,
                              olderTime: i + 1 < messages.length
                                  ? atSeq(messages[i + 1].seq)
                                  : null,
                              newerSender: i > 0
                                  ? messages[i - 1].sender
                                  : null,
                              newerTime: i > 0
                                  ? atSeq(messages[i - 1].seq)
                                  : null,
                            );
                            final showName =
                                isGroup &&
                                !mine &&
                                (position == GroupPosition.single ||
                                    position == GroupPosition.first);
                            final showAvatar =
                                isGroup &&
                                !mine &&
                                (position == GroupPosition.single ||
                                    position == GroupPosition.last);
                            final tightBottom =
                                position == GroupPosition.first ||
                                position == GroupPosition.middle;
                            final tightTop =
                                position == GroupPosition.middle ||
                                position == GroupPosition.last;
                            final readBy = mine && !m.pending
                                ? c.publicReadCount(room, m.seq)
                                : 0;
                            final bubble = Align(
                              alignment: mine
                                  ? Alignment.centerRight
                                  : Alignment.centerLeft,
                              child: GestureDetector(
                                onLongPress: m.pending
                                    ? null
                                    : () => _messageMenu(m),
                                child: Container(
                                  margin: EdgeInsets.only(
                                    top: tightTop ? 1 : 4,
                                    bottom: tightBottom ? 1 : 4,
                                  ),
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 12,
                                    vertical: 8,
                                  ),
                                  constraints: BoxConstraints(
                                    maxWidth:
                                        MediaQuery.sizeOf(context).width * 0.78,
                                  ),
                                  decoration: BoxDecoration(
                                    color: mine
                                        ? tokens.bubbleMine
                                        : tokens.bubbleOther,
                                    border: Border.all(
                                      color: Theme.of(context)
                                          .colorScheme
                                          .outlineVariant
                                          .withValues(alpha: .35),
                                    ),
                                    borderRadius: BorderRadius.only(
                                      topLeft: Radius.circular(
                                        !mine && tightTop
                                            ? AddaRadius.bubbleTight
                                            : AddaRadius.bubble,
                                      ),
                                      topRight: Radius.circular(
                                        mine && tightTop
                                            ? AddaRadius.bubbleTight
                                            : AddaRadius.bubble,
                                      ),
                                      bottomLeft: Radius.circular(
                                        !mine && tightBottom
                                            ? AddaRadius.bubbleTight
                                            : AddaRadius.bubble,
                                      ),
                                      bottomRight: Radius.circular(
                                        mine && tightBottom
                                            ? AddaRadius.bubbleTight
                                            : AddaRadius.bubble,
                                      ),
                                    ),
                                  ),
                                  child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      if (showName)
                                        Padding(
                                          padding: const EdgeInsets.only(
                                            bottom: 2,
                                          ),
                                          child: Text(
                                            c.aliasFor(m.sender),
                                            style: TextStyle(
                                              fontSize: 12.5,
                                              fontWeight: FontWeight.w700,
                                              color: tokens.senderColor(
                                                c.aliasFor(m.sender),
                                              ),
                                            ),
                                          ),
                                        ),
                                      if (m.replyTo != null)
                                        Container(
                                          margin: const EdgeInsets.symmetric(
                                            vertical: 4,
                                          ),
                                          padding: const EdgeInsets.fromLTRB(
                                            8,
                                            6,
                                            8,
                                            6,
                                          ),
                                          decoration: BoxDecoration(
                                            color: tokens.quoteSurface,
                                            borderRadius: BorderRadius.circular(
                                              AddaRadius.sm,
                                            ),
                                            border: Border(
                                              left: BorderSide(
                                                color: Theme.of(
                                                  context,
                                                ).colorScheme.secondary,
                                                width: 3,
                                              ),
                                            ),
                                          ),
                                          child: Text(
                                            '↩ reply',
                                            style: TextStyle(
                                              fontSize: 11,
                                              color: tokens.bubbleMeta,
                                            ),
                                          ),
                                        ),
                                      Text(
                                        m.text ?? '(unreadable envelope)',
                                        style: TextStyle(
                                          fontSize: 15.5,
                                          height: 1.45,
                                          color: mine
                                              ? tokens.onBubbleMine
                                              : tokens.onBubbleOther,
                                        ),
                                      ),
                                      Wrap(
                                        spacing: 6,
                                        children: [
                                          if (m.edited)
                                            Text(
                                              'edited',
                                              style: TextStyle(
                                                fontSize: 11,
                                                color: tokens.bubbleMeta,
                                              ),
                                            ),
                                          if (m.hearts.isNotEmpty)
                                            Container(
                                              padding:
                                                  const EdgeInsets.symmetric(
                                                    horizontal: 7,
                                                    vertical: 2,
                                                  ),
                                              decoration: BoxDecoration(
                                                color: tokens.reactionPill,
                                                borderRadius:
                                                    BorderRadius.circular(
                                                      AddaRadius.pill,
                                                    ),
                                              ),
                                              child: Text(
                                                '♥ ${m.hearts.length}',
                                                style: TextStyle(
                                                  fontSize: 12,
                                                  color:
                                                      m.hearts.contains(
                                                        c.accountId,
                                                      )
                                                      ? const Color(0xffe5484d)
                                                      : tokens.bubbleMeta,
                                                ),
                                              ),
                                            ),
                                          if (m.pending && m.queued && m.failed)
                                            Text(
                                              'Queued — will retry',
                                              style: TextStyle(
                                                fontSize: 11,
                                                color: tokens.bubbleMeta,
                                              ),
                                            ),
                                          if (m.pending && !m.failed)
                                            Text(
                                              'Sending…',
                                              style: TextStyle(
                                                fontSize: 11,
                                                color: tokens.bubbleMeta,
                                              ),
                                            ),
                                          if (readBy > 0)
                                            Row(
                                              mainAxisSize: MainAxisSize.min,
                                              children: [
                                                Icon(
                                                  Icons.done_all,
                                                  size: 14,
                                                  color: Theme.of(
                                                    context,
                                                  ).colorScheme.primary,
                                                ),
                                                const SizedBox(width: 2),
                                                Text(
                                                  'Read by $readBy',
                                                  style: TextStyle(
                                                    fontSize: 11,
                                                    color: Theme.of(
                                                      context,
                                                    ).colorScheme.primary,
                                                  ),
                                                ),
                                              ],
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
                            if (!isGroup || mine) return bubble;
                            return Row(
                              crossAxisAlignment: CrossAxisAlignment.end,
                              children: [
                                SizedBox(
                                  width: 30,
                                  child: showAvatar
                                      ? AddaAvatar(
                                          name: c.aliasFor(m.sender),
                                          size: 28,
                                        )
                                      : const SizedBox.shrink(),
                                ),
                                const SizedBox(width: 6),
                                Flexible(child: bubble),
                              ],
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
                      tooltip: chrome(context, 'Cancel', 'বাতিল করুন'),
                      icon: const Icon(Icons.close),
                      onPressed: () => setState(() {
                        // MA71: cancelling a reply keeps the
                        // typed text; cancelling an edit
                        // restores the pre-edit room draft
                        // instead of clearing both.
                        if (_editing != null) {
                          _composer.text = c.draftFor(room);
                        }
                        _replyTo = null;
                        _editing = null;
                      }),
                    ),
                  ),
                AnimatedBuilder(
                  animation: _queue,
                  builder: (context, _) {
                    final transfers = _queue.forRoom(room);
                    if (transfers.isEmpty) {
                      return const SizedBox.shrink();
                    }
                    return ConstrainedBox(
                      constraints: const BoxConstraints(maxHeight: 220),
                      child: ListView(
                        shrinkWrap: true,
                        padding: const EdgeInsets.symmetric(horizontal: 12),
                        children: [
                          for (final tr in transfers)
                            AttachmentCard(transfer: tr, queue: _queue),
                        ],
                      ),
                    );
                  },
                ),
                Container(
                  padding: const EdgeInsets.fromLTRB(12, 6, 12, 12),
                  decoration: BoxDecoration(
                    color: Theme.of(context).colorScheme.surface,
                    border: Border(
                      top: BorderSide(
                        color: Theme.of(
                          context,
                        ).colorScheme.outlineVariant.withValues(alpha: .5),
                      ),
                    ),
                  ),
                  // MA99: stacked at large text so the field
                  // (and its hint) gets the full width and the
                  // actions keep >=48dp targets below it.
                  child: largeText
                      ? Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            composerField,
                            const SizedBox(height: 4),
                            Row(
                              children: [
                                attachButton,
                                voiceButton,
                                const Spacer(),
                                sendButton,
                              ],
                            ),
                          ],
                        )
                      : Row(
                          children: [
                            attachButton,
                            voiceButton,
                            Expanded(child: composerField),
                            const SizedBox(width: 8),
                            sendButton,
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
  // MA103: retained outcome key, rendered at display time;
  // the raw room error code is never echoed.
  String? _noticeKey;
  MultiRoomController get c => widget.controller;

  @override
  void dispose() {
    _add.dispose();
    super.dispose();
  }

  Future<void> _act(Future<bool> action, String okKey) async {
    final success = await action;
    if (!mounted) return;
    setState(() => _noticeKey = success ? okKey : 'failed');
  }

  @override
  Widget build(BuildContext context) {
    final bangla = context.appLanguage.usesBanglaChrome;
    return AnimatedBuilder(
      animation: c,
      builder: (context, _) {
        final summary = c.room(widget.room);
        if (summary == null && !widget.preview) {
          return Scaffold(
            appBar: AppBar(
              title: Text(groupMembersLabel('title', bangla: bangla)),
            ),
            body: Center(
              child: Text(
                chrome(
                  context,
                  'This group is unavailable.',
                  'এই গ্রুপটি পাওয়া যাচ্ছে না।',
                ),
              ),
            ),
          );
        }
        final members = summary?.members ?? const <String>[];
        final canManage = c.canManageGroup(widget.room);
        return Scaffold(
          appBar: AppBar(
            title: Text(groupMembersLabel('title', bangla: bangla)),
          ),
          body: SafeArea(
            child: ListView(
              padding: const EdgeInsets.all(16),
              children: [
                Text(
                  groupMembersLabel(
                    widget.preview ? 'previewFictional' : 'labSynthetic',
                    bangla: bangla,
                  ),
                  style: const TextStyle(fontSize: 12),
                ),
                if (_noticeKey != null)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    child: Text(groupMembersNotice(_noticeKey, bangla: bangla)),
                  ),
                if (!canManage)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    child: Text(
                      groupMembersLabel('onlyOwnerManage', bangla: bangla),
                    ),
                  ),
                for (final m in members)
                  ListTile(
                    leading: AddaAvatar(
                      name: m == c.accountId
                          ? groupMembersLabel('you', bangla: bangla)
                          : c.aliasFor(m),
                      size: 36,
                    ),
                    title: Text(
                      m == c.accountId
                          ? groupMembersLabel('you', bangla: bangla)
                          : c.aliasFor(m),
                    ),
                    subtitle: Text(
                      [
                        if (m == c.accountId)
                          groupMembersLabel('you', bangla: bangla),
                        if (c.isOwner(widget.room, m))
                          groupMembersLabel('owner', bangla: bangla),
                      ].join(' · '),
                    ),
                    trailing: canManage && m != c.accountId
                        ? PopupMenuButton<String>(
                            tooltip: groupMembersLabel(
                              'memberActions',
                              bangla: bangla,
                            ),
                            onSelected: (v) {
                              if (v == 'remove') {
                                _act(c.removeMember(widget.room, m), 'removed');
                              } else {
                                _act(
                                  c.transferOwner(widget.room, m),
                                  'transferred',
                                );
                              }
                            },
                            itemBuilder: (_) => [
                              PopupMenuItem(
                                value: 'transfer',
                                child: Text(
                                  groupMembersLabel(
                                    'makeOwner',
                                    bangla: bangla,
                                  ),
                                ),
                              ),
                              PopupMenuItem(
                                value: 'remove',
                                child: Text(
                                  groupMembersLabel(
                                    'removeMember',
                                    bangla: bangla,
                                  ),
                                ),
                              ),
                            ],
                          )
                        : null,
                  ),
                if (canManage) ...[
                  const SizedBox(height: 12),
                  TextField(
                    controller: _add,
                    decoration: InputDecoration(
                      labelText: groupMembersLabel('addById', bangla: bangla),
                      border: const OutlineInputBorder(),
                    ),
                  ),
                  const SizedBox(height: 8),
                  FilledButton(
                    onPressed: () {
                      final id = _add.text.trim();
                      if (id.isEmpty) return;
                      _add.clear();
                      _act(c.addMember(widget.room, id), 'added');
                    },
                    child: Text(groupMembersLabel('addMember', bangla: bangla)),
                  ),
                ],
                const SizedBox(height: 16),
                OutlinedButton(
                  onPressed: () => _act(c.leaveRoom(widget.room), 'left'),
                  child: Text(groupMembersLabel('leaveGroup', bangla: bangla)),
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
  // MA103: retained outcome key, rendered at display time.
  String? _noticeKey;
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
    final bangla = context.appLanguage.usesBanglaChrome;
    return AnimatedBuilder(
      animation: c,
      builder: (context, _) => Scaffold(
        appBar: AppBar(
          title: Text(connectedFriendsLabel('title', bangla: bangla)),
        ),
        body: SafeArea(
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              Text(
                connectedFriendsLabel(
                  widget.preview ? 'previewFictional' : 'labSynthetic',
                  bangla: bangla,
                ),
                style: const TextStyle(fontSize: 12.5),
              ),
              if (_noticeKey != null)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 8),
                  child: Text(
                    connectedFriendsLabel(_noticeKey!, bangla: bangla),
                  ),
                ),
              const SizedBox(height: 12),
              FilledButton.icon(
                onPressed: () async {
                  final code = await c.createInvite();
                  if (!mounted) return;
                  setState(() {
                    _invite = code;
                    _noticeKey = code == null
                        ? 'inviteFailed'
                        : 'inviteCreated';
                  });
                },
                icon: const Icon(Icons.person_add_alt),
                label: Text(
                  connectedFriendsLabel('createInvite', bangla: bangla),
                ),
              ),
              if (_invite != null) SelectableText(_invite!),
              const SizedBox(height: 12),
              TextField(
                controller: _code,
                decoration: InputDecoration(
                  labelText: connectedFriendsLabel(
                    'inviteCode',
                    bangla: bangla,
                  ),
                  border: const OutlineInputBorder(),
                ),
              ),
              OutlinedButton(
                onPressed: () async {
                  final ok = await c.acceptInvite(_code.text.trim());
                  if (!mounted) return;
                  setState(() {
                    if (ok) _code.clear();
                    _noticeKey = ok ? 'friendAdded' : 'inviteUnavailable';
                  });
                },
                child: Text(
                  connectedFriendsLabel('acceptInvite', bangla: bangla),
                ),
              ),
              const SizedBox(height: 16),
              Text(
                connectedFriendsLabel('title', bangla: bangla),
                style: Theme.of(context).textTheme.titleLarge,
              ),
              if (c.friendIds.isEmpty)
                ListTile(
                  title: Text(
                    emptyStateCopy(
                      EmptyKind.friends,
                      bangla: context.appLanguage.usesBanglaChrome,
                    ).title,
                  ),
                  subtitle: Text(
                    emptyStateCopy(
                      EmptyKind.friends,
                      bangla: context.appLanguage.usesBanglaChrome,
                    ).hint,
                  ),
                ),
              for (final id in c.friendIds)
                ListTile(
                  leading: AddaAvatar(name: c.aliasFor(id), size: 36),
                  title: Text(c.aliasFor(id)),
                  trailing: TextButton(
                    onPressed: () async {
                      final ok = await c.blockFriend(id);
                      if (!mounted) return;
                      setState(
                        () => _noticeKey = ok ? 'blockedNotice' : 'blockFailed',
                      );
                    },
                    child: Text(connectedFriendsLabel('block', bangla: bangla)),
                  ),
                ),
              const SizedBox(height: 16),
              Text(
                connectedFriendsLabel('blockedTitle', bangla: bangla),
                style: Theme.of(context).textTheme.titleLarge,
              ),
              if (c.blockedIds.isEmpty)
                ListTile(
                  title: Text(
                    emptyStateCopy(
                      EmptyKind.blocked,
                      bangla: context.appLanguage.usesBanglaChrome,
                    ).title,
                  ),
                  subtitle: Text(
                    emptyStateCopy(
                      EmptyKind.blocked,
                      bangla: context.appLanguage.usesBanglaChrome,
                    ).hint,
                  ),
                ),
              for (final id in c.blockedIds)
                ListTile(
                  leading: AddaAvatar(name: c.aliasFor(id), size: 36),
                  title: Text(c.aliasFor(id)),
                  trailing: TextButton(
                    onPressed: () async {
                      final ok = await c.unblockFriend(id);
                      if (!mounted) return;
                      setState(
                        () => _noticeKey = ok
                            ? 'unblockedNotice'
                            : 'unblockFailed',
                      );
                    },
                    child: Text(
                      connectedFriendsLabel('unblock', bangla: bangla),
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
