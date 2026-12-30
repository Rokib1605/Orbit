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
      // MA116: dialog copy picked at display time (EN
      // unchanged); MA117: scrollable + >=48dp actions at
      // 360x720 / 2.5x. MA118: queued != delivered, said plainly.
      builder: (ctx) => AlertDialog(
        scrollable: true,
        title: Text(
          chrome(ctx, 'Disconnect phone?', 'ফোনের সংযোগ বিচ্ছিন্ন করবেন?'),
        ),
        content: Text(
          chrome(
            ctx,
            'This clears your queued messages. Queued messages '
                'will not be delivered. You will need another '
                'code to reconnect.',
            'এটি আপনার সারিতে থাকা বার্তা মুছে ফেলবে। সারিতে '
                'থাকা বার্তা পৌঁছাবে না। আবার যুক্ত হতে আরেকটি '
                'কোড লাগবে।',
          ),
        ),
        actions: [
          TextButton(
            style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
            onPressed: () => Navigator.pop(ctx, false),
            child: Text(chrome(ctx, 'Keep linked', 'যুক্ত রাখুন')),
          ),
          FilledButton(
            style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(chrome(ctx, 'Disconnect', 'সংযোগ বিচ্ছিন্ন করুন')),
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
                // MA116/117/118: EN/BN at display time, heading
                // semantics, paired-test qualifier stated here
                // too (not only on the friends screen).
                Semantics(
                  header: true,
                  child: Text(
                    chrome(ctx, 'New chat', 'নতুন চ্যাট'),
                    style: Theme.of(ctx).textTheme.headlineSmall,
                  ),
                ),
                const SizedBox(height: 10),
                Text(
                  chrome(
                    ctx,
                    'Paired test account · fictional friends only. '
                        'Messages are unencrypted.',
                    'যুক্ত পরীক্ষামূলক অ্যাকাউন্ট · শুধু কাল্পনিক '
                        'বন্ধু। বার্তা এনক্রিপ্ট করা নয়।',
                  ),
                ),
                const SizedBox(height: 6),
                Text(
                  people.isEmpty
                      ? chrome(
                          ctx,
                          'Add friends in Profile → Manage friends first.',
                          'আগে প্রোফাইল → বন্ধুদের পরিচালনা করুন-এ '
                              'বন্ধু যোগ করুন।',
                        )
                      : chrome(
                          ctx,
                          'Select one friend for a direct chat or '
                              'several for a group.',
                          'সরাসরি চ্যাটের জন্য একজন বন্ধু বা গ্রুপের '
                              'জন্য কয়েকজন বাছুন।',
                        ),
                ),
                for (final p in people)
                  if (p['id'] is String)
                    CheckboxListTile(
                      // MA116: a missing/blank alias renders a
                      // generic label; the raw id is never shown.
                      title: Text(
                        p['alias'] is String &&
                                (p['alias'] as String).trim().isNotEmpty
                            ? (p['alias'] as String).trim()
                            : chrome(ctx, 'Friend', 'বন্ধু'),
                      ),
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
                  style: FilledButton.styleFrom(
                    minimumSize: const Size(48, 48),
                  ),
                  onPressed: picked.isEmpty
                      ? null
                      : () => Navigator.pop(ctx, true),
                  child: Text(
                    picked.length > 1
                        ? chrome(ctx, 'Start group', 'গ্রুপ শুরু করুন')
                        : chrome(ctx, 'Start chat', 'চ্যাট শুরু করুন'),
                  ),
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
    appBar: AppBar(
      title: Text(
        chrome(context, 'Adda   /   Alpha 1', 'Adda   /   আলফা ১'),
        style: bold,
      ),
    ),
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
          Semantics(
            header: true,
            child: Text(
              chrome(context, 'Link your phone', 'আপনার ফোন যুক্ত করুন'),
              style: const TextStyle(fontSize: 30, fontWeight: FontWeight.w800),
            ),
          ),
          const SizedBox(height: 8),
          Text(
            chrome(
              context,
              'Connect to your laptop with USB forwarding. On the '
                  'laptop, open Devices → Android → Generate phone code.',
              'USB ফরওয়ার্ডিং দিয়ে আপনার ল্যাপটপে যুক্ত হোন। '
                  'ল্যাপটপে ডিভাইস → অ্যান্ড্রয়েড → ফোনের কোড '
                  'তৈরি করুন খুলুন।',
            ),
          ),
          const SizedBox(height: 24),
          TextField(
            controller: code,
            autocorrect: false,
            enableSuggestions: false,
            textCapitalization: TextCapitalization.characters,
            maxLength: 24,
            decoration: InputDecoration(
              labelText: chrome(
                context,
                'Phone pairing code',
                'ফোন যুক্ত করার কোড',
              ),
              hintText: 'XXXX XXXX XXXX XXXX',
              counterText: '',
              constraints: const BoxConstraints(minHeight: 48),
            ),
            onSubmitted: (_) => link(),
          ),
          const SizedBox(height: 12),
          FilledButton.icon(
            onPressed: busy ? null : link,
            icon: const Icon(Icons.link),
            style: FilledButton.styleFrom(minimumSize: const Size(48, 52)),
            label: Text(
              busy
                  ? chrome(context, 'Linking…', 'যুক্ত হচ্ছে…')
                  : chrome(context, 'Link phone', 'ফোন যুক্ত করুন'),
            ),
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
          Text(
            chrome(
              context,
              'Local test only · Use fictional data. Messages and '
                  'saved queues are unencrypted. Links last up to '
                  'one hour.',
              'শুধু লোকাল পরীক্ষা · কাল্পনিক তথ্য ব্যবহার করুন। '
                  'বার্তা ও সংরক্ষিত সারি এনক্রিপ্ট করা নয়। সংযোগ '
                  'সর্বোচ্চ এক ঘণ্টা থাকে।',
            ),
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
