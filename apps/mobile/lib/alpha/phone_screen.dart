import 'dart:async';
import 'package:flutter/material.dart';
import 'package:orbit_delivery/delivery.dart';
import 'package:orbit_delivery/phone.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../art.dart';

typedef Connect =
    Future<PhoneInbox> Function(String code, VoidCallback changed);

class PhoneScreen extends StatefulWidget {
  final Connect? connect;
  const PhoneScreen({super.key, this.connect});
  @override
  State<PhoneScreen> createState() => _PhoneScreenState();
}

class _PhoneScreenState extends State<PhoneScreen> with WidgetsBindingObserver {
  final code = TextEditingController();
  PhoneConnection? connection;
  PhoneInbox? inbox;
  String? error;
  bool busy = false;
  final search = TextEditingController();
  final drafts = <String, String>{};
  bool sheet = false;
  String? createId;
  String? createMembers;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused) inbox?.pause(true);
    if (state == AppLifecycleState.resumed) inbox?.pause(false);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    inbox?.suspend();
    connection?.close();
    code.dispose();
    search.dispose();
    super.dispose();
  }

  Future<PhoneInbox> connect(String input, VoidCallback onChange) async {
    final phone = PhoneConnection();
    connection = phone;
    final identity = await phone.pair(input);
    final prefs = SharedPreferencesAsync();
    final key = 'orbit.usb.queue.${identity["session"]}';
    final saved = await prefs.getString(key);
    return PhoneInbox(
      identity,
      phone.call,
      (data) => prefs.setString(key, data),
      onChange,
      snapshot: saved,
    );
  }

  void changed() {
    if (!mounted) return;
    final s = inbox;
    if (s == null) return;
    if (s.closed) {
      if (sheet) Navigator.of(context).pop();
      connection?.close();
      inbox = null;
      drafts.clear();
      createId = null;
      search.clear();
      error = 'Phone disconnected. Generate a new code in your browser.';
    } else {
      drafts.removeWhere((id, _) => !s.rooms.any((r) => r['room'] == id));
    }
    setState(() {});
  }

  Future<void> link() async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final s = await (widget.connect ?? connect)(code.text, changed);
      if (!mounted) {
        s.suspend();
        connection?.close();
        return;
      }
      code.clear();
      FocusManager.instance.primaryFocus?.unfocus();
      setState(() => inbox = s);
      await s.refresh();
    } catch (e) {
      connection?.close();
      if (mounted)
        setState(
          () => error = e is DeliveryFailure && e.code == 'invalid_code'
              ? 'Invalid or expired code. Generate a new one.'
              : 'Cannot link. Check the local server, USB forwarding and phone storage.',
        );
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  void notice(String text) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(text)));
  }

  Future<void> disconnect(PhoneInbox s) async {
    final approved = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Disconnect phone?'),
        content: const Text(
          'This clears your queued messages. You will need another code to reconnect.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx, false),
            child: const Text('Keep linked'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Disconnect'),
          ),
        ],
      ),
    );
    if (approved != true || s.closed) return;
    try {
      await s.control('unlink');
    } catch (_) {
      notice('Also disconnect this phone in the browser when back online.');
    } finally {
      await s.end();
    }
  }

  Future<void> newChat(PhoneInbox s) async {
    if (busy) return;
    setState(() => busy = true);
    try {
      final people = ((await s.control('profile'))['friends'] as List)
          .cast<Json>();
      if (!mounted || s.closed) return;
      final picked = <String>{};
      sheet = true;
      final ok = await showModalBottomSheet<bool>(
        context: context,
        useSafeArea: true,
        isScrollControlled: true,
        builder: (ctx) => StatefulBuilder(
          builder: (ctx, update) => SafeArea(
            child: ListView(
              shrinkWrap: true,
              padding: const EdgeInsets.all(20),
              children: [
                Text('New chat', style: Theme.of(ctx).textTheme.headlineSmall),
                const SizedBox(height: 10),
                Text(
                  people.isEmpty
                      ? 'Add friends in your browser first.'
                      : 'Select one friend for a direct chat or several for a group.',
                ),
                for (final p in people)
                  CheckboxListTile(
                    title: Text(p['alias']),
                    value: picked.contains(p['id']),
                    onChanged: (v) => update(() {
                      if (v == true) {
                        picked.add(p['id']);
                      } else {
                        picked.remove(p['id']);
                      }
                    }),
                  ),
                FilledButton(
                  onPressed: picked.isEmpty
                      ? null
                      : () => Navigator.pop(ctx, true),
                  child: Text(picked.length > 1 ? 'Start group' : 'Start chat'),
                ),
              ],
            ),
          ),
        ),
      );
      sheet = false;
      if (ok != true || s.closed || !mounted) return;
      final members = picked.toList()..sort();
      if (createMembers != members.join(',') || createId == null) {
        createId = newRoomId();
        createMembers = members.join(',');
      }
      final room = await s.client.create(createId!, members);
      createId = null;
      await s.refresh();
      if (!s.closed && s.rooms.any((r) => r['room'] == room['room'])) {
        await s.select(room['room']);
      }
    } catch (_) {
      notice('Cannot start this chat. Check your connection and friends.');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Widget pairing() => Scaffold(
    appBar: AppBar(title: const Text('ORBIT   /   Alpha 1', style: bold)),
    body: SafeArea(
      child: ListView(
        padding: const EdgeInsets.all(24),
        children: [
          const SizedBox(height: 30),
          const Align(
            alignment: Alignment.centerLeft,
            child: CircleAvatar(
              radius: 34,
              backgroundColor: panel,
              child: Icon(Icons.usb_rounded, size: 36, color: mint),
            ),
          ),
          const SizedBox(height: 22),
          const Text(
            'Link your phone',
            style: TextStyle(fontSize: 30, fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 8),
          const Text(
            'Connect to your laptop with USB forwarding. In ORBIT on the laptop, open Devices → Android → Generate phone code.',
          ),
          const SizedBox(height: 24),
          TextField(
            controller: code,
            autocorrect: false,
            enableSuggestions: false,
            textCapitalization: TextCapitalization.characters,
            maxLength: 24,
            decoration: const InputDecoration(
              labelText: 'Phone pairing code',
              hintText: 'XXXX XXXX XXXX XXXX',
              counterText: '',
            ),
            onSubmitted: (_) => link(),
          ),
          const SizedBox(height: 12),
          FilledButton.icon(
            onPressed: busy ? null : link,
            icon: const Icon(Icons.link),
            style: FilledButton.styleFrom(minimumSize: const Size(48, 52)),
            label: Text(busy ? 'Linking…' : 'Link phone'),
          ),
          if (error != null)
            Padding(
              padding: const EdgeInsets.only(top: 14),
              child: Text(error!, style: const TextStyle(color: coral)),
            ),
          const SizedBox(height: 24),
          const Text(
            'Local test only · Use fictional data. Messages and saved queues are unencrypted. Links last up to one hour.',
            style: small,
          ),
        ],
      ),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final s = inbox;
    if (s == null) return pairing();
    final r = s.current;
    if (r != null) {
      return PopScope(
        canPop: false,
        onPopInvokedWithResult: (didPop, _) {
          if (!didPop) s.select(null);
        },
        child: LiveThread(
          key: ValueKey('${r["room"]}:${r["rev"]}'),
          inbox: s,
          room: r,
          draft: drafts[r['room']] ?? '',
          saveDraft: (value) => drafts[r['room']] = value,
        ),
      );
    }
    final matches = s.rooms.where(
      (r) =>
          s.title(r).toLowerCase().contains(search.text.trim().toLowerCase()),
    );
    return Scaffold(
      appBar: AppBar(
        title: const Text('Chats', style: bold),
        actions: [
          IconButton(
            tooltip: 'Sync now',
            onPressed: s.refresh,
            icon: const Icon(Icons.sync),
          ),
          IconButton(
            tooltip: 'Disconnect phone',
            onPressed: () => disconnect(s),
            icon: const Icon(Icons.link_off),
          ),
        ],
      ),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: busy ? null : () => newChat(s),
        icon: const Icon(Icons.add_comment_outlined),
        label: const Text('New chat'),
      ),
      body: SafeArea(
        child: RefreshIndicator(
          onRefresh: s.refresh,
          child: ListView(
            physics: const AlwaysScrollableScrollPhysics(),
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 90),
            children: [
              Text(
                '${s.identity["alias"]}  ·  ${s.status}  ·  USB lab',
                style: const TextStyle(color: mint),
              ),
              const SizedBox(height: 12),
              TextField(
                controller: search,
                onChanged: (_) => setState(() {}),
                decoration: const InputDecoration(
                  hintText: 'Find a chat',
                  prefixIcon: Icon(Icons.search),
                ),
              ),
              const SizedBox(height: 10),
              if (matches.isEmpty)
                Padding(
                  padding: const EdgeInsets.all(24),
                  child: Text(
                    s.rooms.isEmpty
                        ? 'Start a chat with a friend from your browser.'
                        : 'No matching chats',
                  ),
                ),
              for (final room in matches)
                ListTile(
                  contentPadding: const EdgeInsets.symmetric(
                    vertical: 6,
                    horizontal: 4,
                  ),
                  leading: room['kind'] == 'direct'
                      ? portrait(s.title(room).toLowerCase())
                      : const CircleAvatar(
                          radius: 24,
                          backgroundColor: panel,
                          child: Icon(Icons.groups, color: lilac),
                        ),
                  title: Text(
                    s.title(room),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: bold,
                  ),
                  subtitle: Text(
                    s.client.pending.any((m) => m.room == room['room'])
                        ? 'Queued messages'
                        : '${room["kind"] == "direct" ? "Direct" : "Group"}  ·  ${room["seq"]} messages',
                  ),
                  trailing: room['unread'] > 0
                      ? Badge(
                          backgroundColor: mint,
                          textColor: night,
                          label: Text('${room["unread"]}'),
                        )
                      : null,
                  onTap: () => s.select(room['room']),
                ),
              const Text('Fictional data only · No encryption', style: small),
            ],
          ),
        ),
      ),
    );
  }
}

String bodyOf(Json m) {
  try {
    return decodeMessage(m['payload']);
  } catch (_) {
    return '[Unsupported sample]';
  }
}

class LiveThread extends StatefulWidget {
  final PhoneInbox inbox;
  final Json room;
  final String draft;
  final ValueChanged<String> saveDraft;
  const LiveThread({
    super.key,
    required this.inbox,
    required this.room,
    required this.draft,
    required this.saveDraft,
  });
  @override
  State<LiveThread> createState() => _LiveThreadState();
}

class _LiveThreadState extends State<LiveThread> {
  late final input = TextEditingController(text: widget.draft);
  final focus = FocusNode();
  bool sending = false;
  Json? reply;
  @override
  void dispose() {
    input.dispose();
    focus.dispose();
    super.dispose();
  }

  Future<void> send() async {
    final text = input.text;
    if (sending || text.trim().isEmpty) return;
    setState(() => sending = true);
    final target = reply;
    try {
      await widget.inbox.send(
        widget.room['room'],
        widget.room['rev'],
        text,
        reply: target?['id'],
      );
      if (!mounted) return;
      if (input.text == text) {
        input.clear();
        widget.saveDraft('');
      }
      if (reply == target) reply = null;
    } catch (_) {
      if (mounted)
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Could not queue. Check text size, members and storage.',
            ),
          ),
        );
    } finally {
      if (mounted) setState(() => sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final s = widget.inbox, r = widget.room;
    final log = s.events;
    final byId = {for (final m in log) m['id']: m};
    final people = {for (final p in r['people']) p['uid']: p['alias']};
    final confirmed = {
      for (final m in log)
        if (m['sender'] == s.uid) m['clientId'],
    };
    final queue = s.client.pending
        .where((m) => m.room == r['room'] && !confirmed.contains(m.clientId))
        .toList();
    final blocked = s.issues.containsKey(r['room']);
    return Scaffold(
      appBar: AppBar(
        leading: IconButton(
          tooltip: 'Chats',
          onPressed: () => s.select(null),
          icon: const Icon(Icons.arrow_back),
        ),
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              s.title(r),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: bold,
            ),
            Text('${s.status}  ·  ${people.length} people', style: small),
          ],
        ),
        actions: [
          IconButton(
            onPressed: s.refresh,
            tooltip: 'Retry sync',
            icon: const Icon(Icons.sync),
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            Expanded(
              child: ListView.builder(
                reverse: true,
                padding: const EdgeInsets.symmetric(
                  horizontal: 14,
                  vertical: 8,
                ),
                itemCount: log.length + queue.length,
                itemBuilder: (ctx, i) {
                  if (i < queue.length) {
                    final draft = queue[queue.length - i - 1];
                    return Card(
                      color: panel,
                      child: ListTile(
                        title: Text(decodeMessage(draft.payload)),
                        subtitle: Text(
                          blocked
                              ? 'Review required. Discard and compose again.'
                              : 'Queued',
                        ),
                        trailing: blocked
                            ? IconButton(
                                tooltip: 'Discard queued message',
                                icon: const Icon(Icons.delete_outline),
                                onPressed: () async {
                                  await s.client.discard(draft.clientId);
                                  await s.refresh();
                                },
                              )
                            : null,
                      ),
                    );
                  }
                  final m = log[log.length - 1 - i + queue.length];
                  final own = m['sender'] == s.uid;
                  final parent = byId[m['reply']];
                  final reads = (r['people'] as List)
                      .where(
                        (p) => p['uid'] != s.uid && p['through'] >= m['seq'],
                      )
                      .length;
                  return Align(
                    alignment: own
                        ? Alignment.centerRight
                        : Alignment.centerLeft,
                    child: Container(
                      constraints: BoxConstraints(
                        maxWidth: MediaQuery.sizeOf(ctx).width * .82,
                      ),
                      padding: const EdgeInsets.fromLTRB(14, 10, 10, 4),
                      margin: const EdgeInsets.only(bottom: 10),
                      decoration: BoxDecoration(
                        color: own ? const Color(0xff163d38) : panel,
                        borderRadius: BorderRadius.circular(18),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          if (!own)
                            Text(
                              people[m['sender']] ?? 'Former member',
                              style: const TextStyle(
                                color: lilac,
                                fontWeight: FontWeight.bold,
                              ),
                            ),
                          if (parent != null)
                            Text(
                              '↳ ${bodyOf(parent)}',
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                              style: small,
                            ),
                          SelectableText(
                            bodyOf(m),
                            style: const TextStyle(fontSize: 16),
                          ),
                          Wrap(
                            crossAxisAlignment: WrapCrossAlignment.center,
                            children: [
                              Text(
                                TimeOfDay.fromDateTime(
                                  DateTime.fromMillisecondsSinceEpoch(m['at']),
                                ).format(ctx),
                                style: small,
                              ),
                              if (own)
                                Text(
                                  reads > 0 ? ' · Read by $reads' : ' · Sent',
                                  style: small,
                                ),
                              IconButton(
                                tooltip: 'Reply',
                                onPressed: () {
                                  setState(() => reply = m);
                                  focus.requestFocus();
                                },
                                icon: const Icon(
                                  Icons.reply,
                                  size: 19,
                                  color: mint,
                                ),
                              ),
                            ],
                          ),
                        ],
                      ),
                    ),
                  );
                },
              ),
            ),
            if (r['unread'] > 0 && log.isNotEmpty)
              TextButton(
                onPressed: () async {
                  try {
                    await s.markRead();
                  } catch (_) {
                    await s.refresh();
                  }
                },
                child: const Text('Mark as read'),
              ),
            if (reply != null)
              Row(
                children: [
                  const SizedBox(width: 14),
                  Expanded(
                    child: Text(
                      '↳ ${bodyOf(reply!)}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                  ),
                  IconButton(
                    tooltip: 'Cancel reply',
                    onPressed: () => setState(() => reply = null),
                    icon: const Icon(Icons.close),
                  ),
                ],
              ),
            Padding(
              padding: const EdgeInsets.all(10),
              child: Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: input,
                      focusNode: focus,
                      onChanged: widget.saveDraft,
                      minLines: 1,
                      maxLines: 3,
                      decoration: const InputDecoration(
                        hintText: 'Message · বাংলা',
                      ),
                    ),
                  ),
                  const SizedBox(width: 6),
                  IconButton.filled(
                    tooltip: 'Send',
                    onPressed: sending ? null : send,
                    icon: const Icon(Icons.arrow_upward),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
