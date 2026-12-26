import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../main.dart' show Home, Thread;
import '../store.dart' show OrbitStore, storeProvider;
import 'package:flutter/material.dart';
import 'package:orbit_delivery/delivery.dart';
import 'package:orbit_delivery/phone.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../art.dart';
import '../chrome_l10n.dart';

typedef Connect =
    Future<PhoneInbox> Function(String code, VoidCallback changed);

/// MA68: validate the persisted USB outbox snapshot before
/// handing it to PhoneInbox, whose constructor decodes it
/// strictly and throws on corrupt data. A malformed,
/// wrong-version, wrong-session or oversized snapshot is
/// corrupt residue: the caller deletes the key and starts
/// with an empty queue instead of failing every pairing
/// attempt on the same poisoned snapshot. Row-level shape
/// is still validated by the delivery client itself.
bool usbQueueSnapshotUsable(String? saved, Object? session) {
  if (saved == null) return true;
  if (saved.isEmpty || saved.length > 1024 * 1024) return false;
  try {
    final decoded = jsonDecode(saved);
    return decoded is Map &&
        decoded['version'] == 1 &&
        decoded['session'] == session &&
        decoded['queue'] is List &&
        (decoded['queue'] as List).length <= 100;
  } catch (_) {
    return false;
  }
}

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
  // MA61: retained error code; copy rendered in build.
  String? errorCode;
  bool busy = false;
  OrbitStore? view;
  String? lastRoom;
  int? lastRevision;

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

    super.dispose();
  }

  Future<PhoneInbox> connect(String input, VoidCallback onChange) async {
    final phone = PhoneConnection();
    connection = phone;
    final identity = await phone.pair(input);
    final prefs = SharedPreferencesAsync();
    final key = 'orbit.usb.queue.${identity["session"]}';
    var saved = await prefs.getString(key);
    if (!usbQueueSnapshotUsable(saved, identity["session"])) {
      saved = null;
      try {
        await prefs.remove(key);
      } catch (_) {}
    }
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
      Navigator.of(context).popUntil((route) => route.isFirst);
      connection?.close();
      inbox = null;
      view = null;
      lastRoom = null;
      createId = null;

      errorCode = 'phone_disconnected';
    } else {
      if (lastRoom != null &&
          (lastRoom != s.active || lastRevision != s.current?['rev'])) {
        Navigator.of(context).popUntil((route) => route.isFirst);
      }
      lastRoom = s.active;
      lastRevision = s.current?['rev'];
      view?.synchronize();
    }
    setState(() {});
  }

  Future<void> link() async {
    if (busy) return;
    setState(() {
      busy = true;
      errorCode = null;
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
      view = OrbitStore.linked(s);
      setState(() => inbox = s);
      await s.refresh();
    } catch (e) {
      connection?.close();
      if (mounted)
        setState(
          () => errorCode = e is DeliveryFailure && e.code == 'invalid_code'
              ? 'invalid_code'
              : 'link_failed',
        );
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  /// MA77: notices are retained as error codes and rendered
  /// in the current chrome language when shown; raw exception
  /// or server text is never passed through. (A SnackBar is
  /// transient, so copy already on screen cannot retranslate
  /// mid-display — it renders correctly at show time.)
  void noticeCode(String code) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(
        SnackBar(content: Text(localizedErrorCode(context, code))),
      );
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
      noticeCode('phone_disconnect_browser');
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
                      ? 'Add friends in Profile → Manage friends first.'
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
      noticeCode('phone_new_chat_failed');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Widget pairing() => Scaffold(
    appBar: AppBar(title: const Text('Adda   /   Alpha 1', style: bold)),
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
            'Connect to your laptop with USB forwarding. On the laptop, open Devices → Android → Generate phone code.',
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
          if (errorCode != null)
            Padding(
              padding: const EdgeInsets.only(top: 14),
              child: Semantics(
                liveRegion: true,
                child: Text(
                  localizedErrorCode(context, errorCode),
                  style: const TextStyle(color: coral),
                ),
              ),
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
    final model = view!;
    final r = s.current;
    return ProviderScope(
      key: ObjectKey(s),
      overrides: [storeProvider.overrideWith((_) => model)],
      child: Stack(
        children: [
          Offstage(
            offstage: r != null,
            child: Home(
              startChat: busy ? null : () => newChat(s),
              disconnect: () => disconnect(s),
            ),
          ),
          if (r != null)
            PopScope(
              canPop: false,
              onPopInvokedWithResult: (didPop, _) {
                if (!didPop) s.select(null);
              },
              child: Thread(
                r['room'],
                key: ValueKey('${r["room"]}:${r["rev"]}'),
              ),
            ),
        ],
      ),
    );
  }
}
